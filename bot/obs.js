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
  // kit / utility (no mace)
  'weapon_axe', 'blocking', 'shield_cd', 'has_shield', 'wind_ready', 'pearl_ready', 'web_ready', 'apple_ready',
  'heal_ready', 'buff_ready', 'bow_ready', 'draw_progress', 'busy',
  // team / arena
  'allies_near', 'enemies_near', 'edge_dist', 't_edge_dist',
];
const OBS_DIM = OBS_FIELDS.length;

/** Build the observation from a plain feature object (missing keys -> 0). */
function buildObs(f) {
  const v = (k) => (f[k] === undefined || f[k] === null ? 0 : Number(f[k]));
  const b = (k) => (f[k] ? 1 : 0);
  return [
    clamp(v('yaw_err') / Math.PI, -1, 1),
    clamp(v('pitch_err') / (Math.PI / 2), -2, 2),
    clamp(v('d_yaw') * 10, -3, 3),
    clamp(v('d_pitch') * 10, -3, 3),
    clamp(v('t_v_forward') * 3, -3, 3),
    clamp(v('t_v_right') * 3, -3, 3),
    clamp(v('t_vy') * 3, -3, 3),
    clamp(v('dist') / 10, 0, 3),
    b('ray_on_hitbox'),
    clamp(v('hp') / 20, 0, 1),
    clamp(v('self_vy') * 3, -3, 3),
    b('on_ground'),
    clamp(v('cooldown'), 0, 1),
    clamp(v('self_speed') * 3, 0, 3),
    b('sprinting'),
    clamp(v('hurt_recent'), 0, 1),
    clamp(v('fall_dist') / 4, 0, 2),
    b('self_in_web'),
    clamp(v('t_hp') / 20, 0, 1),
    b('t_on_ground'),
    clamp(v('t_hurt_recent'), 0, 1),
    b('t_blocking'),
    clamp(v('t_shield_cd'), 0, 1),
    b('t_in_web'),
    clamp(v('t_facing_me'), -1, 1),
    clamp(v('t_missed_recent'), 0, 1),
    b('weapon_axe'),
    b('blocking'),
    clamp(v('shield_cd'), 0, 1),
    b('has_shield'),
    b('wind_ready'),
    b('pearl_ready'),
    b('web_ready'),
    b('apple_ready'),
    b('heal_ready'),
    b('buff_ready'),
    b('bow_ready'),
    clamp(v('draw_progress'), 0, 1),
    b('busy'),
    clamp(v('allies_near') / 10, 0, 1),
    clamp(v('enemies_near') / 10, 0, 1),
    clamp(v('edge_dist'), -1, 1),
    clamp(v('t_edge_dist'), -1, 1),
  ].map(round4);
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
