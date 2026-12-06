"""Arena-count / team-size helpers. Dependency-free."""
from __future__ import annotations


MAX_ARENAS = 60  # keep in sync with bot/counts.js


def validate_arenas(n) -> int:
    try:
        n = int(n)
    except (TypeError, ValueError):
        raise ValueError(f"number of arenas must be an integer, got {n!r}")
    if not 1 <= n <= MAX_ARENAS:
        raise ValueError(f"number of arenas must be 1-{MAX_ARENAS}")
    return n


def pick_batch_size(n_steps: int, n_envs: int, target: int = 1024) -> int:
    """Largest divisor of the rollout size (n_steps * n_envs) that is <= target.

    PPO needs batch_size to divide the buffer cleanly; this never exceeds the buffer,
    so N=1 (buffer 512) and N=40 (buffer 20480) both work.
    """
    buffer = int(n_steps) * int(n_envs)
    if buffer < 1:
        raise ValueError("rollout buffer must hold at least one transition")
    limit = max(1, min(int(target), buffer))
    for b in range(limit, 0, -1):
        if buffer % b == 0:
            return b
    return 1


MAX_TEAM = 10


def validate_team_size(n) -> int:
    """Bots per team: 1 (1v1) .. 10 (10v10)."""
    try:
        n = int(n)
    except (TypeError, ValueError):
        raise ValueError(f"team size must be an integer, got {n!r}")
    if not 1 <= n <= MAX_TEAM:
        raise ValueError(f"team size must be 1-{MAX_TEAM}")
    return n


def player_slots_needed(n_arenas: int, team_size: int) -> int:
    """Fighter bots on the server (both teams of every arena) + the Referee."""
    return int(n_arenas) * 2 * int(team_size) + 1


def server_max_players(properties_path) -> int | None:
    try:
        for line in open(properties_path, encoding="utf-8"):
            if line.startswith("max-players="):
                return int(line.split("=", 1)[1].strip())
    except (OSError, ValueError):
        pass
    return None
