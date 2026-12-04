"""!bot skill <1-10>: play-time difficulty slider. Post-processes actions only.

The saved model is never touched and nothing is recorded. Skill 10 = unmodified policy.
"""
from __future__ import annotations

from collections import deque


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
