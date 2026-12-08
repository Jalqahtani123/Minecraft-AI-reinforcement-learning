'use strict';
// Roam / Hunter Screen Control settings (screen.auto_search, screen.creator_hud: POST /api/screen/roam, live {type: 'screen_roam'})
// and portable brain sharing (Brains > Export Brain -> exports/<brain>-<time>/ next to models/, never inside it, never a .zip;
// Import as New Brain checks every sha256 and never overwrites a brain).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Viewer } = require('../../bot/viewer');
const { Models, EXPORT_MANIFEST, CONTRACT } = require('../../bot/models');
const html = require('../../bot/ui/page');

const ROOT = path.resolve(__dirname, '..', '..');
let chromium = null;
try {
  ({ chromium } = require('playwright'));
} catch (_) {
  /* optional */
}

function brain(models, name, bytes = 'weights-' + name) {
  const dir = path.join(models.dir, name);
  fs.mkdirSync(path.join(dir, 'frozen_skills', 'sword_pvp'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'weights.pt'), bytes);
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ model_name: name, display_name: name, elo: 1234, total_steps: 5000, shape_signature: 'obs172' }));
  fs.writeFileSync(path.join(dir, 'rewards_snapshot.json'), '{"hit_landed": 1.6}');
  fs.writeFileSync(path.join(dir, 'frozen_skills', 'sword_pvp', 'weights.pt'), 'frozen');
  fs.writeFileSync(path.join(dir, 'weights.pt.tmp'), 'half-written'); // never exported
  fs.mkdirSync(path.join(dir, 'best_peak'));
  fs.writeFileSync(path.join(dir, 'best_peak', 'weights.pt'), 'peak'); // not part of a share
  return dir;
}

function tree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(dir);
  return out;
}

function zips(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...zips(p));
    else if (/\.zip$/i.test(e.name)) out.push(p);
  }
  return out;
}

function setup() {
  const R = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-roam-'));
  const settingsFile = path.join(R, 'settings.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.default.json'), settingsFile);
  const rewardsFile = path.join(R, 'rewards.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'rewards.default.json'), rewardsFile);
  const models = new Models({}, path.join(R, 'models'));
  fs.mkdirSync(models.dir);
  const pushed = [];
  const manager = { push: (m) => (pushed.push(m), true), arenas: [], setKit() {}, hasTrainer: () => true, mode: 'screen' };
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile)), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { settingsFile, rewardsFile, models, share: { pinHint: null }, access: { pin: '0000' } });
  return { R, viewer, models, pushed, manager, settingsFile, done: () => fs.rmSync(R, { recursive: true, force: true }) };
}

test('screen roam defaults: auto search on, 350 ms hysteresis, anti-snap 6.5 deg / frame, smoothing 0.38, creator HUD on', () => {
  const sc = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'), 'utf8')).screen;
  assert.deepStrictEqual(
    [sc.auto_search, sc.search_sweep_deg, sc.search_speed_deg_s, sc.lock_hysteresis_ms, sc.max_turn_deg_per_frame, sc.aim_smoothing, sc.static_filter, sc.creator_hud, sc.fps],
    [true, 85, 140, 350, 6.5, 0.38, true, true, 120],
  );
  const { CANONICAL_SETTINGS } = require('../../bot/defaults');
  assert.deepStrictEqual(CANONICAL_SETTINGS.screen, sc, 'bot/defaults.js embeds the same screen block');
});

test('POST /api/screen/roam saves auto_search / creator_hud and pushes them live to Screen Control', async () => {
  const s = setup();
  try {
    let r = await s.viewer._post('/api/screen/roam', { auto_search: false }, {});
    assert.deepStrictEqual(s.pushed.at(-1), { type: 'screen_roam', auto_search: false, source: 'dashboard' });
    assert.strictEqual(r.auto_search, false);
    assert.strictEqual(r.creator_hud, true);
    assert.match(r.message, /Auto Search \(Roam \/ Hunter\) off/);
    assert.strictEqual(JSON.parse(fs.readFileSync(s.settingsFile)).screen.auto_search, false);
    r = await s.viewer._post('/api/screen/roam', { creator_hud: false, auto_search: true }, {});
    assert.deepStrictEqual(s.pushed.at(-1), { type: 'screen_roam', auto_search: true, creator_hud: false, source: 'dashboard' });
    const saved = JSON.parse(fs.readFileSync(s.settingsFile)).screen;
    assert.deepStrictEqual([saved.auto_search, saved.creator_hud, saved.fps], [true, false, 120], 'other screen keys kept');
    await assert.rejects(s.viewer._post('/api/screen/roam', {}, {}), /nothing to change/);
    await assert.rejects(s.viewer._post('/api/screen/roam', { auto_search: 'yes' }, {}), /true or false/);
    s.manager.mode = 'idle';
    const n = s.pushed.length;
    await s.viewer._post('/api/screen/roam', { auto_search: true }, {});
    assert.strictEqual(s.pushed.length, n, 'not running: only saved');
  } finally {
    s.done();
  }
});

test('Export Brain writes exports/<brain>-<time>/ with a checksum manifest, next to models/, no .zip, brain untouched', () => {
  const s = setup();
  try {
    const src = brain(s.models, 'yaybro67');
    const before = tree(src);
    assert.strictEqual(s.models.exportsDir, path.join(s.R, 'exports'));
    const r = s.models.exportBrain('yaybro67');
    assert.match(r.id, /^yaybro67-\d{8}-\d{6}$/);
    const out = path.join(s.R, 'exports', r.id);
    const files = Object.keys(tree(out)).sort();
    assert.deepStrictEqual(files, [EXPORT_MANIFEST, 'frozen_skills/sword_pvp/weights.pt', 'metadata.json', 'rewards_snapshot.json', 'weights.pt'].map((f) => f.split('/').join(path.sep)).sort());
    const man = JSON.parse(fs.readFileSync(path.join(out, EXPORT_MANIFEST)));
    assert.strictEqual(man.format, 'mc-rl-brain');
    assert.deepStrictEqual(man.contract, CONTRACT);
    assert.deepStrictEqual(CONTRACT.action_heads, [3, 3, 2, 2, 2, 9, 7, 2, 10]);
    assert.strictEqual(CONTRACT.obs, 172);
    const w = man.files.find((f) => f.path === 'weights.pt');
    assert.strictEqual(w.sha256, crypto.createHash('sha256').update('weights-yaybro67').digest('hex'));
    assert.deepStrictEqual(tree(src), before, 'the brain folder is only read');
    assert.deepStrictEqual(fs.readdirSync(s.models.dir), ['yaybro67'], 'nothing new inside models/');
    assert.deepStrictEqual(zips(s.R), [], 'no .zip anywhere');
    assert.deepStrictEqual(fs.readdirSync(path.join(s.R, 'exports')).filter((f) => f.startsWith('.')), [], 'no temp folder left');
    const second = s.models.exportBrain('yaybro67');
    assert.notStrictEqual(second.id, r.id, 'a second export never overwrites the first');
    assert.strictEqual(s.models.exports().length, 2);
    assert.throws(() => new Models({}, path.join(s.R, 'models'), { exportsDir: path.join(s.R, 'models', 'exports') }), /never be inside models/);
    assert.throws(() => s.models.exportBrain('nope'), /does not exist/);
  } finally {
    s.done();
  }
});

test('Import as New Brain verifies every checksum, never overwrites, and refuses damaged or unsafe shares', () => {
  const s = setup();
  try {
    brain(s.models, 'default_brain');
    const { id } = s.models.exportBrain('default_brain');
    const before = tree(path.join(s.models.dir, 'default_brain'));
    const name = s.models.importBrain(id);
    assert.strictEqual(name, 'default_brain-imported', 'the name is taken: a new folder, default_brain is not overwritten');
    assert.deepStrictEqual(tree(path.join(s.models.dir, 'default_brain')), before);
    const meta = JSON.parse(fs.readFileSync(path.join(s.models.dir, name, 'metadata.json')));
    assert.deepStrictEqual([meta.model_name, meta.imported_from, meta.elo], [name, id, 1234]);
    assert.strictEqual(fs.readFileSync(path.join(s.models.dir, name, 'weights.pt'), 'utf8'), 'weights-default_brain');
    assert.strictEqual(s.models.importBrain(id), 'default_brain-imported2');
    assert.strictEqual(s.models.importBrain(id, 'friend'), 'friend');
    assert.throws(() => s.models.importBrain(id, 'friend'), /already exists/);
    // damaged: one byte changed
    fs.writeFileSync(path.join(s.models.exportsDir, id, 'weights.pt'), 'weights-default_brainX');
    assert.throws(() => s.models.importBrain(id, 'broken'), /does not match its checksum/);
    assert.ok(!fs.existsSync(path.join(s.models.dir, 'broken')));
    // unsafe manifest paths and bad ids
    const evil = path.join(s.models.exportsDir, 'evil');
    fs.mkdirSync(evil);
    fs.writeFileSync(path.join(evil, 'weights.pt'), 'x');
    fs.writeFileSync(path.join(evil, EXPORT_MANIFEST), JSON.stringify({ format: 'mc-rl-brain', name: 'evil', files: [{ path: '../models/default_brain/weights.pt', sha256: 'x' }] }));
    assert.throws(() => s.models.importBrain('evil'), /unsafe file name/);
    assert.throws(() => s.models.importBrain('../models'), /not a valid exports/);
    assert.throws(() => s.models.importBrain('missing'), /no brain.json/);
    assert.deepStrictEqual(zips(s.R), []);
    assert.deepStrictEqual(fs.readdirSync(s.models.dir).filter((f) => f.startsWith('.')), [], 'no temp folder left in models/');
  } finally {
    s.done();
  }
});

test('POST /api/models/export + /api/models/import and GET /api/models exports', async () => {
  const s = setup();
  try {
    brain(s.models, 'alpha');
    const r = await s.viewer._post('/api/models/export', { name: 'alpha' }, {});
    assert.match(r.message, /Exported alpha to exports\/alpha-/);
    assert.strictEqual(r.exports.length, 1);
    assert.strictEqual(r.exports[0].valid, true);
    assert.strictEqual(r.exports[0].elo, 1234);
    const imp = await s.viewer._post('/api/models/import', { id: r.export.id, name: 'alpha_shared' }, {});
    assert.strictEqual(imp.imported, 'alpha_shared');
    assert.ok(imp.models.some((m) => m.name === 'alpha_shared'));
    await assert.rejects(s.viewer._post('/api/models/import', { id: r.export.id, name: 'alpha' }, {}), /already exists/);
  } finally {
    s.done();
  }
});

test('the dashboard has the roam toggles, the shared-brains box and the Export button; exports/ is git-ignored', () => {
  for (const id of ['screen-search', 'screen-creator', 'screen-roam', 'share-box', 'export-list']) assert.match(html, new RegExp(`id="${id}"`));
  const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
  for (const s of ["'/api/screen/roam'", "'/api/models/export'", "'/api/models/import'", 'Export Brain', 'Import as New Brain']) assert.ok(app.includes(s), s);
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(ignore, /^exports\/$/m);
  assert.match(ignore, /^\*\.zip$/m);
});

test('live: Screen Control roam toggles and Brains > Export / Import in the dashboard', { skip: !chromium && 'playwright not installed' }, async () => {
  const R = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-roam-live-'));
  fs.mkdirSync(path.join(R, 'config'));
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(ROOT, 'config', f), path.join(R, 'config', f));
  const settingsFile = path.join(R, 'config', 'settings.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.default.json'), settingsFile);
  fs.copyFileSync(path.join(ROOT, 'config', 'rewards.default.json'), path.join(R, 'config', 'rewards.json'));
  const { Access } = require('../../bot/access');
  const models = new Models({}, path.join(R, 'models'));
  fs.mkdirSync(models.dir);
  brain(models, 'alpha');
  fs.writeFileSync(path.join(models.dir, '.active.json'), JSON.stringify({ active: 'alpha' }));
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), viewer: { enabled: true, port: 0, ws_port: 0, host: '127.0.0.1' } };
  const pushed = [];
  const manager = { push: (m) => pushed.push(m) > 0, arenas: [], setKit() {}, currentArena: () => null, arenaCount: () => 1, bridge: { control: true }, kit: 'sword',
    mode: 'screen', paused: false, play: null, screen: null, serverReady: true, localServer: 'off', standalone: true, launch: 'screen', speed: 1, teamSize: 1,
    watchIndex: 1, hasTrainer: () => true, notice: null };
  const viewer = new Viewer(cfg, manager, { models, rewardsFile: path.join(R, 'config', 'rewards.json'), settingsFile,
    share: { pinHint: null, status: () => ({}), stop() {}, start: async () => {} }, access: new Access({ pin: '0000' }) });
  viewer._binds = { at: Date.now() + 3600e3, value: { found: false, path: null, sensitivity: 0.5, raw_mouse_input: false, keys: [] } }; // no Python needed
  await viewer.start();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('pvprl.ui', 'advanced'));
    await page.goto(`http://127.0.0.1:${viewer.server.address().port}/`);
    viewer.setInfo({ screen_roam: { auto_search: true, active: true, phase: 'sweep', sweep_deg: 85, searches: 2, stalls: 1, turns: 0, cancel_ms: 0.4, startup_ms: 12, warm_ms: 80, clicks: 4, hits: 3, hit_pct: 75, static_rejected: 5 } });
    await page.waitForFunction(() => /ROAMING \(sweep\)/.test(document.getElementById('screen-roam').textContent), null, { timeout: 15000 });
    const roam = await page.evaluate(() => document.getElementById('screen-roam').textContent);
    assert.match(roam, /2 search\(es\), 1 stall jump\(s\).*cancel 0.4 ms \| startup 12 ms \(warm 80 ms\) \| hits 3\/4 \(75%\) \| 5 static block\(s\) ignored/);
    await page.evaluate(() => {
      const box = document.getElementById('screen-search');
      box.checked = false;
      box.dispatchEvent(new Event('change'));
    });
    await page.waitForFunction(() => /Auto Search \(Roam \/ Hunter\) off/.test(document.getElementById('screen-status').textContent));
    assert.deepStrictEqual(pushed.filter((m) => m.type === 'screen_roam').at(-1), { type: 'screen_roam', auto_search: false, source: 'dashboard' });
    assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).screen.auto_search, false);

    await page.click('#save-chip'); // the brain status chip opens Control Hub > Brains
    await page.waitForSelector('#brain-list li button');
    await page.click('#brain-list li button:text("Export Brain")');
    await page.waitForFunction(() => document.querySelectorAll('#export-list button').length === 1, null, { timeout: 15000 });
    const row = await page.evaluate(() => document.querySelector('#export-list li').textContent);
    assert.match(row, /alpha.*Elo 1234.*5,000 steps.*exports\/alpha-/);
    await page.click('#export-list button');
    await page.waitForSelector('#confirm-dialog[open]');
    await page.fill('#confirm-input', 'alpha_friend');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => /Imported exports\/alpha-.* as the new brain alpha_friend/.test(document.getElementById('brains-status').textContent), null, { timeout: 15000 });
    assert.ok(fs.existsSync(path.join(models.dir, 'alpha_friend', 'weights.pt')));
    assert.deepStrictEqual(zips(R), []);
    assert.deepStrictEqual(errors, []);
  } finally {
    await browser.close();
    await viewer.stop();
    fs.rmSync(R, { recursive: true, force: true });
  }
});
