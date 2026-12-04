"""Editable reward / punishment system driven by config/rewards.json (hot-reloaded)."""
from __future__ import annotations

import json
from pathlib import Path

from rl.config import CONFIG_DIR

DEFAULTS = {
    "melee_hit": 3.0,
    "critical_bonus": 2.0,
    "win_duel": 25.0,
    "optimal_spacing_per_tick": 0.1,
    "spacing_min": 2.4,
    "spacing_max": 3.2,
    "damage_taken": -2.5,
    "lose_duel": -25.0,
    "missed_swing": -0.2,
    "facing_away_per_tick": -0.1,
    "facing_away_angle_deg": 45.0,
    # 1.21.11 PvP kit
    "mace_smash_bonus": 4.0,
    "shield_block": 0.5,
    "shield_break": 2.0,
    "golden_apple_low_hp": 2.0,
    "golden_apple_wasted": -0.5,
}


class RewardCalculator:
    def __init__(self, path: str | Path | None = None):
        self.path = Path(path) if path else CONFIG_DIR / "rewards.json"
        self.values = dict(DEFAULTS)
        self._mtime: float | None = None
        self.reload(force=True)

    def reload(self, force: bool = False) -> bool:
        """Re-read the JSON when it changed on disk. Returns True if values were updated."""
        try:
            mtime = self.path.stat().st_mtime
        except OSError:
            return False
        if not force and mtime == self._mtime:
            return False
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            merged = dict(DEFAULTS)
            merged.update({k: float(v) for k, v in data.items() if k in DEFAULTS})
        except (ValueError, TypeError, OSError) as exc:
            print(f"WARNING: could not read {self.path.name}: {exc}; keeping previous values")
            return False
        self.values = merged
        self._mtime = mtime
        return True

    def compute(self, ev: dict) -> float:
        """Reward for one agent for one step, from the events reported by the bot server."""
        v = self.values
        r = 0.0
        if ev.get("hit"):
            r += v["melee_hit"]
            if ev.get("crit"):
                r += v["critical_bonus"]
        if ev.get("smash"):
            r += v["mace_smash_bonus"]
        if ev.get("shield_block"):
            r += v["shield_block"]
        if ev.get("shield_break"):
            r += v["shield_break"]
        if ev.get("apple_low_hp"):
            r += v["golden_apple_low_hp"]
        if ev.get("apple_wasted"):
            r += v["golden_apple_wasted"]
        if ev.get("kill"):
            r += v["win_duel"]
        if ev.get("damage_taken", 0) > 0:
            r += v["damage_taken"]
        if ev.get("death"):
            r += v["lose_duel"]
        if ev.get("miss"):
            r += v["missed_swing"]
        angle = ev.get("angle_deg")
        dist = ev.get("dist")
        if angle is not None:
            if angle > v["facing_away_angle_deg"]:
                r += v["facing_away_per_tick"]
            elif dist is not None and v["spacing_min"] <= dist <= v["spacing_max"]:
                r += v["optimal_spacing_per_tick"]
        return r
