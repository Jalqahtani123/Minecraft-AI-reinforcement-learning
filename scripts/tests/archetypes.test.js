'use strict';
// Section 2: the 8 scripted pro archetypes of the LEARN 6/6 Pro League. Each controller is driven by a fake agent / target
// (no server, no mineflayer) and checked for its signature behaviour. Also: the Python league lists the same 8 names, and an
// arena switches Blue between the neural opponent and an archetype.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ARCHETYPES, ARCHETYPE_IDS, createArchetype, isArchetype, makeRng } = require('../../bot/archetypes');
const { Arena } = require('../../bot/arena');

const ROOT = path.join(__dirname, '..', '..');

/** A fighter at the origin facing -Z (yaw 0) and a target `dist` blocks straight ahead (optionally sliding). */
function scene(dist, opts = {}) {
  const me = { position: { x: 0, y: 64, z: 0 }, yaw: 0, pitch: 0, onGround: opts.onGround ?? true, velocity: { y: opts.vy ?? 0 } };
  const target = { username: 'Red_01', id: 7, position: { x: opts.tx ?? 0, y: 64, z: -dist } };
  const items = new Set(opts.items || ['sword']);
  const agent = {
    bot: { health: opts.hp ?? 20 },
    lastHurtAt: opts.hurtAt ?? -Infinity,
    entity: () => me,
    cooldownProgress: () => opts.charge ?? 1,
    targetCharge: () => opts.tcharge ?? 1,
    targetMissedRecently: () => (opts.whiffed ? 0.8 : 0),
    targetBlocking: () => !!opts.tBlocking,
    targetShieldCd: () => opts.tShieldCd ?? 0,
    targetHp: () => opts.thp ?? 20,
    has: (k) => items.has(k),
    hasShield: () => !!opts.shield,
  };
  return { me, target, agent };
}

test('eight archetypes, unique ids, all creatable, unknown ids refused', () => {
  assert.strictEqual(ARCHETYPES.length, 8);
  assert.deepStrictEqual(ARCHETYPE_IDS, [
    'Pro_WTap_Rusher', 'Pro_HitSelect_Baiter', 'Pro_Crit_JumpReset', 'Pro_Strafe_Mixup',
    'Pro_Shield_Axe_Breaker', 'Pro_Aggro_Punisher', 'Pro_Utility_Duelist', 'Pro_Adaptive_Hybrid',
  ]);
  for (const id of ARCHETYPE_IDS) {
    const c = createArchetype(id, { seed: 1 });
    const { agent, target } = scene(3);
    const out = c.next(agent, target, 1000);
    for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'attack', 'block']) assert.strictEqual(typeof out[k], 'boolean', `${id}.${k}`);
    assert.ok(Number.isInteger(out.item) && out.item >= 0 && out.item <= 9, id);
    assert.ok(!(out.forward && out.back) && !(out.left && out.right), `${id}: no opposite keys`);
  }
  assert.strictEqual(isArchetype('nope'), false);
  assert.throws(() => createArchetype('nope'), /unknown archetype/);
  const { agent } = scene(3);
  assert.deepStrictEqual(createArchetype('Pro_WTap_Rusher').next(agent, null), createArchetype('Pro_WTap_Rusher').next(agent, { position: null }), 'no target: neutral');
});

test('the Python Pro League lists the same 8 archetypes', () => {
  const py = fs.readFileSync(path.join(ROOT, 'rl', 'league.py'), 'utf8');
  const block = py.slice(py.indexOf('ARCHETYPE_IDS = ['), py.indexOf(']', py.indexOf('ARCHETYPE_IDS = [')));
  assert.deepStrictEqual([...block.matchAll(/"(Pro_\w+)"/g)].map((m) => m[1]), ARCHETYPE_IDS);
});

test('W-Tap Rusher: sprints in, swings fully charged in reach, lets go of W right after the hit', () => {
  const c = createArchetype('Pro_WTap_Rusher', { seed: 3 });
  const far = scene(6);
  const a = c.next(far.agent, far.target, 0);
  assert.ok(a.forward && a.sprint && !a.attack);
  const close = scene(2.9);
  assert.strictEqual(c.next(close.agent, close.target, 50).attack, true);
  const after = scene(2.9, { charge: 0.1 });
  const b = c.next(after.agent, after.target, 100);
  assert.ok(!b.forward && !b.sprint && !b.attack, 'W-tap tick');
  const weak = scene(2.9, { charge: 0.8 });
  assert.strictEqual(createArchetype('Pro_WTap_Rusher').next(weak.agent, weak.target, 0).attack, false, 'never an early swing');
});

test('Hit-Select Baiter: holds 2.9-3.2 blocks and only swings on an opening', () => {
  const c = createArchetype('Pro_HitSelect_Baiter', { seed: 5 });
  const close = scene(2.5);
  assert.strictEqual(c.next(close.agent, close.target, 0).back, true, 'too close: backs off');
  const out = scene(3.6);
  const o = createArchetype('Pro_HitSelect_Baiter', { seed: 5 }).next(out.agent, out.target, 0);
  assert.ok(o.forward && !o.attack, 'too far: steps in');
  const quiet = scene(3.0);
  const q = createArchetype('Pro_HitSelect_Baiter', { seed: 5 });
  q.next(quiet.agent, quiet.target, 0);
  assert.strictEqual(q.next(quiet.agent, quiet.target, 50).attack, false, 'no opening: no swing');
  const whiff = scene(3.0, { whiffed: true });
  const w = createArchetype('Pro_HitSelect_Baiter', { seed: 5 });
  w.next(whiff.agent, whiff.target, 0);
  assert.strictEqual(w.next(whiff.agent, whiff.target, 50).attack, true, 'punishes a whiff');
  const cd = scene(3.0, { tcharge: 0.3 });
  assert.strictEqual(createArchetype('Pro_HitSelect_Baiter', { seed: 5 }).next(cd.agent, cd.target, 0).attack, true, 'swings into the enemy cooldown');
});

test('Crit & Jump-Reset: jumps in when charged, swings only while falling, jump-resets knockback', () => {
  const c = createArchetype('Pro_Crit_JumpReset', { seed: 2 });
  const ground = scene(3.2);
  const j = c.next(ground.agent, ground.target, 0);
  assert.ok(j.jump && !j.attack, 'crit setup jump');
  const rising = scene(2.9, { onGround: false, vy: 0.3 });
  assert.strictEqual(c.next(rising.agent, rising.target, 100).attack, false, 'never on the way up');
  const falling = scene(2.9, { onGround: false, vy: -0.2 });
  assert.strictEqual(c.next(falling.agent, falling.target, 150).attack, true, 'falling crit');
  const hurt = scene(3.8, { hurtAt: 990, charge: 0.2 });
  assert.strictEqual(createArchetype('Pro_Crit_JumpReset').next(hurt.agent, hurt.target, 1000).jump, true, 'jump-reset');
});

test('Strafe Mix-up: A/D switches every 350-900 ms while keeping 2.8-3.0 blocks', () => {
  const c = createArchetype('Pro_Strafe_Mixup', { seed: 9 });
  const s = scene(2.9);
  const dirs = [];
  for (let t = 0; t <= 6000; t += 50) {
    const o = c.next(s.agent, s.target, t);
    dirs.push(o.left ? 'L' : o.right ? 'R' : '-');
    assert.ok(!o.forward && !o.back, 'inside the band');
  }
  const runs = dirs.join('').match(/L+|R+/g).slice(1, -1).map((r) => r.length * 50);
  assert.ok(runs.length >= 6, 'switches repeatedly');
  for (const ms of runs) assert.ok(ms >= 350 && ms <= 950, `run of ${ms} ms`);
});

test('Shield & Axe Breaker: axe out on a raised shield, sword back after the stun, blocks while recharging', () => {
  const c = createArchetype('Pro_Shield_Axe_Breaker', { seed: 4 });
  const raised = scene(2.9, { tBlocking: true, items: ['sword', 'axe'], charge: 0.6 });
  const a = c.next(raised.agent, raised.target, 0);
  assert.strictEqual(a.item, 2);
  assert.strictEqual(a.attack, true);
  const stunned = scene(2.9, { tShieldCd: 0.9, items: ['sword', 'axe'], charge: 0.1, shield: true });
  const b = c.next(stunned.agent, stunned.target, 50);
  assert.strictEqual(b.item, 1, 'back to the sword');
  assert.strictEqual(b.block, true, 'shield up while the sword recharges');
  const noAxe = scene(2.9, { tBlocking: true, items: ['sword'] });
  assert.notStrictEqual(createArchetype('Pro_Shield_Axe_Breaker').next(noAxe.agent, noAxe.target, 0).item, 2, 'no axe in the kit');
});

test('Aggro Punisher: cuts off a retreating (S-holding) player diagonally', () => {
  const c = createArchetype('Pro_Aggro_Punisher', { seed: 6 });
  const t0 = scene(3.0);
  c.next(t0.agent, t0.target, 0);
  let o;
  for (let k = 1; k <= 3; k++) {
    const s = scene(3.0 + 0.2 * k, { tx: 0.1 * k }); // backing away and sliding to our right
    o = c.next(s.agent, s.target, k * 50);
  }
  assert.ok(o.forward && o.sprint && o.right && !o.left, 'forward + strafe toward where they slide');
});

test('Utility Duelist: pearls in from far and eats out of range only with those items in the kit', () => {
  const far = scene(14, { items: ['sword', 'ender_pearl'] });
  assert.strictEqual(createArchetype('Pro_Utility_Duelist').next(far.agent, far.target, 0).item, 5);
  const bare = scene(14, { items: ['sword'] });
  assert.strictEqual(createArchetype('Pro_Utility_Duelist').next(bare.agent, bare.target, 0).item, 0, 'no pearl in the kit');
  const low = scene(7, { hp: 6, items: ['sword', 'golden_apple'] });
  assert.strictEqual(createArchetype('Pro_Utility_Duelist').next(low.agent, low.target, 0).item, 7);
});

test('Adaptive Hybrid: baiter when ahead on health, rusher when behind', () => {
  const c = createArchetype('Pro_Adaptive_Hybrid', { seed: 8 });
  const ahead = scene(5, { hp: 18, thp: 10 });
  c.next(ahead.agent, ahead.target, 0);
  assert.strictEqual(c.sub, 'baiter');
  const behind = scene(5, { hp: 8, thp: 16 });
  const o = c.next(behind.agent, behind.target, 50);
  assert.strictEqual(c.sub, 'rusher');
  assert.ok(o.sprint && o.forward);
});

test('seeded archetypes repeat exactly (gauntlet replays); unseeded ones use Math.random', () => {
  const run = () => {
    const c = createArchetype('Pro_Strafe_Mixup', { seed: 42 });
    const s = scene(2.9);
    return Array.from({ length: 80 }, (_, k) => JSON.stringify(c.next(s.agent, s.target, k * 50)));
  };
  assert.deepStrictEqual(run(), run());
  assert.strictEqual(makeRng(), Math.random);
});

test('an arena hands Blue to an archetype and back to the network', () => {
  const fake = { blue: [{}, {}], blueCtrl: null, archCtrls: [] };
  Arena.prototype.setBlueController.call(fake, 'Pro_Crit_JumpReset');
  assert.strictEqual(fake.blueCtrl, 'Pro_Crit_JumpReset');
  assert.strictEqual(fake.archCtrls.length, 2, 'one controller per Blue bot (2v2 in LEARN 6/6)');
  const first = fake.archCtrls[0];
  Arena.prototype.setBlueController.call(fake, 'Pro_Crit_JumpReset');
  assert.strictEqual(fake.archCtrls[0], first, 'the same archetype keeps its state');
  Arena.prototype.setBlueController.call(fake, 'bogus');
  assert.strictEqual(fake.blueCtrl, null);
  assert.deepStrictEqual(fake.archCtrls, []);
});
