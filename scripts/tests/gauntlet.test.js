'use strict';
// Section 5: the 50-Match Pro Gauntlet. The dashboard button pushes {mode: 'gauntlet'} to the trainer (rl/gauntlet.py), the
// brain list and GET /api/gauntlet show the saved scorecards (metadata.json gauntlet_history), and a gauntlet hello keeps every
// arena playing even with the Auto Arena Optimizer on.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Viewer } = require('../../bot/viewer');
const { Models, lastGauntlet } = require('../../bot/models');

const CONFIG = path.resolve(__dirname, '..', '..', 'config');
const SHIPPED = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));

function card(tier, win) {
  return { at: '2026-12-07T10:00:00Z', brain: 'pro', tier, win_pct: win, matches: 50, wins: Math.round(win / 2), losses: 0, draws: 0 };
}

function setup({ active = 'pro', history = [card('B', 58), card('A', 72)], pushOk = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-gauntlet-'));
  const models = path.join(dir, 'models');
  for (const name of ['pro', 'rookie']) {
    fs.mkdirSync(path.join(models, name), { recursive: true });
    fs.writeFileSync(path.join(models, name, 'weights.pt'), 'not really a tensor file');
    const meta = { elo: name === 'pro' ? 3116 : 900, total_steps: 1000, ...(name === 'pro' ? { gauntlet_history: history } : {}) };
    fs.writeFileSync(path.join(models, name, 'metadata.json'), JSON.stringify(meta));
  }
  fs.writeFileSync(path.join(models, '.active.json'), JSON.stringify({ active }));
  const settingsFile = path.join(dir, 'settings.json');
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), settingsFile);
  const pushed = [];
  const manager = { push: (m) => (pushed.push(m), pushOk), arenas: [], setKit() {}, mode: 'idle', standalone: false, localServer: 'running' };
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { settingsFile, rewardsFile: path.join(dir, 'rewards.json'), share: { pinHint: null }, access: { pin: '0000' }, models: new Models(cfg, models) });
  return { dir, viewer, pushed, models: viewer.models };
}

test('the shipped gauntlet is 10 rounds against each of the 5 pro archetypes', () => {
  assert.strictEqual(SHIPPED.gauntlet.matches_per_archetype, 10);
  assert.deepStrictEqual(SHIPPED.gauntlet.archetypes, ['Pro_WTap_Rusher', 'Pro_HitSelect_Baiter', 'Pro_Crit_JumpReset', 'Pro_Strafe_Mixup', 'Pro_Shield_Axe_Breaker']);
  const { ARCHETYPE_IDS } = require('../../bot/archetypes');
  for (const id of SHIPPED.gauntlet.archetypes) assert.ok(ARCHETYPE_IDS.includes(id), `${id} is a scripted archetype in bot/archetypes.js`);
});

test('POST /api/gauntlet/start pushes the gauntlet mode for the active brain (or a named one)', async () => {
  const { dir, viewer, pushed } = setup();
  const r = await viewer._post('/api/gauntlet/start', {}, {});
  assert.match(r.message, /50-Match Pro Gauntlet for pro/);
  assert.deepStrictEqual(pushed, [{ type: 'mode', mode: 'gauntlet', brain: '', source: 'dashboard' }]);
  await viewer._post('/api/gauntlet/start', { brain: 'rookie' }, {});
  assert.strictEqual(pushed[1].brain, 'rookie');
  await assert.rejects(viewer._post('/api/gauntlet/start', { brain: 'ghost' }, {}), /needs a trained brain: "ghost"/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the gauntlet refuses an untrained active brain and a missing trainer', async () => {
  const a = setup({ active: 'brand_new' });
  fs.writeFileSync(path.join(a.models.dir, '.active.json'), JSON.stringify({ active: 'brand_new', new: true }));
  await assert.rejects(a.viewer._post('/api/gauntlet/start', {}, {}), /"brand_new" has no saved weights/);
  assert.strictEqual(a.pushed.length, 0);
  fs.rmSync(a.dir, { recursive: true, force: true });
  const b = setup({ pushOk: false });
  await assert.rejects(b.viewer._post('/api/gauntlet/start', {}, {}), (e) => e.status === 409);
  fs.rmSync(b.dir, { recursive: true, force: true });
});

test('the brain list and GET /api/gauntlet show the saved scorecards', async () => {
  const { dir, models } = setup();
  const pro = models.brains().find((b) => b.name === 'pro');
  assert.deepStrictEqual(pro.gauntlet_last, { tier: 'A', win_pct: 72, matches: 50, at: '2026-12-07T10:00:00Z' }, 'the newest card (last in the history)');
  assert.strictEqual(pro.gauntlet_runs, 2);
  const rookie = models.brains().find((b) => b.name === 'rookie');
  assert.strictEqual(rookie.gauntlet_last, null);
  assert.deepStrictEqual(models.gauntlet('pro').map((c) => c.tier), ['B', 'A']);
  assert.deepStrictEqual(models.gauntlet('rookie'), []);
  assert.throws(() => models.gauntlet('../etc'), /does not exist/, 'no path traversal');
  assert.strictEqual(lastGauntlet({ gauntlet_history: 'garbage' }), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a gauntlet hello keeps every arena playing while the Auto Arena Optimizer is on', async () => {
  const { Manager } = require('../../bot/manager');
  const cfg = JSON.parse(JSON.stringify(SHIPPED));
  cfg.viewer = { enabled: false, port: 0, ws_port: 0 };
  const m = Object.create(Manager.prototype);
  const { ArenaOptimizer } = require('../../bot/optimizer');
  m.optimizer = new ArenaOptimizer({ enabled: true, min_arenas: 2, max_arenas: 16 });
  m.arenas = [0, 1, 2, 3, 4].map(() => ({ parked: false, setParked(v) { this.parked = v; } }));
  m.optimizer.setEnabled(true, 5, 2);
  m.evaluating = false;
  m.applyParking();
  assert.deepStrictEqual(m.arenas.map((a) => a.parked), [false, false, true, true, true], 'training: the optimizer parks arenas');
  m.evaluating = true; // what configure({eval: true}) sets
  m.applyParking();
  assert.deepStrictEqual(m.arenas.map((a) => a.parked), [false, false, false, false, false], 'gauntlet: all 5 archetype arenas play');
  const calls = [];
  m.setKit = () => {};
  m.setMode = (...args) => (calls.push(args), Promise.resolve());
  m.external = false;
  m.report = () => {};
  await m.configure({ mode: 'selfplay', variant: 'stand', n_arenas: 5, team_size: 1, eval: true });
  assert.strictEqual(m.evaluating, true);
  await m.configure({ mode: 'selfplay', variant: 'stand', n_arenas: 20, team_size: 1 });
  assert.strictEqual(m.evaluating, false, 'the next training hello brings the optimizer back');
  assert.strictEqual(calls.length, 2);
});

test('the Run 50-Match Pro Gauntlet button and scorecard are in Brains & Skills and Telemetry', () => {
  const html = require('../../bot/ui/page');
  const pane = (name) => {
    const i = html.indexOf(`data-pane="${name}"`);
    return html.slice(i, html.indexOf('</section>', i));
  };
  for (const name of ['brains', 'telemetry']) {
    const p = pane(name);
    assert.match(p, new RegExp(`data-gauntlet="${name}"`));
    assert.match(p, /class="primary btn-gauntlet" data-control[^>]*>Run 50-Match Pro Gauntlet<\/button>/);
    assert.match(p, /class="g-body"/);
  }
  const app = fs.readFileSync(path.join(__dirname, '..', '..', 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(app, /post\('\/api\/gauntlet\/start'/);
  assert.match(app, /fetch\('\/api\/gauntlet'/);
  const fn = app.slice(app.indexOf('function gauntletHtml'), app.indexOf('function updateGauntlet'));
  assert.match(fn, /esc\(live\.brain\)/, 'names from metadata reach innerHTML only through esc()');
  assert.match(fn, /esc\(c\.brain\)/);
  assert.match(fn, /esc\(archName\(id\)\)/);
});
