"""Rolling training statistics for the terminal dashboard. Dependency-free."""
from __future__ import annotations

from collections import deque


class TrainingStats:
    def __init__(self, n_envs: int, return_window: int = 100, step_window: int = 200, win_window: int = 200):
        self._returns: deque = deque(maxlen=return_window)
        self._running = [0.0] * n_envs
        self._swing_hit: deque = deque(maxlen=step_window)
        self._results: deque = deque(maxlen=win_window)
        self.total_env_steps = 0

    def record_vec_step(self, rewards, events_list, dones) -> None:
        swings = hits = 0
        for i, (r, ev, done) in enumerate(zip(rewards, events_list, dones)):
            self._running[i] += float(r)
            swings += 1 if ev.get("swing") else 0
            hits += 1 if ev.get("hit") else 0
            if done:
                self._returns.append(self._running[i])
                self._running[i] = 0.0
                kill, death = bool(ev.get("kill")), bool(ev.get("death"))
                if kill != death:  # timeouts and trades are not decisive
                    self._results.append(1 if kill else 0)
        self._swing_hit.append((swings, hits))
        self.total_env_steps += len(rewards)

    @property
    def mean_reward(self):
        return sum(self._returns) / len(self._returns) if self._returns else None

    @property
    def hit_pct(self):
        swings = sum(s for s, _ in self._swing_hit)
        return 100.0 * sum(h for _, h in self._swing_hit) / swings if swings else None

    @property
    def win_pct(self):
        return 100.0 * sum(self._results) / len(self._results) if self._results else None
