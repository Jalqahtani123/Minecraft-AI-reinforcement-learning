'use strict';
// Section 1 "pro 1.21.11 combat": combo chains, forward pressure, empty jumps, strict falling crits, the crit timing assist rule,
// the Cooldown Sync Guard clock and the UHC / SMP / Mace kits. Pure logic: no server, no bots.
const test = require('node:test');
const assert = require('node:assert');
const { Mechanics, isCrit, shouldHoldForCrit } = require('../../bot/mechanics');
const { ServerClock } = require('../../bot/clock');
const { kitCommands, presetName, PRESETS, scanHotbarNames } = require('../../bot/kit');

const idle = { forward: false, back: false, left: false, right: false, jump: false, sprint: false };

test('combo chain: hits within 1.25 s count up, a gap or taking damage restarts the chain', () => {
  const m = new Mechanics();
  assert.strictEqual(m.onHit(1000, {}).combo, 1);
  assert.strictEqual(m.onHit(1600, {}).combo, 2);
  assert.strictEqual(m.onHit(2400, {}).combo, 3);
  assert.strictEqual(m.onHit(3300, {}).combo, 4);
  assert.strictEqual(m.onHit(4600, {}).combo, 1, '1.3 s gap');
  m.onHit(5000, {});
  m.onDamage(5200);
  assert.strictEqual(m.onHit(5500, {}).combo, 1, 'taking a hit breaks the chain');
});

test('forward pressure after a hit is paid once; holding S for 3 ticks is a retreat instead', () => {
  const m = new Mechanics();
  m.onHit(1000, {});
  assert.strictEqual(m.onControls(1050, { ...idle, forward: true }, { dist: 2.8 }).forward_pressure, true);
  assert.strictEqual(m.onControls(1100, { ...idle, forward: true }, { dist: 2.8 }).forward_pressure, false, 'once per hit');
  m.onHit(2000, {});
  const evs = [2050, 2100, 2150].map((t) => m.onControls(t, { ...idle, back: true }, { dist: 2.8 }));
  assert.deepStrictEqual(evs.map((e) => e.retreat), [false, false, true]);
  assert.strictEqual(m.onControls(2200, { ...idle, forward: true }, { dist: 2.8 }).forward_pressure, false, 'the window closed with the retreat');
  m.onHit(3000, {});
  assert.strictEqual(m.onControls(3700, { ...idle, forward: true }, { dist: 2.8 }).forward_pressure, false, 'after 600 ms it is not a reaction to the hit');
});

test('empty jumps: out of range (unless sprint-jumping in), and in range without a falling crit within 0.65 s', () => {
  const m = new Mechanics();
  m.onControls(0, idle, { onGround: true, dist: 8 });
  assert.strictEqual(m.onControls(50, { ...idle, jump: true }, { onGround: true, dist: 8 }).empty_jump, true, 'hopping around far away');
  const g = new Mechanics();
  g.onControls(0, idle, { onGround: true, dist: 8 });
  assert.strictEqual(g.onControls(50, { ...idle, jump: true, sprint: true, forward: true }, { onGround: true, dist: 7.8 }).empty_jump, false, 'a sprint-jump closing the gap is movement');
  const c = new Mechanics();
  c.onControls(0, { ...idle, jump: true }, { onGround: true, dist: 3 });
  c.onHit(400, { crit: true });
  assert.strictEqual(c.onControls(800, idle, { onGround: true, dist: 3 }).empty_jump, false, 'the jump became a crit');
  const w = new Mechanics();
  w.onControls(0, { ...idle, jump: true }, { onGround: true, dist: 3 });
  assert.strictEqual(w.onControls(400, idle, { onGround: false, dist: 3 }).empty_jump, false, 'still inside 0.65 s');
  assert.strictEqual(w.onControls(700, idle, { onGround: true, dist: 3 }).empty_jump, true, 'no crit followed');
  const r = new Mechanics();
  r.onDamage(1000);
  const ev = r.onControls(1100, { ...idle, jump: true }, { onGround: true, dist: 3, latencyMs: 50 });
  assert.strictEqual(ev.jump_reset, true, 'a jump-reset (window grows by the simulated ping)');
  assert.strictEqual(r.onControls(1900, idle, { onGround: true, dist: 3 }).empty_jump, false, 'a jump-reset is never an empty jump');
});

test('falling crits are strict: falling (never rising), off the ground, dry, fall distance, charge >= 0.90', () => {
  const ok = { onGround: false, vy: -0.2, fallDist: 0.4, inWater: false, charge: 0.95 };
  assert.strictEqual(isCrit(ok), true);
  assert.strictEqual(isCrit({ ...ok, vy: 0.1 }), false, 'rising');
  assert.strictEqual(isCrit({ ...ok, vy: -0.08 }), false, 'strictly below -0.08');
  assert.strictEqual(isCrit({ ...ok, onGround: true }), false);
  assert.strictEqual(isCrit({ ...ok, inWater: true }), false);
  assert.strictEqual(isCrit({ ...ok, fallDist: 0 }), false);
  assert.strictEqual(isCrit({ ...ok, charge: 0.85 }), false, 'a weak swing never crits');
  assert.strictEqual(isCrit({ onGround: false, vy: -0.2, fallDist: 0.4 }), true, 'older callers: full charge, dry');
  assert.strictEqual(shouldHoldForCrit({ onGround: false, vy: 0.3, charge: 1 }), true, 'rising: wait for the fall');
  assert.strictEqual(shouldHoldForCrit({ onGround: false, vy: -0.3, charge: 1 }), false, 'already falling: swing now');
  assert.strictEqual(shouldHoldForCrit({ onGround: true, vy: 0, charge: 1 }), false);
  assert.strictEqual(shouldHoldForCrit({ onGround: false, vy: 0.3, charge: 0.5 }), false, 'not charged: a crit is impossible anyway');
});

test('Cooldown Sync Guard: attack charge follows the server tick rate (announced, measured, lagging)', () => {
  const c = new ServerClock();
  assert.strictEqual(c.tps(0), 20, '20 TPS until the server says otherwise');
  assert.strictEqual(c.ticksSince(0, 625), 12.5, 'a sword charges in 625 ms at 20 TPS');
  c.onTickingState(100);
  assert.strictEqual(c.ticksSince(0, 125), 12.5, '5x faster server: 125 ms');
  for (let i = 0; i <= 5; i++) c.onTime(10000 + i * 1000, 1000 + i * 40); // the server only reaches 40 TPS
  assert.strictEqual(Math.round(c.tps(15000)), 40, 'lagging far behind its target: the measured rate wins');
  const m = new ServerClock();
  for (let i = 0; i <= 3; i++) m.onTime(i * 500, i * 10);
  assert.strictEqual(Math.round(m.tps(1500)), 20);
  m.onTickingState(20, true);
  assert.strictEqual(m.tps(1500), 0, 'frozen: no charge at all');
});

test('UHC / SMP / Mace kits: diamond armour, the right items, aliases and the mace in the axe slot', () => {
  for (const k of ['uhc', 'smp', 'mace']) assert.ok(PRESETS[k], k);
  assert.deepStrictEqual(['diamond', 'wind', 'smp', 'uhc'].map(presetName), ['uhc', 'mace', 'smp', 'uhc']);
  const uhc = kitCommands('@a', 'uhc').join('\n');
  assert.match(uhc, /diamond_sword/);
  assert.match(uhc, /diamond_axe/);
  assert.match(uhc, /minecraft:bow/);
  assert.match(uhc, /golden_apple 6/);
  assert.match(uhc, /armor\.chest with minecraft:diamond_chestplate/);
  assert.match(uhc, /weapon\.offhand with minecraft:shield/);
  const smp = kitCommands('@a', 'smp').join('\n');
  assert.match(smp, /ender_pearl 8/);
  assert.match(smp, /wind_charge 16/);
  const mace = kitCommands('@a', 'mace').join('\n');
  assert.match(mace, /hotbar\.1 with minecraft:mace/);
  assert.match(mace, /wind_charge 32/);
  assert.match(kitCommands('@a', 'sword').join('\n'), /iron_chestplate/, 'the classic kits keep iron');
  assert.strictEqual(scanHotbarNames(['diamond_sword', 'mace']).axe, 1, 'an external hotbar finds the mace');
});
