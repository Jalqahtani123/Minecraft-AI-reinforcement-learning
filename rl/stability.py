"""Anti-forgetting guard and PPO stability helpers (pure: no torch at import time, every function is unit-tested).

Last-good rollback (models/<brain>/last_good/, separate from best_peak/)
    Every `stability.benchmark_every_steps` (125,000) env steps of curriculum training the brain is saved and a deterministic
    fixed-seed benchmark is played (rl/gauntlet.py, benchmark mode): `stability.matches_per_archetype` (6) rounds x the 5 core
    pro archetypes = 30 matches, argmax actions, the archetypes' random choices seeded with `stability.seed`. Its metrics are
    compared with the snapshot stored next to last_good's weights:

    * win % or the composite score more than `stability.max_drop` (12 %) below last_good, or early-swing % / draw (stall) %
      up by more than `stability.early_swing_jump` / `stability.stall_jump` points  ->  ROLLBACK: weights.pt gets last_good's
      policy and Adam state back (the step counter keeps counting), the learning-rate scale is multiplied by
      `stability.lr_backoff` (0.75; the learning rate never goes below training.min_lr = 5e-5), and the rollback is logged
      to metadata.json rollback_history, the dashboard Telemetry (info.stability) and the Coach.
    * otherwise  ->  the benchmarked weights become the new last_good.

Learning rate: cosine decay from training.learning_rate (3e-4) to training.lr_end (8e-5) over training.lr_decay_steps, times
the rollback scale, never below training.min_lr. Entropy: the Elo schedule, never below rl.min_ent_coef (0.008).

Sparring: at least `stability.archetype_share` (25 %) of the arenas (never the last one) are pinned to the 5 core pro
archetypes in every curriculum stage (unrated rounds: no Elo, no win window), except during the LEARN 1/6 warm-up spar phase
(a newborn brain first learns to land hits) and the Pro League stages, whose own PFSP already mixes the archetypes in. After a
curriculum promotion `stability.blend_share` (20 %) of the arenas keep the previous stage's opponent, fading out linearly over
`stability.blend_steps` steps.
"""
from __future__ import annotations

import math

CORE_ARCHETYPES = ["Pro_WTap_Rusher", "Pro_HitSelect_Baiter", "Pro_Crit_JumpReset", "Pro_Strafe_Mixup", "Pro_Shield_Axe_Breaker"]

DEFAULTS = {
    "enabled": True,
    "benchmark_every_steps": 125000,
    "matches_per_archetype": 6,
    "seed": 1234,
    "max_drop": 0.12,
    "early_swing_jump": 12.0,
    "stall_jump": 12.0,
    "lr_backoff": 0.75,
    "archetype_share": 0.25,
    "blend_share": 0.2,
    "blend_steps": 100000,
}
TRAINING_DEFAULTS = {"learning_rate": 3e-4, "lr_end": 8e-5, "lr_decay_steps": 20_000_000, "min_lr": 5e-5, "target_kl": 0.03}
MIN_ENT_COEF = 0.008
ROLLBACK_MAX = 50  # rollback_history / benchmark_history entries kept in metadata.json

# The Blue controller that plays each curriculum stage's opponent on the Node side (bot/arena.js setBlueController);
# None = the neural opponent (self-play stages: nothing to blend, the opponent pool already keeps older selves).
STAGE_CTRL = {
    "standing_dummy": "spar",
    "strafing_dummy": "mannequin:strafe",
    "jump_dummy": "mannequin:jump",
    "scripted_pvp_bot": "scripted",
    "parallel_selfplay": None,
    "team_selfplay": None,
}


def cfg_of(settings: dict | None) -> dict:
    return {**DEFAULTS, **((settings or {}).get("stability") or {})}


def training_cfg(settings: dict | None) -> dict:
    return {**TRAINING_DEFAULTS, **((settings or {}).get("training") or {})}


def min_ent_coef(settings: dict | None) -> float:
    return float(((settings or {}).get("rl") or {}).get("min_ent_coef", MIN_ENT_COEF))


# ---- learning rate / entropy ----------------------------------------------------------------------------------------
def lr_for(steps: int, training: dict | None = None, lr_scale: float = 1.0) -> float:
    """Cosine decay start -> end over `lr_decay_steps` (flat afterwards), times the rollback scale, clamped at min_lr."""
    t = {**TRAINING_DEFAULTS, **(training or {})}
    start, end = float(t["learning_rate"]), float(t["lr_end"])
    span = max(1, int(t["lr_decay_steps"]))
    frac = min(1.0, max(0.0, float(steps) / span))
    lr = end + (start - end) * 0.5 * (1.0 + math.cos(math.pi * frac))
    return max(float(t["min_lr"]), lr * float(lr_scale))


def next_lr_scale(scale: float, training: dict | None = None, backoff: float = 0.75) -> float:
    """A rollback multiplies the scale by `backoff`; below min_lr / learning_rate it would change nothing, so it stops there."""
    t = {**TRAINING_DEFAULTS, **(training or {})}
    floor = float(t["min_lr"]) / max(1e-12, float(t["learning_rate"]))
    return round(max(floor, float(scale) * float(backoff)), 6)


def entropy_with_floor(value: float, floor: float = MIN_ENT_COEF) -> float:
    return max(float(floor), float(value))


# ---- benchmark metrics and the rollback decision --------------------------------------------------------------------
def composite_score(card: dict) -> float:
    """0..1: 60 % win rate, 25 % damage share (dealt / (dealt + taken)), 15 % cooldown accuracy."""
    win = float(card.get("win_pct") or 0.0) / 100.0
    dealt, taken = float(card.get("damage_dealt") or 0.0), float(card.get("damage_taken") or 0.0)
    share = dealt / (dealt + taken) if dealt + taken > 0 else 0.5
    cd = card.get("cooldown_accuracy_pct")
    cd = 0.5 if cd is None else float(cd) / 100.0
    return round(0.6 * win + 0.25 * share + 0.15 * cd, 4)


def metrics_of(card: dict) -> dict:
    """The metric snapshot compared between benchmarks (stored in last_good/metadata.json)."""
    matches = int(card.get("matches") or 0)
    draws = int(card.get("draws") or 0)
    return {
        "win_pct": float(card.get("win_pct") or 0.0),
        "composite": composite_score(card),
        "early_swing_pct": float(card.get("early_swing_pct") or 0.0),
        "draw_pct": round(100.0 * draws / matches, 1) if matches else 0.0,
        "matches": matches,
        "steps": card.get("steps"),
        "elo": card.get("elo"),
        "at": card.get("at"),
    }


def decide(now: dict, last_good: dict | None, cfg: dict | None = None) -> dict:
    """'promote' (the benchmarked weights become last_good) or 'rollback' (with the reasons)."""
    c = {**DEFAULTS, **(cfg or {})}
    if not last_good:
        return {"action": "promote", "reasons": ["first benchmark"], "first": True}
    drop = float(c["max_drop"])
    one_match = 110.0 / max(1, int(now.get("matches") or 30))  # one match (plus rounding) less is noise, never a regression
    reasons = []
    w0, w1 = float(last_good.get("win_pct") or 0.0), float(now.get("win_pct") or 0.0)
    if w0 - w1 > max(drop * w0, one_match):
        reasons.append(f"win % {w0:.0f} -> {w1:.0f}")
    s0, s1 = float(last_good.get("composite") or 0.0), float(now.get("composite") or 0.0)
    if s0 - s1 > max(drop * s0, 0.02):
        reasons.append(f"composite {s0:.3f} -> {s1:.3f}")
    e0, e1 = float(last_good.get("early_swing_pct") or 0.0), float(now.get("early_swing_pct") or 0.0)
    if e1 - e0 > float(c["early_swing_jump"]):
        reasons.append(f"early swings {e0:.0f}% -> {e1:.0f}%")
    d0, d1 = float(last_good.get("draw_pct") or 0.0), float(now.get("draw_pct") or 0.0)
    if d1 - d0 > float(c["stall_jump"]):
        reasons.append(f"stalls {d0:.0f}% -> {d1:.0f}%")
    if reasons:
        return {"action": "rollback", "reasons": reasons, "first": False}
    return {"action": "promote", "reasons": ["within tolerance"], "first": False}


def benchmark_due(sess, steps: int) -> dict | None:
    """The scheduled benchmark request (rl/gauntlet.py benchmark mode), or None. Never in a fixed mannequin run, duel mode or
    the LEARN 1/6 warm-up spar phase. The schedule continues from the last recorded benchmark across restarts."""
    c = cfg_of(sess.settings)
    every = int(c.get("benchmark_every_steps") or 0)
    if not c.get("enabled", True) or every <= 0 or sess.fixed or sess.deterministic or warmup_phase(sess):
        return None
    steps = int(steps)
    if getattr(sess, "benchmark_at", None) is None:
        last = getattr(sess, "last_benchmark_steps", None)
        sess.benchmark_at = int(last) + every if last is not None else (steps // every + 1) * every
        if steps < sess.benchmark_at:
            return None
    if steps < sess.benchmark_at:
        return None
    sess.benchmark_at = (steps // every + 1) * every
    per = max(1, int(c.get("matches_per_archetype") or 6))
    return {"mode": "gauntlet", "benchmark": True, "brain": sess.loaded_name, "matches_per_archetype": per,
            "archetypes": list(CORE_ARCHETYPES), "seed": int(c.get("seed") or 0), "auto": True, "resume": sess.carry()}


def warmup_phase(sess) -> bool:
    """LEARN 1/6 before the warm-up is done: the face-and-approach sparring partner (no pinned pros, no benchmark yet)."""
    return getattr(sess, "node_mode", None) == "scripted" and getattr(sess, "variant", None) == "spar"


# ---- sparring arenas and stage blending ------------------------------------------------------------------------------
def blend_count(n_arenas: int, elapsed_steps, cfg: dict | None = None) -> int:
    c = {**DEFAULTS, **(cfg or {})}
    span = max(1, int(c["blend_steps"]))
    if elapsed_steps is None or elapsed_steps < 0 or elapsed_steps >= span:
        return 0
    share = float(c["blend_share"]) * (1.0 - float(elapsed_steps) / span)
    return int(round(n_arenas * share))


def sparring_plan(n_arenas: int, cfg: dict | None = None, *, warmup: bool = False, league: bool = False,
                  blend_ctrl: str | None = None, blend_elapsed=None, offset: int = 0) -> list:
    """Per arena: an archetype id, a stage controller ('spar', 'scripted', 'mannequin:<variant>') or None (the stage's own
    opponent). The pinned pros take the last arenas, the blended previous-stage opponent the ones before them; at least one
    arena always plays the current stage."""
    c = {**DEFAULTS, **(cfg or {})}
    n = int(n_arenas)
    plan = [None] * n
    if n < 2 or not c.get("enabled", True):
        return plan
    k_arch = 0 if (warmup or league) else min(n - 1, math.ceil(n * float(c["archetype_share"]) - 1e-9))
    k_blend = min(n - 1 - k_arch, blend_count(n, blend_elapsed, c)) if blend_ctrl else 0
    for j in range(k_arch):
        plan[n - k_arch + j] = CORE_ARCHETYPES[(j + offset) % len(CORE_ARCHETYPES)]
    for j in range(max(0, k_blend)):
        plan[n - k_arch - k_blend + j] = blend_ctrl
    return plan


def next_archetype(current: str) -> str:
    """The pinned sparring arena's next opponent after a round (the 5 core pros in turn)."""
    if current in CORE_ARCHETYPES:
        return CORE_ARCHETYPES[(CORE_ARCHETYPES.index(current) + 1) % len(CORE_ARCHETYPES)]
    return current


def is_archetype(ctrl) -> bool:
    return isinstance(ctrl, str) and ctrl.startswith("Pro_")


# ---- applying a benchmark (rl/gauntlet.py) ----------------------------------------------------------------------------
def apply_benchmark(store, brain: str, card: dict, settings: dict) -> dict:
    """Compare the card with last_good, then promote or roll back. Returns the verdict (also stored in benchmark_history)."""
    c = cfg_of(settings)
    t = training_cfg(settings)
    now = metrics_of(card)
    lg = store.read_last_good(brain)
    verdict = decide(now, (lg or {}).get("metrics"), c)
    state = dict(store.read_meta(brain).get("stability") or {})
    scale = float(state.get("lr_scale", 1.0) or 1.0)
    steps = int(card.get("steps") or 0)
    if verdict["action"] == "rollback" and lg:
        new_scale = next_lr_scale(scale, t, float(c["lr_backoff"]))
        info = store.rollback_to_last_good(brain, lr_scale=new_scale, reasons=verdict["reasons"], metrics=now)
        verdict.update({"lr_scale": new_scale, "lr": lr_for(steps, t, new_scale), "restored_steps": info.get("steps"),
                        "restored_elo": info.get("elo")})
    else:
        store.save_last_good(brain, metrics=now, lr_state={"lr_scale": scale, "lr": lr_for(steps, t, scale)})
        verdict.update({"lr_scale": scale, "lr": lr_for(steps, t, scale)})
    entry = {**now, "seed": card.get("seed"), "tier": card.get("tier"), "verdict": verdict["action"], "reasons": verdict["reasons"]}
    store.add_meta_entry(brain, "benchmark_history", entry, ROLLBACK_MAX)
    verdict["metrics"] = now
    return verdict


def hud_state(meta: dict, sess_info: dict | None = None) -> dict:
    """info.stability for the dashboard Telemetry and the Coach, from metadata.json (and the live session)."""
    st = dict(meta.get("stability") or {})
    rb = [r for r in (meta.get("rollback_history") or []) if isinstance(r, dict)]
    bench = [b for b in (meta.get("benchmark_history") or []) if isinstance(b, dict)]
    out = {
        "lr_scale": st.get("lr_scale", 1.0),
        "rollbacks": len(rb),
        "last_rollback": rb[-1] if rb else None,
        "last_good": st.get("last_good"),
        "last_benchmark": bench[-1] if bench else None,
    }
    out.update(sess_info or {})
    return out
