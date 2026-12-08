'use strict';
// Arenas control: a 1-60 dropdown with - / + steppers and the Auto toggle. Picking a number switches the Auto Arena Optimizer
// off and applies the count in one request (POST /api/arenas), idle or running; nothing valid is ever refused.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Manager } = require('../../bot/manager');
const { ArenaOptimizer } = require('../../bot/optimizer');
const { Pacer } = require('../../bot/pacer');
const { Viewer } = require('../../bot/viewer');
const { migrateLegacySettings, ensureConfig, CANONICAL_SETTINGS } = require('../../bot/defaults');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG = path.join(ROOT, 'config');
const DEF = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));
const html = require('../../bot/ui/page');
const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
const css = require('../../bot/ui/style');

/** A fake arena: started, ready, parkable. */
const fakeArena = () => ({ started: true, parked: false, center: { x: 0, y: 64, z: 0 }, radius: 16, setParked(p) { this.parked = !!p; }, isReady: () => true, telemetry: () => [], stop() {}, release() {} });

/** The real Manager methods (setArenaCount, setAutoOptimize, applyParking, arenaCount, push) on a light object: no referee / bots. */
function manager({ mode = 'idle', arenas = 0, trainer = false, auto = false } = {}) {
  const m = Object.create(Manager.prototype);
  const pushed = [];
  Object.assign(m, {
    cfg: DEF, mode, count: arenas || 20, arenaSetting: arenas || 20, arenas: Array.from({ length: arenas }, fakeArena),
    optimizer: new ArenaOptimizer({ ...DEF.auto_optimize, enabled: auto }), evaluating: false, play: null, paused: false,
    watchIndex: 1, speed: 1, teamSize: 1, kit: 'sword', launch: 'idle', notice: null, serverReady: true, pacer: new Pacer(DEF.pacer),
    viewer: { setInfo() {} }, setKit() {},
    bridge: trainer ? { control: { readyState: 1 }, pushToControl: (msg) => (pushed.push(msg), true) } : null,
  });
  if (auto && arenas) m.setAutoOptimize(true, 8);
  return { m, pushed };
}

function viewerFor(m) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-arenas-'));
  const settingsFile = path.join(dir, 'settings.json');
  const saved = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));
  saved.auto_optimize.enabled = m.optimizer.enabled;
  saved.kit.preset = 'axe'; // a user value that must survive
  fs.writeFileSync(settingsFile, JSON.stringify(saved, null, 2));
  const viewer = new Viewer({ ...DEF, viewer: { enabled: false, port: 0, ws_port: 0 } }, m, {
    settingsFile, rewardsFile: path.join(dir, 'rewards.json'), share: { pinHint: null }, access: { pin: '0000' },
  });
  m.viewer = { setInfo() {} };
  const read = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  return { viewer, post: (p, b) => viewer._post(p, b, {}), read, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the ARENAS control is a 1-60 dropdown with - / + steppers and Auto (no range slider)', () => {
  const ctl = html.match(/<div class="slider arena-ctl" id="arena-ctl"[\s\S]*?<\/div>/);
  assert.ok(ctl, '#arena-ctl exists in the hero quick controls');
  const block = ctl[0];
  const values = [...block.matchAll(/<option value="(\d+)"[^>]*>(\d+)<\/option>/g)].map((x) => [Number(x[1]), Number(x[2])]);
  assert.deepStrictEqual(values, Array.from({ length: 60 }, (_, i) => [i + 1, i + 1]), 'options 1 through 60, in order');
  assert.match(block, /<option value="20" selected>/, 'default 20');
  assert.match(block, /id="arena-dec"[^>]*>-<\/button>\s*<select id="arena-select"[\s\S]*<\/select>\s*<button type="button" id="arena-inc"[^>]*>\+<\/button>\s*<button type="button" id="btn-auto-arenas"/);
  assert.doesNotMatch(html, /id="arena-range"|id="arena-out"|type="range" id="arena/, 'the old slider is gone');
  assert.match(html, /<section id="hero"[\s\S]*<div class="quick"[\s\S]*id="arena-ctl"/, 'inside the hero quick-controls bar');
  assert.match(css, /\.arena-ctl select, \.arena-ctl \.step \{ min-height: 34px;/, '34 px touch targets');
  assert.match(css, /\.arena-ctl \.step\.auto\.on \{/, 'Auto has a clear active state');
  assert.match(css, /body\.match-mode #arena-ctl/, 'hidden in a 1v1 Match');
});

test('dashboard script: dropdown / steppers clamp to 1-60, post /api/arenas, show Auto off and never snap back', () => {
  assert.match(app, /const ARENA_MIN = 1;\nconst ARENA_MAX = 60;/);
  assert.match(app, /\$\('arena-select'\)\.addEventListener\('change', \(\) => pickArenas\(\$\('arena-select'\)\.value\)\)/);
  assert.match(app, /\$\('arena-dec'\)\.addEventListener\('click', \(\) => pickArenas\(Number\(\$\('arena-select'\)\.value\) - 1, 400\)\)/);
  assert.match(app, /\$\('arena-inc'\)\.addEventListener\('click', \(\) => pickArenas\(Number\(\$\('arena-select'\)\.value\) \+ 1, 400\)\)/);
  assert.match(app, /post\('\/api\/arenas', \{ n \}\)/);
  assert.match(app, /syncArenaCount\(fr\.arenas_setting \?\? fr\.arenas\)/, 'the dropdown follows the saved choice, not the arenas still running');
  const clamp = new Function(`${app.match(/const ARENA_MIN[\s\S]*?\nconst clampArenas = [^\n]*\n/)[0]} return clampArenas;`)();
  assert.deepStrictEqual([0, 1, 20, 60, 61, -5, '7'].map(clamp), [1, 1, 20, 60, 60, 1, 7]);
});

test('API validation: /api/arenas accepts 1 and 60, rejects 0 and 61 (nothing saved)', async () => {
  const { m } = manager();
  const v = viewerFor(m);
  for (const n of [1, 60]) {
    const r = await v.post('/api/arenas', { n });
    assert.strictEqual(r.arenas, n);
    assert.strictEqual(v.read().parallel_arenas, n);
  }
  for (const bad of [0, 61, 2.5, '', null, true]) await assert.rejects(v.post('/api/arenas', { n: bad }), /1 to 60/, `n = ${bad}`);
  assert.strictEqual(v.read().parallel_arenas, 60, 'an invalid count is never saved');
  await assert.rejects(v.post('/api/arenas/auto', { enabled: true, start: 61 }), /1 to 60/);
  v.done();
});

test('idle: picking a number while Auto is on turns Auto off, saves the count and shows 0/<N>', async () => {
  const { m, pushed } = manager({ auto: true });
  assert.strictEqual(m.optimizer.enabled, true);
  const v = viewerFor(m);
  assert.strictEqual(v.read().auto_optimize.enabled, true);
  const r = await v.post('/api/arenas', { n: 37 });
  assert.strictEqual(r.arenas, 37);
  assert.strictEqual(r.auto, false);
  assert.strictEqual(r.optimizer.enabled, false);
  assert.match(r.message, /^Arenas set to 37 \(saved to config\/settings\.json; used when training starts\) - Auto Arena Optimizer off/);
  assert.strictEqual(m.optimizer.enabled, false, 'Auto off live');
  const saved = v.read();
  assert.strictEqual(saved.parallel_arenas, 37);
  assert.strictEqual(saved.auto_optimize.enabled, false, 'Auto off saved');
  assert.strictEqual(saved.kit.preset, 'axe', 'every other user value kept');
  assert.strictEqual(m.count, 37, 'no trainer: the next start uses 37');
  const fr = v.viewer.frame(false);
  assert.strictEqual(fr.arenas, 37);
  assert.strictEqual(fr.arenas_setting, 37);
  assert.strictEqual(fr.active_arenas, 0, 'ACTIVE ARENAS reads 0/37');
  assert.strictEqual(pushed.length, 0, 'nothing pushed without a trainer');
  // Auto turns the optimizer back on
  const a = await v.post('/api/arenas/auto', { enabled: true });
  assert.strictEqual(a.optimizer.enabled, true);
  assert.strictEqual(v.read().auto_optimize.enabled, true);
  v.done();
});

test('running: picking any count 1-60 with Auto on unparks, turns Auto off and resizes without a refusal', async () => {
  const { m, pushed } = manager({ mode: 'selfplay', arenas: 20, trainer: true, auto: true });
  assert.deepStrictEqual(m.arenas.map((a) => a.parked).filter(Boolean).length, 12, 'Auto had parked 12 of 20');
  const v = viewerFor(m);
  let r = await v.post('/api/arenas', { n: 20 });
  assert.match(r.message, /^Arenas set to 20: all 20 arenas active/);
  assert.strictEqual(pushed.length, 0, 'same count: no restart');
  assert.ok(m.arenas.every((a) => !a.parked), 'every arena active again');
  assert.strictEqual(m.optimizer.enabled, false);
  r = await v.post('/api/arenas', { n: 60 });
  assert.match(r.message, /^Arenas set to 60: resizing to 60 parallel arenas/);
  assert.deepStrictEqual(pushed.at(-1), { type: 'resize', n: 60, source: 'dashboard' });
  assert.strictEqual(m.count, 20, 'the trainer still steps 20 arenas until its restart hello');
  assert.strictEqual(v.viewer.frame(false).arenas_setting, 60, 'the dropdown shows 60 at once (no snap back)');
  r = await v.post('/api/arenas', { n: 1 });
  assert.deepStrictEqual(pushed.at(-1), { type: 'resize', n: 1, source: 'dashboard' });
  assert.strictEqual(v.read().parallel_arenas, 1);
  assert.strictEqual(v.read().auto_optimize.enabled, false);
  // Auto back on: bounded by the running arenas, up to 60
  m.setAutoOptimize(true);
  assert.strictEqual(m.optimizer.active, 20);
  v.done();
});

test('optimizer ceiling 60 everywhere; old shipped max_arenas 16 migrates, a tuned value is kept', () => {
  assert.strictEqual(DEF.auto_optimize.max_arenas, 60);
  assert.strictEqual(CANONICAL_SETTINGS.auto_optimize.max_arenas, 60);
  const o = new ArenaOptimizer({ ...DEF.auto_optimize, max_arenas: 500, min_arenas: 0 });
  assert.strictEqual(o.cfg.max_arenas, 60);
  assert.strictEqual(o.cfg.min_arenas, 1);
  assert.strictEqual(o.setEnabled(true, 60), 60);
  const old = { auto_optimize: { enabled: true, min_arenas: 2, max_arenas: 16 } };
  assert.strictEqual(migrateLegacySettings(old), 1);
  assert.deepStrictEqual(old.auto_optimize, { enabled: true, min_arenas: 2, max_arenas: 60 });
  const tuned = { auto_optimize: { max_arenas: 10 } };
  assert.strictEqual(migrateLegacySettings(tuned), 0);
  assert.strictEqual(tuned.auto_optimize.max_arenas, 10);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-migrate-'));
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(CONFIG, f), path.join(dir, f));
  const mine = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));
  mine.auto_optimize.max_arenas = 16;
  mine.parallel_arenas = 33;
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(mine));
  ensureConfig(dir);
  const after = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  assert.strictEqual(after.auto_optimize.max_arenas, 60);
  assert.strictEqual(after.parallel_arenas, 33, 'the user count is kept');
  fs.rmSync(dir, { recursive: true, force: true });
});
