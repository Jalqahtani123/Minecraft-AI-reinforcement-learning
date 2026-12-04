'use strict';

const assert = require('assert');
const { load } = require('../bot/config');
const { geometry, buildObs, decodeAction, wrapPi, zeroObs } = require('../bot/obs');
const { Mannequin } = require('../bot/mannequin');
const { ScriptedFighter } = require('../bot/scripted');
const { kitCommands, restockCommands, HOTBAR } = require('../bot/kit');
const { rewardFlashes } = require('../bot/flashes');
const { validateCount } = require('../bot/counts');

const cfg = load();
const base = { hp: 20, selfVy: 0, onGround: true, cooldown: 1, tvel: { x: 0, y: 0, z: 0 }, yaw: 0 };

// Observation length matches config (Python side reads the same value).
const geo = geometry({ pos: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 }, { x: 0, y: 100, z: -5 });
assert.strictEqual(geo.dist, 5);
assert.ok(Math.abs(geo.relYaw) < 1e-9, 'target straight ahead (-Z) has zero relative yaw');
const obs = buildObs({ geo, ...base });
assert.strictEqual(obs.length, cfg.env.obs_dim);
assert.strictEqual(zeroObs(cfg.env.obs_dim).length, cfg.env.obs_dim);

// Kit dims land in the right slots.
const kobs = buildObs({
  geo,
  ...base,
  kit: { selfBlock: true, tgtBlock: true, tgtShieldCd: 0.5, weaponSlot: 2, chargeReady: true, hasApple: true, fall: 2.5, eating: true },
});
assert.strictEqual(kobs.length, cfg.env.obs_dim);
assert.deepStrictEqual([kobs[11], kobs[13], kobs[14], kobs[15], kobs[16], kobs[17], kobs[18], kobs[19]], [1, 1, 0.5, 0.5, 1, 1, 0.5, 1]);

// Geometry sanity.
const behind = geometry({ pos: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 }, { x: 0, y: 100, z: 4 });
assert.ok(Math.abs(behind.angleDeg - 180) < 1e-6);
const right = geometry({ pos: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 }, { x: 3, y: 100, z: 0 });
assert.ok(Math.abs(right.angleDeg - 90) < 1e-6);
const above = geometry({ pos: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 }, { x: 0, y: 103, z: -3 });
assert.ok(above.pitchErr > 0);
assert.ok(Math.abs(Math.abs(wrapPi(3 * Math.PI)) - Math.PI) < 1e-9);

// Action decoding (9 discrete dims).
assert.strictEqual(cfg.env.action_dims.length, 9);
assert.strictEqual(cfg.env.action_dims[5], cfg.env.yaw_bins_deg.length);
assert.strictEqual(cfg.env.action_dims[6], cfg.env.pitch_bins_deg.length);
const d = decodeAction([1, 2, 1, 1, 1, 6, 0, 1, 4], cfg.env);
assert.ok(d.forward && !d.back && d.right && !d.left && d.jump && d.sprint && d.attack && d.block);
assert.strictEqual(d.item, 4);
assert.ok(d.dyaw > 0 && d.dpitch < 0);
const idle = decodeAction([0, 0, 0, 0, 0, 3, 2, 0, 0], cfg.env);
assert.strictEqual(idle.dyaw, 0);
assert.strictEqual(idle.dpitch, 0);
assert.ok(!idle.forward && !idle.attack && !idle.block && idle.item === 0);

// Mannequin variants and scripted fighter.
assert.ok(!Object.values(new Mannequin('stand').next()).some((v) => v === true));
assert.ok(new Mannequin('jump').next().jump);
const c = new Mannequin('strafe').next();
assert.ok(c.left !== c.right);
assert.strictEqual(new Mannequin('bogus').variant, 'stand');
const fighter = new ScriptedFighter();
const fakeAgent = {
  entity: () => ({ position: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 }),
  cooldownProgress: () => 1,
};
const sc = fighter.next(fakeAgent, { position: { x: 0, y: 100, z: -2.5 } });
assert.ok(sc.attack, 'scripted bot swings when in reach, facing and charged');

// Kit provisioning.
const kit = kitCommands('Red_01');
assert.ok(kit.some((x) => x.includes('minecraft:mace')) && kit.some((x) => x.includes('weapon.offhand')));
assert.ok(kit.some((x) => x.includes('minecraft:wind_charge')) && kit.some((x) => x.includes('minecraft:golden_apple')));
assert.strictEqual(HOTBAR.mace, 2);
assert.strictEqual(restockCommands('x', { needApples: false, needCharges: false }).length, 0);

// HUD reward flashes.
const fl = rewardFlashes({ hit: true, crit: true, damage_taken: 1, miss: false, kill: true });
assert.deepStrictEqual(fl.map((f) => f.label), ['CRIT', 'KILL', 'HURT']);
assert.strictEqual(fl[0].delta, 5);
assert.ok(fl[2].delta < 0);

// Dynamic arena counts: any N >= 1, Arena01..Arena<N> spaced 500 apart.
for (const n of [1, 4, 10, 20, 40]) assert.strictEqual(validateCount(n), n);
assert.throws(() => validateCount(0));
assert.throws(() => validateCount('abc'));
const xs = Array.from({ length: 40 }, (_, i) => cfg.arenas.origin.x + i * cfg.arenas.spacing);
assert.strictEqual(xs[39] - xs[0], 39 * 500);

console.log('obs.test.js passed');
