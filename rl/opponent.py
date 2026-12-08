"""In-RAM self-play opponents and the anti-forgetting pool.

* `latest`: a frozen copy of the current policy, refreshed every `opponent_pool.update_steps`.
* history: up to `opponent_pool.size` (2) older policy state_dicts kept in system RAM only
  (zero extra files on disk). `arena_fraction` (20 %) of the arenas spar against them so the
  policy keeps beating its past selves (catastrophic-forgetting guard).

All opponent bots across all arenas are evaluated as one batch per group on the training device.
"""
from __future__ import annotations

import copy
from collections import deque

import numpy as np
import torch

from rl.inference import engine_for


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
        self.latest_sd = snapshot(policy)
        self._net("latest", self.latest_sd)
        for j, sd in enumerate(self.history):
            self._net(f"pool{j}", sd)

    def pin(self, state_dict: dict) -> None:
        """Use `state_dict` (CPU tensors of another brain) as the fixed opponent; the history pool is not used."""
        self.pinned_sd = {k: v.detach().to("cpu", copy=True) for k, v in state_dict.items()}
        self.history.clear()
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
            if str(key).startswith("arch:"):
                continue  # a scripted pro archetype plays these bots on the Node side
            rows = np.nonzero(groups == key)[0]
            net = self.nets.get(str(key)) or self.nets["latest"]
            x = engine_for(net, compile=False).stage(obs[rows])  # reusable pre-allocated device buffer per opponent net
            acts = net.get_distribution(x).get_actions(deterministic=False)
            out[rows] = acts.cpu().numpy().reshape(len(rows), -1)
        return out
