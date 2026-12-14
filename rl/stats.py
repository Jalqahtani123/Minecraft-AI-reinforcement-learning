"""Rolling training statistics, win rate and Elo. Dependency-free and fail-safe: a malformed event, a non-finite reward or
a bot count that changed (arena resize) never raises into the training loop (record_tick counts it in `errors`)."""
from __future__ import annotations

import math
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
        self._aim: deque = deque(maxlen=step_window)  # (bot ticks, ticks with the crosshair ray on the enemy hitbox) per step (drills)
        self._early: deque = deque(maxlen=step_window)  # early swings (below the 0.90 charge) per tick
        self._chain = [0] * n_envs  # hits in a row per bot, broken by taking damage or a fresh combo
        self._chains: deque = deque(maxlen=return_window * 5)  # finished hit chains (Avg Combo)
        self._results: deque = deque(maxlen=win_window)
        self.elo = float(elo_start)
        self.elo_k = float(elo_k)
        self.opp_rating = float(elo_start)
        self.errors = 0  # record_tick calls that could not be counted (never raised)
        self.last_error: str | None = None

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
        `ratings` (Pro League): per-arena opponent rating; None there = an unrated scripted opponent (no Elo, no win window).
        Never raises: statistics must not stop training."""
        try:
            self._record_tick(rewards, events_list, dones, winners, ratings)
        except Exception as exc:  # noqa: BLE001 - fail safe
            self.errors += 1
            self.last_error = f"{type(exc).__name__}: {exc}"[:200]

    def _grow(self, n: int) -> None:
        """More bots than at start (arena resize): new per-bot slots."""
        if n > len(self._running):
            self._running.extend([0.0] * (n - len(self._running)))
        if n > len(self._chain):
            self._chain.extend([0] * (n - len(self._chain)))

    def _record_tick(self, rewards, events_list, dones, winners=(), ratings=None) -> None:
        rewards, events_list, dones = list(rewards), list(events_list), list(dones)
        self._grow(len(rewards))
        swings = hits = early = ticks = on_target = 0
        for i, (r, ev, done) in enumerate(zip(rewards, events_list, dones)):
            ev = ev if isinstance(ev, dict) else {}
            try:
                r = float(r)
            except (TypeError, ValueError):
                r = 0.0
            self._running[i] += r if math.isfinite(r) else 0.0
            swings += 1 if ev.get("swing") else 0
            hits += 1 if ev.get("hit") else 0
            early += 1 if ev.get("early_swing") else 0
            ticks += 1 if "ray_on_hitbox" in ev else 0  # only live observed ticks count (no ray field = no round in play)
            on_target += 1 if ev.get("ray_on_hitbox") else 0
            if i < len(self._chain):
                self._track_chain(i, ev, done)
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
        self._early.append(early)
        self._aim.append((ticks, on_target))

    def _track_chain(self, i: int, ev: dict, done: bool) -> None:
        if ev.get("hit"):
            combo = int(ev.get("combo") or 1)
            if combo <= 1 and self._chain[i]:
                self._chains.append(self._chain[i])
                self._chain[i] = 0
            self._chain[i] = max(self._chain[i] + 1, combo)
        if (float(ev.get("damage_taken") or 0) > 0 or done) and self._chain[i]:
            self._chains.append(self._chain[i])
            self._chain[i] = 0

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
    def aim_ticks(self):
        """Bot ticks in the rolling window (the sample size of aim_pct)."""
        return sum(t for t, _ in self._aim)

    @property
    def aim_pct(self):
        """Share of bot ticks with the crosshair ray on the enemy hitbox (the Aim-Only Stare drill's mastery metric)."""
        ticks = sum(t for t, _ in self._aim)
        return 100.0 * sum(o for _, o in self._aim) / ticks if ticks else None

    @property
    def chain_count(self):
        """Finished hit chains in the rolling window (the sample size of avg_combo)."""
        return len(self._chains)

    def reset_drill_windows(self) -> None:
        """A new drill starts: forget the previous drill's rolling swing / aim / combo samples."""
        self._swing_hit.clear()
        self._early.clear()
        self._aim.clear()
        self._chains.clear()

    @property
    def early_pct(self):
        """Early swings (below the Min swing charge) as a share of all swings in the rolling window."""
        swings = sum(s for s, _ in self._swing_hit)
        return 100.0 * sum(self._early) / swings if swings else None

    @property
    def avg_combo(self):
        """Mean length of the learner's hit chains (hits in a row without taking damage)."""
        return sum(self._chains) / len(self._chains) if self._chains else None

    def history_point(self) -> dict:
        """One training_history point for metadata.json (the dashboard's history charts)."""
        r = lambda v, n=1: None if v is None else round(float(v), n)
        return {"elo": r(self.elo), "win_pct": r(self.win_pct), "hit_pct": r(self.hit_pct), "early_pct": r(self.early_pct),
                "avg_combo": r(self.avg_combo, 2)}

    @property
    def win_rate(self):
        return sum(self._results) / len(self._results) if self._results else None

    @property
    def win_pct(self):
        wr = self.win_rate
        return None if wr is None else 100.0 * wr
