"""Rolling training statistics, win rate and Elo. Dependency-free."""
from __future__ import annotations

from collections import deque


class TrainingStats:
    def __init__(
        self,
        n_envs: int,
        return_window: int = 100,
        step_window: int = 200,
        win_window: int = 100,
        elo_start: float = 1000.0,
        elo_k: float = 16.0,
    ):
        self._returns: deque = deque(maxlen=return_window)
        self._running = [0.0] * n_envs
        self._swing_hit: deque = deque(maxlen=step_window)
        self._results: deque = deque(maxlen=win_window)
        self.elo = float(elo_start)
        self.elo_k = float(elo_k)
        self.opp_rating = float(elo_start)

    def set_opponent_rating(self, rating: float) -> None:
        self.opp_rating = float(rating)

    def reset_results(self) -> None:
        """Forget the rolling win window (called when the curriculum promotes)."""
        self._results.clear()

    def _update_elo(self, won: bool, rating: float | None = None) -> None:
        opp = self.opp_rating if rating is None else float(rating)
        expected = 1.0 / (1.0 + 10 ** ((opp - self.elo) / 400.0))
        self.elo += self.elo_k * ((1.0 if won else 0.0) - expected)

    def record_result(self, won: bool, rating: float | None = None) -> None:
        self._results.append(1 if won else 0)
        self._update_elo(won, rating)

    def record_tick(self, rewards, events_list, dones, winners=(), ratings=None) -> None:
        """Per-bot rewards/events/dones for one tick, plus each finished arena's winner
        ('red' = Team A, the learner; 'blue'; None for timeouts, stalemates and running arenas).
        `ratings` (Pro League): per-arena opponent rating; None there = an unrated scripted opponent (no Elo, no win window)."""
        swings = hits = 0
        for i, (r, ev, done) in enumerate(zip(rewards, events_list, dones)):
            self._running[i] += float(r)
            swings += 1 if ev.get("swing") else 0
            hits += 1 if ev.get("hit") else 0
            if done:
                self._returns.append(self._running[i])
                self._running[i] = 0.0
        for i, w in enumerate(winners):
            if w not in ("red", "blue"):
                continue
            if ratings is None:
                self.record_result(w == "red")
            elif i < len(ratings) and ratings[i] is not None:
                self.record_result(w == "red", ratings[i])
        self._swing_hit.append((swings, hits))

    @property
    def episodes(self) -> int:
        """Decisive rounds in the current rolling window."""
        return len(self._results)

    @property
    def mean_reward(self):
        return sum(self._returns) / len(self._returns) if self._returns else None

    @property
    def swing_count(self):
        """Swings in the rolling hit window."""
        return sum(s for s, _ in self._swing_hit)

    @property
    def hit_pct(self):
        swings = sum(s for s, _ in self._swing_hit)
        return 100.0 * sum(h for _, h in self._swing_hit) / swings if swings else None

    @property
    def win_rate(self):
        return sum(self._results) / len(self._results) if self._results else None

    @property
    def win_pct(self):
        wr = self.win_rate
        return None if wr is None else 100.0 * wr
