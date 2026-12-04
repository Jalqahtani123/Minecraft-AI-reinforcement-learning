"""Arena-count scaling helpers (any N >= 1). Dependency-free."""
from __future__ import annotations


def validate_arenas(n) -> int:
    try:
        n = int(n)
    except (TypeError, ValueError):
        raise ValueError(f"number of arenas must be an integer, got {n!r}")
    if n < 1:
        raise ValueError("number of arenas must be >= 1")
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


def vec_env_kind(n_envs: int, dummy_max: int = 8) -> str:
    """DummyVecEnv for small N, SubprocVecEnv above that."""
    return "dummy" if n_envs <= dummy_max else "subproc"
