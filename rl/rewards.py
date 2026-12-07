"""Editable reward / punishment system driven by config/rewards.json.

The dashboard's live reward editor writes the file atomically; the trainer reloads it between
rollouts (and the env re-checks the file's mtime every few hundred ticks). Keys match
bot/rewards.js.
"""
from __future__ import annotations

import json
import math
from collections import deque
from pathlib import Path

from rl.config import CONFIG_DIR
from rl.skills import SkillSet

# config/rewards.default.json is the single source of the default weights (the dashboard reads the same file).
def load_defaults(path: Path | None = None) -> dict:
    """Default weights from config/rewards.default.json. If the file was deleted, bot/rewards.js (the built-in canonical copy)
    recreates it first, so a local deletion never crashes startup with FileNotFoundError."""
    path = Path(path) if path else CONFIG_DIR / "rewards.default.json"
    if not path.exists():
        import shutil
        import subprocess
        node = shutil.which("node")
        script = Path(__file__).resolve().parents[1] / "bot" / "rewards.js"
        if node and script.exists():
            subprocess.run([node, "-e", "require(process.argv[1]).loadDefaultRewards(process.argv[2])", str(script), str(path)],
                           capture_output=True, timeout=30, check=False)
    return {k: float(v) for k, v in json.loads(path.read_text(encoding="utf-8")).items()}


DEFAULTS = load_defaults()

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


VALUE_LIMIT = 100.0  # a hand-edited config/rewards.json can never put a bigger weight than this into the loss
# Per-tick shaping must never cost more than dying: otherwise ending the round early (dying / ringing out) is the
# "best" move for a policy that mostly faces away. The facing-away penalty is capped per round at this share of |death_loss|.
FACING_AWAY_BUDGET = 0.4
# Spacing is only paid while the fight is live: after this many engaged ticks (20 per second) in which this bot neither landed
# nor took a hit, optimal_spacing_per_tick stops until the next hit, so two bots cannot farm it by standing 2.5-3 blocks apart.
SPACING_STALL_TICKS = 200
# Reward terms shown live in the dashboard's Telemetry tab: label -> the weight key that pays it.
BREAKDOWN = {
    "optimal_spacing_per_tick": "optimal_spacing_per_tick",
    "facing_away_per_tick": "facing_away_per_tick",
    "damage_dealt": "hit_landed",
    "missed_swing": "missed_swing",
    "early_swing_penalty": "early_swing_penalty",
}
BREAKDOWN_EPISODES = 50  # rolling window of finished rounds


class RewardCalculator:
    def __init__(self, path: str | Path | None = None):
        self.path = Path(path) if path else CONFIG_DIR / "rewards.json"
        self.values = dict(DEFAULTS)
        self.skills = SkillSet()  # skills/ + config/settings.json: switched-off skills do not pay their rewards
        self._mtime: float | None = None
        self._away: dict = {}  # slot -> facing-away penalty paid so far this round
        self._calm: dict = {}  # slot -> engaged ticks since this bot last landed or took a hit (spacing stall window)
        self._round: dict = {}  # slot -> {term: reward paid so far this round} (for the Telemetry breakdown)
        self._done = {k: deque(maxlen=BREAKDOWN_EPISODES) for k in BREAKDOWN}  # finished rounds, per term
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
            merged.update({k: max(-VALUE_LIMIT, min(VALUE_LIMIT, float(v))) for k, v in data.items() if k in DEFAULTS and math.isfinite(float(v))})  # NaN / inf never reach the reward
            if merged["spacing_min"] > merged["spacing_max"]:  # an inverted band would never pay (or always pay by accident)
                merged["spacing_min"], merged["spacing_max"] = merged["spacing_max"], merged["spacing_min"]
        except (ValueError, TypeError, OSError) as exc:
            print(f"WARNING: could not read {self.path.name}: {exc}; keeping previous values")
            return False
        self.values = merged
        self._mtime = mtime
        return True

    def end_round(self, slot) -> None:
        """A round ended / started for this bot: its per-round shaping budget is refilled."""
        self._away.pop(slot, None)
        self._calm.pop(slot, None)
        paid = self._round.pop(slot, None)
        if paid:  # fold the finished round into the rolling window
            for k in BREAKDOWN:
                self._done[k].append(paid.get(k, 0.0))

    def _note(self, slot, term: str, amount: float) -> None:
        if slot is not None and amount:
            d = self._round.setdefault(slot, {})
            d[term] = d.get(term, 0.0) + amount

    def breakdown(self) -> dict:
        """Per-round reward totals per term: `episode` = mean over the last finished rounds, `live` = mean of rounds in progress."""
        out = {}
        for k in BREAKDOWN:
            done, live = self._done[k], [d.get(k, 0.0) for d in self._round.values()]
            out[k] = {"episode": round(sum(done) / len(done), 3) if done else None,
                      "live": round(sum(live) / len(live), 3) if live else None}
        return {"terms": out, "episodes": len(self._done["damage_dealt"]), "window": BREAKDOWN_EPISODES}

    def compute(self, ev: dict, slot=None) -> float:
        """Reward for one bot for one tick, from the events reported by the bot server (`slot` = the bot's env index)."""
        v = self.values
        ok = self.skills.reward_allowed
        r = 0.0
        for flag, key in EVENT_REWARD.items():
            if ev.get(flag) and ok(key):
                r += v[key]
                for term, weight_key in BREAKDOWN.items():
                    if weight_key == key:
                        self._note(slot, term, v[key])
        if ev.get("damage_taken", 0) > 0:
            r += v["damage_taken"]
        angle = ev.get("angle_deg")
        dist = ev.get("dist")
        if slot is not None:
            if ev.get("hit") or ev.get("damage_taken", 0) > 0 or ev.get("win") or ev.get("death"):
                self._calm[slot] = 0  # real fighting: the stall clock restarts
            elif angle is not None and dist:
                self._calm[slot] = self._calm.get(slot, 0) + 1
        if angle is not None and dist:
            if angle > v["facing_away_angle_deg"]:
                if ok("facing_away_per_tick"):
                    pay = v["facing_away_per_tick"]
                    if slot is not None and pay < 0:  # cap the round total (see FACING_AWAY_BUDGET)
                        room = FACING_AWAY_BUDGET * abs(v["death_loss"]) + self._away.get(slot, 0.0)
                        pay = max(pay, -max(room, 0.0))
                        self._away[slot] = self._away.get(slot, 0.0) + pay
                    r += pay
                    self._note(slot, "facing_away_per_tick", pay)
            elif (v["spacing_min"] <= dist <= v["spacing_max"] and ok("optimal_spacing_per_tick")
                  and (slot is None or self._calm.get(slot, 0) <= SPACING_STALL_TICKS)):
                r += v["optimal_spacing_per_tick"]
                self._note(slot, "optimal_spacing_per_tick", v["optimal_spacing_per_tick"])
        return self.skills.adjust_reward(ev, r, v)
