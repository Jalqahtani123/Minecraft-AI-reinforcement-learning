'use strict';
// Pitch tracking audit (the pitch head moves the crosshair freely across [-45, +45] degrees and beyond, with no pull back to
// the horizon between ticks; the observation carries the signed elevation error) and the anti-overfitting SparringNoise layer
// over the stage 3-6 scripted sparring bots (micro-strafes, variable sprint-reset timing, hops, direction reversals).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Vec3 } = require('vec3');
const { Agent } = require('../../bot/agent');
const O = require('../../bot/obs');
const { HumanAim } = require('../../bot/aim');
const { SparringNoise, noisyController, ScriptedFighter, Mannequin } = require('../../bot/opponents');
const { makeRng } = require('../../bot/archetypes');

const ROOT = path.resolve(__dirname, '..', '..');
const DEF = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'), 'utf8'));
const DEG = Math.PI / 180;

const pilot = () => {
  const a = new Agent('Red_01', DEF, 'TeamA');
  a.alive = true;
  a.connected = true;
  const ent = { position: new Vec3(0, 100, 0), yaw: 0, pitch: 0, velocity: new Vec3(0, 0, 0), onGround: true };
  a.bot = {
    entity: ent, health: 20, heldItem: null, inventory: { items: () => [], slots: [] },
    look: async () => {}, setControlState() {}, getControlState: () => false, clearControlStates() {}, deactivateItem() {}, swingArm() {}, attack() {},
  };
  let t = 0;
  a.now = () => (t += 50);
  return { a, ent };
};
const pitchAct = (bin) => O.decodeAction([0, 0, 0, 0, 0, 4, bin, 0, 0], DEF.env); // yaw bin 4 = 0 degrees

test('pitch audit: the pitch head reaches +45 and -45 degrees and holds there with a zero delta (no horizon pull)', () => {
  assert.deepStrictEqual(DEF.env.pitch_bins_deg, [-12, -4, -1, 0, 1, 4, 12]);
  const { a, ent } = pilot();
  let ticks = 0;
  while (ent.pitch < 45 * DEG && ticks < 40) {
    a.act(pitchAct(6), null);
    ticks++;
  }
  assert.ok(ent.pitch >= 45 * DEG, `reached +45 degrees in ${ticks} ticks`);
  assert.ok(ticks <= 8, 'a +12 degree bin climbs 45 degrees in a few ticks');
  a.aim.reset && a.aim.reset();
  const held = ent.pitch;
  for (let i = 0; i < 30; i++) a.act(pitchAct(3), null);
  assert.ok(ent.pitch >= held - 1e-9, 'a 0 degree pitch delta never drifts back toward 0');
  while (ent.pitch > -45 * DEG && ticks < 120) {
    a.act(pitchAct(0), null);
    ticks++;
  }
  assert.ok(ent.pitch <= -45 * DEG, 'reached -45 degrees');
  const low = ent.pitch;
  for (let i = 0; i < 30; i++) a.act(pitchAct(3), null);
  assert.ok(ent.pitch <= low + 1e-9, 'holds below the horizon too');
  assert.ok(Math.abs(ent.pitch) <= Math.PI / 2 + 1e-9, 'clamped to +-90 degrees only');
});

test('pitch audit: HumanAim passes every pitch delta through (no rest pitch, symmetric up / down)', () => {
  const aim = new HumanAim({});
  let up = 0;
  for (let i = 0; i < 20; i++) up += aim.step(0, 12).dpitch;
  const aim2 = new HumanAim({});
  let down = 0;
  for (let i = 0; i < 20; i++) down += aim2.step(0, -12).dpitch;
  assert.ok(up > 200 && down < -200, 'a held bin turns ~12 degrees per tick both ways');
  assert.ok(Math.abs(up + down) < 1, 'up and down are symmetric');
  let after = 0;
  for (let i = 0; i < 40; i++) after += aim.step(0, 0).dpitch;
  assert.ok(after >= 0, 'releasing the pitch head never turns back toward the horizon');
});

test('pitch audit: the observation carries the signed elevation error and its rate (enemy above = positive)', () => {
  const me = { pos: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 };
  const above = O.geometry(me, { x: 0, y: 103, z: -2.5 });
  const below = O.geometry(me, { x: 0, y: 97, z: -2.5 });
  assert.ok(above.pitchErr > 0 && above.dy > 0);
  assert.ok(below.pitchErr < 0 && below.dy < 0);
  const obsUp = O.buildObs({ pitch_err: above.pitchErr, d_pitch: 0.02 });
  const obsDown = O.buildObs({ pitch_err: below.pitchErr, d_pitch: -0.02 });
  assert.ok(obsUp[1] > 0 && obsDown[1] < 0, 'obs[1] pitch_err is signed');
  assert.ok(obsUp[3] > 0 && obsDown[3] < 0, 'obs[3] d_pitch is signed');
  assert.strictEqual(O.OBS_DIM, 43, 'no new field: the frozen 43 x 4 = 172 contract is untouched');
  // looking up at the enemy brings the error back to 0 (no clamp below 45 degrees)
  const lookUp = O.geometry({ ...me, pitch: above.pitchErr }, { x: 0, y: 103, z: -2.5 });
  assert.ok(Math.abs(lookUp.pitchErr) < 1e-9);
});

test('SparringNoise: micro-strafes, variable 1-4 tick sprint resets, 1.2-3.5 s hops and reversals; aim and clicks untouched', () => {
  const n = new SparringNoise(makeRng(42));
  const wtaps = [];
  let lastHop = null;
  const hopGaps = [];
  let forwardRuns = 0;
  for (let t = 0; t < 2000; t++) {
    const c = { forward: true, back: false, left: false, right: false, jump: false, sprint: true, attack: t % 13 === 0, dyawDeg: 7, dpitchDeg: -3, block: false, item: 0 };
    const before = n.wtap;
    const out = n.apply(c);
    assert.strictEqual(out.dyawDeg, 7);
    assert.strictEqual(out.dpitchDeg, -3);
    assert.strictEqual(out.attack, t % 13 === 0);
    if (c.attack && n.wtap > 0 && n.wtap !== before - 1) wtaps.push(n.wtap);
    if (out.jump) {
      if (lastHop !== null) hopGaps.push(t - lastHop);
      lastHop = t;
    }
    if (out.forward) forwardRuns++;
  }
  assert.ok(n.stats.micro > 60, `micro-strafes: ${n.stats.micro}`);
  assert.ok(n.stats.reverse > 10, `reversals: ${n.stats.reverse}`);
  assert.ok(n.stats.hop > 25, `hops: ${n.stats.hop}`);
  assert.ok(hopGaps.every((g) => g >= 24 && g <= 70), 'hops every 1.2-3.5 s');
  assert.ok(new Set(wtaps).size >= 3 && wtaps.every((w) => w >= 1 && w <= 4), `variable sprint reset lengths: ${[...new Set(wtaps)]}`);
  assert.ok(forwardRuns > 1000 && forwardRuns < 2000, 'mostly still pressing forward');
  const same = new SparringNoise(makeRng(42));
  const again = new SparringNoise(makeRng(42));
  for (let t = 0; t < 200; t++) assert.deepStrictEqual(same.apply({ forward: true }), again.apply({ forward: true }), 'repeatable with a seed');
});

test('SparringNoise applies to the stage 3-6 scripted sparring bots only', () => {
  assert.strictEqual(noisyController('mannequin', 'jump', null), true, 'stage 3 jump dummy');
  assert.strictEqual(noisyController('scripted', 'stand', null), true, 'stage 4 ScriptedFighter');
  assert.strictEqual(noisyController('selfplay', 'stand', 'Pro_Strafe_Mixup'), true, 'stage 5-6 pinned pro archetypes / league');
  assert.strictEqual(noisyController('selfplay', 'stand', 'scripted'), true);
  assert.strictEqual(noisyController('scripted', 'spar', null), false, 'LEARN 1/6 partner stays calm');
  assert.strictEqual(noisyController('mannequin', 'strafe', null), false, 'stage 2 strafing dummy unchanged');
  assert.strictEqual(noisyController('selfplay', 'stand', null), false, 'the neural opponent is never altered');
  assert.strictEqual(DEF.curriculum.sparring_noise, true);
  // the noise rides on the real controllers' output
  const m = new Mannequin('jump');
  const out = new SparringNoise(makeRng(1)).apply(m.next());
  assert.strictEqual(out.jump, true);
  assert.ok(typeof new ScriptedFighter().next === 'function');
  const arena = fs.readFileSync(path.join(ROOT, 'bot', 'arena.js'), 'utf8');
  assert.match(arena, /this\.sparringNoise && this\.noise\[k\] && noisyController\(this\.mode, this\.variant, this\.blueCtrl\)/);
  const mgr = fs.readFileSync(path.join(ROOT, 'bot', 'manager.js'), 'utf8');
  assert.match(mgr, /!this\.evaluating && \(this\.ctrlSeed === null/, 'off for the gauntlet / tournament / fixed-seed benchmark');
});
