'use strict';
// Section 3 flow control: the adaptive Step-Ack tick pacer, the step-gap guard (keys released while PPO updates), the 3 s arena
// watchdog, the Auto Arena Optimizer hill-climber with soft arena parking, and the dashboard endpoints. Pure logic, no server.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Pacer, StepGapGuard, arenaVerdict } = require('../../bot/pacer');
const { ArenaOptimizer } = require('../../bot/optimizer');
const { Arena } = require('../../bot/arena');
const { Viewer } = require('../../bot/viewer');

const CONFIG = path.resolve(__dirname, '..', '..', 'config');
const DEF = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));

/** Feed one 2 s window of steps to the pacer and close it. */
function windowOf(p, t, { ackPct = 100, ms = 52, tps = null, steps = 40 } = {}) {
  for (let k = 0; k < steps; k++) p.record({ total: 100, acked: ackPct, ms, stepMs: 50 });
  return p.update(t, tps);
}

test('pacer presets: 1x = 20 TPS, 5x = 100 TPS, fixed rates never move', () => {
  const sent = [];
  const p = new Pacer(DEF.pacer, (r) => sent.push(r));
  assert.strictEqual(p.setPreset(1), 20);
  assert.strictEqual(p.setPreset(5), 100);
  assert.deepStrictEqual(sent, [20, 100]);
  p.update(0);
  for (let t = 2000; t <= 20000; t += 2000) windowOf(p, t, { ackPct: 50, ms: 400 });
  assert.strictEqual(p.rate, 100, 'fixed preset: no pacing');
  assert.throws(() => p.setPreset(10), /1, 5, 20 or max/);
  assert.throws(() => p.setPreset('fast'), /1, 5, 20 or max/);
});

test('pacer Max: climbs +20 TPS after two healthy windows, cuts x0.7 on lost acks, lag or a server that falls behind', () => {
  const sent = [];
  const p = new Pacer(DEF.pacer, (r) => sent.push(r));
  assert.strictEqual(p.setPreset('max'), 40);
  p.update(0);
  assert.strictEqual(windowOf(p, 2000), null, 'one healthy window is not enough');
  assert.strictEqual(windowOf(p, 4000), 60);
  windowOf(p, 6000);
  assert.strictEqual(windowOf(p, 8000), 80);
  assert.strictEqual(windowOf(p, 10000, { ackPct: 95 }), 56, 'acks under 97 %: multiplicative cut');
  windowOf(p, 12000);
  assert.strictEqual(windowOf(p, 14000), 76);
  assert.strictEqual(windowOf(p, 16000, { ms: 200 }), 53, 'step overruns by 150 ms: cut');
  assert.strictEqual(windowOf(p, 18000, { tps: 30 }), 37, 'the server only reaches 30 of 53 TPS: cut');
  assert.strictEqual(p.state().action, 'down');
  for (let t = 20000; t < 200000; t += 2000) windowOf(p, t, { tps: p.rate });
  assert.strictEqual(p.rate, 200, 'never above pacer.max_tps');
  for (let t = 200000; t < 240000; t += 2000) windowOf(p, t, { ackPct: 10 });
  assert.strictEqual(p.rate, 20, 'never below pacer.min_tps');
  assert.ok(sent.every((r) => r >= 20 && r <= 200));
  const st = p.state();
  assert.deepStrictEqual(Object.keys(st).sort(), ['ack_ms', 'ack_pct', 'action', 'lag_ms', 'lockstep', 'mode', 'mspt', 'mspt_source', 'preset', 'server_tps', 'speed_x', 'target_tps', 'ticks_per_step', 'tps']);
});

test('step-gap guard: keys are released once a gap passes 250 ms and the round clocks skip it', () => {
  const g = new StepGapGuard(250);
  assert.strictEqual(g.check(1000), false, 'no step yet');
  assert.strictEqual(g.onStep(1000), 0);
  assert.strictEqual(g.check(1200), false);
  assert.strictEqual(g.check(1300), true, 'PPO update: release');
  assert.strictEqual(g.check(1400), false, 'only once');
  assert.strictEqual(g.onStep(4000), 3000, 'the gap the stalemate clock must skip');
  assert.strictEqual(g.onStep(4050), 0);
  const a = Object.create(Arena.prototype);
  a.lastDamageAt = 10000;
  a.shiftClock(3000);
  assert.strictEqual(a.lastDamageAt, 13000);
});

test('3 s arena watchdog: reconnect a fighter that stays down, unstick a hung reset, leave parked arenas alone', () => {
  const up = { up: true, reconnecting: false, downSince: null };
  const down = (since) => ({ up: false, reconnecting: false, downSince: since });
  const base = { started: true, parked: false, resetting: false, resetSince: null };
  assert.deepStrictEqual(arenaVerdict({ ...base, agents: [up, down(0)] }, 2500), { reconnect: [], unstick: false });
  assert.deepStrictEqual(arenaVerdict({ ...base, agents: [up, down(0)] }, 3500).reconnect, [1]);
  assert.deepStrictEqual(arenaVerdict({ ...base, agents: [{ ...down(0), reconnecting: true }] }, 9000).reconnect, [], 'already reconnecting');
  assert.deepStrictEqual(arenaVerdict({ ...base, parked: true, agents: [down(0)] }, 9000).reconnect, []);
  assert.strictEqual(arenaVerdict({ ...base, resetting: true, resetSince: 0, agents: [up] }, 16000).unstick, true);
  assert.strictEqual(arenaVerdict({ ...base, resetting: true, resetSince: 0, agents: [up] }, 9000).unstick, false);
});

test('Auto Arena Optimizer: hill-climbs EQT inside 2-60 arenas (never past the connected ones) and settles near the peak', () => {
  assert.strictEqual(DEF.auto_optimize.max_arenas, 60);
  const o = new ArenaOptimizer(DEF.auto_optimize);
  assert.strictEqual(o.setEnabled(true, 20), 20, 'starts at the top: all 20 connected arenas (the ceiling is 60)');
  // a PC whose throughput saturates at 8 arenas: past that, lag makes swings early and EQT drops
  const eqt = (k) => ({ steps: 20 * Math.min(k, 8) * 15, swings: 100, valid: Math.round(100 * (k <= 8 ? 0.95 : Math.max(0.2, 0.95 - 0.12 * (k - 8)))) });
  let t = 0;
  o.update(t, 20);
  const seen = [];
  for (let w = 0; w < 30; w++) {
    const m = eqt(o.active);
    o.record(m.steps, m.swings, m.valid);
    t += 15000;
    o.update(t, 20);
    seen.push(o.active);
  }
  const tail = seen.slice(-10);
  assert.ok(tail.every((k) => k >= 4 && k <= 12), `settles around 8: ${tail}`);
  assert.strictEqual(o.state(20).best.active, 8);
  assert.ok(seen.every((k) => k >= 2 && k <= 20));
  assert.strictEqual(o.setEnabled(false, 20), null);
  assert.strictEqual(o.state(20).active, 20, 'off: every arena active');
  const few = new ArenaOptimizer(DEF.auto_optimize);
  assert.strictEqual(few.setEnabled(true, 3, 5), 3, 'never more than the connected arenas');
  const p = new ArenaOptimizer(DEF.auto_optimize);
  p.setEnabled(true, 20, 5);
  p.update(0, 20);
  p.record(1000, 10, 10);
  assert.strictEqual(p.update(15000, 20, true), null, 'a paused window is thrown away');
  assert.strictEqual(p.active, 5);
});

test('soft parking: the running round ends once as "parked", then filler ticks; unparking starts a fresh round', () => {
  const a = Object.create(Arena.prototype);
  Object.assign(a, { parked: false, parkNotice: false, needsReset: false, started: true, resetting: false, lastObs: new Map(), released: 0 });
  a.red = [{ username: 'Red_01', isUp: () => true }];
  a.blue = [{ username: 'Blue_01', isUp: () => true }];
  a.release = () => a.released++;
  a.setParked(true);
  assert.strictEqual(a.released, 1, 'keys released');
  const end = a.parkedResult();
  assert.strictEqual(end.done, true);
  assert.strictEqual(end.reason, 'parked');
  assert.strictEqual(end.winner, null);
  assert.ok(end.red[0].done && end.red[0].ready);
  const filler = a.parkedResult();
  assert.strictEqual(filler.ready, false);
  assert.strictEqual(filler.done, false);
  a.setParked(false);
  assert.strictEqual(a.needsReset, true, 'a fresh round when it comes back');
});

test('dashboard: /api/speed accepts 1, 5 and max; /api/arenas/auto saves auto_optimize.enabled and parks arenas', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-flow-'));
  const settingsFile = path.join(dir, 'settings.json');
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), settingsFile);
  const calls = [];
  const manager = {
    push: () => true, arenas: [], setKit() {}, count: 20, pacer: new Pacer(DEF.pacer),
    setSpeed: (p) => (calls.push(['speed', p]), { preset: p === 'max' ? 'max' : Number(p), tps: p === 'max' ? 40 : 20 * Number(p) }),
    setAutoOptimize: (on, start) => (calls.push(['auto', on, start]), { enabled: on, active: on ? start || 16 : 20, connected: 20, window_s: 15 }),
  };
  const cfg = { ...DEF, viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { settingsFile, rewardsFile: path.join(dir, 'rewards.json'), share: { pinHint: null }, access: { pin: '0000' } });
  let r = await viewer._post('/api/speed', { preset: 'max' }, {});
  assert.strictEqual(r.speed, 'max');
  assert.match(r.message, /adaptive Step-Ack pacing from 40 TPS \(up to 200/);
  r = await viewer._post('/api/speed', { preset: 5 }, {});
  assert.match(r.message, /speed 5x \(local server tick rate 100 TPS\)/);
  r = await viewer._post('/api/arenas/auto', { enabled: true, start: 5 }, {});
  assert.match(r.message, /Auto Arena Optimizer on: 5 of 20 arenas active/);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).auto_optimize.enabled, true);
  r = await viewer._post('/api/arenas/auto', { enabled: false }, {});
  assert.match(r.message, /off/);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).auto_optimize.enabled, false);
  assert.deepStrictEqual(calls, [['speed', 'max'], ['speed', 5], ['auto', true, 5], ['auto', false, null]]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the Speed control offers 1x / 5x / 20x / Max and an Auto toggle sits next to the Arenas dropdown', () => {
  const html = require('../../bot/ui/page');
  assert.match(html, /data-speed="1">1x<\/button><button type="button" data-speed="5">5x<\/button><button type="button" data-speed="20"[^>]*>20x<\/button><button type="button" data-speed="max">Max<\/button>/);
  assert.match(html, /id="arena-select"[\s\S]{0,2200}id="arena-inc"[\s\S]{0,160}id="btn-auto-arenas"/);
  assert.match(html, /id="t-pacer"/);
  assert.match(html, /id="t-optimizer"/);
});
