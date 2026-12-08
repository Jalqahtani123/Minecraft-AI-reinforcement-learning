'use strict';

// Pure math helpers (no mineflayer import) so they can be unit-tested offline.
// mineflayer convention: yaw 0 faces -Z, positive pitch looks up.

const TAU = Math.PI * 2;
const EYE_HEIGHT = 1.62;
const CHEST_HEIGHT = 0.9;
const HITBOX = { w: 0.6, h: 1.8 };
const RAD2DEG = 180 / Math.PI;

function wrapPi(angle) {
  let a = (angle + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round4 = (v) => Math.round(v * 10000) / 10000;

/** Unit look vector for a mineflayer yaw/pitch. */
function lookDir(yaw, pitch) {
  return { x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) };
}

/** World bearing (mineflayer yaw) and elevation from an eye position to a point. */
function bearing(from, to) {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(to.y - from.y, Math.hypot(dx, dz)) };
}

/** Geometry from `me` ({pos, yaw, pitch}) to a target's feet position. */
function geometry(me, targetPos) {
  const dx = targetPos.x - me.pos.x;
  const dz = targetPos.z - me.pos.z;
  const dy = targetPos.y + CHEST_HEIGHT - (me.pos.y + EYE_HEIGHT);
  const dist = Math.hypot(dx, dz);
  const relYaw = wrapPi(Math.atan2(-dx, -dz) - me.yaw);
  const pitchErr = Math.atan2(dy, dist) - me.pitch;
  return { dx, dy, dz, dist, dist3d: Math.hypot(dx, dy, dz), relYaw, pitchErr, angleDeg: Math.abs(relYaw) * RAD2DEG };
}

/**
 * Ray (eye position, unit direction) vs a player AABB (feet position, 0.6 x 1.8, grown by `margin`).
 * Returns the hit distance or null. Slab method.
 */
function rayHitsAabb(eye, dir, feet, maxDist, margin = 0.1) {
  const half = HITBOX.w / 2 + margin;
  const min = { x: feet.x - half, y: feet.y - margin, z: feet.z - half };
  const max = { x: feet.x + half, y: feet.y + HITBOX.h + margin, z: feet.z + half };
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

/**
 * The hit capsule the Smart Swing Gate aims at: a vertical segment from feet + 0.25 to feet + 1.75 with radius 0.38, a
 * rounded stand-in for the 0.6 x 1.8 hitbox that keeps feet, legs and head reachable at point-blank range (where the chest
 * point alone sits 30+ degrees below a level crosshair).
 */
const CAPSULE = { lo: 0.25, hi: 1.75, r: 0.38 };

/**
 * Ray (eye, unit dir, length maxDist) vs the capsule at `feet`. Returns the distance along the ray of its closest approach
 * to the capsule axis when that approach is within the radius, else null. Closest points of two segments (ray, axis).
 */
function rayHitsCapsule(eye, dir, feet, maxDist) {
  const a0 = { x: feet.x, y: feet.y + CAPSULE.lo, z: feet.z };
  const len = CAPSULE.hi - CAPSULE.lo; // axis direction (0, 1, 0)
  const wx = eye.x - a0.x;
  const wy = eye.y - a0.y;
  const wz = eye.z - a0.z;
  const b = dir.y; // dir . axis
  const d = dir.x * wx + dir.y * wy + dir.z * wz; // dir . w
  const e = wy; // axis . w
  const denom = 1 - b * b; // |dir|^2 |axis|^2 - (dir . axis)^2
  let t = denom > 1e-9 ? (b * e - d) / denom : 0;
  t = clamp(t, 0, maxDist);
  let s = clamp(e + t * b, 0, len);
  t = clamp(b * s - d, 0, maxDist); // re-project onto the ray after clamping the axis parameter
  s = clamp(e + t * b, 0, len);
  const px = eye.x + dir.x * t - a0.x;
  const py = eye.y + dir.y * t - (a0.y + s);
  const pz = eye.z + dir.z * t - a0.z;
  return px * px + py * py + pz * pz <= CAPSULE.r * CAPSULE.r ? t : null;
}

/**
 * Signed yaw / pitch error (radians) from `me` ({pos, yaw, pitch}) to the nearest edge of the target's capsule: 0 while the
 * crosshair is anywhere over it, otherwise the turn that brings it to the capsule (positive pitch = look up, as in
 * `geometry`). Point-blank, the capsule's angular size grows, so a level crosshair on a target 0.8 blocks away is on aim.
 */
function capsuleAim(me, targetPos) {
  const eyeY = me.pos.y + EYE_HEIGHT;
  const dx = targetPos.x - me.pos.x;
  const dz = targetPos.z - me.pos.z;
  const hd = Math.hypot(dx, dz);
  const relYaw = wrapPi(Math.atan2(-dx, -dz) - me.yaw);
  const halfYaw = hd <= CAPSULE.r ? Math.PI : Math.asin(CAPSULE.r / hd);
  const yawErr = Math.abs(relYaw) <= halfYaw ? 0 : relYaw - Math.sign(relYaw) * halfYaw;
  const end = (y) => {
    const dy = y - eyeY;
    const dist = Math.hypot(hd, dy);
    const pad = dist <= CAPSULE.r ? Math.PI / 2 : Math.asin(CAPSULE.r / dist);
    return { ang: Math.atan2(dy, hd), pad };
  };
  const bot = end(targetPos.y + CAPSULE.lo);
  const top = end(targetPos.y + CAPSULE.hi);
  const low = Math.max(-Math.PI / 2, bot.ang - bot.pad);
  const high = Math.min(Math.PI / 2, top.ang + top.pad);
  let pitchErr = 0;
  if (me.pitch < low) pitchErr = low - me.pitch;
  else if (me.pitch > high) pitchErr = high - me.pitch;
  return { yawErr, pitchErr, hd, dy: targetPos.y - me.pos.y };
}

/** World velocity -> components along the viewer's forward / right axes. */
function localVelocity(vel, yaw) {
  return {
    forward: -vel.x * Math.sin(yaw) - vel.z * Math.cos(yaw),
    right: vel.x * Math.cos(yaw) - vel.z * Math.sin(yaw),
  };
}

/**
 * Observation layout (one tick; Python delays it by `reaction_delay_ticks` and stacks 4).
 * Identical for arenas and real matches, so it only uses information that is also available
 * about a human opponent.
 */
const OBS_FIELDS = [
  // predictive aim
  'yaw_err', 'pitch_err', 'd_yaw', 'd_pitch', 't_v_forward', 't_v_right', 't_vy', 'dist', 'ray_on_hitbox',
  // self
  'hp', 'self_vy', 'on_ground', 'cooldown', 'self_speed', 'sprinting', 'hurt_recent', 'fall_dist', 'self_in_web',
  // target
  't_hp', 't_on_ground', 't_hurt_recent', 't_blocking', 't_shield_cd', 't_in_web', 't_facing_me', 't_missed_recent',
  // kit / utility
  'weapon_axe', 'blocking', 'shield_cd', 'has_shield', 'wind_ready', 'pearl_ready', 'web_ready', 'apple_ready',
  'heal_ready', 'buff_ready', 'bow_ready', 'draw_progress', 'busy',
  // team / arena
  'allies_near', 'enemies_near', 'edge_dist', 't_edge_dist',
];
const OBS_DIM = OBS_FIELDS.length;

/**
 * Build the observation from a plain feature object (missing keys -> 0). `out` (optional): a pre-allocated array of OBS_DIM
 * numbers that is filled in place and returned, so a fighter reuses ONE buffer across lockstep ticks instead of allocating
 * two 43-element arrays per bot per tick (no GC churn at 20x / 60 arenas). It stays a plain number array (not a Float32Array)
 * because it is sent to Python as JSON and must keep the exact 4-decimal values the parity tests pin.
 */
function buildObs(f, out = null) {
  const v = (k) => (f[k] === undefined || f[k] === null ? 0 : Number(f[k]));
  const b = (k) => (f[k] ? 1 : 0);
  const o = Array.isArray(out) && out.length === OBS_DIM ? out : new Array(OBS_DIM);
  o[0] = round4(clamp(v('yaw_err') / Math.PI, -1, 1));
  o[1] = round4(clamp(v('pitch_err') / (Math.PI / 2), -2, 2));
  o[2] = round4(clamp(v('d_yaw') * 10, -3, 3));
  o[3] = round4(clamp(v('d_pitch') * 10, -3, 3));
  o[4] = round4(clamp(v('t_v_forward') * 3, -3, 3));
  o[5] = round4(clamp(v('t_v_right') * 3, -3, 3));
  o[6] = round4(clamp(v('t_vy') * 3, -3, 3));
  o[7] = round4(clamp(v('dist') / 10, 0, 3));
  o[8] = round4(b('ray_on_hitbox'));
  o[9] = round4(clamp(v('hp') / 20, 0, 1));
  o[10] = round4(clamp(v('self_vy') * 3, -3, 3));
  o[11] = round4(b('on_ground'));
  o[12] = round4(clamp(v('cooldown'), 0, 1));
  o[13] = round4(clamp(v('self_speed') * 3, 0, 3));
  o[14] = round4(b('sprinting'));
  o[15] = round4(clamp(v('hurt_recent'), 0, 1));
  o[16] = round4(clamp(v('fall_dist') / 4, 0, 2));
  o[17] = round4(b('self_in_web'));
  o[18] = round4(clamp(v('t_hp') / 20, 0, 1));
  o[19] = round4(b('t_on_ground'));
  o[20] = round4(clamp(v('t_hurt_recent'), 0, 1));
  o[21] = round4(b('t_blocking'));
  o[22] = round4(clamp(v('t_shield_cd'), 0, 1));
  o[23] = round4(b('t_in_web'));
  o[24] = round4(clamp(v('t_facing_me'), -1, 1));
  o[25] = round4(clamp(v('t_missed_recent'), 0, 1));
  o[26] = round4(b('weapon_axe'));
  o[27] = round4(b('blocking'));
  o[28] = round4(clamp(v('shield_cd'), 0, 1));
  o[29] = round4(b('has_shield'));
  o[30] = round4(b('wind_ready'));
  o[31] = round4(b('pearl_ready'));
  o[32] = round4(b('web_ready'));
  o[33] = round4(b('apple_ready'));
  o[34] = round4(b('heal_ready'));
  o[35] = round4(b('buff_ready'));
  o[36] = round4(b('bow_ready'));
  o[37] = round4(clamp(v('draw_progress'), 0, 1));
  o[38] = round4(b('busy'));
  o[39] = round4(clamp(v('allies_near') / 10, 0, 1));
  o[40] = round4(clamp(v('enemies_near') / 10, 0, 1));
  o[41] = round4(clamp(v('edge_dist'), -1, 1));
  o[42] = round4(clamp(v('t_edge_dist'), -1, 1));
  return o;
}

const zeroObs = (dim = OBS_DIM) => new Array(dim).fill(0);

/**
 * MultiDiscrete [W/S, A/D, jump, sprint, attack, yaw bin, pitch bin, shield, item]
 * item: see kit.ITEM_ACTIONS (0 keep, 1 sword, 2 axe, 3 bow, 4 wind charge, 5 pearl, 6 cobweb,
 * 7 golden apple, 8 splash healing, 9 splash buff). Yaw / pitch are requested deltas in degrees.
 */
function decodeAction(a, env) {
  const act = Array.isArray(a) ? a : [];
  const yawDeg = env.yaw_bins_deg[act[5]] ?? 0;
  const pitchDeg = env.pitch_bins_deg[act[6]] ?? 0;
  return {
    forward: act[0] === 1,
    back: act[0] === 2,
    left: act[1] === 1,
    right: act[1] === 2,
    jump: act[2] === 1,
    sprint: act[3] === 1,
    attack: act[4] === 1,
    dyawDeg: yawDeg,
    dpitchDeg: pitchDeg,
    block: act[7] === 1,
    item: act[8] | 0,
  };
}

/** Neutral controls (same shape as decodeAction output). */
const neutralControls = () => ({
  forward: false, back: false, left: false, right: false, jump: false, sprint: false, attack: false,
  dyawDeg: 0, dpitchDeg: 0, block: false, item: 0,
});

/** Signed distance to the arena edge, normalised: 1 = centre, 0 = edge, < 0 = outside. */
function edgeDistance(pos, center, radius) {
  const d = Math.max(Math.abs(pos.x - center.x), Math.abs(pos.z - center.z));
  return (radius - d) / radius;
}

module.exports = {
  OBS_FIELDS,
  OBS_DIM,
  wrapPi,
  clamp,
  lookDir,
  bearing,
  geometry,
  rayHitsAabb,
  rayHitsCapsule,
  capsuleAim,
  CAPSULE,
  localVelocity,
  buildObs,
  zeroObs,
  decodeAction,
  neutralControls,
  edgeDistance,
  EYE_HEIGHT,
  CHEST_HEIGHT,
  HITBOX,
  RAD2DEG,
};
