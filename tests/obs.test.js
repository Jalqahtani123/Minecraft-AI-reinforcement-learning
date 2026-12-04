'use strict';

const assert = require('assert');
const { load } = require('../bot/config');
const { geometry, buildObs, decodeAction, wrapPi, zeroObs } = require('../bot/obs');
const { Mannequin } = require('../bot/mannequin');

const cfg = load();

// Observation length matches config (Python side reads the same value).
const geo = geometry({ pos: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 }, { x: 0, y: 100, z: -5 });
assert.strictEqual(geo.dist, 5);
assert.ok(Math.abs(geo.relYaw) < 1e-9, 'target straight ahead (-Z) has zero relative yaw');
assert.ok(geo.angleDeg < 1e-6);
const obs = buildObs({
  geo,
  hp: 20,
  selfVy: 0,
  onGround: true,
  cooldown: 1,
  tvel: { x: 0, y: 0, z: 0 },
  yaw: 0,
});
assert.strictEqual(obs.length, cfg.env.obs_dim);
assert.strictEqual(zeroObs(cfg.env.obs_dim).length, cfg.env.obs_dim);

// Target directly behind -> facing away by 180 degrees.
const behind = geometry({ pos: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 }, { x: 0, y: 100, z: 4 });
assert.ok(Math.abs(behind.angleDeg - 180) < 1e-6);

// Target to the +X side while facing -Z is on the right: relYaw is negative in mineflayer.
const right = geometry({ pos: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 }, { x: 3, y: 100, z: 0 });
assert.ok(Math.abs(right.angleDeg - 90) < 1e-6);

// Looking up at a higher target gives a positive pitch error.
const above = geometry({ pos: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 }, { x: 0, y: 103, z: -3 });
assert.ok(above.pitchErr > 0);

assert.ok(Math.abs(wrapPi(3 * Math.PI) - Math.PI) < 1e-9 || Math.abs(wrapPi(3 * Math.PI) + Math.PI) < 1e-9);

// Action decoding.
const d = decodeAction([1, 2, 1, 1, 1, 6, 0], cfg.env);
assert.ok(d.forward && !d.back && d.right && !d.left && d.jump && d.sprint && d.attack);
assert.ok(d.dyaw > 0 && d.dpitch < 0);
const idle = decodeAction([0, 0, 0, 0, 0, 3, 2], cfg.env);
assert.strictEqual(idle.dyaw, 0);
assert.strictEqual(idle.dpitch, 0);
assert.ok(!idle.forward && !idle.attack);
assert.strictEqual(cfg.env.action_dims.length, 7);
assert.strictEqual(cfg.env.action_dims[5], cfg.env.yaw_bins_deg.length);
assert.strictEqual(cfg.env.action_dims[6], cfg.env.pitch_bins_deg.length);

// Mannequin variants.
const stand = new Mannequin('stand');
assert.ok(!Object.values(stand.next()).some((v) => v === true));
assert.ok(new Mannequin('jump').next().jump);
const strafe = new Mannequin('strafe');
const c = strafe.next();
assert.ok(c.left !== c.right, 'strafing mannequin moves sideways');
assert.strictEqual(new Mannequin('bogus').variant, 'stand');

// Arena layout: 20 arenas, 500 blocks apart.
const xs = Array.from({ length: cfg.arenas.count }, (_, i) => cfg.arenas.origin.x + i * cfg.arenas.spacing);
assert.strictEqual(xs.length, 20);
assert.strictEqual(xs[1] - xs[0], 500);

console.log('obs.test.js passed');
