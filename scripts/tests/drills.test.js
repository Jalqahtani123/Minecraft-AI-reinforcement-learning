'use strict';
// Phase 1: micro-skill drills + custom action-head lock matrix (bot/drills.js mirrors rl/drills.py; the lock runs in Python).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { findPython } = require('../../bot/python');
const { DRILLS, DRILL_IDS, LOCK_ORDER, LOCK_GROUPS, parseDrillRequest, cleanDrills, applyPatch } = require('../../bot/drills');
const { CANONICAL_SETTINGS } = require('../../bot/defaults');
const { Viewer } = require('../../bot/viewer');
const html = require('../../bot/ui/page');

const ROOT = path.resolve(__dirname, '..', '..');

test('eight drills with unique ids, a valid opponent stage, a kit the item head supports and a known metric', () => {
  assert.strictEqual(DRILLS.length, 8);
  assert.strictEqual(new Set(DRILL_IDS).size, 8);
  const { STAGE_IDS } = require('../../bot/curriculum');
  for (const d of DRILLS) {
    assert.ok(STAGE_IDS.includes(d.opponent), d.id);
    assert.ok(['', 'sword', 'axe', 'mace'].includes(d.kit), d.id);
    assert.ok(['aim_pct', 'hit_pct', 'early_pct', 'avg_combo'].includes(d.metric), d.id);
    for (const l of d.locks) assert.ok(LOCK_ORDER.includes(l), d.id);
  }
});

test('the lock heads cover the nine frozen action heads once and never touch an index outside them', () => {
  const heads = Object.values(LOCK_GROUPS).flat().sort((a, b) => a - b);
  assert.deepStrictEqual(heads, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

test('rl/drills.py lists exactly the same registry', () => {
  const r = spawnSync(findPython(), ['-c', 'import json; from rl import drills; print(json.dumps({"d": drills.DRILLS, "g": drills.LOCK_GROUPS, "o": list(drills.LOCK_ORDER)}))'],
    { cwd: ROOT, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const py = JSON.parse(r.stdout);
  assert.deepStrictEqual(py.d, JSON.parse(JSON.stringify(DRILLS)));
  assert.deepStrictEqual(py.o, LOCK_ORDER);
  assert.deepStrictEqual(py.g, JSON.parse(JSON.stringify(LOCK_GROUPS)));
});

test('the drills section ships off in both default files (identical) and leaves the frozen env alone', () => {
  const json = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'), 'utf8'));
  assert.deepStrictEqual(json.drills, CANONICAL_SETTINGS.drills);
  assert.strictEqual(json.drills.active, '');
  assert.strictEqual(json.drills.ladder.enabled, false);
  assert.deepStrictEqual(Object.keys(json.drills.locks), LOCK_ORDER);
  assert.ok(Object.values(json.drills.locks).every((v) => v === false));
  assert.deepStrictEqual(json.env.action_dims, [3, 3, 2, 2, 2, 9, 7, 2, 10]);
  assert.strictEqual(json.env.obs_dim, 43);
});

test('parseDrillRequest validates drill / ladder / locks and refuses everything else', () => {
  assert.deepStrictEqual(parseDrillRequest({ drill: 'aim_stare' }), { active: 'aim_stare' });
  assert.deepStrictEqual(parseDrillRequest({ drill: null }), { active: '' });
  assert.deepStrictEqual(parseDrillRequest({ drill: '' , ladder: true, locks: { look: true } }), { active: '', ladder: true, locks: { look: true } });
  assert.throws(() => parseDrillRequest({ drill: 'nope' }), /drill must be one of/);
  assert.throws(() => parseDrillRequest({ ladder: 'yes' }), /true or false/);
  assert.throws(() => parseDrillRequest({ locks: { fly: true } }), /unknown lock/);
  assert.throws(() => parseDrillRequest({ locks: { look: 1 } }), /true or false/);
  assert.throws(() => parseDrillRequest({ locks: [] }), /object/);
  assert.throws(() => parseDrillRequest({}), /nothing to change/);
  assert.throws(() => parseDrillRequest([]), /JSON object/);
});

test('cleanDrills repairs a malformed section and applyPatch merges only what was sent', () => {
  assert.deepStrictEqual(cleanDrills(null), CANONICAL_SETTINGS.drills);
  assert.deepStrictEqual(cleanDrills({ active: 'x', ladder: 5, locks: { move: 'yes', jump: true } }).locks.move, false);
  const next = applyPatch({ active: 'aim_stare', locks: { jump: true } }, { locks: { look: true } });
  assert.strictEqual(next.active, 'aim_stare');
  assert.deepStrictEqual([next.locks.jump, next.locks.look, next.locks.move], [true, true, false]);
});

test('every drill-* DOM id appears once in the dashboard page and none is shared with another control', () => {
  const ids = ['hub-drills', 'drill-select', 'drill-ladder', 'drill-note', 'drill-locks', ...LOCK_ORDER.map((k) => `drill-lock-${k}`)];
  for (const id of ids) assert.strictEqual((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, id);
  const all = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.strictEqual(new Set(all).size, all.length, 'duplicate DOM ids in the page');
});

test('POST /api/drills saves the section, pushes {type: drills} while training and rejects bad input', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-drills-'));
  const settingsFile = path.join(dir, 'settings.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.default.json'), settingsFile);
  const rewardsFile = path.join(dir, 'rewards.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'rewards.default.json'), rewardsFile);
  const pushed = [];
  const manager = { push: (m) => (pushed.push(m), true), arenas: [], setKit() {}, hasTrainer: () => true, mode: 'selfplay' };
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile)), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { settingsFile, rewardsFile, share: { pinHint: null }, access: { pin: '0000' } });
  let r = await viewer._post('/api/drills', { drill: 'aim_click', ladder: true, locks: { look: true } }, {});
  assert.deepStrictEqual(pushed.at(-1), { type: 'drills', source: 'dashboard' });
  assert.match(r.message, /aim_click.*ladder on.*applied to the running trainer/);
  const saved = JSON.parse(fs.readFileSync(settingsFile)).drills;
  assert.strictEqual(saved.active, 'aim_click');
  assert.strictEqual(saved.ladder.enabled, true);
  assert.strictEqual(saved.locks.look, true);
  assert.strictEqual(saved.locks.move, false);
  assert.strictEqual(r.saved.active, 'aim_click');
  r = await viewer._post('/api/drills', { drill: '' }, {});
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile)).drills.active, '');
  await assert.rejects(() => viewer._post('/api/drills', { drill: 'bogus' }, {}), /drill must be one of/);
  manager.hasTrainer = () => false;
  r = await viewer._post('/api/drills', { locks: { attack: true } }, {});
  assert.match(r.message, /used when training starts/);
});

test('the ladder step reported in the HUD is saved once; a user pick is never overwritten', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-ladder-'));
  const settingsFile = path.join(dir, 'settings.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.default.json'), settingsFile);
  const rewardsFile = path.join(dir, 'rewards.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'rewards.default.json'), rewardsFile);
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile)), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, { arenas: [], push: () => true, hasTrainer: () => true, mode: 'selfplay' }, { settingsFile, rewardsFile, share: { pinHint: null }, access: { pin: '0000' } });
  const saved = () => JSON.parse(fs.readFileSync(settingsFile)).drills;
  const hud = (active, ladder = true) => viewer.setInfo({ type: 'hud', drills: { active, ladder, locks: {} } });
  hud(''); // first report: nothing to persist
  assert.strictEqual(saved().active, '');
  fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile)), drills: { ...saved(), active: 'aim_stare', ladder: { enabled: true } } }));
  hud('aim_stare');
  hud('aim_click'); // the trainer moved on
  assert.strictEqual(saved().active, 'aim_click');
  fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile)), drills: { ...saved(), active: 'wtap_reset' } })); // the user picks another drill
  hud('aim_click'); // the trainer has not applied it yet
  assert.strictEqual(saved().active, 'wtap_reset');
  hud('wtap_reset');
  assert.strictEqual(saved().active, 'wtap_reset');
});
