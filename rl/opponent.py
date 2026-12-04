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
        self._template = policy
        self.latest_sd: dict | None = None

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
        if self.latest_sd is not None and self.history.maxlen:
            self.history.append(self.latest_sd)
        self.latest_sd = snapshot(policy)
        self._net("latest", self.latest_sd)
        for j, sd in enumerate(self.history):
            self._net(f"pool{j}", sd)

    def to(self, device) -> None:
        """Live hardware switch: frozen opponents follow the learner to the new device."""
        self.device = device
        for net in self.nets.values():
            net.to(device)

    def assignment(self, n_arenas: int) -> list[str]:
        return pool_assignment(n_arenas, len(self.history), self.fraction)

    @torch.no_grad()
    def act(self, obs: np.ndarray, groups: list[str], action_dims) -> np.ndarray:
        """obs: [n_bots, stacked_dim]; groups[i]: opponent for bot i. Returns [n_bots, n_heads]."""
        out = np.zeros((len(obs), len(action_dims)), dtype=np.int64)
        if self.latest_sd is None:
            for h, d in enumerate(action_dims):
                out[:, h] = np.random.randint(0, d, size=len(obs))
            return out
        groups = np.asarray(groups)
        for key in np.unique(groups):
            rows = np.nonzero(groups == key)[0]
            net = self.nets.get(str(key)) or self.nets["latest"]
            x = torch.as_tensor(obs[rows], dtype=torch.float32, device=self.device)
            acts = net.get_distribution(x).get_actions(deterministic=False)
            out[rows] = acts.cpu().numpy().reshape(len(rows), -1)
        return out
