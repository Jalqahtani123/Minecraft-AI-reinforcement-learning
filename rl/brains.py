"""Self-contained brain folders: models/<name>/{weights.pt, metadata.json, rewards_snapshot.json}.

* No .zip files, no size cap and no folder-count cap: a brain is just a directory you can copy around.
* weights.pt is an uncompressed torch file holding the policy state_dict, the optimizer state, the
  observation RunningMeanStd (when a VecNormalize wrapper is used) and the step counter. It is always
  written and read with map_location="cpu", so a brain trained on a GPU loads anywhere.
* Every write is atomic (temp file, then rename), so a crash never leaves a half-written brain.
* Brains dropped into models/ are discovered automatically; legacy .zip checkpoints are migrated once.
* Deleting is a soft delete into models/trash_backups/<name>_<timestamp>/ and can be restored.

`models/.active.json` remembers the active brain and the optional sparring opponent brain.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
import time
from pathlib import Path

WEIGHTS, META, REWARDS = "weights.pt", "metadata.json", "rewards_snapshot.json"
TRASH, BACKUP = "trash_backups", "backup_pre_refactor"
ACTIVE_FILE, MIGRATED_FILE = ".active.json", ".migrated.json"
DEFAULT_BRAIN = "default_brain"
LEGACY_LATEST, LEGACY_STARTER = "checkpoint_latest.zip", "checkpoint_starter.zip"
RESERVED = {TRASH, BACKUP, "backups"}
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")


def clean_name(name) -> str:
    """Folder-safe brain name: letters, digits, `_`, `-`, `.` only (no path separators, no traversal)."""
    text = re.sub(r"[^A-Za-z0-9_.-]+", "-", str(name or "")).strip("-.")[:64]
    if not text or text.lower() in RESERVED:
        text = "brain" if not text else text + "-1"
    return text


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"


def write_json_atomic(path: Path, data) -> None:
    """2-space JSON written to a temp file in the same folder, then renamed over `path`."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2)
            fh.write("\n")
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def read_json(path: Path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def signature_of(model) -> dict:
    """Tensor-shape signature used to refuse brains trained with another observation / action layout."""
    nvec = getattr(model.action_space, "nvec", None)
    return {
        "obs_shape": list(model.observation_space.shape),
        "action_dims": [int(x) for x in nvec] if nvec is not None else None,
        "net_arch": getattr(model, "policy_kwargs", {}).get("net_arch"),
        "param_shapes": {k: list(v.shape) for k, v in model.policy.state_dict().items()},
    }


def _cpu(obj):
    """Recursively move tensors to CPU (optimizer state lives on the training device)."""
    import torch

    if isinstance(obj, torch.Tensor):
        return obj.detach().to("cpu", copy=True)
    if isinstance(obj, dict):
        return {k: _cpu(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return type(obj)(_cpu(v) for v in obj)
    return obj


def _rms_of(model):
    """RunningMeanStd of a VecNormalize wrapper, or None (this project normalises inside the env)."""
    getter = getattr(model, "get_vec_normalize_env", None)
    venv = getter() if getter else None
    rms = getattr(venv, "obs_rms", None)
    if rms is None:
        return None
    return {"mean": rms.mean.tolist(), "var": rms.var.tolist(), "count": float(rms.count)}


class BrainStore:
    def __init__(self, directory):
        self.dir = Path(directory)

    # ---- discovery -------------------------------------------------------------------------------
    def path(self, name) -> Path:
        if not NAME_RE.match(str(name or "")) or str(name).lower() in RESERVED:
            raise ValueError(f"'{name}' is not a valid brain name")
        return self.dir / str(name)

    def exists(self, name) -> bool:
        try:
            return (self.path(name) / WEIGHTS).is_file()
        except ValueError:
            return False

    def names(self) -> list[str]:
        if not self.dir.is_dir():
            return []
        return sorted(p.name for p in self.dir.iterdir()
                      if p.is_dir() and p.name not in RESERVED and not p.name.startswith(".") and (p / WEIGHTS).is_file())

    def read_meta(self, name) -> dict:
        return read_json(self.path(name) / META, {}) or {}

    def list(self) -> list[dict]:
        out = []
        for name in self.names():
            m = self.read_meta(name)
            out.append({"name": name, "elo": m.get("elo"), "total_steps": m.get("total_steps", 0),
                        "kit_preset": m.get("kit_preset"), "created_at": m.get("created_at"),
                        "updated_at": m.get("updated_at"), "size": (self.path(name) / WEIGHTS).stat().st_size})
        return out

    # ---- active / opponent selection -------------------------------------------------------------
    def selection(self) -> dict:
        sel = read_json(self.dir / ACTIVE_FILE, {}) or {}
        names = self.names()
        active = sel.get("active")
        # `new: true` = a brain the launcher just named: it does not exist until training saves it the first time.
        pending = sel.get("new") is True and NAME_RE.match(str(active or "")) is not None and active not in names
        if active not in names and not pending:
            active = DEFAULT_BRAIN if DEFAULT_BRAIN in names else (names[0] if names else DEFAULT_BRAIN)
        opp = sel.get("opponent")
        out = {"active": active, "opponent": opp if opp in names else None}
        return {**out, "new": True} if pending else out

    def select(self, active=None, opponent="keep") -> dict:
        sel = self.selection()
        if active is not None:
            sel.pop("new", None)
            if not self.exists(active):
                raise ValueError(f"brain '{active}' does not exist")
            sel["active"] = active
        if opponent != "keep":
            if opponent and not self.exists(opponent):
                raise ValueError(f"brain '{opponent}' does not exist")
            sel["opponent"] = opponent or None
        write_json_atomic(self.dir / ACTIVE_FILE, sel)
        return sel

    # ---- save / load -----------------------------------------------------------------------------
    def save(self, model, name=None, elo=None, stage=None, kit=None, rewards=None) -> Path:
        """Write models/<name>/ (weights + metadata + reward snapshot). Name defaults to the active brain."""
        name = name or self.selection()["active"]
        folder = self.path(name)
        folder.mkdir(parents=True, exist_ok=True)
        old = read_json(folder / META, {}) or {}
        meta = {
            "model_name": name,
            "elo": round(float(elo), 1) if elo is not None else old.get("elo"),
            "total_steps": int(model.num_timesteps),
            "kit_preset": kit or old.get("kit_preset"),
            "stage": stage or old.get("stage"),
            "created_at": old.get("created_at") or now_iso(),
            "updated_at": now_iso(),
            "shape_signature": signature_of(model),
        }
        self._write_weights(model, folder / WEIGHTS)
        if rewards is not None:
            write_json_atomic(folder / REWARDS, rewards)
        write_json_atomic(folder / META, meta)
        sel = self.selection()
        if sel.get("new") and sel["active"] == name:  # the pending brain now exists
            write_json_atomic(self.dir / ACTIVE_FILE, {"active": name, "opponent": sel["opponent"]})
        return folder

    def _write_weights(self, model, path: Path) -> None:
        import torch

        payload = {
            "format": 1,
            "policy_state_dict": _cpu(model.policy.state_dict()),
            "optimizer_state_dict": _cpu(model.policy.optimizer.state_dict()),
            "obs_rms": _rms_of(model),
            "num_timesteps": int(model.num_timesteps),
        }
        fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
        os.close(fd)
        try:
            torch.save(payload, tmp)  # torch's zip container is stored uncompressed
            os.replace(tmp, path)
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise

    def read_weights(self, name) -> dict:
        import torch

        file = self.path(name) / WEIGHTS
        if not file.is_file():
            raise ValueError(f"brain '{name}' has no {WEIGHTS}")
        try:
            data = torch.load(file, map_location="cpu", weights_only=True)
        except Exception as exc:
            raise ValueError(f"brain '{name}' could not be read ({exc})") from exc
        if not isinstance(data, dict) or "policy_state_dict" not in data:
            raise ValueError(f"brain '{name}' is not a brain file")
        return data

    def load_into(self, model, name, optimizer=True) -> dict:
        """Copy a brain into a live PPO model. Raises ValueError on another observation / action layout."""
        data = self.read_weights(name)
        sig = self.read_meta(name).get("shape_signature") or {}
        if sig.get("obs_shape") and list(sig["obs_shape"]) != list(model.observation_space.shape):
            raise ValueError(f"{name} was trained with a different observation layout")
        nvec = getattr(model.action_space, "nvec", None)
        if sig.get("action_dims") and nvec is not None and [int(x) for x in sig["action_dims"]] != [int(x) for x in nvec]:
            raise ValueError(f"{name} was trained with a different action layout")
        try:
            model.policy.load_state_dict(data["policy_state_dict"])  # copies onto the model's current device
        except RuntimeError as exc:
            raise ValueError(f"{name} has a different network size ({str(exc).splitlines()[0]})") from exc
        if optimizer and data.get("optimizer_state_dict"):
            try:
                model.policy.optimizer.load_state_dict(data["optimizer_state_dict"])
            except (ValueError, RuntimeError):
                pass  # a mismatched optimizer state only costs the Adam moments
        model.num_timesteps = int(data.get("num_timesteps", 0))
        rms, venv = data.get("obs_rms"), getattr(model, "get_vec_normalize_env", lambda: None)()
        if rms and venv is not None:
            import numpy as np

            venv.obs_rms.mean, venv.obs_rms.var, venv.obs_rms.count = np.array(rms["mean"]), np.array(rms["var"]), rms["count"]
        return data

    # ---- soft delete / restore -------------------------------------------------------------------
    def soft_delete(self, name) -> str:
        src = self.path(name)
        if not src.is_dir():
            raise ValueError(f"brain '{name}' does not exist")
        trash_id = f"{name}_{time.strftime('%Y%m%d-%H%M%S')}"
        dest = self.dir / TRASH / trash_id
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dest))
        return trash_id

    def trash(self) -> list[dict]:
        root = self.dir / TRASH
        if not root.is_dir():
            return []
        return [{"id": p.name, "name": p.name.rsplit("_", 1)[0], "deleted_at": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(p.stat().st_mtime)) + "Z"}
                for p in sorted(root.iterdir()) if p.is_dir()]

    def restore(self, trash_id) -> str:
        if not re.match(r"^[A-Za-z0-9_.-]+$", str(trash_id or "")):
            raise ValueError("not a valid trash id")
        src = self.dir / TRASH / trash_id
        if not src.is_dir():
            raise ValueError(f"'{trash_id}' is not in {TRASH}/")
        name = trash_id.rsplit("_", 1)[0]
        target = name
        n = 1
        while (self.dir / target).exists():  # never overwrite a brain that was re-created meanwhile
            n += 1
            target = f"{name}-restored{n if n > 2 else ''}"
        shutil.move(str(src), str(self.dir / target))
        return target

    # ---- backup + legacy migration ---------------------------------------------------------------
    def backup_pre_refactor(self, config_dir) -> list[str]:
        """Copy the legacy zips + settings/rewards into models/backup_pre_refactor/ and verify SHA-256."""
        import hashlib

        sources = [self.dir / LEGACY_LATEST, self.dir / LEGACY_STARTER, Path(config_dir) / "settings.json", Path(config_dir) / "rewards.json"]
        dest = self.dir / BACKUP
        done = []
        for src in sources:
            if not src.is_file():
                continue
            dest.mkdir(parents=True, exist_ok=True)
            target = dest / src.name
            if target.exists():
                continue  # keep the first (pre-refactor) copy untouched
            shutil.copy2(src, target)
            if hashlib.sha256(src.read_bytes()).hexdigest() != hashlib.sha256(target.read_bytes()).hexdigest():
                target.unlink()
                raise RuntimeError(f"backup of {src.name} failed the SHA-256 check")
            done.append(src.name)
        return done

    def migrate_legacy(self, config_dir=None, rewards=None, kit=None) -> list[str]:
        """Convert old checkpoint_*.zip files into brain folders, once. The zips themselves are left in place."""
        if not self.dir.is_dir():
            return []
        done_before = set((read_json(self.dir / MIGRATED_FILE, {}) or {}).get("zips", []))
        zips = [p for p in self.dir.glob("checkpoint_*.zip") if p.name not in done_before]
        if not zips:
            return []
        if config_dir is not None:
            self.backup_pre_refactor(config_dir)
        legacy = read_json(self.dir / "meta.json", {}) or {}
        has_latest = (self.dir / LEGACY_LATEST).is_file()
        migrated, targets = [], {}
        for z in sorted(zips, key=lambda p: p.name):
            if z.name == LEGACY_LATEST:
                targets[z] = DEFAULT_BRAIN
            elif z.name == LEGACY_STARTER:
                targets[z] = "starter_brain" if has_latest else DEFAULT_BRAIN
            else:
                targets[z] = clean_name(z.stem.removeprefix("checkpoint_"))
        for z, name in targets.items():
            if (self.dir / name / WEIGHTS).is_file():
                continue
            try:
                self._convert_zip(z, name, legacy if name == DEFAULT_BRAIN else {}, rewards, kit)
                migrated.append(f"{z.name} -> models/{name}/")
            except Exception as exc:  # a broken zip must not block startup
                print(f"[brains] could not migrate {z.name}: {exc}")
        write_json_atomic(self.dir / MIGRATED_FILE, {"zips": sorted(done_before | {z.name for z in zips})})
        return migrated

    def _convert_zip(self, zpath: Path, name: str, legacy_meta: dict, rewards, kit) -> None:
        from stable_baselines3 import PPO

        model = PPO.load(str(zpath), device="cpu", print_system_info=False)
        self.save(model, name, elo=legacy_meta.get("elo"), stage=legacy_meta.get("stage"), kit=kit, rewards=rewards)


def build_inference_model(store: BrainStore, name: str, device, fallback_arch=None):
    """Rebuild a PPO model for `name` from its metadata (no .zip needed) and load its weights. CPU/GPU safe."""
    import gymnasium as gym
    import numpy as np
    from gymnasium import spaces
    from stable_baselines3 import PPO

    sig = store.read_meta(name).get("shape_signature") or {}
    if not sig.get("obs_shape") or not sig.get("action_dims"):
        raise ValueError(f"brain '{name}' has no shape signature in {META}")

    class _Spaces(gym.Env):  # only provides the observation / action spaces
        observation_space = spaces.Box(-np.inf, np.inf, tuple(sig["obs_shape"]), np.float32)
        action_space = spaces.MultiDiscrete(sig["action_dims"])

        def reset(self, *, seed=None, options=None):
            return np.zeros(self.observation_space.shape, np.float32), {}

        def step(self, action):
            return np.zeros(self.observation_space.shape, np.float32), 0.0, False, False, {}

    arch = sig.get("net_arch") or {"pi": list(fallback_arch or [256, 256]), "vf": list(fallback_arch or [256, 256])}
    model = PPO("MlpPolicy", _Spaces(), n_steps=8, batch_size=8, policy_kwargs=dict(net_arch=arch), device=device, verbose=0)
    store.load_into(model, name, optimizer=False)
    return model


def ensure_brains(settings: dict | None = None, root=None) -> BrainStore:
    """Open the store, migrate legacy zips once and self-heal the folder. Safe to call at every start."""
    from rl.config import CONFIG_DIR, ROOT

    root = Path(root) if root else ROOT
    model_dir = (settings or {}).get("storage", {}).get("model_dir", "models")
    store = BrainStore(root / model_dir)
    store.dir.mkdir(parents=True, exist_ok=True)
    rewards = read_json(CONFIG_DIR / "rewards.json", None) if root == ROOT else None
    kit = (settings or {}).get("kit", {}).get("preset")
    try:
        for line in store.migrate_legacy(CONFIG_DIR if root == ROOT else None, rewards, kit):
            print(f"[brains] migrated {line}")
    except Exception as exc:
        print(f"[brains] migration skipped: {exc}")
    return store


def main(argv=None) -> None:
    """`python -m rl.brains list|migrate|verify` (used by scripts/launcher.js)."""
    import argparse

    from rl.config import load_settings

    p = argparse.ArgumentParser(description="Brain folder tools")
    p.add_argument("cmd", choices=["list", "migrate", "verify"])
    args = p.parse_args(argv)
    store = ensure_brains(load_settings())
    if args.cmd == "list":
        for b in store.list():
            print(f"{b['name']}\telo={b['elo']}\tsteps={b['total_steps']}")
    elif args.cmd == "verify":  # used by the repository updater: every brain must still load
        bad = 0
        for name in store.names():
            try:
                data = store.read_weights(name)
                sig = store.read_meta(name).get("shape_signature") or {}
                ok = not sig.get("param_shapes") or all(list(data["policy_state_dict"][k].shape) == v for k, v in sig["param_shapes"].items())
                print(f"{'ok  ' if ok else 'FAIL'} {name}" + ("" if ok else " (weights do not match metadata.json)"))
                bad += 0 if ok else 1
            except Exception as exc:
                print(f"FAIL {name} ({exc})")
                bad += 1
        raise SystemExit(1 if bad else 0)


if __name__ == "__main__":
    main()
