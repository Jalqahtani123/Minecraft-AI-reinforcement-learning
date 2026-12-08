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
    return { chips: [], gate: { gate: null, text: WAITING_TEXT, tone: 'idle' }, reticle: 'red' };
  }
  const gate = see.gate in GATE_TEXT ? see.gate : 'out_of_reach';
  return {
    chips: [
      { key: 'dist', label: 'Distance', text: fmt(see.dist, (v) => `${v.toFixed(2)} b`), title: `Distance to the enemy, feet to feet: what the Smart Swing Gate measures (reach ${see.reach})` },
      { key: 'yaw', label: 'Yaw Err', text: fmt(see.yaw_err_deg, (v) => `${sign(v)}°`), title: 'Horizontal angle between the crosshair and the enemy (policy input yaw_err)' },
      { key: 'pitch', label: 'Pitch Err', text: fmt(see.pitch_err_deg, (v) => `${sign(v)}°`), title: 'Vertical angle between the crosshair and the enemy (policy input pitch_err)' },
      { key: 'charge', label: 'Charge', text: fmt(see.charge, (v) => `${Math.round(v * 100)}%`), title: `Attack charge (the gate swings from ${Math.round((see.min_charge || 0.9) * 100)}%)` },
      { key: 'vel', label: 'Enemy Vel', text: fmt(see.t_speed, (v) => `${v.toFixed(1)} b/s`), title: `Enemy velocity: ${fmt(see.t_vf, (v) => sign(v))} forward, ${fmt(see.t_vr, (v) => sign(v))} right, ${fmt(see.t_vy, (v) => sign(v))} up (blocks per second, in the viewer's frame)` },
    ],
    gate: { gate, text: GATE_TEXT[gate] + (see.gate_on === false ? ' (gate off)' : ''), tone: GATE_TONES[gate] },
    reticle: see.reticle in RETICLE_COLORS ? see.reticle : 'red',
  };
}

// ---- Frame-accurate "What the AI sees" ------------------------------------------------------------------------------------------
// The POV HUD is computed from the SAME telemetry frame the Orbit view draws (both fighters' positions, yaw / pitch, velocity and
// attack charge), so Orbit and 1st-Person POV can never disagree and there is never a stale or made-up number. A pure port of
// bot/mechanics.js swingGate / effectiveCone / effectiveMinCharge and bot/obs.js geometry / capsuleAim / rayHitsAabb /
// rayHitsCapsule; scripts/tests/ui-unify.test.js keeps the two in parity.
export const GATE_DEFAULTS = { on: true, reach: 3.15, cone: 20, min_charge: 0.9, margin: 0.1 };
export const WAITING_TEXT = 'Waiting for match...';
const CHEST = 0.9;
const CAPSULE = { lo: 0.25, hi: 1.75, r: 0.38 };
const CLOSE = { far: 2.2, near: 0.6, extra_deg: 16, grace_dist: 2.0, grace_ticks: 2, grace_charge: 0.85 };
const R2D = 180 / Math.PI;
const wrapPi = (a) => {
  let x = (a + Math.PI) % (2 * Math.PI);
  if (x < 0) x += 2 * Math.PI;
  return x - Math.PI;
};
const lookDir = (yaw, pitch) => ({ x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) });

/** bot/mechanics.js effectiveCone: the cone widens by up to 16 degrees between 2.2 and 0.6 blocks. */
export function gateCone(cone, dist) {
  if (!finite(dist) || dist >= CLOSE.far) return cone;
  return cone + CLOSE.extra_deg * clamp((CLOSE.far - dist) / (CLOSE.far - CLOSE.near), 0, 1);
}
/** bot/mechanics.js effectiveMinCharge: 0.85 inside 2.0 blocks after 2 ticks on target. */
export const gateMinCharge = (minCharge, dist, onTicks) => (dist < CLOSE.grace_dist && onTicks >= CLOSE.grace_ticks ? Math.min(minCharge, CLOSE.grace_charge) : minCharge);

function rayAabb(eye, dir, feet, maxDist, margin) {
  const half = 0.3 + margin;
  const min = { x: feet.x - half, y: feet.y - margin, z: feet.z - half };
  const max = { x: feet.x + half, y: feet.y + 1.8 + margin, z: feet.z + half };
  let tmin = 0;
  let tmax = maxDist;
  for (const ax of ['x', 'y', 'z']) {
    if (Math.abs(dir[ax]) < 1e-9) {
      if (eye[ax] < min[ax] || eye[ax] > max[ax]) return null;
      continue;
    }
    let t1 = (min[ax] - eye[ax]) / dir[ax];
    let t2 = (max[ax] - eye[ax]) / dir[ax];
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  return tmin;
}
function rayCapsule(eye, dir, feet, maxDist) {
  const a0 = { x: feet.x, y: feet.y + CAPSULE.lo, z: feet.z };
  const len = CAPSULE.hi - CAPSULE.lo;
  const wx = eye.x - a0.x;
  const wy = eye.y - a0.y;
  const wz = eye.z - a0.z;
  const b = dir.y;
  const d = dir.x * wx + dir.y * wy + dir.z * wz;
  const denom = 1 - b * b;
  let t = denom > 1e-9 ? (b * wy - d) / denom : 0;
  t = clamp(t, 0, maxDist);
  let s = clamp(wy + t * b, 0, len);
  t = clamp(b * s - d, 0, maxDist);
  s = clamp(wy + t * b, 0, len);
  const px = eye.x + dir.x * t - a0.x;
  const py = eye.y + dir.y * t - (a0.y + s);
  const pz = eye.z + dir.z * t - a0.z;
  return px * px + py * py + pz * pz <= CAPSULE.r * CAPSULE.r ? t : null;
}
/** bot/obs.js capsuleAim: signed yaw / pitch error (radians) to the nearest edge of the hit capsule. */
export function capsuleErr(me, t) {
  const eyeY = me.y + EYE_HEIGHT;
  const dx = t.x - me.x;
  const dz = t.z - me.z;
  const hd = Math.hypot(dx, dz);
  const rel = wrapPi(Math.atan2(-dx, -dz) - me.yaw);
  const halfYaw = hd <= CAPSULE.r ? Math.PI : Math.asin(CAPSULE.r / hd);
  const yawErr = Math.abs(rel) <= halfYaw ? 0 : rel - Math.sign(rel) * halfYaw;
  const end = (y) => {
    const dy = y - eyeY;
    const dist = Math.hypot(hd, dy);
    return { ang: Math.atan2(dy, hd), pad: dist <= CAPSULE.r ? Math.PI / 2 : Math.asin(CAPSULE.r / dist) };
  };
  const lo = end(t.y + CAPSULE.lo);
  const hi = end(t.y + CAPSULE.hi);
  const low = Math.max(-Math.PI / 2, lo.ang - lo.pad);
  const high = Math.min(Math.PI / 2, hi.ang + hi.pad);
  const pitchErr = me.pitch < low ? low - me.pitch : me.pitch > high ? high - me.pitch : 0;
  return { yawErr, pitchErr };
}

/** The gate config of a frame (`frame.gate` from bot/viewer.js; older recordings fall back to the shipped defaults). */
export function gateConfig(g) {
  const o = g && typeof g === 'object' ? g : {};
  const n = (v, d) => (finite(v) ? v : d);
  return { on: o.on !== false, reach: n(o.reach, GATE_DEFAULTS.reach), cone: n(o.cone, GATE_DEFAULTS.cone), min_charge: n(o.min_charge, GATE_DEFAULTS.min_charge), margin: n(o.margin, GATE_DEFAULTS.margin) };
}

/** The opponent the eye fighter is looking for: the nearest living fighter of the other team. */
export function frameTarget(eye, fighters) {
  if (!eye) return null;
  let best = null;
  let bestD = Infinity;
  for (const f of fighters || []) {
    if (!f || f === eye || f.name === eye.name || f.team === eye.team || f.eliminated || !finite(f.x)) continue;
    const d = Math.hypot(f.x - eye.x, (f.y || 0) - (eye.y || 0), f.z - eye.z);
    if (d < bestD) {
      bestD = d;
      best = f;
    }
  }
  return best;
}

/**
 * The POV HUD model (same shape as bot/perception.js perceptionOf) computed from ONE telemetry frame: `eye` and its nearest
 * enemy in `fighters`, `gate` = frame.gate. null when there is no eye fighter or no living opponent (the HUD then says
 * "Waiting for match..."). Distance is feet to feet (what the Smart Swing Gate measures); Yaw / Pitch Err are the policy's
 * chest-signed inputs; the verdict uses the hit capsule, the one-tick velocity lead and the close-range cone / charge grace.
 */
export function frameSee(eye, fighters, gate = null) {
  const t = frameTarget(eye, fighters);
  if (!eye || !t || !finite(eye.x) || !finite(eye.z)) return null;
  const g = gateConfig(gate);
  const me = { x: eye.x, y: eye.y || 0, z: eye.z, yaw: eye.yaw || 0, pitch: clamp(eye.pitch || 0, -Math.PI / 2, Math.PI / 2) };
  const tp = { x: t.x, y: t.y || 0, z: t.z };
  const dx = tp.x - me.x;
  const dz = tp.z - me.z;
  const dist = Math.hypot(dx, tp.y - me.y, dz);
  const lead = Math.hypot(dx + (t.vx || 0) - (eye.vx || 0), tp.y + (t.vy || 0) - me.y - (eye.vy || 0), dz + (t.vz || 0) - (eye.vz || 0));
  const yawErr = wrapPi(Math.atan2(-dx, -dz) - me.yaw);
  const pitchErr = Math.atan2(tp.y + CHEST - (me.y + EYE_HEIGHT), Math.hypot(dx, dz)) - me.pitch;
  const aim = capsuleErr(me, tp);
  const eyePos = { x: me.x, y: me.y + EYE_HEIGHT, z: me.z };
  const dir = lookDir(me.yaw, me.pitch);
  const ray = rayAabb(eyePos, dir, tp, g.reach, g.margin) !== null || rayCapsule(eyePos, dir, tp, g.reach) !== null;
  const charge = clamp(finite(eye.cooldown) ? eye.cooldown : 1, 0, 1);
  const onTicks = finite(eye.on_target) ? eye.on_target : ray ? CLOSE.grace_ticks : 0;
  const cone = gateCone(g.cone, dist);
  const minCharge = gateMinCharge(g.min_charge, dist, onTicks);
  const off = Math.max(Math.abs(aim.yawErr), Math.abs(aim.pitchErr)) * R2D;
  const gateV = !(Math.min(dist, lead) <= g.reach) ? 'out_of_reach' : off > cone ? 'off_aim' : charge < minCharge && !eye.shield_break ? 'charging' : 'ready';
  const tv = { x: (t.vx || 0) * 20, z: (t.vz || 0) * 20 };
  const vf = -tv.x * Math.sin(me.yaw) - tv.z * Math.cos(me.yaw);
  const vr = tv.x * Math.cos(me.yaw) - tv.z * Math.sin(me.yaw);
  const r2 = (v, p = 100) => Math.round(v * p) / p;
  const inReach = dist <= g.reach;
  return {
    target: t.name || null,
    dist: r2(dist),
    yaw_err_deg: r2(yawErr * R2D, 10),
    pitch_err_deg: r2(pitchErr * R2D, 10),
    charge: r2(charge),
    t_speed: r2(Math.hypot(vf, vr), 10),
    t_vf: r2(vf, 10),
    t_vr: r2(vr, 10),
    t_vy: r2((t.vy || 0) * 20, 10),
    ray,
    in_reach: inReach,
    reach: g.reach,
    cone: r2(cone, 10),
    base_cone: g.cone,
    min_charge: minCharge,
    gate: gateV,
    gate_label: GATE_TEXT[gateV],
    gate_on: g.on,
    reticle: !inReach ? 'red' : ray ? 'green' : 'amber',
    hp: finite(eye.hp) ? r2(eye.hp, 10) : null,
    t_hp: finite(t.hp) ? r2(t.hp, 10) : null,
  };
}

/** Eye-view button label: "Red_01" style names are shown as they are, an empty side says what is missing. */
export const eyeLabel = (name, side) => name || (side === 'blue' ? 'Blue' : 'Red');

/** The single-line status pill of phones (<= 768 px): distance · yaw error · charge · gate verdict, all from the live frame. */
export function pillText(see) {
  if (!see) return WAITING_TEXT;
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
