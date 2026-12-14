"""Micro-skill drills (Phase 1): isolate one skill at a time by locking action heads, plus an auto-advancing ladder.

Everything here sits OUTSIDE the frozen network contract (obs 43 x 4 = 172, heads [3,3,2,2,2,9,7,2,10], pi / vf [256,256]):
the policy still samples all nine heads; a lock only rewrites the sampled head values before they reach the arenas
(`ArenaVecEnv.step_async`, next to the skills item mask). focused phases, and the ladder moves on as soon as the mastery metric is met. Caveat (same as the skills item mask): the PPO
rollout still stores the SAMPLED actions, so a locked head gets advantage credit for a value that was never executed; the
entropy bonus slowly flattens locked heads during long drills. Drills are therefore short and the lock is not a permanent mask. No reward keys or reward math are added: the
drills reuse the shipped rewards, the Smart Swing Gate and the rolling stats.

The registry is mirrored by `bot/drills.js` (a test keeps both equal). Pure Python, no torch at import time.
"""
from __future__ import annotations

import math

# Lock matrix: toggle name -> action head indexes (rl/xray.py HEAD_KEYS order).
LOCK_GROUPS = {
    "move": (0, 1),  # forward / back + strafe
    "jump": (2,),
    "sprint": (3,),
    "attack": (4,),
    "look": (5, 6),  # yaw + pitch bins
    "shield": (7,),
    "hotbar": (8,),  # item head: 0 = keep the current item
}
LOCK_ORDER = tuple(LOCK_GROUPS)

# id, title, locks (always), forced head values, opponent stage (an existing curriculum stage: scripted / mannequin node),
# kit ("" = keep the session kit), mastery metric (`op` against `value`), the minimum steps spent in the drill (flushes stale
# rolling windows) and the minimum samples the metric needs. Order = the ladder order.
DRILLS = (
    {"id": "aim_stare", "title": "Aim-Only Stare", "locks": ["move", "jump", "sprint", "attack", "shield", "hotbar"], "forced": {},
     "opponent": "standing_dummy", "kit": "", "metric": "aim_pct", "op": ">=", "value": 60.0, "min_steps": 20000, "min_samples": 200},
    {"id": "aim_click", "title": "Aim + Auto-Click", "locks": ["move", "jump", "sprint", "shield", "hotbar"], "forced": {"attack": 1},
     "opponent": "standing_dummy", "kit": "", "metric": "hit_pct", "op": ">=", "value": 55.0, "min_steps": 30000, "min_samples": 40},
    {"id": "range_spacing", "title": "Range & Spacing (2.85)", "locks": ["jump", "shield", "hotbar"], "forced": {"attack": 1},
     "opponent": "strafing_dummy", "kit": "", "metric": "hit_pct", "op": ">=", "value": 50.0, "min_steps": 40000, "min_samples": 40},
    {"id": "cooldown_gate", "title": "Cooldown Swing Gate (>= 90 %)", "locks": ["move", "jump", "sprint", "shield", "hotbar"], "forced": {},
     "opponent": "standing_dummy", "kit": "", "metric": "early_pct", "op": "<=", "value": 8.0, "min_steps": 30000, "min_samples": 40},
    {"id": "wtap_reset", "title": "W-Tap & Sprint-Reset", "locks": ["shield", "hotbar"], "forced": {},
     "opponent": "scripted_pvp_bot", "kit": "", "metric": "avg_combo", "op": ">=", "value": 2.5, "min_steps": 50000, "min_samples": 20},
    {"id": "strafe_select", "title": "Strafe & Hit-Select", "locks": ["shield", "hotbar"], "forced": {},
     "opponent": "strafing_dummy", "kit": "", "metric": "hit_pct", "op": ">=", "value": 45.0, "min_steps": 50000, "min_samples": 40},
    {"id": "shield_break", "title": "Shield-Break Swap (Axe -> Sword)", "locks": [], "forced": {},
     "opponent": "scripted_pvp_bot", "kit": "axe", "metric": "hit_pct", "op": ">=", "value": 40.0, "min_steps": 60000, "min_samples": 40},
    # The item head has no spear (that would change the frozen 10-value head): the swap is Wind Charge launch -> Mace follow-up
    # (the mace rides the axe slot of the Mace & Wind kit).
    {"id": "mace_swap", "title": "Wind Launch -> Mace Swap", "locks": [], "forced": {},
     "opponent": "scripted_pvp_bot", "kit": "mace", "metric": "hit_pct", "op": ">=", "value": 35.0, "min_steps": 60000, "min_samples": 40},
)
DRILL_IDS = tuple(d["id"] for d in DRILLS)
BY_ID = {d["id"]: d for d in DRILLS}
METRICS = ("aim_pct", "hit_pct", "early_pct", "avg_combo")


def get_drill(drill_id):
    return BY_ID.get(drill_id)


def clean_locks(raw) -> dict:
    """The saved lock matrix as {toggle: bool} for every toggle (anything unknown or malformed is off)."""
    raw = raw if isinstance(raw, dict) else {}
    return {k: raw.get(k) is True for k in LOCK_ORDER}


def lock_plan(drill_id, custom_locks, env_cfg) -> dict:
    """{head index: value} to force. The drill's own locks and forced values plus the custom matrix. A locked head is neutral
    (0, or the zero-degree bin for yaw / pitch); a forced head (e.g. attack = 1) keeps its forced value."""
    from rl.match import neutral_action  # lazy: rl.match pulls torch, this module must stay import-light

    neutral = neutral_action(env_cfg)
    drill = get_drill(drill_id) or {"locks": [], "forced": {}}
    groups = set(drill["locks"]) | {k for k, on in clean_locks(custom_locks).items() if on}
    plan = {}
    for group in groups:
        for head in LOCK_GROUPS.get(group, ()):
            plan[head] = int(neutral[head])
    for group, value in drill["forced"].items():
        for head in LOCK_GROUPS.get(group, ()):
            plan[head] = int(value)
    return plan


def lock_actions(actions, plan):
    """Return a copy of `actions` ([..., heads] ints) with every planned head overwritten. Never mutates the input."""
    import numpy as np

    out = np.array(actions, copy=True)
    for head, value in plan.items():
        if 0 <= head < out.shape[-1]:
            out[..., head] = value
    return out


def metric_value(stats, name):
    """A rolling metric of TrainingStats as a finite float, or None while it has no samples (NaN / inf never pass)."""
    try:
        value = getattr(stats, name)
    except AttributeError:
        return None
    try:
        value = float(value)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def samples_of(stats, name) -> int:
    """How many samples back the metric (ticks for aim, swings for hit / early, finished chains for combos)."""
    attr = {"aim_pct": "aim_ticks", "hit_pct": "swing_count", "early_pct": "swing_count", "avg_combo": "chain_count"}.get(name)
    try:
        return int(getattr(stats, attr))
    except (AttributeError, TypeError, ValueError):
        return 0


def mastered(drill, stats, steps_in_drill) -> bool:
    """True when the drill's mastery metric is met on enough samples after the drill's minimum number of steps."""
    if not drill or steps_in_drill < int(drill["min_steps"]):
        return False
    value = metric_value(stats, drill["metric"])
    if value is None or samples_of(stats, drill["metric"]) < int(drill["min_samples"]):
        return False
    return value >= drill["value"] if drill["op"] == ">=" else value <= drill["value"]


def next_drill(drill_id):
    """The drill after `drill_id` in the ladder, or None after the last one (the ladder ends there)."""
    if drill_id not in BY_ID:
        return None
    i = DRILL_IDS.index(drill_id) + 1
    return DRILL_IDS[i] if i < len(DRILL_IDS) else None


class DrillRun:
    """The trainer's current drill: which one, the lock plan, where it started, and the ladder decision."""

    def __init__(self, cfg: dict | None, env_cfg: dict):
        cfg = cfg if isinstance(cfg, dict) else {}
        self.env_cfg = env_cfg
        self.locks = clean_locks(cfg.get("locks"))
        self.ladder = bool((cfg.get("ladder") or {}).get("enabled")) if isinstance(cfg.get("ladder"), dict) else False
        active = cfg.get("active")
        self.active = active if active in BY_ID else ""
        self.start_steps = 0

    @property
    def running(self) -> bool:
        return bool(self.active)

    @property
    def drill(self):
        return get_drill(self.active)

    def plan(self) -> dict:
        """Heads to force. A custom lock matrix works with or without a drill selected."""
        if not self.active and not any(self.locks.values()):
            return {}
        return lock_plan(self.active, self.locks, self.env_cfg)

    def begin(self, steps: int) -> None:
        self.start_steps = int(steps)

    def advance(self, stats, steps: int):
        """Ladder tick: the next drill id when the active drill is mastered (and the ladder is on), else None.
        Past the last drill the ladder switches the drill off (returns "")."""
        if not (self.ladder and self.active):
            return None
        if not mastered(self.drill, stats, int(steps) - self.start_steps):
            return None
        nxt = next_drill(self.active)
        return nxt if nxt else ""

    def hud(self, stats=None, steps: int = 0) -> dict:
        d = self.drill
        return {"active": self.active, "title": d["title"] if d else "", "ladder": self.ladder, "locks": dict(self.locks),
                "plan": {str(k): v for k, v in self.plan().items()},
                "metric": d["metric"] if d else "", "target": d["value"] if d else None,
                "value": metric_value(stats, d["metric"]) if d and stats is not None else None,
                "steps": max(0, int(steps) - self.start_steps) if d else 0}
