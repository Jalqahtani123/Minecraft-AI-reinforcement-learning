'use strict';
// Launcher "How many parallel arenas?" prompt, arena persistence, swing / pause rules.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { promptArenas, parseArenas } = require('../launcher');
const { persistArenaCount } = require('../../bot/counts');
const { Agent } = require('../../bot/agent');
const { Vec3 } = require('vec3');

const scripted = (answers) => {
  const asked = [];
  const ask = async (q, fallback) => (asked.push(q), answers.length ? answers.shift() : fallback);
  return { ask, asked };
};
const quiet = (fn) => async () => {
  const log = console.log;
  console.log = () => {};
  try {
    await fn();
  } finally {
    console.log = log;
  }
};

test('arena prompt: the exact question, Enter (blank) = 20', async () => {
  const { ask, asked } = scripted(['']);
  assert.strictEqual(await promptArenas(ask), 20);
  assert.strictEqual(asked[0], 'How many parallel arenas? (1-60, Enter = 20): ');
  assert.strictEqual(await promptArenas(scripted(['   ']).ask), 20);
});

test('arena prompt accepts 1..60 and re-asks on anything else', quiet(async () => {
  assert.strictEqual(await promptArenas(scripted(['1']).ask), 1);
  assert.strictEqual(await promptArenas(scripted(['60']).ask), 60);
  assert.strictEqual(await promptArenas(scripted(['37']).ask), 37);
  const { ask, asked } = scripted(['0', '61', '-3', '2.5', 'abc', '12abc', '8']);
  assert.strictEqual(await promptArenas(ask), 8);
  assert.strictEqual(asked.length, 7, 'every invalid answer asks again');
}));

test('--arenas on the command line is validated 1-60', () => {
  assert.strictEqual(parseArenas('45'), 45);
  assert.strictEqual(parseArenas(undefined), undefined);
  for (const bad of ['0', '61', 'x', '1.5']) assert.throws(() => parseArenas(bad), /1 to 60/);
});

test('the chosen arena count is saved to config/settings.json and nothing else changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-arenas-'));
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ parallel_arenas: 20, team_size: 3, kit: { preset: 'axe' } }));
  assert.strictEqual(persistArenaCount(35, file), 35);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { parallel_arenas: 35, team_size: 3, kit: { preset: 'axe' } });
  assert.throws(() => persistArenaCount(61, file), /1 to 60/);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).parallel_arenas, 35);
});

const fighter = (cfg) => {
  const a = new Agent('Red_01', cfg, 'TeamA');
  a.alive = true;
  a.connected = true;
  const calls = { swing: 0, attack: 0 };
  a.bot = {
    entity: { position: new Vec3(0, 100, 0), yaw: 0, pitch: 0, velocity: new Vec3(0, 0, 0), onGround: true },
    swingArm: () => calls.swing++,
    attack: () => calls.attack++,
    getControlState: () => false,
    setControlState() {},
    clearControlStates() {},
    deactivateItem() {},
  };
  return { a, calls };
};
const CFG = { combat: { reach: 3, hitbox_margin: 0.1, min_attack_cooldown: 0.88 }, aim: {}, mechanics: {} };

test('no swing, no missed-swing / early-swing event when no opponent is in melee range', () => {
  const { a, calls } = fighter(CFG);
  a._attack({ position: new Vec3(0, 100, 12), username: 'Blue_01' }, Date.now()); // 12 blocks away
  a._attack(null, Date.now()); // nobody at all
  assert.strictEqual(calls.swing + calls.attack, 0);
  assert.strictEqual(a.drain().swing, false);
  a._attack({ position: new Vec3(0, 100, 4.2), username: 'Blue_01' }, Date.now()); // 4.2 blocks and behind: the Smart Swing Gate holds it
  assert.strictEqual(a.drain().swing, false);
  assert.strictEqual(a.lastGate, 'out_of_reach');
  a._attack({ position: new Vec3(0, 100, 3.5), username: 'Blue_01' }, Date.now()); // inside the 3.65 reach but behind: off aim
  assert.strictEqual(a.drain().swing, false);
  assert.strictEqual(a.lastGate, 'off_aim');
  a._attack({ position: new Vec3(0, 100, -2.5), username: 'Blue_01' }, Date.now()); // in reach, in front: a real attempt
  assert.strictEqual(a.drain().swing, true);
  const legacy = fighter({ ...CFG, combat: { ...CFG.combat, smart_swing_gate: false } });
  legacy.a._attack({ position: new Vec3(0, 100, 3.5), username: 'Blue_01' }, Date.now()); // gate off: the old 4-block attempt rule
  assert.strictEqual(legacy.a.drain().swing, true);
});

test('a paused fighter ignores actions and drops anything queued', () => {
  const { a, calls } = fighter(CFG);
  a.pending.swing = true;
  a.pending.early_swing = true;
  a.setPaused(true);
  assert.strictEqual(a.drain().swing, false, 'queued swing dropped on pause');
  a.act({ attack: true }, { position: new Vec3(0, 100, 2), username: 'Blue_01' });
  assert.strictEqual(calls.swing + calls.attack, 0, 'no input while paused');
  assert.strictEqual(a.drain().swing, false);
  a.setPaused(false);
  assert.strictEqual(a.paused, false);
});

test('audit regression: --arenas accepts digits only (1e1 / 0x10 / 2.5 used to be accepted as 10 / 16 / error)', () => {
  for (const bad of ['1e1', '0x10', '2.5', '20abc', '0', '61', '-3', 'true', ' ']) assert.throws(() => parseArenas(bad), /whole number from 1 to 60/, bad);
  assert.strictEqual(parseArenas(' 7 '), 7);
  assert.strictEqual(parseArenas('60'), 60);
  assert.strictEqual(parseArenas(undefined), undefined);
});
