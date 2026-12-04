"""Pure-numpy copy of the policy used to drive the Blue bot in self-play.

Runs inside each environment process (no torch import there). Lives in RAM only.
"""
from __future__ import annotations

import numpy as np


class NumpyOpponent:
    def __init__(self, weights: dict, action_dims, seed: int | None = None):
        self.layers = [(np.asarray(w, np.float32), np.asarray(b, np.float32)) for w, b in weights["layers"]]
        self.aw = np.asarray(weights["action"][0], np.float32)
        self.ab = np.asarray(weights["action"][1], np.float32)
        self.dims = [int(d) for d in action_dims]
        self.rng = np.random.default_rng(seed)

    def act(self, obs: np.ndarray) -> np.ndarray:
        x = np.asarray(obs, np.float32)
        for w, b in self.layers:
            x = np.tanh(x @ w.T + b)
        logits = x @ self.aw.T + self.ab
        out, i = [], 0
        for d in self.dims:
            seg = logits[i : i + d]
            i += d
            p = np.exp(seg - seg.max())
            p /= p.sum()
            out.append(int(self.rng.choice(d, p=p)))
        return np.asarray(out, dtype=np.int64)
