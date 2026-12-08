"""Self-contained brain folders: models/<name>/{weights.pt, metadata.json, rewards_snapshot.json}.

* No .zip files, no size cap and no folder-count cap: a brain is just a directory you can copy around.
* weights.pt is an uncompressed torch file holding the policy state_dict, the optimizer state, the
  observation RunningMeanStd (when a VecNormalize wrapper is used) and the step counter. It is always
  written and read with map_location="cpu", so a brain trained on a GPU loads anywhere.
* Every write is atomic (temp file, then rename), so a crash never leaves a half-written brain.
* Brains dropped into models/ are discovered automatically. Legacy .zip checkpoints are converted once into
  models/default_brain/ (or models/<tag>/) and the zip itself is moved to models/trash_backups/legacy_zips/.
  The old shipped checkpoint_starter.zip is NOT converted: no starter / pre-trained brain is ever created for you, so the
  first training run always starts from a freshly initialised model.
* models/<name>/frozen_skills/<skill_id>/{policy.pt, skill_snapshot.json} hold the protected behaviour of a frozen skill
  (see rl/frozen.py). They survive switching the skill off and are only removed by `reset_skill`.
* Deleting is a soft delete into models/trash_backups/<name>_<timestamp>/ and can be restored.
* metadata.json: model_name, display_name, elo, total_steps, episodes, device (backend of the last save), skills
  (ids that act: active + frozen), skill_modes ({id: active|frozen|off}), kit_preset, stage, created_at, last_updated, shape_signature,
  plus history the dashboard keeps: training_history (Elo / Win % / Hit % / Early-Swing % / Avg Combo points, at most 500) and
  gauntlet_history (50-Match Pro Gauntlet scorecards, at most 20). A save only ever adds or refreshes keys: every key it does not
  own (gauntlet_history, a custom note, ...) is carried over unchanged.
* The network contract never changes: obs_dim 43 x frame_stack 4 = 172 inputs, MultiDiscrete [3,3,2,2,2,9,7,2,10] (40 logits),
  pi / vf [256, 256]. `python -m rl.brains inspect <name>` checks a brain against it (zero missing / unexpected keys, zero
  size mismatches) without changing a byte.
* models/<name>/best_peak/{weights.pt, metadata.json}: the Peak-Elo & Best-Gauntlet Snapshot Guard. A save that sets a new
  highest Elo (at 50,000+ steps) or a 50-Match Pro Gauntlet with a higher win % than ever copies that weights.pt there
  (atomic, then read-only), so self-play variance can never lose the best weights. The first save of a brain that has no
  snapshot yet keeps the weights it is about to replace (its saved Elo) first. metadata.json `best_peak` holds the records;
  `python -m rl.brains peak <brain>` copies the snapshot into a NEW brain folder (nothing is overwritten).
* models/<name>/last_good/{weights.pt, metadata.json}: the anti-forgetting checkpoint (rl/stability.py), separate from
  best_peak/: policy + Adam state + learning-rate state of the last benchmark that did not regress, plus its metric snapshot.
  A regressed benchmark rolls weights.pt back to it (the step counter keeps counting; metadata.json rollback_history).
* models/<name>/pool/{opp_<n>.pt, index.json}: the self-play opponent pool (older selves) persisted across restarts.

`models/.active.json` remembers the active brain and the optional sparring opponent brain.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from rl.config import ROOT, read_json, write_json_atomic

WEIGHTS, META, REWARDS = "weights.pt", "metadata.json", "rewards_snapshot.json"
TRASH, BACKUP = "trash_backups", "backup_pre_refactor"
LEGACY_ZIPS, UPDATE_BACKUPS = "legacy_zips", "update_backups"  # folders inside models/trash_backups/ (never listed as brains)
ACTIVE_FILE, MIGRATED_FILE = ".active.json", ".migrated.json"
DEFAULT_BRAIN = "default_brain"
LEGACY_LATEST, LEGACY_STARTER = "checkpoint_latest.zip", "checkpoint_starter.zip"  # the starter zip was shipped, never user progress
RESERVED = {TRASH, BACKUP, "backups"}
FROZEN_DIR, SNAPSHOT_META, SNAPSHOT_POLICY = "frozen_skills", "skill_snapshot.json", "policy.pt"
LAST_GOOD = "last_good"  # models/<name>/last_good/: anti-forgetting rollback checkpoint (rl/stability.py)
POOL_DIR = "pool"  # models/<name>/pool/: persisted self-play opponent pool (rl/opponent.py)
BEST_PEAK = "best_peak"  # models/<name>/best_peak/: the best weights so far (Peak-Elo & Best-Gauntlet Snapshot Guard)
PEAK_MIN_STEPS = 50_000  # an Elo peak counts from this many training steps on (early Elo swings are noise)
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
WINDOWS_DEVICE_RE = re.compile(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$", re.I)  # cannot be folders on Windows


def valid_name(name) -> bool:
    n = str(name or "")
    return bool(NAME_RE.match(n)) and not n.endswith(".") and not WINDOWS_DEVICE_RE.match(n)


def clean_name(name) -> str:
    """Folder-safe brain name: letters, digits, `_`, `-`, `.` only (no path separators, no traversal)."""
    text = re.sub(r"[^A-Za-z0-9_.-]+", "-", str(name or "")).strip("-.")[:64]
    if not text or text.lower() in RESERVED:
        text = "brain" if not text else text + "-1"
    return text


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"


def signature_of(model) -> dict:
    """Tensor-shape signature used to refuse brains trained with another observation / action layout."""
    nvec = getattr(model.action_space, "nvec", None)
    return {
        "obs_shape": list(model.observation_space.shape),
        "action_dims": [int(x) for x in nvec] if nvec is not None else None,
        "net_arch": getattr(model, "policy_kwargs", {}).get("net_arch"),
        "param_shapes": {k: list(v.shape) for k, v in model.policy.state_dict().items()},
    }


HISTORY_MAX = 500  # training_history points kept in metadata.json
GAUNTLET_MAX = 20  # gauntlet_history scorecards kept in metadata.json


def append_history(history, point: dict, limit: int = HISTORY_MAX) -> list:
    """A copy of `history` (a list, anything else counts as empty) with `point` added; only the newest `limit` entries are kept."""
    out = [h for h in history if isinstance(h, dict)] if isinstance(history, list) else []
    out.append(dict(point))
    return out[-limit:]


def contract_of(settings: dict) -> dict:
    """The network contract the current settings build: observation size, action heads and hidden layers."""
    env, t = settings["env"], settings["training"]
    net = [int(x) for x in t["net_arch"]]
    return {"obs_shape": [int(env["obs_dim"]) * int(env["frame_stack"])], "action_dims": [int(x) for x in env["action_dims"]],
            "net_arch": {"pi": net, "vf": net}}


def compat_report(weights: dict, meta: dict, expected_shapes: dict, contract: dict) -> dict:
    """Compare a brain's saved policy tensors with the shapes the current build creates (pure, no torch needed).

    Returns {"ok", "missing", "unexpected", "mismatched", "signature"}: `missing` / `unexpected` are state_dict keys,
    `mismatched` maps key -> [saved shape, expected shape], `signature` lists metadata fields that differ from the contract."""
    sd = weights.get("policy_state_dict") or {}
    saved = {k: [int(x) for x in getattr(v, "shape", ())] for k, v in sd.items()}
    missing = sorted(k for k in expected_shapes if k not in saved)
    unexpected = sorted(k for k in saved if k not in expected_shapes)
    mismatched = {k: [saved[k], list(v)] for k, v in expected_shapes.items() if k in saved and saved[k] != list(v)}
    sig = (meta or {}).get("shape_signature") or {}
    signature = [f for f in ("obs_shape", "action_dims") if sig.get(f) is not None and list(sig[f]) != list(contract[f])]
    return {"ok": not (missing or unexpected or mismatched or signature), "missing": missing, "unexpected": unexpected,
            "mismatched": mismatched, "signature": signature}


def fsync_dir(folder) -> None:
    """Flush a folder entry (the rename) to disk where the OS allows it (POSIX); a no-op on Windows."""
    if os.name == "nt":
        return
    try:
        fd = os.open(str(folder), os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def _writable(path: Path) -> None:
    """Clear the read-only flag (Windows refuses to replace or delete a read-only file)."""
    try:
        os.chmod(path, stat.S_IREAD | stat.S_IWRITE)
    except OSError:
        pass


def _read_only(path: Path) -> None:
    try:
        os.chmod(path, stat.S_IREAD | stat.S_IRGRP | stat.S_IROTH)
    except OSError:
        pass


def _replace_read_only(tmp: Path, dst: Path) -> None:
    """Atomically put tmp at dst and make it read-only (an older read-only dst is made writable first)."""
    if dst.exists():
        _writable(dst)
    os.replace(tmp, dst)
    _read_only(dst)
    fsync_dir(dst.parent)


def copy_file_atomic(src: Path, dst: Path, read_only: bool = False) -> None:
    """Copy src to dst through a temp file + fsync + rename (a crash leaves the old dst or the new one)."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{dst.name}.", suffix=".tmp", dir=dst.parent)
    try:
        with os.fdopen(fd, "wb") as out, open(src, "rb") as inp:
            shutil.copyfileobj(inp, out, 1 << 20)
            out.flush()
            os.fsync(out.fileno())
        if read_only:
            _replace_read_only(Path(tmp), dst)
        else:
            os.replace(tmp, dst)
            fsync_dir(dst.parent)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def write_json_read_only(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2)
            fh.flush()
            os.fsync(fh.fileno())
        _replace_read_only(Path(tmp), path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def save_torch_atomic(payload, path: Path) -> None:
    """torch.save through a temp file + fsync + rename (a crash leaves the old file or the new one, never half of one)."""
    import torch

    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)  # e.g. .weights.pt.k2j3.tmp
    try:
        with os.fdopen(fd, "wb") as fh:
            torch.save(payload, fh)  # torch's container is stored uncompressed
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
        fsync_dir(path.parent)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def rmtree_force(path) -> None:
    """shutil.rmtree that also removes read-only files (best_peak/ snapshots) on Windows."""
    def fix(func, p, _exc):
        _writable(Path(p))
        func(p)

    if sys.version_info >= (3, 12):
        shutil.rmtree(path, onexc=fix)
    else:
        shutil.rmtree(path, onerror=fix)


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


def _require_finite(model) -> None:
    import torch

    for key, tensor in model.policy.state_dict().items():
        if tensor.is_floating_point() and not bool(torch.isfinite(tensor).all()):
            raise ValueError(f"refusing to save: weights '{key}' contain NaN / inf (the previous save was kept)")


def backup_to_vault(models_dir, forget=()) -> bool:
    """Mirror every brain (plus custom skills and settings) into the external backup vault ~/.mc-rl-bot-backups/ via
    `node bot/vault.js sync` (one implementation, shared with the dashboard and the launcher). Best effort: never raises,
    never blocks a save for long. `forget`: brains deleted / renamed here (the vault moves its copy into its own trash/)."""
    if os.environ.get("MCRL_VAULT", "").strip().lower() in ("0", "off", "false", "no"):
        return False
    node, script = shutil.which("node"), ROOT / "bot" / "vault.js"
    if not node or not script.is_file():
        return False
    cmd = [node, str(script), "sync", "--models", str(Path(models_dir).resolve())]
    for name in forget:
        cmd += ["--forget", str(name)]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=300, check=False, env={**os.environ, "VEXBOT_ROOT": str(ROOT)})
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"[vault] backup skipped: {exc}")
        return False
    if r.returncode != 0:
        print(f"[vault] backup skipped: {(r.stderr or r.stdout).strip().splitlines()[-1:] or ['unknown error']}")
    return r.returncode == 0


class BrainStore:
    def __init__(self, directory):
        self.dir = Path(directory)

    # ---- discovery -------------------------------------------------------------------------------
    def path(self, name) -> Path:
        if not valid_name(name) or str(name).lower() in RESERVED:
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
                        "display_name": m.get("display_name") or name, "episodes": m.get("episodes", 0),
                        "device": m.get("device"), "skills": m.get("skills"),
                        "last_updated": m.get("last_updated") or m.get("updated_at"),
                        "size": (self.path(name) / WEIGHTS).stat().st_size})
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
    def save(self, model, name=None, elo=None, stage=None, kit=None, rewards=None, episodes=None, device=None, skills=None, skill_modes=None,
             history=None, peak_check=True) -> Path:
        """Write models/<name>/ (weights + metadata + reward snapshot). Name defaults to the active brain.

        Every metadata key this method does not own (gauntlet_history, training_history, notes...) is kept as it was.
        `history`: one training_history point ({steps, elo, win_pct, hit_pct, early_pct, avg_combo}) appended (at most 500 kept).
        `peak_check=False` (Fine-Tune on My Duels): the save never counts as a new Elo peak for best_peak/."""
        name = name or self.selection()["active"]
        folder = self.path(name)
        _require_finite(model)  # never overwrite good saved weights with NaN / inf ones
        folder.mkdir(parents=True, exist_ok=True)
        old = read_json(folder / META, {}) or {}
        peak = self._seed_best_peak(folder, old)  # a brain without a snapshot keeps the weights this save replaces
        now = now_iso()
        meta = {
            **old,  # never drop a key: gauntlet_history, training_history and anything written by a newer / older build
            "model_name": name,
            "display_name": old.get("display_name") or name,
            "elo": round(float(elo), 1) if elo is not None else old.get("elo"),
            "total_steps": int(model.num_timesteps),
            "episodes": int(episodes) if episodes is not None else int(old.get("episodes", 0)),
            "device": str(device) if device is not None else old.get("device"),
            "skills": list(skills) if skills is not None else old.get("skills"),
            "skill_modes": dict(skill_modes) if skill_modes is not None else old.get("skill_modes"),
            "kit_preset": kit or old.get("kit_preset"),
            "stage": stage or old.get("stage"),
            "created_at": old.get("created_at") or now,
            "last_updated": now,
            "shape_signature": signature_of(model),
        }
        if history:
            meta["training_history"] = append_history(old.get("training_history"), {"t": now, "steps": int(model.num_timesteps), **history})
        if peak:
            meta["best_peak"] = peak
        self._write_weights(model, folder / WEIGHTS)
        if rewards is not None:
            write_json_atomic(folder / REWARDS, rewards)
        write_json_atomic(folder / META, meta)
        if peak_check:
            self._check_elo_peak(folder, meta)
        raw = read_json(self.dir / ACTIVE_FILE, {}) or {}  # (selection() hides `new` once the folder exists, so read the file itself)
        if raw.get("new") and raw.get("active") == name:  # the pending brain now exists: drop the flag, or deleting it later would re-create it
            write_json_atomic(self.dir / ACTIVE_FILE, {"active": name, "opponent": self.selection()["opponent"]})
        backup_to_vault(self.dir)  # every save (autosave, Stop / Ctrl+C, a new brain) also lands in ~/.mc-rl-bot-backups/
        return folder

    def unique_name(self, base) -> str:
        """`base`, or `base-2`, `base-3`... : the first folder name that does not exist yet (never reuses a brain's folder)."""
        base = clean_name(base)
        name, n = base, 1
        while (self.dir / name).exists():
            n += 1
            name = f"{base}-{n}"
        return name

    def mark_pending(self, name) -> None:
        """`name` is the active brain but does not exist yet: the trainer creates it at its first save."""
        write_json_atomic(self.dir / ACTIVE_FILE, {"active": name, "opponent": self.selection()["opponent"], "new": True})

    def start_new(self, base) -> str:
        """Make a brand-new (pending) brain the active one, so a fresh model never overwrites an existing brain."""
        name = self.unique_name(base)
        self.mark_pending(name)
        return name

    def create_fresh(self, name, settings: dict, display_name=None, skills=None, rewards=None) -> Path:
        """A genuinely new, untrained brain: randomly initialised weights, 0 steps. Never a copy of another brain."""
        name = clean_name(name)
        if self.exists(name) or (self.dir / name).exists():
            raise ValueError(f"a brain called '{name}' already exists")
        model = fresh_model(settings, seed=None)
        folder = self.save(model, name, elo=(settings.get("elo") or {}).get("start", 1000), kit=(settings.get("kit") or {}).get("preset"),
                           rewards=rewards, episodes=0, device="cpu", skills=skills)
        if display_name:
            meta = self.read_meta(name)
            meta["display_name"] = str(display_name)[:80]
            write_json_atomic(folder / META, meta)
        return folder

    # ---- frozen skills (anti-overwrite protection) -------------------------------------------------
    def frozen_path(self, name, skill_id) -> Path:
        if not re.match(r"^[a-z][a-z0-9_]{0,47}$", str(skill_id or "")):
            raise ValueError(f"'{skill_id}' is not a valid skill id")
        return self.path(name) / FROZEN_DIR / str(skill_id)

    def skill_snapshot(self, name, skill_id) -> dict | None:
        """skill_snapshot.json of a saved skill, or None when there is no usable snapshot."""
        folder = self.frozen_path(name, skill_id)
        meta = read_json(folder / SNAPSHOT_META, None)
        return meta if isinstance(meta, dict) and (folder / SNAPSHOT_POLICY).is_file() else None

    def snapshots(self, name) -> dict[str, dict]:
        root = self.path(name) / FROZEN_DIR
        if not root.is_dir():
            return {}
        return {p.name: m for p in sorted(root.iterdir()) if p.is_dir() and (m := self.skill_snapshot(name, p.name))}

    def freeze_skill(self, name, skill_id, model=None, heads=None, upgrade=True) -> Path:
        """Create models/<name>/frozen_skills/<skill_id>/ from the live model (or, without one, the brain's saved weights.pt).

        An existing snapshot is kept as it is (switching off and on again restores the learned behaviour); only a
        provisional one (copied from disk because no trainer was running) is replaced by a live model snapshot."""
        brain = self.path(name)
        if not (brain / WEIGHTS).is_file():
            raise ValueError(f"brain '{name}' does not exist")
        folder = self.frozen_path(name, skill_id)
        old = self.skill_snapshot(name, skill_id)
        if old and not (upgrade and old.get("provisional") and model is not None):
            return folder
        folder.mkdir(parents=True, exist_ok=True)
        if model is not None:
            self._write_weights_payload({"format": 1, "policy_state_dict": _cpu(model.policy.state_dict())}, folder / SNAPSHOT_POLICY)
            steps = int(model.num_timesteps)
        else:
            shutil.copyfile(brain / WEIGHTS, folder / SNAPSHOT_POLICY)
            steps = int(self.read_meta(name).get("total_steps", 0))
        write_json_atomic(folder / SNAPSHOT_META, {
            "skill_id": skill_id, "brain": name, "format": 1, "created_at": now_iso(), "total_steps": steps,
            "heads": list(heads or []), "method": "kl_preservation", "provisional": model is None})
        backup_to_vault(self.dir)
        return folder

    def read_frozen_policy(self, name, skill_id) -> dict:
        import torch

        if not self.skill_snapshot(name, skill_id):
            raise ValueError(f"skill '{skill_id}' has no saved snapshot in brain '{name}'")
        data = torch.load(self.frozen_path(name, skill_id) / SNAPSHOT_POLICY, map_location="cpu", weights_only=True)
        return data["policy_state_dict"]

    def reset_skill(self, name, skill_id) -> bool:
        """Wipe ONE skill's snapshot (the explicit 'Reset Skill' action). Returns False when there was nothing to wipe."""
        folder = self.frozen_path(name, skill_id)
        if not folder.is_dir():
            return False
        rmtree_force(folder)
        return True

    def set_skill_mode(self, name, skill_id, mode, manifests: dict, settings_file=None) -> dict:
        """Persist a skill's mode in the brain's metadata.json (and in settings.json when it is the active brain)."""
        from rl.skills import MODES, state_for

        if mode not in MODES:
            raise ValueError(f"mode must be one of {', '.join(MODES)}")
        if skill_id not in manifests:
            raise ValueError(f"unknown skill '{skill_id}'")
        meta = self.read_meta(name)
        modes = {sid: (meta.get("skill_modes") or {}).get(sid, "active" if m["enabled_by_default"] else "off") for sid, m in manifests.items()}
        modes[skill_id] = mode
        if mode == "frozen":
            self.freeze_skill(name, skill_id, heads=manifests[skill_id].get("heads"))
        meta["skill_modes"] = modes
        meta["skills"] = [s for s, m in modes.items() if m != "off"]
        meta["last_updated"] = now_iso()
        write_json_atomic(self.path(name) / META, meta)
        if settings_file and self.selection()["active"] == name:
            settings_file = Path(settings_file)
            cfg = read_json(settings_file, {}) or {}
            cfg["skills"] = state_for(manifests, modes)
            write_json_atomic(settings_file, cfg)
        return modes

    def sync_skills_from_brain(self, name, manifests: dict, settings_file) -> dict | None:
        """A brain became active: its saved skill modes become the session's (same rule as SkillStore.syncFromBrain in bot/skills.js)."""
        from rl.skills import resolve_modes, state_for

        meta = self.read_meta(name)
        if isinstance(meta.get("skill_modes"), dict):
            modes = resolve_modes(manifests, {"modes": meta["skill_modes"]})
        elif isinstance(meta.get("skills"), list):
            modes = {sid: ("active" if sid in meta["skills"] else "off") for sid in manifests}
        else:
            return None  # a brain without a saved skill set keeps the current session skills
        cfg = read_json(settings_file, {}) or {}
        cfg["skills"] = state_for(manifests, modes)
        write_json_atomic(Path(settings_file), cfg)
        return modes

    # ---- rename / duplicate ------------------------------------------------------------------------
    def rename(self, old, new) -> str:
        """models/<old>/ -> models/<new>/, metadata.json and the active / sparring selection follow."""
        src = self.path(old)
        if not (src / WEIGHTS).is_file():
            raise ValueError(f"brain '{old}' does not exist")
        new = clean_name(new)
        if new == old:
            return new
        dest = self.path(new)
        if dest.exists():
            raise ValueError(f"a brain called '{new}' already exists")
        src.rename(dest)
        meta = read_json(dest / META, {}) or {}
        if meta.get("display_name") in (None, "", old):
            meta["display_name"] = new
        meta["model_name"] = new
        meta["last_updated"] = now_iso()
        write_json_atomic(dest / META, meta)
        sel = read_json(self.dir / ACTIVE_FILE, {}) or {}
        for key in ("active", "opponent"):
            if sel.get(key) == old:
                sel[key] = new
        write_json_atomic(self.dir / ACTIVE_FILE, sel)
        backup_to_vault(self.dir, forget=[old])
        return new

    def duplicate(self, src_name, dst_name=None) -> str:
        """Copy models/<src>/ to models/<copy>/ (a new, independent brain with the same weights)."""
        src = self.path(src_name)
        if not (src / WEIGHTS).is_file():
            raise ValueError(f"brain '{src_name}' does not exist")
        base = clean_name(dst_name or f"{src_name}-copy")
        target, n = base, 1
        while (self.dir / target).exists():
            if dst_name:
                raise ValueError(f"a brain called '{target}' already exists")
            n += 1
            target = f"{base}{n}"
        tmp = self.dir / f".{target}.cloning-{os.getpid()}"  # hidden temp folder, renamed when complete (never a half brain)
        shutil.rmtree(tmp, ignore_errors=True)
        try:
            shutil.copytree(src, tmp, ignore=shutil.ignore_patterns("*.tmp"))
            meta = read_json(tmp / META, {}) or {}
            now = now_iso()
            meta.update({"model_name": target, "display_name": target, "created_at": now, "last_updated": now, "cloned_from": src_name})
            write_json_atomic(tmp / META, meta)
            os.replace(tmp, self.dir / target)
        except BaseException:
            shutil.rmtree(tmp, ignore_errors=True)
            raise
        backup_to_vault(self.dir)
        return target

    def _write_weights(self, model, path: Path) -> None:
        self._write_weights_payload({
            "format": 1,
            "policy_state_dict": _cpu(model.policy.state_dict()),
            "optimizer_state_dict": _cpu(model.policy.optimizer.state_dict()),
            "obs_rms": _rms_of(model),
            "num_timesteps": int(model.num_timesteps),
        }, path)

    def _write_weights_payload(self, payload: dict, path: Path) -> None:
        save_torch_atomic(payload, path)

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

    def add_meta_entry(self, name, key: str, entry: dict, limit: int) -> dict:
        """Append `entry` to the list metadata.json[key] of an existing brain (atomic; weights.pt and every other key untouched)."""
        if not self.exists(name):
            raise ValueError(f"brain '{name}' does not exist")
        meta = self.read_meta(name)
        meta[key] = append_history(meta.get(key), entry, limit)
        write_json_atomic(self.path(name) / META, meta)
        return meta

    def record_gauntlet(self, name, card: dict) -> dict:
        """A finished 50-Match Pro Gauntlet scorecard goes into metadata.json gauntlet_history (newest last, at most 20). A win %
        higher than every earlier gauntlet of this brain snapshots the weights it was played with into best_peak/."""
        before = self.read_meta(name) if self.exists(name) else {}
        meta = self.add_meta_entry(name, "gauntlet_history", card, GAUNTLET_MAX)
        try:
            meta = self._check_gauntlet_peak(self.path(name), before, meta, card)
        except OSError as exc:  # a snapshot problem never loses the scorecard
            print(f"[best_peak] gauntlet snapshot skipped: {exc}")
        backup_to_vault(self.dir)
        return meta

    # ---- Anti-forgetting last_good/ checkpoint (rl/stability.py) -----------------------------------------------------
    def last_good_path(self, name) -> Path:
        return self.path(name) / LAST_GOOD

    def read_last_good(self, name) -> dict | None:
        """last_good/metadata.json (with its `metrics` snapshot), or None when the brain has no usable last_good yet."""
        folder = self.last_good_path(name)
        if not (folder / WEIGHTS).is_file():
            return None
        meta = read_json(folder / META, None)
        return meta if isinstance(meta, dict) and isinstance(meta.get("metrics"), dict) else None

    def save_last_good(self, name, metrics: dict, lr_state: dict | None = None) -> dict:
        """The brain's saved weights.pt (policy + Adam state + step counter) become last_good, with the benchmark metrics and the
        learning-rate state next to them. Atomic; best_peak/ and every other file are untouched."""
        import torch

        folder = self.path(name)
        if not (folder / WEIGHTS).is_file():
            raise ValueError(f"brain '{name}' has no {WEIGHTS}")
        data = torch.load(folder / WEIGHTS, map_location="cpu", weights_only=True)
        meta = self.read_meta(name)
        lr_state = dict(lr_state or {})
        save_torch_atomic({**data, "lr_state": lr_state}, folder / LAST_GOOD / WEIGHTS)
        record = {"at": now_iso(), "brain": name, "steps": int(data.get("num_timesteps", meta.get("total_steps") or 0)),
                  "elo": meta.get("elo"), "metrics": dict(metrics), "lr_state": lr_state}
        write_json_atomic(folder / LAST_GOOD / META, record)
        fsync_dir(folder)
        state = dict(meta.get("stability") or {})
        state["last_good"] = {"at": record["at"], "steps": record["steps"], "elo": record["elo"],
                              "win_pct": metrics.get("win_pct"), "composite": metrics.get("composite")}
        state.setdefault("lr_scale", float(lr_state.get("lr_scale", 1.0)))
        write_json_atomic(folder / META, {**self.read_meta(name), "stability": state})
        backup_to_vault(self.dir)
        return record

    def rollback_to_last_good(self, name, lr_scale: float, reasons=(), metrics: dict | None = None) -> dict:
        """Put last_good's policy + Adam state back into weights.pt (the step counter keeps its current value, so schedules
        continue), restore last_good's Elo, store the new learning-rate scale and log the rollback in rollback_history."""
        import torch

        from rl.stability import ROLLBACK_MAX

        folder = self.path(name)
        lg_meta = self.read_last_good(name)
        if lg_meta is None:
            raise ValueError(f"brain '{name}' has no {LAST_GOOD}/ checkpoint")
        lg = torch.load(folder / LAST_GOOD / WEIGHTS, map_location="cpu", weights_only=True)
        if not isinstance(lg, dict) or "policy_state_dict" not in lg:
            raise ValueError(f"{name}/{LAST_GOOD}/{WEIGHTS} is not a brain file")
        cur = self.read_weights(name)
        steps = int(cur.get("num_timesteps", 0))
        old = self.read_meta(name)
        peak = self._seed_best_peak(folder, old)  # a brain without a best_peak/ keeps the weights this rollback replaces
        payload = {k: v for k, v in lg.items() if k != "lr_state"}
        payload["num_timesteps"] = steps
        save_torch_atomic(payload, folder / WEIGHTS)
        state = dict(old.get("stability") or {})
        state["lr_scale"] = float(lr_scale)
        state["rollbacks"] = int(state.get("rollbacks", 0)) + 1
        entry = {"at": now_iso(), "steps": steps, "restored_steps": lg_meta.get("steps"), "restored_elo": lg_meta.get("elo"),
                 "elo_before": old.get("elo"), "reasons": list(reasons), "lr_scale": float(lr_scale), "metrics": dict(metrics or {}),
                 "last_good_metrics": lg_meta.get("metrics")}
        meta = {**old, "stability": state, "last_updated": now_iso(),
                "rollback_history": append_history(old.get("rollback_history"), entry, ROLLBACK_MAX)}
        if lg_meta.get("elo") is not None:
            meta["elo"] = lg_meta["elo"]
        if peak:
            meta["best_peak"] = peak
        write_json_atomic(folder / META, meta)
        backup_to_vault(self.dir)
        return {"steps": lg_meta.get("steps"), "elo": lg_meta.get("elo")}

    def pool_path(self, name) -> Path:
        return self.path(name) / POOL_DIR

    # ---- Peak-Elo & Best-Gauntlet Snapshot Guard (models/<name>/best_peak/) ------------------------------------------
    def best_peak_path(self, name) -> Path:
        return self.path(name) / BEST_PEAK

    def _snapshot_peak(self, folder: Path, meta: dict, record: dict) -> dict:
        """Copy folder/weights.pt + its metadata into folder/best_peak/ (atomic, read-only). Returns the snapshot record."""
        dst = folder / BEST_PEAK
        snap = {"at": now_iso(), "elo": meta.get("elo"), "total_steps": meta.get("total_steps"), **record}
        copy_file_atomic(folder / WEIGHTS, dst / WEIGHTS, read_only=True)
        body = {k: v for k, v in meta.items() if k not in ("training_history", "best_peak")}
        write_json_read_only(dst / META, {**body, "best_peak_snapshot": snap})
        fsync_dir(folder)
        return snap

    def _seed_best_peak(self, folder: Path, old: dict) -> dict:
        """Before the first save that would overwrite a trained brain with no snapshot yet: keep its saved weights (and Elo)."""
        peak = dict(old.get("best_peak") or {})
        if (folder / BEST_PEAK / WEIGHTS).is_file() or not (folder / WEIGHTS).is_file():
            return peak
        elo, steps = old.get("elo"), int(old.get("total_steps") or 0)
        if elo is None or steps < PEAK_MIN_STEPS:
            return peak
        try:
            snap = self._snapshot_peak(folder, old, {"reason": "baseline"})
        except OSError as exc:
            print(f"[best_peak] could not keep the current weights: {exc}")
            return peak
        print(f"\n[best_peak] kept {folder.name}'s saved weights (Elo {elo}, {steps:,} steps) in {BEST_PEAK}/ before training changes them")
        peak.update({"elo": float(elo), "elo_steps": steps, "snapshot": snap})
        return peak

    def _check_elo_peak(self, folder: Path, meta: dict) -> None:
        """A new highest Elo at 50,000+ steps: snapshot the weights.pt just written."""
        elo, steps = meta.get("elo"), int(meta.get("total_steps") or 0)
        peak = dict(meta.get("best_peak") or {})
        if elo is None or steps < PEAK_MIN_STEPS:
            return
        if peak.get("elo") is not None and float(elo) <= float(peak["elo"]) and (folder / BEST_PEAK / WEIGHTS).is_file():
            return
        try:
            snap = self._snapshot_peak(folder, meta, {"reason": "elo"})
        except OSError as exc:
            print(f"[best_peak] Elo snapshot skipped: {exc}")
            return
        peak.update({"elo": float(elo), "elo_steps": steps, "snapshot": snap})
        write_json_atomic(folder / META, {**meta, "best_peak": peak})

    def _check_gauntlet_peak(self, folder: Path, before: dict, meta: dict, card: dict) -> dict:
        score = card.get("win_pct")
        if score is None or not (folder / WEIGHTS).is_file():
            return meta
        peak = dict(meta.get("best_peak") or {})
        earlier = [c.get("win_pct") for c in (before.get("gauntlet_history") or []) if isinstance(c, dict) and c.get("win_pct") is not None]
        best = max([float(x) for x in earlier] + ([float(peak["gauntlet_win_pct"])] if peak.get("gauntlet_win_pct") is not None else []), default=None)
        if best is not None and float(score) <= best:
            return meta
        snap = self._snapshot_peak(folder, meta, {"reason": "gauntlet", "gauntlet_win_pct": float(score), "tier": card.get("tier")})
        peak.update({"gauntlet_win_pct": float(score), "gauntlet_tier": card.get("tier"), "snapshot": snap})
        meta = {**meta, "best_peak": peak}
        write_json_atomic(folder / META, meta)
        print(f"\n[best_peak] new best Pro Gauntlet ({score}% win, tier {card.get('tier')}): weights kept in {folder.name}/{BEST_PEAK}/")
        return meta

    def restore_peak(self, name, new_name=None) -> str:
        """Copy models/<name>/best_peak/ into a NEW brain folder (<name>-peak, ...): nothing existing is overwritten."""
        src = self.best_peak_path(name)
        if not (src / WEIGHTS).is_file():
            raise ValueError(f"brain '{name}' has no {BEST_PEAK}/ snapshot yet")
        target = self.unique_name(new_name or f"{name}-peak")
        tmp = self.dir / f".{target}.peak-tmp"
        if tmp.exists():
            rmtree_force(tmp)
        tmp.mkdir(parents=True)
        try:
            copy_file_atomic(src / WEIGHTS, tmp / WEIGHTS)
            meta = read_json(src / META, {}) or {}
            meta.pop("best_peak_snapshot", None)
            write_json_atomic(tmp / META, {**meta, "model_name": target, "display_name": target, "restored_from_peak": name, "last_updated": now_iso()})
            if (self.path(name) / REWARDS).is_file():
                copy_file_atomic(self.path(name) / REWARDS, tmp / REWARDS)
            os.replace(tmp, self.dir / target)
        except BaseException:
            if tmp.exists():
                rmtree_force(tmp)
            raise
        backup_to_vault(self.dir)
        return target

    # ---- soft delete / restore -------------------------------------------------------------------
    def soft_delete(self, name) -> str:
        src = self.path(name)
        if not src.is_dir():
            raise ValueError(f"brain '{name}' does not exist")
        trash_id = f"{name}_{time.strftime('%Y%m%d-%H%M%S')}"
        dest = self.dir / TRASH / trash_id
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dest))
        backup_to_vault(self.dir, forget=[name])
        return trash_id

    def trash(self) -> list[dict]:
        root = self.dir / TRASH
        if not root.is_dir():
            return []
        return [{"id": p.name, "name": p.name.rsplit("_", 1)[0], "deleted_at": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(p.stat().st_mtime)) + "Z"}
                for p in sorted(root.iterdir()) if p.is_dir() and p.name not in (LEGACY_ZIPS, UPDATE_BACKUPS)]

    def purge_trash(self, trash_id) -> None:
        """Permanently remove ONE trashed brain (only ever called from an explicit 'delete forever' click / command)."""
        if not re.match(r"^[A-Za-z0-9_.-]+$", str(trash_id or "")) or trash_id in (LEGACY_ZIPS, UPDATE_BACKUPS):
            raise ValueError("not a valid trash id")
        src = self.dir / TRASH / trash_id
        if not src.is_dir():
            raise ValueError(f"'{trash_id}' is not in {TRASH}/")
        rmtree_force(src)

    def restore(self, trash_id) -> str:
        if not re.match(r"^[A-Za-z0-9_.-]+$", str(trash_id or "")) or trash_id in (LEGACY_ZIPS, UPDATE_BACKUPS):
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
        backup_to_vault(self.dir)
        return target

    # ---- legacy .zip migration + shipped starter ---------------------------------------------------
    def _move_to_legacy(self, src: Path, subdir: str = "") -> Path:
        """Move a legacy file / folder into models/trash_backups/legacy_zips/ (never overwrites, never deletes)."""
        dest_dir = self.dir / TRASH / LEGACY_ZIPS / subdir if subdir else self.dir / TRASH / LEGACY_ZIPS
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest, n = dest_dir / src.name, 1
        while dest.exists():
            n += 1
            dest = dest_dir / f"{src.stem}-{n}{src.suffix}"
        shutil.move(str(src), str(dest))
        return dest

    def migrate_legacy(self, rewards=None, kit=None) -> list[str]:
        """Convert old checkpoint_*.zip files into brain folders, then move each converted zip out of models/.

        checkpoint_latest.zip -> models/default_brain/, checkpoint_<tag>.zip -> models/<tag>/. The shipped
        checkpoint_starter.zip is only moved aside (never turned into a brain). The zips end up in
        models/trash_backups/legacy_zips/ so nothing is lost and no .zip stays in the active models list.
        A zip that cannot be converted right now (e.g. PyTorch not installed yet) stays put and is retried later."""
        if not self.dir.is_dir():
            return []
        old_backup = self.dir / BACKUP  # pre-refactor safety copy from an earlier version: also leaves models/
        if old_backup.is_dir():
            self._move_to_legacy(old_backup, "")
        zips = sorted(self.dir.glob("checkpoint_*.zip"), key=lambda p: p.name)
        if not zips:
            return []
        legacy = read_json(self.dir / "meta.json", {}) or {}
        migrated = []
        for z in zips:
            try:
                if z.name == LEGACY_STARTER:  # the shipped warm-up checkpoint: set aside, never loaded as a brain
                    where = self._move_to_legacy(z)
                    migrated.append(f"{z.name} set aside in models/{TRASH}/{LEGACY_ZIPS}/{where.name} (no starter brain is created)")
                    continue
                name = DEFAULT_BRAIN if z.name == LEGACY_LATEST else clean_name(z.stem.removeprefix("checkpoint_"))
                if not (self.dir / name / WEIGHTS).is_file():
                    self._convert_zip(z, name, legacy if name == DEFAULT_BRAIN else {}, rewards, kit)
                where = self._move_to_legacy(z)
                migrated.append(f"{z.name} -> models/{name}/ (zip kept in models/{TRASH}/{LEGACY_ZIPS}/{where.name})")
            except Exception as exc:  # a broken zip must not block startup; it stays where it is
                print(f"[brains] could not migrate {z.name}: {exc}")
        done = read_json(self.dir / MIGRATED_FILE, {}) or {}
        done["zips"] = sorted(set(done.get("zips", [])) | {z.name for z in zips if not z.exists()})
        write_json_atomic(self.dir / MIGRATED_FILE, done)
        return migrated

    def _convert_zip(self, zpath: Path, name: str, legacy_meta: dict, rewards, kit) -> None:
        from stable_baselines3 import PPO

        model = PPO.load(str(zpath), device="cpu", print_system_info=False)
        self.save(model, name, elo=legacy_meta.get("elo"), stage=legacy_meta.get("stage"), kit=kit, rewards=rewards, device="cpu")


def _spaces_env(obs_shape, action_dims):
    """A do-nothing gymnasium env that only provides the observation / action spaces PPO needs to build a policy."""
    import gymnasium as gym
    import numpy as np
    from gymnasium import spaces

    class _Spaces(gym.Env):
        observation_space = spaces.Box(-np.inf, np.inf, tuple(obs_shape), np.float32)
        action_space = spaces.MultiDiscrete(list(action_dims))

        def reset(self, *, seed=None, options=None):
            return np.zeros(self.observation_space.shape, np.float32), {}

        def step(self, action):
            return np.zeros(self.observation_space.shape, np.float32), 0.0, False, False, {}

    return _Spaces()


def fresh_model(settings: dict, device="cpu", seed=None):
    """A freshly initialised PPO with this project's layout (observation = obs_dim x frame_stack, MultiDiscrete actions)."""
    from rl.frozen import GuardedPPO as PPO

    env_cfg, t = settings["env"], settings["training"]
    net = list(t["net_arch"])
    env = _spaces_env((int(env_cfg["obs_dim"]) * int(env_cfg["frame_stack"]),), env_cfg["action_dims"])
    return PPO("MlpPolicy", env, n_steps=8, batch_size=8, policy_kwargs=dict(net_arch=dict(pi=net, vf=net)),
               device=device, seed=seed, verbose=0)


def build_inference_model(store: BrainStore, name: str, device, fallback_arch=None):
    """Rebuild a PPO model for `name` from its metadata (no .zip needed) and load its weights. CPU/GPU safe."""
    from stable_baselines3 import PPO

    sig = store.read_meta(name).get("shape_signature") or {}
    if not sig.get("obs_shape") or not sig.get("action_dims"):
        raise ValueError(f"brain '{name}' has no shape signature in {META}")
    arch = sig.get("net_arch") or {"pi": list(fallback_arch or [256, 256]), "vf": list(fallback_arch or [256, 256])}
    model = PPO("MlpPolicy", _spaces_env(sig["obs_shape"], sig["action_dims"]), n_steps=8, batch_size=8,
                policy_kwargs=dict(net_arch=arch), device=device, verbose=0)
    store.load_into(model, name, optimizer=False)
    return model


def ensure_brains(settings: dict | None = None, root=None) -> BrainStore:
    """Open the store and migrate legacy zips once. Safe at every start. Never creates a brain: training starts fresh."""
    from rl.config import CONFIG_DIR

    root = Path(root) if root else ROOT
    model_dir = (settings or {}).get("storage", {}).get("model_dir", "models")
    store = BrainStore(root / model_dir)
    store.dir.mkdir(parents=True, exist_ok=True)
    rewards = read_json(CONFIG_DIR / "rewards.json", None) if root == ROOT else None
    kit = (settings or {}).get("kit", {}).get("preset")
    try:
        for line in store.migrate_legacy(rewards, kit):
            print(f"[brains] migrated {line}")
    except Exception as exc:
        print(f"[brains] migration skipped: {exc}")
    return store


def inspect_report(store: BrainStore, name: str, settings: dict, out=print) -> dict:
    """Read-only check of one brain against the current network contract (`python -m rl.brains inspect <name>`).

    Loads weights.pt on the CPU, builds a fresh model with the current settings and compares every policy tensor: the brain is
    compatible when nothing is missing, unexpected or a different size. Then loads it into that fresh model with strict=True to
    prove it (the brain's files are never written). Also reports steps / Elo / stage and whether the external vault has a copy."""
    import hashlib

    folder = store.path(name)
    if not (folder / WEIGHTS).is_file():
        raise ValueError(f"brain '{name}' does not exist")
    before = hashlib.sha256((folder / WEIGHTS).read_bytes()).hexdigest()
    data, meta = store.read_weights(name), store.read_meta(name)
    contract = contract_of(settings)
    model = fresh_model(settings, device="cpu", seed=0)
    expected = {k: list(v.shape) for k, v in model.policy.state_dict().items()}
    rep = compat_report(data, meta, expected, contract)
    loaded = False
    if rep["ok"]:
        try:
            model.policy.load_state_dict(data["policy_state_dict"], strict=True)
            loaded = True
        except RuntimeError as exc:
            rep["ok"], rep["load_error"] = False, str(exc).splitlines()[0]
    after = hashlib.sha256((folder / WEIGHTS).read_bytes()).hexdigest()
    vault = None
    try:
        r = subprocess.run([shutil.which("node") or "node", str(ROOT / "bot" / "vault.js"), "where"], capture_output=True, text=True, timeout=30, check=False)
        root = Path(r.stdout.strip()) if r.returncode == 0 and r.stdout.strip() else None
        if root is not None:
            copy = root / "models" / name / WEIGHTS
            vault = {"dir": str(root), "has_copy": copy.is_file(), "same_size": copy.is_file() and copy.stat().st_size == (folder / WEIGHTS).stat().st_size}
    except (OSError, subprocess.SubprocessError):
        vault = None
    rep.update({"name": name, "total_steps": meta.get("total_steps"), "elo": meta.get("elo"), "stage": meta.get("stage"),
                "obs_shape": contract["obs_shape"], "action_dims": contract["action_dims"], "net_arch": contract["net_arch"],
                "tensors": len(expected), "strict_load": loaded, "unchanged": before == after, "sha256": before, "vault": vault})
    out(f"brain          {name}  (steps {meta.get('total_steps', 0)}, Elo {meta.get('elo', '--')}, stage {meta.get('stage') or '--'})")
    out(f"contract       inputs {contract['obs_shape'][0]} | action heads {contract['action_dims']} | hidden pi/vf {contract['net_arch']['pi']}")
    out(f"tensors        {len(expected)} expected | missing {len(rep['missing'])} | unexpected {len(rep['unexpected'])} | size mismatch {len(rep['mismatched'])}")
    for k in rep["missing"]:
        out(f"  missing      {k}")
    for k in rep["unexpected"]:
        out(f"  unexpected   {k}")
    for k, (a, b) in rep["mismatched"].items():
        out(f"  mismatch     {k}: saved {a}, this build {b}")
    for f in rep["signature"]:
        out(f"  metadata     shape_signature.{f} differs from this build")
    out(f"strict load    {'ok (zero missing keys, zero size mismatches)' if loaded else 'FAILED ' + rep.get('load_error', '')}")
    out(f"weights.pt     {'unchanged' if rep['unchanged'] else 'CHANGED during the check'} (sha256 {before[:16]}...)")
    if vault:
        out(f"vault          {vault['dir']}: {'copy present' if vault['has_copy'] else 'NO copy yet'}{' (same size)' if vault.get('same_size') else ''}")
    out("RESULT         " + ("COMPATIBLE: loads and keeps training from its saved state" if rep["ok"] and loaded else "NOT COMPATIBLE with this build"))
    return rep


def verify_report(store: BrainStore, settings_file=None) -> int:
    """Prints one line per brain and returns the number of FAILures. Checked per brain: weights.pt loads on CPU and matches the
    shape signature, metadata.json and rewards_snapshot.json are valid JSON, every frozen_skills/<id>/ snapshot is usable.
    Also warns (never fails) about .zip files inside models/ and about skill modes that differ between the active brain's
    metadata.json and config/settings.json."""
    from rl.config import CONFIG_DIR
    from rl.skills import discover, resolve_modes

    bad = 0
    for name in store.names():
        problems = []
        try:
            data = store.read_weights(name)
            sig = store.read_meta(name).get("shape_signature") or {}
            if sig.get("param_shapes") and not all(k in data["policy_state_dict"] and list(data["policy_state_dict"][k].shape) == v for k, v in sig["param_shapes"].items()):
                problems.append("weights do not match metadata.json")
        except Exception as exc:
            problems.append(str(exc))
        for fname in (META, REWARDS):
            if read_json(store.path(name) / fname, None) is None:
                problems.append(f"{fname} missing or not valid JSON")
        froz = store.path(name) / FROZEN_DIR
        for sid in sorted(p.name for p in froz.iterdir() if p.is_dir()) if froz.is_dir() else []:
            if not store.skill_snapshot(name, sid):
                problems.append(f"frozen skill '{sid}' has no usable snapshot")
        print(f"{'FAIL' if problems else 'ok  '} {name}" + (f" ({'; '.join(problems)})" if problems else ""))
        bad += 1 if problems else 0
    for z in sorted(store.dir.rglob("*.zip")) if store.dir.is_dir() else []:
        print(f"WARN .zip inside models/: {z.relative_to(store.dir)} (not used; remove it yourself when you are sure)")
    sel = store.selection()
    if store.exists(sel["active"]):
        manifests, meta = discover(), store.read_meta(sel["active"])
        saved = (read_json(Path(settings_file or CONFIG_DIR / "settings.json"), {}) or {}).get("skills")
        theirs = resolve_modes(manifests, {"modes": meta["skill_modes"]}) if isinstance(meta.get("skill_modes"), dict) else None
        if theirs is not None and theirs != resolve_modes(manifests, saved):
            print(f"WARN skill modes of '{sel['active']}' differ from config/settings.json (run: python -m rl.brains select {sel['active']})")
    return bad


def main(argv=None) -> None:
    """`python -m rl.brains list|migrate|verify|inspect|create|rename|duplicate|delete|restore|purge` (launcher, updater, dashboard)."""
    import argparse

    from rl.config import CONFIG_DIR, load_settings

    p = argparse.ArgumentParser(description="Brain folder tools")
    p.add_argument("cmd", choices=["list", "migrate", "verify", "inspect", "create", "select", "rename", "duplicate", "delete", "restore", "purge", "skills", "skill-mode", "skill-reset", "peak"])
    p.add_argument("args", nargs="*", help="inspect [brain] | peak <brain> [new name] | create <name> | select <brain> [sparring opponent|-] | rename <old> <new> | duplicate <src> [copy] | delete <name> | restore <trash id> | purge <trash id> | skills <brain> | skill-mode <brain> <skill> <active|frozen|off> | skill-reset <brain> <skill>")
    p.add_argument("--models-dir", help="the brain store to use (default: storage.model_dir in config/settings.json); the dashboard "
                   "passes its own folder so a brain is always created where it looks for it")
    args = p.parse_args(argv)
    settings = load_settings()
    if args.models_dir:
        store = BrainStore(Path(args.models_dir))
        store.dir.mkdir(parents=True, exist_ok=True)
    else:
        store = ensure_brains(settings)
    try:
        if args.cmd == "list":
            for b in store.list():
                print(f"{b['name']}\telo={b['elo']}\tsteps={b['total_steps']}")
        elif args.cmd == "create":
            from rl.skills import SkillSet

            name = args.args[0]
            folder = store.create_fresh(name, settings, rewards=read_json(CONFIG_DIR / "rewards.json", None), skills=SkillSet().enabled)
            print(f"created {folder.name}")
        elif args.cmd == "select":
            from rl.skills import discover

            store.select(active=args.args[0], opponent=(None if args.args[1] == "-" else args.args[1]) if len(args.args) > 1 else "keep")
            store.sync_skills_from_brain(args.args[0], discover(), CONFIG_DIR / "settings.json")
            print(f"active brain is now {args.args[0]} (its skill modes are the session's)")
        elif args.cmd == "rename":
            print(f"renamed to {store.rename(args.args[0], args.args[1])}")
        elif args.cmd == "duplicate":
            print(f"duplicated to {store.duplicate(args.args[0], args.args[1] if len(args.args) > 1 else None)}")
        elif args.cmd == "delete":
            print(f"moved to {TRASH}/{store.soft_delete(args.args[0])}")
        elif args.cmd == "restore":
            print(f"restored as {store.restore(args.args[0])}")
        elif args.cmd == "peak":  # best_peak/ snapshot -> a new brain folder (never overwrites)
            print(f"best_peak of {args.args[0]} copied to the new brain {store.restore_peak(args.args[0], args.args[1] if len(args.args) > 1 else None)}")
        elif args.cmd == "skills":
            from rl.skills import discover

            manifests, modes = discover(), store.read_meta(args.args[0]).get("skill_modes") or {}
            for sid, m in manifests.items():
                snap = store.skill_snapshot(args.args[0], sid)
                print(f"{sid}\t{modes.get(sid, 'active' if m['enabled_by_default'] else 'off')}\t{'saved skill' if snap else '-'}")
        elif args.cmd == "skill-mode":
            from rl.skills import discover

            store.set_skill_mode(args.args[0], args.args[1], args.args[2], discover(), CONFIG_DIR / "settings.json")
            print(f"{args.args[1]} is now {args.args[2]} in {args.args[0]}")
        elif args.cmd == "skill-reset":
            print("snapshot removed" if store.reset_skill(args.args[0], args.args[1]) else "no snapshot to remove")
        elif args.cmd == "purge":
            store.purge_trash(args.args[0])
            print("removed from trash")
        elif args.cmd == "inspect":  # read-only: shape contract + strict load + vault copy
            names = args.args or store.names()
            failed = [n for n in names if not inspect_report(store, n, settings)["ok"]]
            raise SystemExit(1 if failed else 0)
    except (ValueError, IndexError) as exc:
        raise SystemExit(f"error: {exc}")
    if args.cmd == "verify":  # used by the repository updater: every brain must still load and be complete
        raise SystemExit(1 if verify_report(store) else 0)


if __name__ == "__main__":
    main()
