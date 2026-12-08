"""Automatic 6-stage curriculum: aim tracking -> movement -> scripted PvP -> 1v1 self-play -> team self-play.

1. standing_dummy     LEARN 1/6: learn to aim at, reach and hit a sparring partner that faces and walks up to you
                      (never swings); switches to neural self-play once the rolling hit % reaches WARMUP_HIT_PCT
2. strafing_dummy     track a target that strafes A/D
3. jump_dummy         track a target that jumps and strafes (crit / vertical aim)
4. scripted_pvp_bot   fight a rule-based PvP bot that hits back
5. parallel_selfplay  1v1 against snapshots of itself (opponent pool in RAM)
6. team_selfplay      TeamA vs TeamB self-play (team size >= curriculum.team_stage_size)

Dependency-free."""
from __future__ import annotations

# stage -> (bot server mode, variant)
STAGE_NODE = {
    "standing_dummy": ("scripted", "spar"),  # warm-up partner: faces + approaches, never attacks
    "strafing_dummy": ("mannequin", "strafe"),
    "jump_dummy": ("mannequin", "jump"),
    "scripted_pvp_bot": ("scripted", "stand"),
    "parallel_selfplay": ("selfplay", "stand"),
    "team_selfplay": ("selfplay", "stand"),
}
TEAM_STAGES = {"team_selfplay"}
WARMUP_STAGE = "standing_dummy"
WARMUP_HIT_PCT = 15.0  # rolling HIT % at which the LEARN 1/6 sparring partner is replaced by the neural opponent


WARMUP_MIN_SWINGS = 100  # a hit % over only a handful of swings is noise


def warmup_done(stage: str, hit_pct, swings: int | None = None) -> bool:
    """True in the first stage once the learner lands >= WARMUP_HIT_PCT of its swings (over at least WARMUP_MIN_SWINGS)."""
    if swings is not None and swings < WARMUP_MIN_SWINGS:
        return False
    return stage == WARMUP_STAGE and hit_pct is not None and hit_pct >= WARMUP_HIT_PCT


def resolve_stage(stages, value) -> int | None:
    """Manual Curriculum Stage Selector: 1..6, "3/6", "3" or a stage name -> its 0-based index; None for "auto" / empty.
    Raises ValueError for anything else (the dashboard shows the message)."""
    if value is None or (isinstance(value, str) and value.strip().lower() in ("", "auto")):
        return None
    if isinstance(value, str) and value.strip() in stages:
        return list(stages).index(value.strip())
    text = str(value).strip().split("/")[0]
    try:
        n = int(text)
    except ValueError:
        raise ValueError(f"stage must be 1-{len(stages)}, a stage name or auto (got {value!r})") from None
    if not 1 <= n <= len(stages):
        raise ValueError(f"stage must be 1-{len(stages)} (got {n})")
    return n - 1


def team_size_for(stage: str, team: int, cfg: dict) -> int:
    """Team stages need at least curriculum.team_stage_size bots per side; other stages keep `team`."""
    if stage in TEAM_STAGES:
        return max(team, int(cfg.get("team_stage_size", 2)))
    return team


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
            and episodes >= min(int(self.cfg["min_episodes"]), int(self.cfg.get("window", self.cfg["min_episodes"])))  # the rolling window never holds more than `window` rounds
            and win_rate > self.cfg["promote_win_rate"]
        )

    def promote(self) -> str:
        if not self.is_final:
            self.index += 1
        return self.stage

    def jump(self, index: int, auto: bool | None = None) -> str:
        """Manual stage jump (dashboard Curriculum Stage Selector): any stage at once, no 100 rounds at > 75 % first.
        With `auto` True automatic promotion carries on from the new stage; False pins it."""
        if not 0 <= int(index) < len(self.stages):
            raise ValueError(f"stage must be 1-{len(self.stages)}")
        self.index = int(index)
        if auto is not None:
            self.enabled = bool(auto)
        return self.stage

    def label(self) -> str:
        """"3/6" for the HUD."""
        return f"{self.index + 1}/{len(self.stages)}"
