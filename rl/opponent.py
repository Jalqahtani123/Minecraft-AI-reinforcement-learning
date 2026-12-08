"""In-RAM self-play opponents and the anti-forgetting pool.

* `latest`: a frozen copy of the current policy, refreshed every `opponent_pool.update_steps`.
* history: up to `opponent_pool.size` (2) older policy state_dicts. `arena_fraction` (20 %) of the arenas
  spar against them so the policy keeps beating its past selves (catastrophic-forgetting guard). The history
  is persisted to models/<brain>/pool/ (opp_<n>.pt + index.json, atomic temp file + rename) and loaded back
  when training starts again, so a restart never forgets the older selves.

All opponent bots across all arenas are evaluated as one batch per group on the training device.
"""
from __future__ import annotations

import copy
import re
from collections import deque
from pathlib import Path

import numpy as np
import torch

from rl.inference import engine_for

POOL_FILE_RE = re.compile(r"^opp_(\d+)\.pt$")
CTRL_PREFIXES = ("arch:", "ctrl:")  # arenas whose Blue is played on the Node side (pro archetype / stage controller)


def snapshot(policy) -> dict:
    """CPU copy of a policy's weights (RAM only)."""
    return {k: v.detach().to("cpu", copy=True) for k, v in policy.state_dict().items()}


def pool_assignment(n_arenas: int, n_history: int, fraction: float = 0.2) -> list[str]:
    """Which opponent each arena faces: 'latest' or 'pool0' / 'pool1' (round-robin over history)."""
    k = int(round(n_arenas * fraction)) if n_history else 0
    k = min(k, n_arenas)
    out = ["latest"] * n_arenas
    for j, i in enumerate(range(n_arenas - k, n_arenas)):
        out[i] = f"pool{j % n_history}"
    return out


class OpponentPool:
    def __init__(self, policy, device, size: int = 2, fraction: float = 0.2):
        self.device = device
        self.fraction = float(fraction)
        self.history: deque = deque(maxlen=max(0, int(size)))
        self.nets: dict = {}
        self._template = copy.deepcopy(policy)  # architecture only (taken before training builds autograd state)
        self.latest_sd: dict | None = None
        self.pinned_sd: dict | None = None  # frozen sparring brain (optional)
        self.store_dir: Path | None = None  # models/<brain>/pool/ (None = RAM only)
        self._ids: deque = deque(maxlen=max(0, int(size)))  # file id of each history entry
        self._next_id = 0

    def _net(self, key: str, sd: dict):
        net = self.nets.get(key)
        if net is None:
            net = copy.deepcopy(self._template)
            net.set_training_mode(False)
            for p in net.parameters():
                p.requires_grad_(False)
            self.nets[key] = net
        net.load_state_dict(sd)
        return net

    def refresh(self, policy) -> None:
        """New frozen opponent; the previous one moves into the history pool."""
        if self.pinned_sd is not None:  # a sparring brain stays the opponent; nothing is rotated
            self.latest_sd = self.pinned_sd
            self._net("latest", self.latest_sd)
            return
        if self.latest_sd is not None and self.history.maxlen:
            self.history.append(self.latest_sd)
            self._ids.append(self._next_id)
            self._next_id += 1
            self.persist()
        self.latest_sd = snapshot(policy)
        self._net("latest", self.latest_sd)
        for j, sd in enumerate(self.history):
            self._net(f"pool{j}", sd)

    # ---- models/<brain>/pool/ ---------------------------------------------------------------------------------------
    def attach(self, folder) -> int:
        """Use models/<brain>/pool/ for this brain's history: what is saved there is loaded back (an unreadable or
        incompatible snapshot is skipped, never deleted). Returns how many snapshots were loaded."""
        from rl.config import read_json

        self.store_dir = Path(folder) if folder else None
        self.history.clear()
        self._ids.clear()
        self._next_id = 0
        if self.store_dir is None or self.pinned_sd is not None:
            return 0
        index = read_json(self.store_dir / "index.json", {}) or {}
        ids = [int(i) for i in index.get("ids", []) if isinstance(i, int)]
        self._next_id = max([int(index.get("next_id", 0))] + [i + 1 for i in ids])
        for i in ids[-(self.history.maxlen or 0):] if self.history.maxlen else []:
            try:
                sd = torch.load(self.store_dir / f"opp_{i}.pt", map_location="cpu", weights_only=True)
                self._net("__check__", sd)  # same architecture, or it is skipped
            except Exception as exc:
                print(f"[pool] opponent snapshot opp_{i}.pt skipped: {(str(exc).splitlines() or ['unreadable'])[0]}")
                continue
            self.history.append(sd)
            self._ids.append(i)
        self.nets.pop("__check__", None)
        for j, sd in enumerate(self.history):
            self._net(f"pool{j}", sd)
        return len(self.history)

    def persist(self) -> None:
        """Write the history to models/<brain>/pool/ (atomic); files of snapshots that left the pool are removed."""
        if self.store_dir is None or self.pinned_sd is not None:
            return
        if not (self.store_dir.parent / "weights.pt").is_file():
            return  # the brain is not saved yet: never create a half brain folder
        from rl.brains import save_torch_atomic
        from rl.config import write_json_atomic

        try:
            self.store_dir.mkdir(parents=True, exist_ok=True)
            for i, sd in zip(self._ids, self.history):
                f = self.store_dir / f"opp_{i}.pt"
                if not f.is_file():
                    save_torch_atomic(sd, f)
            write_json_atomic(self.store_dir / "index.json", {"ids": list(self._ids), "next_id": self._next_id})
            keep = {f"opp_{i}.pt" for i in self._ids}
            for f in self.store_dir.iterdir():
                if POOL_FILE_RE.match(f.name) and f.name not in keep:
                    f.unlink(missing_ok=True)
        except OSError as exc:  # the pool on disk is a convenience: training never stops for it
            print(f"\n[pool] opponent pool not saved: {exc}")

    def pin(self, state_dict: dict) -> None:
        """Use `state_dict` (CPU tensors of another brain) as the fixed opponent; the history pool is not used."""
        self.pinned_sd = {k: v.detach().to("cpu", copy=True) for k, v in state_dict.items()}
        self.history.clear()  # (models/<brain>/pool/ on disk is kept for when the sparring brain is unpinned)
        self._ids.clear()
        self.latest_sd = self.pinned_sd
        self._net("latest", self.latest_sd)

    def add_net(self, key: str, state_dict: dict) -> None:
        """Pro League checkpoint (`ckpt:<id>`): a frozen historical policy kept as its own opponent net."""
        self._net(key, state_dict)  # load_state_dict copies onto the opponent net's device

    def drop_net(self, key: str) -> None:
        if key not in ("latest",) and not key.startswith("pool"):
            self.nets.pop(key, None)

    def unpin(self) -> None:
        self.pinned_sd = None

    def to(self, device) -> None:
        """Live hardware switch: frozen opponents follow the learner to the new device."""
        self.device = device
        for net in self.nets.values():
            net.to(device)

    def assignment(self, n_arenas: int) -> list[str]:
        return pool_assignment(n_arenas, len(self.history), self.fraction)

    @torch.inference_mode()
    def act(self, obs: np.ndarray, groups: list[str], action_dims) -> np.ndarray:
        """obs: [n_bots, stacked_dim]; groups[i]: opponent for bot i. Returns [n_bots, n_heads]. One batched forward pass
        per opponent network (every arena that plays the same opponent in one contiguous tensor), under inference_mode."""
        out = np.zeros((len(obs), len(action_dims)), dtype=np.int64)
        if self.latest_sd is None:
            for h, d in enumerate(action_dims):
                out[:, h] = np.random.randint(0, d, size=len(obs))
            return out
        groups = np.asarray(groups)
        for key in np.unique(groups):
            if str(key).startswith(CTRL_PREFIXES):
                continue  # a scripted pro archetype / stage controller plays these bots on the Node side
            rows = np.nonzero(groups == key)[0]
            net = self.nets.get(str(key)) or self.nets["latest"]
            x = engine_for(net, compile=False).stage(obs[rows])  # reusable pre-allocated device buffer per opponent net
            acts = net.get_distribution(x).get_actions(deterministic=False)
            out[rows] = acts.cpu().numpy().reshape(len(rows), -1)
        return out
