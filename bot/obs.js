'use strict';

// Pure math helpers (no mineflayer import) so they can be unit-tested offline.
// mineflayer convention: yaw 0 faces -Z, positive pitch looks up.

const TAU = Math.PI * 2;
const EYE_HEIGHT = 1.62;
const CHEST_HEIGHT = 0.9;
const RAD2DEG = 180 / Math.PI;

function wrapPi(angle) {
  let a = (angle + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round4 = (v) => Math.round(v * 10000) / 10000;

/** Geometry from `me` ({pos, yaw, pitch}) to a target position. */
function geometry(me, targetPos) {
  const dx = targetPos.x - me.pos.x;
  const dz = targetPos.z - me.pos.z;
  const dy = targetPos.y + CHEST_HEIGHT - (me.pos.y + EYE_HEIGHT);
  const dist = Math.hypot(dx, dz);
  const relYaw = wrapPi(Math.atan2(-dx, -dz) - me.yaw);
  const pitchErr = Math.atan2(dy, dist) - me.pitch;
  return {
    dx,
    dy,
    dz,
    dist,
    dist3d: Math.hypot(dx, dy, dz),
    relYaw,
    pitchErr,
    angleDeg: Math.abs(relYaw) * RAD2DEG,
  };
}

/** World velocity -> components along the viewer's forward / right axes. */
function localVelocity(vel, yaw) {
  return {
    forward: -vel.x * Math.sin(yaw) - vel.z * Math.cos(yaw),
    right: vel.x * Math.cos(yaw) - vel.z * Math.sin(yaw),
  };
}

const NO_KIT = {
  selfBlock: 0,
  selfShieldCd: 0,
  tgtBlock: 0,
  tgtShieldCd: 0,
  weaponSlot: 0,
  chargeReady: 0,
  hasApple: 0,
  fall: 0,
  eating: 0,
};

/**
 * 20-dim observation (one tick; Python stacks 4 of them = 200 ms of history).
 * Identical for training and real-match play, so it only uses information that is also
 * available about a human opponent.
 */
function buildObs({ geo, hp, selfVy, onGround, cooldown, tvel, yaw, kit }) {
  const tv = localVelocity(tvel, yaw);
  const k = { ...NO_KIT, ...(kit || {}) };
  return [
    clamp(geo.dist / 10, 0, 3),
    Math.sin(geo.relYaw),
    Math.cos(geo.relYaw),
    clamp(geo.pitchErr / (Math.PI / 2), -2, 2),
    clamp(hp / 20, 0, 1),
    clamp(tv.forward * 5, -5, 5),
    clamp(tv.right * 5, -5, 5),
    clamp(selfVy * 3, -5, 5),
    onGround ? 1 : 0,
    clamp(cooldown, 0, 1),
    clamp(tvel.y * 3, -5, 5),
    // 1.21.11 kit: shield / axe / mace + wind charge / golden apple
    k.selfBlock ? 1 : 0,
    clamp(k.selfShieldCd, 0, 1),
    k.tgtBlock ? 1 : 0,
    clamp(k.tgtShieldCd, 0, 1),
    clamp(k.weaponSlot / 4, 0, 1),
    k.chargeReady ? 1 : 0,
    k.hasApple ? 1 : 0,
    clamp(k.fall / 5, 0, 2),
    k.eating ? 1 : 0,
  ].map(round4);
}

const zeroObs = (dim) => new Array(dim).fill(0);

/**
 * MultiDiscrete [fwd/back, strafe, jump, sprint, attack, yaw bin, pitch bin, block, item]
 * item: 0 none, 1 sword, 2 axe, 3 mace, 4 wind charge (thrown down), 5 golden apple.
 */
function decodeAction(a, env) {
  const act = Array.isArray(a) ? a : [];
  const yawBins = env.yaw_bins_deg;
  const pitchBins = env.pitch_bins_deg;
  const yawDeg = yawBins[act[5]] !== undefined ? yawBins[act[5]] : 0;
  const pitchDeg = pitchBins[act[6]] !== undefined ? pitchBins[act[6]] : 0;
  return {
    forward: act[0] === 1,
    back: act[0] === 2,
    left: act[1] === 1,
    right: act[1] === 2,
    jump: act[2] === 1,
    sprint: act[3] === 1,
    attack: act[4] === 1,
    dyaw: (yawDeg * Math.PI) / 180,
    dpitch: (pitchDeg * Math.PI) / 180,
    block: act[7] === 1,
    item: act[8] | 0,
  };
}

module.exports = {
  wrapPi,
  clamp,
  geometry,
  localVelocity,
  buildObs,
  zeroObs,
  decodeAction,
  EYE_HEIGHT,
  CHEST_HEIGHT,
};
