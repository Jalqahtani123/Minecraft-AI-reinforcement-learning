// Bot Eye View helpers (served at /pov.js, imported by app.js): pure functions, unit-tested from Node (scripts/tests/bot-eye.test.js).
// First-person POV camera angles, the viewmodel pose, the damage vignette, the aim-cone / reach reticle geometry and the live
// "What the AI sees" feature strip (the model comes from bot/perception.js: fighter.see in every frame).

export const EYE_HEIGHT = 1.62; // blocks above the feet: the eye the bot's ray and the neural network use
export const POV_FOV = 80; // vertical field of view of the first-person camera (degrees)
export const POV_MODES = ['orbit', 'pov', 'pip'];
export const RETICLE_COLORS = { green: '#2ed573', amber: '#ffb020', red: '#ff4757' };
export const GATE_TONES = { ready: 'ok', out_of_reach: 'bad', off_aim: 'warn', charging: 'warn' };
export const GATE_TEXT = {
  ready: 'SWING READY',
  out_of_reach: 'HELD: OUT OF REACH',
  off_aim: 'HELD: OFF CONE',
  charging: 'HELD: CHARGING',
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** Normalise a requested camera mode (anything unknown = the orbit spectator view). */
export const povMode = (m) => (POV_MODES.includes(m) ? m : 'orbit');

/** Shortest-way angle interpolation (radians): the smooth yaw / pitch of the eye camera. */
export const lerpAngle = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;

/** Camera position + Euler angles (YXZ) for a fighter telemetry record at eye height. The yaw / pitch are the exact angles the
 *  brain acts on (mineflayer convention: + pitch looks up, forward = -Z at yaw 0), so Three.js rotation.y = yaw, rotation.x = pitch. */
export function eyeCamera(f, center = { x: 0, y: 0, z: 0 }) {
  return {
    x: (f.x || 0) - (center.x || 0),
    y: (f.y || 0) - (center.y || 0) + EYE_HEIGHT,
    z: (f.z || 0) - (center.z || 0),
    yaw: f.yaw || 0,
    pitch: clamp(f.pitch || 0, -1.55, 1.55),
  };
}

/** Which fighter a click on a fighter box / eye button chooses: `side` red (Team A) or blue (Team B), the first name in sort order. */
export function pickEye(fighters, side) {
  const team = side === 'blue' ? 'TeamB' : 'TeamA';
  const names = fighters.filter((f) => f && f.team === team && f.name).map((f) => f.name).sort();
  return names[0] || null;
}

/** The fighter record an eye name resolves to; falls back to the first fighter of the same side, then to anyone. */
export function resolveEye(fighters, name, side = 'red') {
  const list = fighters.filter(Boolean);
  return list.find((f) => f.name === name) || list.find((f) => f.name === pickEye(list, side)) || list[0] || null;
}

/** Red damage vignette: the level jumps to 1 on a hit, then fades out (about 0.45 s). */
export function vignetteStep(level, dt, hit) {
  if (hit) return 1;
  return Math.max(0, level - dt * 2.2);
}

/** A hit on the eye fighter between two telemetry records: HP dropped, or the hurt flag just came up. */
export function tookDamage(prev, cur) {
  if (!prev || !cur) return false;
  if (finite(prev.hp) && finite(cur.hp) && cur.hp < prev.hp - 0.01) return true;
  return !!cur.hurt && !prev.hurt;
}

/**
 * First-person weapon viewmodel pose. swing 0..1 (1 = at rest; 0 = a new attack just started, as app.js tracks v.swing),
 * charge 0..1 (the attack cooldown: the weapon dips while it recharges and comes back up at 1.00), item 'sword' | 'axe' | other.
 */
export function viewmodelPose(swing, charge, item, t = 0) {
  const s = clamp(swing, 0, 1);
  const c = clamp(finite(charge) ? charge : 1, 0, 1);
  const arc = Math.sin(s * Math.PI); // 0 at rest -> 1 mid-swing -> 0
  const dip = (1 - c) * 0.18;
  const bob = Math.sin(t * 2.1) * 0.006;
  const heavy = item === 'axe' ? 1.15 : 1;
  return {
    x: 0.34 - arc * 0.2,
    y: -0.34 - dip + bob - arc * 0.1,
    z: -0.62 - arc * 0.22 * heavy,
    rx: 0.25 + dip * 1.6 - arc * 1.35 * heavy,
    ry: -0.35 + arc * 0.55,
    rz: -0.2 - arc * 0.35,
    dip,
    arc,
  };
}

/** Radius (px) of the aim-cone circle around the crosshair: a cone of `coneDeg` degrees half-angle in a view `heightPx` high with
 *  a `vfovDeg` vertical field of view. */
export function coneRadiusPx(coneDeg, vfovDeg, heightPx) {
  const half = Math.tan((clamp(vfovDeg, 10, 150) * Math.PI) / 360);
  return Math.max(4, (Math.tan((clamp(coneDeg, 1, 80) * Math.PI) / 180) / half) * (heightPx / 2));
}

/** Share of the reach ring that is lit: a full ring while the enemy is inside the reach, shrinking as it gets farther away. */
export function reachFraction(dist, reach) {
  if (!finite(dist) || !(dist > 0)) return 1;
  return clamp(reach / dist, 0.05, 1);
}

const sign = (v, digits = 1) => `${v > 0 ? '+' : v < 0 ? '-' : ''}${Math.abs(v).toFixed(digits)}`;
const fmt = (v, f) => (finite(v) ? f(v) : '--');

/**
 * The live feature strip: [{key, label, text, title}] for Distance, Yaw Err, Pitch Err, Charge % and Enemy Velocity, plus the
 * Smart Swing Gate decision {text, tone, gate}. `see` is bot/perception.js perceptionOf(); null = no observation yet.
 */
export function featureStrip(see) {
  if (!see) {
    return { chips: [], gate: { gate: null, text: 'NO TARGET YET', tone: 'idle' }, reticle: 'red' };
  }
  const gate = see.gate in GATE_TEXT ? see.gate : 'out_of_reach';
  return {
    chips: [
      { key: 'dist', label: 'Distance', text: fmt(see.dist, (v) => `${v.toFixed(2)} b`), title: `Distance to the enemy's chest (reach ${see.reach})` },
      { key: 'yaw', label: 'Yaw Err', text: fmt(see.yaw_err_deg, (v) => `${sign(v)}°`), title: 'Horizontal angle between the crosshair and the enemy (policy input yaw_err)' },
      { key: 'pitch', label: 'Pitch Err', text: fmt(see.pitch_err_deg, (v) => `${sign(v)}°`), title: 'Vertical angle between the crosshair and the enemy (policy input pitch_err)' },
      { key: 'charge', label: 'Charge', text: fmt(see.charge, (v) => `${Math.round(v * 100)}%`), title: `Attack charge (the gate swings from ${Math.round((see.min_charge || 0.9) * 100)}%)` },
      { key: 'vel', label: 'Enemy Vel', text: fmt(see.t_speed, (v) => `${v.toFixed(1)} b/s`), title: `Enemy velocity: ${fmt(see.t_vf, (v) => sign(v))} forward, ${fmt(see.t_vr, (v) => sign(v))} right, ${fmt(see.t_vy, (v) => sign(v))} up (blocks per second, in the viewer's frame)` },
    ],
    gate: { gate, text: GATE_TEXT[gate] + (see.gate_on === false ? ' (gate off)' : ''), tone: GATE_TONES[gate] },
    reticle: see.reticle in RETICLE_COLORS ? see.reticle : 'red',
  };
}

/** Eye-view button label: "Red_01" style names are shown as they are, an empty side says what is missing. */
export const eyeLabel = (name, side) => name || (side === 'blue' ? 'Blue' : 'Red');

/** The single-line status pill of phones (<= 768 px): "2.40m · +1.2° · 100% · SWING READY" (distance, yaw error, charge, gate). */
export function pillText(see) {
  if (!see) return 'NO TARGET YET';
  const gate = see.gate in GATE_TEXT ? see.gate : 'out_of_reach';
  const num = (v, f) => (finite(v) ? f(v) : '--');
  const sg = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}°`;
  return [num(see.dist, (v) => `${v.toFixed(2)}m`), num(see.yaw_err_deg, sg), num(see.charge, (v) => `${Math.round(v * 100)}%`), GATE_TEXT[gate]].join(' · ');
}

// ---- Brain X-Ray (rl/xray.py): the policy's Win-Confidence + action head probabilities ------------------------------------------
export const XRAY_HEADS = [
  { key: 'move', label: 'Move', names: ['idle', 'fwd', 'back'] },
  { key: 'strafe', label: 'Strafe', names: ['none', 'left', 'right'] },
  { key: 'sprint', label: 'Sprint', names: ['off', 'on'] },
  { key: 'jump', label: 'Jump', names: ['off', 'on'] },
  { key: 'attack', label: 'Attack', names: ['off', 'on'] },
  { key: 'shield', label: 'Use/Shield', names: ['off', 'on'] },
];

/**
 * The strip model of one side of a frame's `xray` message ({arena, brain, sides: {red|blue: {win, value, heads}}, age_ms}).
 * `win` 0-100 (the critic's value as a Win-Confidence); every head shows its most likely choice and that choice's probability.
 * null when the policy is not streaming (no trainer, a scripted opponent, a stale message).
 */
export function xrayView(xray, side = 'red') {
  const s = xray && xray.sides ? xray.sides[side] : null;
  if (!s || !finite(s.win)) return null;
  const heads = [];
  for (const h of XRAY_HEADS) {
    const p = s.heads ? s.heads[h.key] : null;
    if (!Array.isArray(p) || !p.length) continue;
    let top = 0;
    p.forEach((v, i) => {
      if (v > p[top]) top = i;
    });
    heads.push({ key: h.key, label: h.label, choice: h.names[top] || String(top), p: clamp(p[top], 0, 1), pct: Math.round(clamp(p[top], 0, 1) * 100) });
  }
  return { win: clamp(Math.round(s.win), 0, 100), value: finite(s.value) ? s.value : null, heads, brain: xray.brain || '' };
}
