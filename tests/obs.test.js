'use strict';

const assert = require('assert');
const { load } = require('../bot/config');
const obs = require('../bot/obs');
const { Mannequin } = require('../bot/mannequin');
const { ScriptedFighter } = require('../bot/scripted');
const { validateCount, validateTeamSize } = require('../bot/counts');
const { teamNames, blankEvents } = require('../bot/arena');
const { playNames } = require('../bot/play');

const cfg = load();
const { geometry, buildObs, decodeAction, wrapPi, zeroObs, rayHitsAabb, lookDir, edgeDistance, OBS_FIELDS, OBS_DIM } = obs;

// ---- observation layout (Python reads env.obs_dim) ------------------------------------------
assert.strictEqual(OBS_DIM, 43);
assert.strictEqual(cfg.env.obs_dim, OBS_DIM);
assert.strictEqual(new Set(OBS_FIELDS).size, OBS_DIM, 'field names are unique');
for (const f of ['yaw_err', 'pitch_err', 'd_yaw', 'd_pitch', 't_v_forward', 't_v_right', 't_vy', 'dist', 'ray_on_hitbox']) {
  assert.ok(OBS_FIELDS.slice(0, 9).includes(f), `aim feature ${f} leads the observation`);
}
for (const f of ['allies_near', 'enemies_near', 'wind_ready', 'pearl_ready', 'web_ready', 'heal_ready', 'bow_ready', 't_blocking']) {
  assert.ok(OBS_FIELDS.includes(f), f);
}
assert.ok(!OBS_FIELDS.some((f) => /mace/.test(f)), 'no mace features');
assert.strictEqual(buildObs({}).length, OBS_DIM);
assert.ok(buildObs({}).every((v) => v === 0));
assert.strictEqual(zeroObs().length, OBS_DIM);
const o = buildObs({ allies_near: 3, enemies_near: 5, ray_on_hitbox: true, hp: 10, dist: 50 });
assert.strictEqual(o[OBS_FIELDS.indexOf('allies_near')], 0.3, 'nearby allies / 10');
assert.strictEqual(o[OBS_FIELDS.indexOf('enemies_near')], 0.5, 'nearby enemies / 10');
assert.strictEqual(o[OBS_FIELDS.indexOf('ray_on_hitbox')], 1);
assert.strictEqual(o[OBS_FIELDS.indexOf('hp')], 0.5);
assert.strictEqual(o[OBS_FIELDS.indexOf('dist')], 3, 'distance is clamped');
assert.ok(o.every((v) => Math.abs(v) <= 10), 'fits the Box(-10, 10) observation space');

// ---- geometry -------------------------------------------------------------------------------
const me = { pos: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 };
const ahead = geometry(me, { x: 0, y: 100, z: -5 });
assert.strictEqual(ahead.dist, 5);
assert.ok(Math.abs(ahead.relYaw) < 1e-9, 'target straight ahead (-Z) has zero relative yaw');
assert.ok(Math.abs(geometry(me, { x: 0, y: 100, z: 4 }).angleDeg - 180) < 1e-6);
assert.ok(Math.abs(geometry(me, { x: 3, y: 100, z: 0 }).angleDeg - 90) < 1e-6);
assert.ok(geometry(me, { x: 0, y: 103, z: -3 }).pitchErr > 0);
assert.ok(Math.abs(Math.abs(wrapPi(3 * Math.PI)) - Math.PI) < 1e-9);
const fwd = lookDir(0, 0);
assert.ok(Math.abs(fwd.z + 1) < 1e-9 && Math.abs(fwd.x) < 1e-9, 'yaw 0 looks toward -Z');

// ---- eye-level ray vs 0.6 x 1.8 hitbox -------------------------------------------------------
const eye = { x: 0, y: 101.62, z: 0 };
const hit = rayHitsAabb(eye, fwd, { x: 0, y: 100, z: -3 }, 3.0, 0.1);
assert.ok(hit !== null && Math.abs(hit - 2.6) < 1e-9, `hits the near face at 2.6 (got ${hit})`);
assert.strictEqual(rayHitsAabb(eye, fwd, { x: 1.0, y: 100, z: -2 }, 3.0, 0.1), null, 'beside the hitbox');
assert.strictEqual(rayHitsAabb(eye, fwd, { x: 0, y: 100, z: -4 }, 3.0, 0.1), null, 'out of 3.0 reach');
assert.strictEqual(rayHitsAabb(eye, lookDir(0, Math.PI / 2 - 0.01), { x: 0, y: 100, z: -2 }, 3.0, 0.1), null, 'looking up misses');
assert.ok(rayHitsAabb(eye, fwd, { x: 0.35, y: 100, z: -2 }, 3.0, 0.1) !== null, '0.1 margin widens the box');

// ---- actions ----------------------------------------------------------------------------------
assert.strictEqual(cfg.env.action_dims.length, 9);
assert.strictEqual(cfg.env.action_dims[5], cfg.env.yaw_bins_deg.length);
assert.strictEqual(cfg.env.action_dims[6], cfg.env.pitch_bins_deg.length);
assert.strictEqual(cfg.env.action_dims[8], 10, 'item head: keep + 9 kit items');
const d = decodeAction([1, 2, 1, 1, 1, 8, 0, 1, 4], cfg.env);
assert.ok(d.forward && !d.back && d.right && !d.left && d.jump && d.sprint && d.attack && d.block);
assert.strictEqual(d.item, 4);
assert.strictEqual(d.dyawDeg, 30);
assert.strictEqual(d.dpitchDeg, -12);
const idle = decodeAction([0, 0, 0, 0, 0, 4, 3, 0, 0], cfg.env);
assert.strictEqual(idle.dyawDeg, 0);
assert.strictEqual(idle.dpitchDeg, 0);
assert.deepStrictEqual(idle, obs.neutralControls());
assert.deepStrictEqual(decodeAction(null, cfg.env), obs.neutralControls(), 'missing action = neutral');

// ---- arena edge ---------------------------------------------------------------------------
assert.strictEqual(edgeDistance({ x: 0, z: 0 }, { x: 0, z: 0 }, 12), 1);
assert.strictEqual(edgeDistance({ x: 12, z: 3 }, { x: 0, z: 0 }, 12), 0);
assert.ok(edgeDistance({ x: 0, z: -15 }, { x: 0, z: 0 }, 12) < 0);

// ---- dummies --------------------------------------------------------------------------------
assert.ok(!Object.values(new Mannequin('stand').next()).some((v) => v === true));
assert.ok(new Mannequin('jump').next().jump);
const strafe = new Mannequin('strafe').next();
assert.ok(strafe.left !== strafe.right);
assert.strictEqual(new Mannequin('bogus').variant, 'stand');
const fakeAgent = {
  entity: () => ({ position: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 }),
  cooldownProgress: () => 1,
  hasShield: () => false,
  has: () => false,
  bot: { health: 20 },
};
let swung = false;
for (let i = 0; i < 40 && !swung; i++) swung = new ScriptedFighter().next(fakeAgent, { position: { x: 0, y: 100, z: -2.5 } }).attack;
assert.ok(swung, 'scripted bot swings when in reach, facing and charged');

// ---- arena counts, teams and names -----------------------------------------------------------
for (const n of [1, 4, 10, 20, 40]) assert.strictEqual(validateCount(n), n);
assert.throws(() => validateCount(0));
assert.throws(() => validateCount('abc'));
for (const n of [1, 2, 3, 5, 10]) assert.strictEqual(validateTeamSize(n), n);
assert.throws(() => validateTeamSize(0));
assert.throws(() => validateTeamSize(11));
assert.deepStrictEqual(teamNames('Red', 1, 1), ['Red_01']);
assert.deepStrictEqual(teamNames('Blue', 3, 2), ['Blue03_1', 'Blue03_2']);
assert.ok(teamNames('Red', 12, 10).every((n) => n.length <= 16), 'usernames fit 16 chars');
assert.deepStrictEqual(playNames('DriftAI', 3), ['DriftAI', 'DriftAI_2', 'DriftAI_3']);
const ev = blankEvents();
for (const k of ['hit', 'sprint_crit', 'w_tap_combo', 'jump_reset', 'hit_select', 'shield_disable', 'wind_play', 'smart_heal', 'wasted_heal', 'outnumbered_retreat', 'ring_out', 'win', 'death']) {
  assert.ok(k in ev, `event ${k}`);
}

console.log('obs.test.js passed');
