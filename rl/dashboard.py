"""Clean single-line terminal dashboard (the 3D wireframe dashboard lives at http://<LAN-IP>:3001)."""
from __future__ import annotations

import shutil
import sys
import time


def _fmt(value, spec="{:.1f}", suffix=""):
    return "--" if value is None else spec.format(value) + suffix


def format_line(gpu, active, total, mode, steps_per_sec, reward, hit_pct, win_pct, watch=None, elo=None,
                extra=None, team_size=None) -> str:
    parts = [
        f"GPU: {gpu}",
        f"Arenas: {active}/{total}",
    ]
    if team_size:
        parts.append(f"Team: {team_size}v{team_size}")
    parts += [
        f"Mode: {mode}",
        f"Steps/s: {_fmt(steps_per_sec, '{:.0f}')}",
        f"Reward: {_fmt(reward, '{:+.2f}')}",
        f"Hit: {_fmt(hit_pct, suffix='%')}",
        f"Win: {_fmt(win_pct, suffix='%')}",
    ]
    if elo is not None:
        parts.append(f"Elo: {elo:.0f}")
    if watch:
        parts.append(f"Watch: A{int(watch):02d}")
    if extra:
        parts.append(extra)
    return " | ".join(parts)


class Dashboard:
    """Rewrites one terminal line about once a second."""

    def __init__(self, gpu_label, n_arenas, stats=None, env=None, interval=1.0, team_size=None):
        self.gpu = gpu_label
        self.n = n_arenas
        self.team_size = team_size
        self.stats = stats
        self.env = env
        self.interval = interval
        self.mode = ""
        self._t = time.time()
        self._steps = None
        self.sps = None

    def tick(self, steps: int, force: bool = False) -> None:
        now = time.time()
        if self._steps is None:
            self._t, self._steps = now, steps
            return
        if not force and now - self._t < self.interval:
            return
        dt = max(now - self._t, 1e-6)
        self.sps = max(0.0, (steps - self._steps) / dt)  # a live brain switch resets the step counter: never show negative Steps/s
        self._t, self._steps = now, steps
        s = self.stats
        line = format_line(
            self.gpu,
            getattr(self.env, "active", 0),
            self.n,
            getattr(self.env, "mode", "") or self.mode,
            self.sps,
            s.mean_reward if s else None,
            s.hit_pct if s else None,
            s.win_pct if s else None,
            getattr(self.env, "watch", None),
            s.elo if s else None,
            team_size=self.team_size,
        )
        width = max(shutil.get_terminal_size((120, 20)).columns - 1, 40)
        sys.stdout.write("\r" + line[:width].ljust(width))
        sys.stdout.flush()

    def finish(self) -> None:
        sys.stdout.write("\n")
        sys.stdout.flush()
