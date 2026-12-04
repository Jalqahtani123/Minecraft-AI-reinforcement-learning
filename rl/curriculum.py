"""Automatic 4-stage curriculum. Dependency-free."""
from __future__ import annotations

# stage -> (bot server mode, variant)
STAGE_NODE = {
    "standing_dummy": ("mannequin", "stand"),
    "strafing_dummy": ("mannequin", "strafe"),
    "scripted_pvp_bot": ("scripted", "stand"),
    "parallel_selfplay": ("selfplay", "stand"),
}


class Curriculum:
    def __init__(self, cfg: dict, start: str | None = None, enabled: bool | None = None):
        self.cfg = cfg
        self.stages = list(cfg["stages"])
        self.enabled = cfg.get("enabled", True) if enabled is None else enabled
        self.index = self.stages.index(start) if start in self.stages else 0

    @property
    def stage(self) -> str:
        return self.stages[self.index]

    @property
    def is_final(self) -> bool:
        return self.index >= len(self.stages) - 1

    def node_mode(self, stage: str | None = None):
        return STAGE_NODE[stage or self.stage]

    def should_promote(self, win_rate, episodes: int) -> bool:
        """True when the rolling win rate (0..1) exceeds the threshold over enough episodes."""
        return bool(
            self.enabled
            and not self.is_final
            and win_rate is not None
            and episodes >= self.cfg["min_episodes"]
            and win_rate > self.cfg["promote_win_rate"]
        )

    def promote(self) -> str:
        if not self.is_final:
            self.index += 1
        return self.stage
