"""Editable reward / punishment system driven by config/rewards.json.

The dashboard's live reward editor writes the file atomically; the trainer reloads it between
rollouts (and the env re-checks the file's mtime every few hundred ticks). Keys match
bot/rewards.js.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

from rl.config import CONFIG_DIR
from rl.skills import SkillSet

# config/rewards.default.json is the single source of the default weights (the dashboard reads the same file).
DEFAULTS = {k: float(v) for k, v in json.loads((CONFIG_DIR / "rewards.default.json").read_text(encoding="utf-8")).items()}

# event flag (bot/arena.js) -> reward weight
EVENT_REWARD = {
    "hit": "hit_landed",
    "sprint_crit": "sprint_crit_bonus",
    "w_tap_combo": "w_tap_combo_bonus",
    "jump_reset": "jump_reset_bonus",
    "hit_select": "hit_select_bonus",
    "strafe_switch": "strafe_switch_bonus",
    "shield_disable": "shield_disable_bonus",
    "shield_block": "shield_block_bonus",
    "wind_play": "wind_charge_play_bonus",
    "pearl_play": "pearl_play_bonus",
    "cobweb_trap": "cobweb_trap_bonus",
    "bow_hit": "bow_hit_bonus",
    "smart_heal": "smart_heal_bonus",
    "wasted_heal": "wasted_heal_penalty",
    "outnumbered_retreat": "outnumbered_retreat_bonus",
    "win": "kill_win",
    "death": "death_loss",
    "ring_out": "ring_out_penalty",
    "miss": "missed_swing",
    "early_swing": "early_swing_penalty",
}


class RewardCalculator:
    def __init__(self, path: str | Path | None = None):
        self.path = Path(path) if path else CONFIG_DIR / "rewards.json"
        self.values = dict(DEFAULTS)
        self.skills = SkillSet()  # skills/ + config/settings.json: switched-off skills do not pay their rewards
        self._mtime: float | None = None
        self.reload(force=True)

    def reload(self, force: bool = False) -> bool:
        """Re-read the JSON when it changed on disk. Returns True if values were updated."""
        self.skills.reload(force)
        try:
            mtime = self.path.stat().st_mtime
        except OSError:
            return False
        if not force and mtime == self._mtime:
            return False
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            merged = dict(DEFAULTS)
            merged.update({k: float(v) for k, v in data.items() if k in DEFAULTS and math.isfinite(float(v))})  # NaN / inf never reach the reward
        except (ValueError, TypeError, OSError) as exc:
            print(f"WARNING: could not read {self.path.name}: {exc}; keeping previous values")
            return False
        self.values = merged
        self._mtime = mtime
        return True

    def compute(self, ev: dict) -> float:
        """Reward for one bot for one tick, from the events reported by the bot server."""
        v = self.values
        ok = self.skills.reward_allowed
        r = 0.0
        for flag, key in EVENT_REWARD.items():
            if ev.get(flag) and ok(key):
                r += v[key]
        if ev.get("damage_taken", 0) > 0:
            r += v["damage_taken"]
        angle = ev.get("angle_deg")
        dist = ev.get("dist")
        if angle is not None and dist:
            if angle > v["facing_away_angle_deg"]:
                if ok("facing_away_per_tick"):
                    r += v["facing_away_per_tick"]
            elif v["spacing_min"] <= dist <= v["spacing_max"] and ok("optimal_spacing_per_tick"):
                r += v["optimal_spacing_per_tick"]
        return self.skills.adjust_reward(ev, r, v)
