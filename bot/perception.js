'use strict';
// "What the AI sees": the live values the policy is reacting to, for the dashboard's Bot Eye View (first-person POV) overlay and
// the Standalone Server Bot eye view. Pure (unit-tested in scripts/tests/bot-eye.test.js): bot/agent.js `telemetry().see` feeds it
// the agent's last observation (`feat`, the same fields bot/obs.js buildObs() packs into the 43-float tick) plus the Smart Swing
// Gate verdict, and the page draws the result:
//   reticle  green  the crosshair ray is on the enemy hitbox AND the enemy is within combat.max_swing_reach (3.15)
//            amber  in reach but off angle (the ray misses the hitbox)
//            red    out of reach
//   gate     ready | out_of_reach | off_aim | charging  (HELD: ... = the click would be held by the Smart Swing Gate)

const { swingGate, effectiveCone, effectiveMinCharge, SWING_GATE_DEFAULTS } = require('./mechanics');

const RAD2DEG = 180 / Math.PI;
const GATE_LABELS = {
  ready: 'SWING READY',
  out_of_reach: 'HELD: OUT OF REACH',
  off_aim: 'HELD: OFF CONE',
  charging: 'HELD: CHARGING',
};
const r = (v, p = 100) => (Number.isFinite(v) ? Math.round(v * p) / p : null);
const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);

/** Reticle colour from the three facts the overlay shows (distance vs reach, ray on the hitbox). */
function reticleOf(dist, reach, rayOnHitbox) {
  if (!(Number.isFinite(dist) && dist <= reach)) return 'red';
  return rayOnHitbox ? 'green' : 'amber';
}

/**
 * @param {object} feat      the agent's observation features (yaw_err / pitch_err in radians, dist in blocks, cooldown 0-1,
 *                           t_v_forward / t_v_right / t_vy in blocks per tick, ray_on_hitbox, hp, t_hp)
 * @param {object} combat    config combat block (max_swing_reach, swing_aim_cone_deg, min_attack_charge, smart_swing_gate)
 * @param {object} [state]   Smart Swing Gate input of the same tick ({dist, leadDist, yawErrDeg, pitchErrDeg, charge, shieldBreak});
 *                           defaults to the values derived from `feat`
 * @returns {object|null} the overlay model, null without an observation
 */
function perceptionOf(feat, combat = {}, state = null) {
  if (!feat || typeof feat !== 'object') return null;
  const c = combat || {};
  const reach = num(c.max_swing_reach, SWING_GATE_DEFAULTS.max_swing_reach);
  const cone = num(c.swing_aim_cone_deg, SWING_GATE_DEFAULTS.swing_aim_cone_deg);
  const minCharge = num(c.min_attack_charge, SWING_GATE_DEFAULTS.min_attack_charge);
  const dist = num(feat.dist, NaN);
  const yawDeg = num(feat.yaw_err, 0) * RAD2DEG;
  const pitchDeg = num(feat.pitch_err, 0) * RAD2DEG;
  const charge = Math.min(1, Math.max(0, num(feat.cooldown, 1)));
  const gateState = state || { dist, leadDist: dist, yawErrDeg: yawDeg, pitchErrDeg: pitchDeg, charge, shieldBreak: false, onTargetTicks: feat.ray_on_hitbox ? 2 : 0 };
  const gateDist = num(gateState.dist, dist);
  // the verdict is shown even with combat.smart_swing_gate off (gate_on tells the page the real click is not held then)
  const verdict = swingGate(gateState, { ...c, smart_swing_gate: true });
  const reason = verdict.allow ? 'ready' : verdict.reason;
  const perTick = 20; // blocks per tick -> blocks per second
  const vf = num(feat.t_v_forward, 0) * perTick; // along the viewer's forward axis
  const vr = num(feat.t_v_right, 0) * perTick;
  return {
    dist: r(dist),
    yaw_err_deg: r(yawDeg, 10),
    pitch_err_deg: r(pitchDeg, 10),
    charge: r(charge),
    t_speed: r(Math.hypot(vf, vr), 10),
    t_vf: r(vf, 10),
    t_vr: r(vr, 10),
    t_vy: r(num(feat.t_vy, 0) * perTick, 10),
    ray: !!feat.ray_on_hitbox,
    in_reach: Number.isFinite(dist) && dist <= reach,
    reach,
    cone: r(effectiveCone(cone, gateDist), 10), // the cone the gate allows at this distance (widens point-blank)
    base_cone: cone,
    min_charge: effectiveMinCharge(minCharge, gateDist, num(gateState.onTargetTicks, 0)),
    gate: reason,
    gate_label: GATE_LABELS[reason],
    gate_on: c.smart_swing_gate !== false,
    reticle: reticleOf(dist, reach, !!feat.ray_on_hitbox),
    hp: r(num(feat.hp, NaN), 10),
    t_hp: r(num(feat.t_hp, NaN), 10),
  };
}

module.exports = { perceptionOf, reticleOf, GATE_LABELS };
