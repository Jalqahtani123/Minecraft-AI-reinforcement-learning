"""Editable reward / punishment system driven by config/rewards.json.

The dashboard's live reward editor writes the file atomically; the trainer reloads it at rollout
boundaries only (rl/train.py, never inside a rollout: a weight that changed mid-GAE-window would mix two reward scales
in one advantage estimate). Keys match bot/rewards.js. Category Reward Freeze Switches (config/settings.json
`rewards_enabled`) reach compute() through SkillSet.blocked_rewards.
"""
from __future__ import annotations

import json
import math
from collections import deque
from pathlib import Path

from rl.config import CONFIG_DIR, repair_config
from rl.skills import SkillSet

# config/rewards.default.json is the single source of the default weights (the dashboard reads the same file).
def load_defaults(path: Path | None = None) -> dict:
    """Default weights from config/rewards.default.json. If the file was deleted or corrupted, bot/defaults.js (the built-in
    canonical copy) recreates it first (rl.config.repair_config), so it never crashes startup with FileNotFoundError."""
    path = Path(path) if path else CONFIG_DIR / "rewards.default.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        ok = isinstance(data, dict)
    except (OSError, ValueError):
        ok = False
    if not ok:
        repair_config(path.parent)
        data = json.loads(path.read_text(encoding="utf-8"))
    return {k: float(v) for k, v in data.items()}


DEFAULTS = load_defaults()

# event flag (bot/arena.js) -> reward weight
EVENT_REWARD = {
    "hit": "hit_landed",
    "sprint_crit": "sprint_crit_bonus",
    "falling_crit": "falling_crit_bonus",
    "forward_pressure": "forward_pressure_bonus",
    "empty_jump": "empty_jump_penalty",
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
    "miss": "missed_swing_penalty",
    "early_swing": "early_swing_penalty",
}


VALUE_LIMIT = 100.0  # a hand-edited config/rewards.json can never put a bigger weight than this into the loss
# Per-tick shaping must never cost more than dying: otherwise ending the round early (dying / ringing out) is the
# "best" move for a policy that mostly faces away. The facing-away and passive-stall penalties TOGETHER are capped per round
# at this share of |death_loss|.
FACING_AWAY_BUDGET = 0.4
# Spacing is only paid while the fight is live: after this many engaged ticks (20 per second) in which this bot neither landed
# nor took a hit, optimal_spacing_per_tick stops until the next hit, so two bots cannot farm it by standing 2.5-3 blocks apart.
SPACING_STALL_TICKS = 200
# Combo multipliers: the n-th hit of a chain (hits within 1.25 s without taking damage) pays combo_<n>_bonus (4 = 4th and later).
COMBO_KEYS = {2: "combo_2_bonus", 3: "combo_3_bonus", 4: "combo_4_bonus"}
# Passive stalling: after stall_grace_s seconds in which this bot neither dealt nor took damage, every tick it is neither inside
# STALL_RANGE blocks nor closing the gap (>= STALL_CLOSING blocks per tick) costs passive_stall_per_s x TICK_S.
STALL_RANGE = 3.1
STALL_CLOSING = 0.04
# Close engagement: every tick this bot faces the enemy (angle <= facing_away_angle_deg) and closes the gap (>= STALL_CLOSING
# blocks per tick) inside CLOSE_BAND blocks pays close_engagement_bonus: it hunts instead of backing up. Like spacing it stops
# after SPACING_STALL_TICKS engaged ticks without a hit either way, so it cannot be farmed.
CLOSE_BAND = (1.8, 3.2)
# Close engagement pays at most this many engaged ticks without a hit (5 s), so close_engagement_bonus x CLOSE_ENGAGE_TICKS stays
# below half a win even at the Relentless Rush 0.06 (6.0 < 7.5).
CLOSE_ENGAGE_TICKS = 100
# Crosshair lock (Aim & Crosshair): every tick the crosshair ray is on the enemy hitbox (`ray_on_hitbox`, the same field as the
# observation) while the fight is live (<= SPACING_STALL_TICKS calm ticks) pays crosshair_lock_per_tick. Its round total is capped
# at min(CROSSHAIR_LOCK_CAP, FACING_AWAY_BUDGET x |death_loss|) (the UNMASKED weight, like the facing-away budget), so staring at a
# passive enemy can never out-pay a win: 0.04 a tick stops after 3.0 per round (75 locked ticks), well below half a win (7.5).
# on_target_hit_bonus is paid once per landed hit (hit_landed) whose crosshair ray was on the hitbox: no lucky edge-of-cone hits.
CROSSHAIR_LOCK_CAP = 3.0
# Mutual-passivity anti-stall breaker: when both fighters stand within MUTUAL_RANGE blocks for more than MUTUAL_GRACE_TICKS ticks
# and neither lands a hit (this bot neither hit nor took damage), every further tick costs an escalating penalty, starting at
# MUTUAL_STEP and growing by MUTUAL_STEP per second of the stand-off. It is paid through the passive-stall channel (the
# passive_stall_per_s key and its Survival & Match category; off when that weight is 0 or frozen) and shares the facing-away round
# budget, so it never costs more than dying. The 37 reward keys are unchanged.
MUTUAL_RANGE = 4.2
MUTUAL_GRACE_TICKS = 50
MUTUAL_STEP = 0.02
TICK_S = 0.05
# Reward terms shown live in the dashboard's Telemetry tab: label -> the weight key that pays it.
BREAKDOWN = {
    "optimal_spacing_per_tick": "optimal_spacing_per_tick",
    "facing_away_per_tick": "facing_away_per_tick",
    "damage_dealt": "hit_landed",
    "missed_swing": "missed_swing_penalty",
    "close_engagement": "close_engagement_bonus",
    "early_swing_penalty": "early_swing_penalty",
    "combo": None,  # paid by COMBO_KEYS (combo_2/3/4_bonus) and noted directly in compute(), never via EVENT_REWARD
    "falling_crit": "falling_crit_bonus",
    "forward_pressure": "forward_pressure_bonus",
    "empty_jump": "empty_jump_penalty",
    "passive_stall": "passive_stall_per_s",
    "crosshair_lock": "crosshair_lock_per_tick",
    "on_target_hit": "on_target_hit_bonus",
}
BREAKDOWN_EPISODES = 50  # rolling window of finished rounds


class RewardCalculator:
    def __init__(self, path: str | Path | None = None):
        self.path = Path(path) if path else CONFIG_DIR / "rewards.json"
        self.values = dict(DEFAULTS)
        self.skills = SkillSet()  # skills/ + config/settings.json: switched-off skills do not pay their rewards
        self._mtime: float | None = None
        self._away: dict = {}  # slot -> facing-away penalty paid so far this round
        self._lock: dict = {}  # slot -> crosshair-lock reward paid so far this round
        self._calm: dict = {}  # slot -> engaged ticks since this bot last landed or took a hit (spacing stall window)
        self._mutual: dict = {}  # slot -> ticks both fighters stood within MUTUAL_RANGE without a landed hit (anti-stall breaker)
        self._prev_dist: dict = {}  # slot -> distance to the enemy last tick (closing the gap is not stalling)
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
        self._lock.pop(slot, None)
        self._calm.pop(slot, None)
        self._mutual.pop(slot, None)
        self._prev_dist.pop(slot, None)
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

    def shaping_budget(self) -> float:
        """Round budget of the facing-away + passive-stall penalties: FACING_AWAY_BUDGET x |death_loss|, from the UNMASKED weight.
        Freezing Survival & Match (rewards_enabled) stops paying death_loss, but must never zero this budget and with it
        silently switch off facing_away_per_tick and passive_stall_per_s."""
        return FACING_AWAY_BUDGET * abs(self.values["death_loss"])

    def compute(self, ev: dict, slot=None) -> float:
        """Reward for one bot for one tick, from the events reported by the bot server (`slot` = the bot's env index)."""
        v = self.values
        ok = self.skills.reward_allowed
        budget = self.shaping_budget()
        r = 0.0
        for flag, key in EVENT_REWARD.items():
            if ev.get(flag) and ok(key):
                r += v[key]
                for term, weight_key in BREAKDOWN.items():
                    if weight_key == key:
                        self._note(slot, term, v[key])
        n = int(ev.get("combo") or 0) if ev.get("hit") else 0
        if n >= 2:
            key = COMBO_KEYS[min(n, 4)]
            if ok(key):
                r += v[key]
                self._note(slot, "combo", v[key])
        if ev.get("damage_taken", 0) > 0 and ok("damage_taken"):  # frozen with Survival & Match like every other key
            r += v["damage_taken"]
        on_target = bool(ev.get("ray_on_hitbox"))
        if ev.get("hit") and on_target and ok("on_target_hit_bonus"):
            r += v["on_target_hit_bonus"]
            self._note(slot, "on_target_hit", v["on_target_hit_bonus"])
        angle = ev.get("angle_deg")
        dist = ev.get("dist")
        closing = False
        if slot is not None:
            if ev.get("hit") or ev.get("damage_taken", 0) > 0 or ev.get("win") or ev.get("death"):
                self._calm[slot] = 0  # real fighting: the stall clock restarts
            elif angle is not None and dist:
                self._calm[slot] = self._calm.get(slot, 0) + 1
            if angle is not None and dist:
                prev = self._prev_dist.get(slot)
                self._prev_dist[slot] = dist
                closing = prev is not None and prev - dist >= STALL_CLOSING
                stalled = self._calm.get(slot, 0) * TICK_S > v["stall_grace_s"]
                if stalled and dist > STALL_RANGE and not closing and ok("passive_stall_per_s"):
                    pay = v["passive_stall_per_s"] * TICK_S
                    if pay < 0:  # shares the facing-away round budget: all per-tick penalties together stay below dying
                        room = budget + self._away.get(slot, 0.0)
                        pay = max(pay, -max(room, 0.0))
                        self._away[slot] = self._away.get(slot, 0.0) + pay
                    r += pay
                    self._note(slot, "passive_stall", pay)
            if angle is not None and dist:  # mutual-passivity anti-stall breaker (see MUTUAL_RANGE)
                fought = ev.get("hit") or ev.get("damage_taken", 0) > 0 or ev.get("win") or ev.get("death")
                n = 0 if fought or dist > MUTUAL_RANGE else self._mutual.get(slot, 0) + 1
                self._mutual[slot] = n
                if n > MUTUAL_GRACE_TICKS and v["passive_stall_per_s"] < 0 and ok("passive_stall_per_s"):
                    pay = -MUTUAL_STEP * (1 + (n - MUTUAL_GRACE_TICKS - 1) * TICK_S)
                    room = budget + self._away.get(slot, 0.0)
                    pay = max(pay, -max(room, 0.0))
                    self._away[slot] = self._away.get(slot, 0.0) + pay
                    if pay:
                        r += pay
                        self._note(slot, "passive_stall", pay)
        if (angle is not None and dist and closing and angle <= v["facing_away_angle_deg"]
                and CLOSE_BAND[0] <= dist <= CLOSE_BAND[1] and self._calm.get(slot, 0) <= CLOSE_ENGAGE_TICKS
                and ok("close_engagement_bonus")):
            r += v["close_engagement_bonus"]
            self._note(slot, "close_engagement", v["close_engagement_bonus"])
        if on_target and dist and ok("crosshair_lock_per_tick") and v["crosshair_lock_per_tick"] > 0 and (slot is None or self._calm.get(slot, 0) <= SPACING_STALL_TICKS):
            pay = v["crosshair_lock_per_tick"]
            if slot is not None:  # capped per round (see the crosshair lock note above)
                pay = min(pay, max(min(budget, CROSSHAIR_LOCK_CAP) - self._lock.get(slot, 0.0), 0.0))
                self._lock[slot] = self._lock.get(slot, 0.0) + pay
            if pay:
                r += pay
                self._note(slot, "crosshair_lock", pay)
        if angle is not None and dist:
            if angle > v["facing_away_angle_deg"]:
                if ok("facing_away_per_tick"):
                    pay = v["facing_away_per_tick"]
                    if slot is not None and pay < 0:  # cap the round total (see FACING_AWAY_BUDGET)
                        room = budget + self._away.get(slot, 0.0)
                        pay = max(pay, -max(room, 0.0))
                        self._away[slot] = self._away.get(slot, 0.0) + pay
                    r += pay
                    self._note(slot, "facing_away_per_tick", pay)
            elif (v["spacing_min"] <= dist <= v["spacing_max"] and ok("optimal_spacing_per_tick")
                  and (slot is None or self._calm.get(slot, 0) <= SPACING_STALL_TICKS)):
                r += v["optimal_spacing_per_tick"]
                self._note(slot, "optimal_spacing_per_tick", v["optimal_spacing_per_tick"])
        return self.skills.adjust_reward(ev, r, v)
