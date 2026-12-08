"""Smart Swing Gate, Python mirror of `swingGate` / `effectiveCone` / `capsuleAim` / `rayHitsCapsule` in bot/mechanics.js and
bot/obs.js (scripts/tests/swing-gate-close.test.js and rl/tests/test_swing_gate.py pin the same cases, so both stay equal).

A melee click only becomes a swing when it can land:
  out_of_reach  farther than ``max_swing_reach`` (3.15 blocks), now and one tick ahead
  off_aim       the crosshair is more than the effective cone off the enemy's hit capsule (yaw or pitch). The cone is
                ``swing_aim_cone_deg`` (20) at >= 2.2 blocks and widens linearly to cone + 16 (36) at 0.6 blocks.
  charging      the charge is below ``min_attack_charge`` (0.90); under 2.0 blocks with the crosshair on the hitbox for >= 2
                consecutive ticks (close-range charge grace) 0.85 is enough; an axe breaking a raised shield may swing early.

The hit capsule is a vertical segment from feet + 0.25 to feet + 1.75 with radius 0.38. Angles in radians unless named ``_deg``;
mineflayer convention: yaw 0 faces -Z, positive pitch looks up. Pure: no torch / numpy import.
"""
from __future__ import annotations

import math
from typing import Mapping, Optional, Tuple

SWING_GATE_DEFAULTS = {"max_swing_reach": 3.15, "swing_aim_cone_deg": 20.0, "min_attack_charge": 0.9}
CLOSE_RANGE = {"far": 2.2, "near": 0.6, "extra_deg": 16.0, "grace_dist": 2.0, "grace_ticks": 2, "grace_charge": 0.85}
CAPSULE = {"lo": 0.25, "hi": 1.75, "r": 0.38}
EYE_HEIGHT = 1.62

Vec = Tuple[float, float, float]


def _num(value, default: float) -> float:
    try:
        if value is None or value == "":
            return default
        out = float(value)
        return out if math.isfinite(out) else default
    except (TypeError, ValueError):
        return default


def _wrap_pi(angle: float) -> float:
    return math.atan2(math.sin(angle), math.cos(angle))


def effective_cone(cone: float, dist: float) -> float:
    """The aim cone (degrees) allowed at ``dist`` blocks: ``cone`` at >= 2.2 blocks, + up to 16 degrees at 0.6 blocks."""
    try:
        d = float(dist)
    except (TypeError, ValueError):
        return cone
    if not math.isfinite(d) or d >= CLOSE_RANGE["far"]:
        return cone
    t = min(1.0, max(0.0, (CLOSE_RANGE["far"] - d) / (CLOSE_RANGE["far"] - CLOSE_RANGE["near"])))
    return cone + CLOSE_RANGE["extra_deg"] * t


def effective_min_charge(min_charge: float, dist: float, on_target_ticks: float) -> float:
    """``min_attack_charge``, or 0.85 under the close-range charge grace."""
    graced = _num(dist, math.inf) < CLOSE_RANGE["grace_dist"] and _num(on_target_ticks, 0) >= CLOSE_RANGE["grace_ticks"]
    return min(min_charge, CLOSE_RANGE["grace_charge"]) if graced else min_charge


def swing_gate(state: Mapping, combat: Optional[Mapping] = None) -> Tuple[bool, Optional[str]]:
    """(allow, reason) with reason in out_of_reach | off_aim | charging (None when the swing is allowed)."""
    combat = combat or {}
    if combat.get("smart_swing_gate") is False:
        return True, None
    reach = _num(combat.get("max_swing_reach"), SWING_GATE_DEFAULTS["max_swing_reach"])
    cone = _num(combat.get("swing_aim_cone_deg"), SWING_GATE_DEFAULTS["swing_aim_cone_deg"])
    min_charge = _num(combat.get("min_attack_charge"), SWING_GATE_DEFAULTS["min_attack_charge"])
    dist = min(_num(state.get("dist"), math.inf), _num(state.get("leadDist"), math.inf))
    if not dist <= reach:
        return False, "out_of_reach"
    now = _num(state.get("dist"), dist)
    off = max(abs(_num(state.get("yawErrDeg"), 0.0)), abs(_num(state.get("pitchErrDeg"), 0.0)))
    if off > effective_cone(cone, now):
        return False, "off_aim"
    charge = _num(state.get("charge"), 1.0)
    if charge < effective_min_charge(min_charge, now, _num(state.get("onTargetTicks"), 0.0)) and not state.get("shieldBreak"):
        return False, "charging"
    return True, None


def capsule_aim(pos: Vec, yaw: float, pitch: float, target_feet: Vec) -> Tuple[float, float]:
    """Signed (yaw_err, pitch_err) in radians to the nearest edge of the target's hit capsule; 0 while the crosshair is on it."""
    eye_y = pos[1] + EYE_HEIGHT
    dx = target_feet[0] - pos[0]
    dz = target_feet[2] - pos[2]
    hd = math.hypot(dx, dz)
    r = CAPSULE["r"]
    rel_yaw = _wrap_pi(math.atan2(-dx, -dz) - yaw)
    half_yaw = math.pi if hd <= r else math.asin(r / hd)
    yaw_err = 0.0 if abs(rel_yaw) <= half_yaw else rel_yaw - math.copysign(half_yaw, rel_yaw)

    def end(y: float) -> Tuple[float, float]:
        dy = y - eye_y
        dist = math.hypot(hd, dy)
        pad = math.pi / 2 if dist <= r else math.asin(r / dist)
        return math.atan2(dy, hd), pad

    bot_ang, bot_pad = end(target_feet[1] + CAPSULE["lo"])
    top_ang, top_pad = end(target_feet[1] + CAPSULE["hi"])
    low = max(-math.pi / 2, bot_ang - bot_pad)
    high = min(math.pi / 2, top_ang + top_pad)
    pitch_err = 0.0
    if pitch < low:
        pitch_err = low - pitch
    elif pitch > high:
        pitch_err = high - pitch
    return yaw_err, pitch_err


def look_dir(yaw: float, pitch: float) -> Vec:
    return (-math.sin(yaw) * math.cos(pitch), math.sin(pitch), -math.cos(yaw) * math.cos(pitch))


def ray_hits_capsule(eye: Vec, direction: Vec, feet: Vec, max_dist: float) -> Optional[float]:
    """Distance along the ray of its closest approach to the capsule axis when within the radius, else None."""
    clamp = lambda v, lo, hi: min(hi, max(lo, v))  # noqa: E731
    a0 = (feet[0], feet[1] + CAPSULE["lo"], feet[2])
    length = CAPSULE["hi"] - CAPSULE["lo"]
    w = (eye[0] - a0[0], eye[1] - a0[1], eye[2] - a0[2])
    b = direction[1]
    d = direction[0] * w[0] + direction[1] * w[1] + direction[2] * w[2]
    e = w[1]
    denom = 1 - b * b
    t = (b * e - d) / denom if denom > 1e-9 else 0.0
    t = clamp(t, 0.0, max_dist)
    s = clamp(e + t * b, 0.0, length)
    t = clamp(b * s - d, 0.0, max_dist)
    s = clamp(e + t * b, 0.0, length)
    px = eye[0] + direction[0] * t - a0[0]
    py = eye[1] + direction[1] * t - (a0[1] + s)
    pz = eye[2] + direction[2] * t - a0[2]
    return t if px * px + py * py + pz * pz <= CAPSULE["r"] ** 2 else None


__all__ = [
    "SWING_GATE_DEFAULTS", "CLOSE_RANGE", "CAPSULE", "EYE_HEIGHT", "effective_cone", "effective_min_charge", "swing_gate",
    "capsule_aim", "look_dir", "ray_hits_capsule",
]
