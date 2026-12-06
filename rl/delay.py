"""Observation ring buffers (pure numpy).

ObsDelay: simulated latency. The policy sees each bot's observation `reaction_delay_ticks`
late (1 tick = 50 ms), so it has to lead targets instead of relying on 0 ms reflexes.
FrameStacker: 4-tick history for the opponent side (the learner side uses SB3 VecFrameStack).
"""
from __future__ import annotations

import numpy as np


class ObsDelay:
    def __init__(self, n: int, dim: int, delay: int):
        self.delay = max(0, int(delay))
        self.buf = np.zeros((self.delay + 1, n, dim), dtype=np.float32)
        self.head = 0

    def push(self, obs: np.ndarray) -> np.ndarray:
        """Store this tick's observations and return the ones from `delay` ticks ago."""
        self.head = (self.head + 1) % (self.delay + 1)
        self.buf[self.head] = obs
        return self.buf[(self.head + 1) % (self.delay + 1)].copy()

    def set_delay(self, delay: int) -> None:
        """Change the latency live (dashboard tuning): every slot starts from the newest observation, no zero frames."""
        delay = max(0, int(delay))
        if delay == self.delay:
            return
        newest = self.buf[self.head].copy()
        self.delay = delay
        self.buf = np.repeat(newest[None], delay + 1, axis=0)
        self.head = 0

    def reset_rows(self, rows, obs: np.ndarray) -> None:
        """Fresh episode for `rows`: every slot holds the first observation (no stale history)."""
        rows = np.asarray(rows, dtype=np.int64)
        if rows.size:
            self.buf[:, rows] = obs


class FrameStacker:
    def __init__(self, n: int, dim: int, n_stack: int):
        self.dim = dim
        self.stack = np.zeros((n, dim * n_stack), dtype=np.float32)

    def push(self, obs: np.ndarray) -> np.ndarray:
        self.stack = np.roll(self.stack, -self.dim, axis=1)
        self.stack[:, -self.dim :] = obs
        return self.stack

    def reset_rows(self, rows) -> None:
        rows = np.asarray(rows, dtype=np.int64)
        if rows.size:
            self.stack[rows] = 0.0
