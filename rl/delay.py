"""Observation ring buffers and play-time difficulty (pure numpy).

ObsDelay: simulated latency. The policy sees each bot's observation `reaction_delay_ticks`
late (1 tick = 50 ms), so it has to lead targets instead of relying on 0 ms reflexes.
FrameStacker: 4-tick history for the opponent side (the learner side uses SB3 VecFrameStack).
SkillController: the `!bot skill <1-10>` play-time slider; it only post-processes actions (reaction delay + aim
smoothing), the saved model is never touched. Skill 10 = unmodified policy.
"""
from __future__ import annotations

from collections import deque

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
    """The last n_stack observations per row, oldest first ([n, dim * n_stack] float32). Two pre-allocated buffers are
    swapped on every push (no allocation per step, unlike np.roll): the array push() returns stays valid until the push
    after the next one, so callers use it at once (inference) or copy it."""

    def __init__(self, n: int, dim: int, n_stack: int):
        self.dim = dim
        self._bufs = [np.zeros((n, dim * n_stack), dtype=np.float32) for _ in range(2)]
        self._cur = 0

    @property
    def stack(self) -> np.ndarray:
        return self._bufs[self._cur]

    def push(self, obs: np.ndarray) -> np.ndarray:
        src, dst = self._bufs[self._cur], self._bufs[1 - self._cur]
        d = self.dim
        if dst.shape[1] > d:
            dst[:, :-d] = src[:, d:]
        dst[:, -d:] = obs
        self._cur = 1 - self._cur
        return dst

    def reset_rows(self, rows) -> None:
        rows = np.asarray(rows, dtype=np.int64)
        if rows.size:
            self._bufs[self._cur][rows] = 0.0


def clamp_skill(value) -> int:
    return max(1, min(10, int(round(float(value)))))


def delay_steps(skill: int) -> int:
    """Reaction delay in env steps (1 step = 100 ms by default): skill 10 -> 0, skill 1 -> 3."""
    return int(round((10 - clamp_skill(skill)) * 0.35))


def aim_alpha(skill: int) -> float:
    """Aim smoothing factor: 1.0 = instant (skill 10), 0.2 = sluggish (skill 1)."""
    return 0.2 + 0.8 * (clamp_skill(skill) - 1) / 9.0


def _nearest(bins, value) -> int:
    return min(range(len(bins)), key=lambda i: abs(bins[i] - value))


class SkillController:
    def __init__(self, yaw_bins, pitch_bins, neutral, skill: int = 10):
        self.yaw_bins = list(yaw_bins)
        self.pitch_bins = list(pitch_bins)
        self.neutral = [int(x) for x in neutral]
        self.queue: deque = deque()
        self.prev_yaw = 0.0
        self.prev_pitch = 0.0
        self.set_skill(skill)

    def set_skill(self, skill) -> int:
        self.skill = clamp_skill(skill)
        self.delay = delay_steps(self.skill)
        self.alpha = aim_alpha(self.skill)
        self.queue.clear()
        return self.skill

    def reset(self) -> None:
        self.queue.clear()
        self.prev_yaw = self.prev_pitch = 0.0

    def process(self, action):
        """action: sequence of ints (one env). Returns a new list of ints."""
        a = [int(x) for x in action]
        yaw = self.alpha * self.yaw_bins[a[5]] + (1 - self.alpha) * self.prev_yaw
        pitch = self.alpha * self.pitch_bins[a[6]] + (1 - self.alpha) * self.prev_pitch
        self.prev_yaw, self.prev_pitch = yaw, pitch
        a[5] = _nearest(self.yaw_bins, yaw)
        a[6] = _nearest(self.pitch_bins, pitch)
        self.queue.append(a)
        if len(self.queue) > self.delay:
            return self.queue.popleft()
        return list(self.neutral)
