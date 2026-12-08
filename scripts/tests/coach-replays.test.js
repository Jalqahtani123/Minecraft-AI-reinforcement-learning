'use strict';
// Section 6: the Live AI Combat Coach (last 100 engagements, 1-click fixes), the Replay Studio recorder (last 25 1v1 Match /
// Fight Bot duels, in memory), Clone Brain, Compare Brains, the training-history charts and the bottom safe area.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Coach } = require('../../bot/coach');
const { ReplayRecorder, packKeys, unpackKeys } = require('../../bot/replays');
const { Viewer } = require('../../bot/viewer');
const { Models } = require('../../bot/models');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG = path.join(ROOT, 'config');
const html = require('../../bot/ui/page');
const css = require('../../bot/ui/style');
const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');

// ---- Coach ------------------------------------------------------------------------------------------------
const arena = (index) => ({ index });
function round(coach, a, steps, winner = 'red') {
  steps.forEach((ev, n) => {
    const done = n === steps.length - 1;
    coach.record([a], [{ ready: true, done, winner: done ? winner : null, red: [{ events: ev.red || {} }], blue: [{ events: ev.blue || {} }] }]);
  });
}

test('the coach turns finished rounds into engagements and keeps only the last 100', () => {
  const c = new Coach();
  const a = arena(1);
  for (let k = 0; k < 120; k++) {
    round(c, a, [
      { red: { swing: true, charge: 1, hit: true, combo: 1 }, blue: { damage_taken: 4 } },
      { red: { swing: true, hit: true, combo: 2, falling_crit: true }, blue: { damage_taken: 5 } },
      { red: { damage_taken: 2 } },
    ], k % 4 === 0 ? 'blue' : 'red');
  }
  const m = c.metrics();
  assert.strictEqual(m.engagements, 100);
  assert.strictEqual(m.hit_pct, 100);
  assert.strictEqual(m.crit_pct, 50);
  assert.strictEqual(m.avg_combo, 2);
  assert.strictEqual(m.win_pct, 75);
  assert.strictEqual(m.damage_ratio, 4.5);
  assert.deepStrictEqual(c.findings({ rewards: {} }), [], 'a healthy learner: no findings');
  c.record([a], [{ ready: true, done: true, reason: 'parked', red: [], blue: [] }]);
  assert.strictEqual(c.metrics().engagements, 100, 'a parked arena is no engagement');
});

test('early swings, retreat bias and low crit conversion each get a 1-click fix', () => {
  const c = new Coach();
  const a = arena(2);
  for (let k = 0; k < 25; k++) {
    round(c, a, [
      { red: { swing: true, early_swing: true } },
      { red: { swing: true, early_swing: true } },
      { red: { swing: true, hit: true, combo: 1, retreat: true }, blue: { damage_taken: 3 } },
      { red: { swing: true, hit: true, combo: 1, retreat: true }, blue: { damage_taken: 3 } },
      { red: { swing: true, hit: true, combo: 1, forward_pressure: true, empty_jump: true }, blue: { damage_taken: 3 } },
    ]);
  }
  const rewards = { early_swing_penalty: -0.28, forward_pressure_bonus: 0.35, falling_crit_bonus: 1.8, empty_jump_penalty: -0.1 };
  const f = Object.fromEntries(c.findings({ rewards }).map((x) => [x.id, x]));
  assert.deepStrictEqual(Object.keys(f).sort(), ['crit_conversion', 'early_swing', 'retreat_bias']);
  assert.deepStrictEqual(f.early_swing.fix.rewards, { early_swing_penalty: -0.3 });
  assert.strictEqual(f.early_swing.severity, 'high', '40 % early swings');
  assert.deepStrictEqual(f.retreat_bias.fix.rewards, { forward_pressure_bonus: 0.53 });
  // root cause: the brain jumps (25 empty jumps) but its swings come early -> gentle -0.06 jump cost, +0.5 crit, 0.92 charge
  assert.strictEqual(f.crit_conversion.cause, 'early_air_swing');
  assert.deepStrictEqual(f.crit_conversion.fix.rewards, { falling_crit_bonus: 2.3, empty_jump_penalty: -0.06 });
  assert.deepStrictEqual(f.crit_conversion.fix.settings, { combat: { min_attack_charge: 0.92 } });
  const done = Object.fromEntries(c.findings({ rewards: { ...rewards, early_swing_penalty: -0.4 } }).map((x) => [x.id, x]));
  assert.strictEqual(done.early_swing.fix, null, 'already -0.30 or stronger: nothing to apply');
  assert.match(done.early_swing.applied, /already/);
});

test('tick jitter at 20+ arenas suggests the Auto Arena Optimizer at 5 arenas', () => {
  const c = new Coach();
  const jitter = { arenas: 20, pacer: { ack_pct: 91.5, lag_ms: 140 }, optimizer: { enabled: false } };
  const [f] = c.findings(jitter);
  assert.strictEqual(f.id, 'tick_jitter');
  assert.deepStrictEqual(f.fix.auto_optimize, { enabled: true, start: 5 });
  assert.deepStrictEqual(c.findings({ ...jitter, arenas: 12 }), [], 'below 20 arenas: not the coach\'s call');
  assert.deepStrictEqual(c.findings({ ...jitter, optimizer: { enabled: true } }), [], 'already optimising');
  assert.deepStrictEqual(c.findings({ ...jitter, pacer: { ack_pct: 100, lag_ms: 4 } }), [], 'healthy steps');
});

function viewerSetup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-coach-'));
  const settingsFile = path.join(dir, 'settings.json');
  const rewardsFile = path.join(dir, 'rewards.json');
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), settingsFile);
  fs.copyFileSync(path.join(CONFIG, 'rewards.default.json'), rewardsFile);
  const models = path.join(dir, 'models');
  fs.mkdirSync(models);
  const opt = [];
  const manager = {
    push: () => true, arenas: new Array(20).fill(0).map((_, i) => ({ index: i + 1, isReady: () => true })), setKit() {}, mode: 'selfplay',
    coach: new Coach(), replays: new ReplayRecorder(),
    optimizer: { state: (n) => ({ enabled: false, active: n, connected: n }) },
    setAutoOptimize: (on, start) => (opt.push([on, start]), { enabled: on, active: start, connected: 20, window_s: 15 }),
  };
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { settingsFile, rewardsFile, share: { pinHint: null }, access: { pin: '0000' }, models: new Models(cfg, models) });
  return { dir, viewer, manager, opt, rewardsFile, settingsFile, models };
}

test('POST /api/coach/fix writes config/rewards.json (never a brain) and starts a fresh window', async () => {
  const s = viewerSetup();
  for (let k = 0; k < 25; k++) {
    round(s.manager.coach, arena(1), [{ red: { swing: true, early_swing: true } }, { red: { swing: true, early_swing: true } }, { red: { swing: true, hit: true } }]);
  }
  const before = s.viewer.coachState();
  assert.ok(before.findings.some((f) => f.id === 'early_swing'));
  const r = await s.viewer._post('/api/coach/fix', { id: 'early_swing' }, {});
  assert.match(r.message, /early-swing penalty to -0.30/);
  assert.strictEqual(JSON.parse(fs.readFileSync(s.rewardsFile, 'utf8')).early_swing_penalty, -0.3);
  assert.strictEqual(s.manager.coach.metrics().engagements, 0, 're-measured from scratch');
  await assert.rejects(s.viewer._post('/api/coach/fix', { id: 'early_swing' }, {}), /no longer active/);
  assert.deepStrictEqual(fs.readdirSync(s.models), [], 'no brain folder touched');
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('the tick-jitter fix turns the Auto Arena Optimizer on at 5 arenas and saves it', async () => {
  const s = viewerSetup();
  s.viewer.setInfo({ pacer: { ack_pct: 90, lag_ms: 150 } });
  const r = await s.viewer._post('/api/coach/fix', { id: 'tick_jitter' }, {});
  assert.deepStrictEqual(s.opt, [[true, 5]]);
  assert.match(r.message, /Auto Arena Optimizer on: 5 of 20 arenas/);
  assert.strictEqual(JSON.parse(fs.readFileSync(s.settingsFile, 'utf8')).auto_optimize.enabled, true);
  fs.rmSync(s.dir, { recursive: true, force: true });
});

// ---- Replay Studio ----------------------------------------------------------------------------------------
const fighter = (name, team, x, hp, keys = {}) => ({ name, team, x, y: 64, z: 0, yaw: 0.5, pitch: 0, hp, keys, cooldown: 1, blocking: false, eliminated: false });

test('keys pack into one number per fighter and back', () => {
  const k = { w: true, a: false, s: false, d: true, sprint: true, jump: false, lmb: true, rmb: false };
  assert.deepStrictEqual(unpackKeys(packKeys(k)), k);
  assert.strictEqual(packKeys(null), 0);
});

test('a duel records positions, HP, keys and damage / reward tags, and closes on the round end', () => {
  const rec = new ReplayRecorder({ min_frames: 3 });
  rec.step('match', [fighter('PvpRed1', 'TeamA', 0, 20)]); // alone: nothing to record yet
  assert.strictEqual(rec.recording(), null);
  rec.step('match', [fighter('PvpRed1', 'TeamA', 0, 20, { w: true, sprint: true }), fighter('PvpBlue1', 'TeamB', 3, 20)]);
  rec.step('match', [fighter('PvpRed1', 'TeamA', 0.5, 20, { lmb: true }), fighter('PvpBlue1', 'TeamB', 3, 16.5)], [{ name: 'PvpRed1', label: 'HIT', delta: 1.6 }]);
  rec.step('match', [fighter('PvpRed1', 'TeamA', 1, 20), fighter('PvpBlue1', 'TeamB', 3.2, 16.5)]);
  const rep = rec.finish('win', 'red');
  assert.ok(rep);
  assert.deepStrictEqual(rep.names, ['PvpRed1', 'PvpBlue1']);
  assert.deepStrictEqual(rep.teams, ['TeamA', 'TeamB']);
  assert.strictEqual(rep.frames.length, 3);
  assert.deepStrictEqual(unpackKeys(rep.frames[0].f[0][6]), { w: true, a: false, s: false, d: false, sprint: true, jump: false, lmb: false, rmb: false });
  const tags = rep.frames[1].tags;
  assert.deepStrictEqual(tags.find((t) => t.kind === 'dmg'), { i: 1, kind: 'dmg', label: '-3.5', delta: -3.5 });
  assert.deepStrictEqual(tags.find((t) => t.kind === 'reward'), { i: 0, kind: 'reward', label: 'HIT', delta: 1.6 });
  assert.deepStrictEqual(rep.damage, { PvpBlue1: 3.5 });
  assert.strictEqual(rep.winner, 'red');
  assert.strictEqual(rec.list()[0].id, rep.id);
  assert.strictEqual(rec.get(rep.id), rep);
  assert.strictEqual(rec.get('nope'), null);
});

test('only the last 25 duels are kept; short scraps are dropped; long duels split at max_frames', () => {
  const rec = new ReplayRecorder({ min_frames: 2, max_frames: 5 });
  for (let k = 0; k < 30; k++) {
    for (let n = 0; n < 3; n++) rec.step('match', [fighter('A', 'TeamA', n, 20), fighter('B', 'TeamB', 3, 20)]);
    rec.finish('win', 'red');
  }
  assert.strictEqual(rec.list().length, 25);
  rec.step('match', [fighter('A', 'TeamA', 0, 20), fighter('B', 'TeamB', 3, 20)]);
  assert.strictEqual(rec.finish('stopped'), null, 'one frame is not a duel');
  for (let n = 0; n < 7; n++) rec.step('fight', [fighter('Bot', 'TeamA', n, 20), fighter('Steve', 'TeamB', 3, null)]);
  assert.strictEqual(rec.list()[0].reason, 'time', 'split at max_frames');
  assert.strictEqual(rec.list()[0].frames, 5);
});

test('Fight Bot: a duel ends when the bot goes down', () => {
  const rec = new ReplayRecorder({ min_frames: 2 });
  rec.step('fight', [fighter('MC-RL-bot', 'TeamA', 0, 20), fighter('Steve', 'TeamB', 2, null)], null, { server: true });
  rec.step('fight', [fighter('MC-RL-bot', 'TeamA', 0, 6), fighter('Steve', 'TeamB', 2, null)], null, { server: true });
  rec.step('fight', [fighter('MC-RL-bot', 'TeamA', 0, 0), fighter('Steve', 'TeamB', 2, null)], null, { server: true });
  const [r] = rec.list();
  assert.strictEqual(r.label, 'Fight Bot');
  assert.strictEqual(r.reason, 'down');
  assert.strictEqual(r.winner, 'blue');
  assert.strictEqual(rec.recording(), null);
});

test('the manager feeds training rounds to the coach and duels to the replay recorder', () => {
  const { Manager } = require('../../bot/manager');
  const m = Object.create(Manager.prototype);
  m.coach = new Coach();
  m.replays = new ReplayRecorder({ min_frames: 1 });
  m.viewer = { info: { match: { red: { brain: 'pro' }, blue: { brain: 'standing_dummy' } } }, stepTags: () => [{ name: 'PvpRed1', label: 'HIT', delta: 1 }] };
  m.evaluating = false;
  const a = { index: 1, telemetry: () => [fighter('PvpRed1', 'TeamA', 0, 20), fighter('PvpBlue1', 'TeamB', 2, 20)] };
  m.arenas = [a];
  m.mode = 'selfplay';
  m._record([{ ready: true, done: true, winner: 'red', red: [{ events: { swing: true } }], blue: [] }]);
  assert.strictEqual(m.coach.metrics().engagements, 1);
  assert.strictEqual(m.replays.recording(), null, 'training is not recorded as a replay');
  m.evaluating = true; // the Pro Gauntlet: neither
  m._record([{ ready: true, done: true, winner: 'red', red: [], blue: [] }]);
  assert.strictEqual(m.coach.metrics().engagements, 1);
  m.evaluating = false;
  m.mode = 'match';
  m._record([{ ready: true, done: false, red: [], blue: [] }]);
  m._record([{ ready: true, done: true, reason: 'win', winner: 'blue', red: [], blue: [] }]);
  const [r] = m.replays.list();
  assert.strictEqual(r.label, '1v1 Match');
  assert.deepStrictEqual(r.meta, { red: 'pro', blue: 'standing_dummy' });
  assert.strictEqual(r.winner, 'blue');
  assert.strictEqual(m.replays.get(r.id).frames[0].tags[0].label, 'HIT');
});

test('GET /api/replays lists duels and /api/replays/<id> serves one (HTTP)', async () => {
  const s = viewerSetup();
  for (let n = 0; n < 45; n++) s.manager.replays.step('match', [fighter('A', 'TeamA', n / 10, 20), fighter('B', 'TeamB', 3, 20)]);
  const rep = s.manager.replays.finish('win', 'red');
  const http = require('http');
  const server = http.createServer((req, res) => s.viewer._handle(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const get = (p) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: p }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body: body ? JSON.parse(body) : null }));
    }).on('error', reject);
  });
  try {
    const list = await get('/api/replays');
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.replays[0].id, rep.id);
    assert.strictEqual(list.body.keep, 25);
    const one = await get(`/api/replays/${rep.id}`);
    assert.strictEqual(one.body.frames.length, 45);
    assert.strictEqual((await get('/api/replays/gone')).status, 404);
    const coach = await get('/api/coach');
    assert.strictEqual(coach.body.window, 100);
    const hist = await get('/api/history?brain=nobody');
    assert.deepStrictEqual(hist.body.points, []);
  } finally {
    server.close();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

// ---- Clone / Compare / history ------------------------------------------------------------------------------
test('Clone Brain copies default_brain to default_brain_pro (then _pro2) and never changes the original', async () => {
  const s = viewerSetup();
  const src = path.join(s.models, 'default_brain');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'weights.pt'), crypto.randomBytes(4096));
  const history = [{ t: 'a', steps: 10, elo: 3100, win_pct: 60, hit_pct: 41, early_pct: 9, avg_combo: 2.1 }, { t: 'b', steps: 20, elo: 3116, win_pct: 62, hit_pct: 43.5, early_pct: 7.5, avg_combo: 2.4 }];
  fs.writeFileSync(path.join(src, 'metadata.json'), JSON.stringify({ elo: 3116, total_steps: 20, training_history: history }));
  const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const before = [hash(path.join(src, 'weights.pt')), hash(path.join(src, 'metadata.json'))];
  const r = await s.viewer._post('/api/models/clone', { name: 'default_brain' }, {});
  assert.strictEqual(r.clone, 'default_brain_pro');
  assert.match(r.message, /default_brain is unchanged/);
  const r2 = await s.viewer._post('/api/models/clone', { name: 'default_brain' }, {});
  assert.strictEqual(r2.clone, 'default_brain_pro2');
  assert.deepStrictEqual([hash(path.join(src, 'weights.pt')), hash(path.join(src, 'metadata.json'))], before, 'the original is only read');
  assert.strictEqual(hash(path.join(s.models, 'default_brain_pro', 'weights.pt')), before[0], 'same weights');
  const meta = JSON.parse(fs.readFileSync(path.join(s.models, 'default_brain_pro', 'metadata.json'), 'utf8'));
  assert.strictEqual(meta.cloned_from, 'default_brain');
  // Compare Brains + history charts read the training_history
  const b = s.viewer.models.brains().find((x) => x.name === 'default_brain');
  assert.deepStrictEqual(b.last_history, { win_pct: 62, hit_pct: 43.5, early_pct: 7.5, avg_combo: 2.4, steps: 20, t: 'b' });
  assert.deepStrictEqual(s.viewer.models.history('default_brain').map((p) => p.elo), [3100, 3116]);
  await assert.rejects(s.viewer._post('/api/models/clone', { name: 'ghost' }, {}), /does not exist/);
  fs.rmSync(s.dir, { recursive: true, force: true });
});

// ---- dashboard ----------------------------------------------------------------------------------------------
test('the Coach & Replays tab, Compare Brains, history charts and the access pill are on the page', () => {
  const pane = html.slice(html.indexOf('data-pane="coach"'), html.indexOf('</section>', html.indexOf('data-pane="coach"')));
  assert.match(pane, /Live AI Combat Coach/);
  assert.match(pane, /Replay Studio/);
  for (const sp of ['0.25', '0.5', '1', '2']) assert.match(pane, new RegExp(`data-speed="${sp}"`), `${sp}x speed`);
  for (const id of ['rp-back', 'rp-fwd', 'rp-play', 'rp-scrub', 'replay-canvas', 'replay-hud']) assert.match(pane, new RegExp(`id="${id}"`));
  assert.match(html, /id="btn-compare"/);
  assert.match(html, /<div id="compare-dialog" class="modal" hidden>[\s\S]*id="cmp-radar"[\s\S]*id="cmp-table"/);
  for (const k of ['elo', 'pct', 'combo']) assert.match(html, new RegExp(`data-hist="${k}"`));
  assert.match(html, /id="pill-access"/);
  assert.match(app, /'Clone Brain'/);
  assert.match(app, /post\('\/api\/models\/clone'/);
  assert.match(app, /post\('\/api\/coach\/fix'/);
  assert.match(app, /'Local host' : 'Host \(LAN\)'\) : a\.role === 'pin' \? 'Host PIN' : 'Spectator'/);
  const hud = app.slice(app.indexOf('function drawReplay'), app.indexOf('function replayLoop'));
  assert.match(hud, /esc\(name\)/, 'player names reach innerHTML only through esc()');
  const cmp = app.slice(app.indexOf('async function renderCompare'), app.indexOf('$(\'btn-compare\')'));
  assert.match(cmp, /esc\(pick\[0\] \? pick\[0\]\.name/);
});

test('bottom-right buttons, the drawer and modals keep a 56 px bottom safe area', () => {
  assert.match(css, /--safe-bottom: max\(56px,/);
  assert.match(css, /#drawer \{ padding-bottom: var\(--safe-bottom\); \}/);
  assert.match(css, /\.modal \{ padding-bottom: var\(--safe-bottom\); \}/);
  assert.match(css, /\.modal-box \{ max-height: calc\(100vh - 16px - var\(--safe-bottom\)\)/);
});
