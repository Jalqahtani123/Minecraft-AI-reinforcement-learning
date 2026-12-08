'use strict';
// Manual Curriculum Stage Selector: LEARN 1/6-6/6 + Auto on the training control bar and in Control Hub > Brains,
// POST /api/curriculum/stage -> a live {type: 'curriculum'} push to rl/train.py (Session.set_curriculum) while training,
// else remembered for the next Start Training.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseStage, parseCurriculumRequest, stageList, STAGE_IDS } = require('../../bot/curriculum');
const { Viewer } = require('../../bot/viewer');
const html = require('../../bot/ui/page');

const ROOT = path.resolve(__dirname, '..', '..');

test('the stage list mirrors rl/curriculum.py STAGE_NODE and config curriculum.stages', () => {
  const py = fs.readFileSync(path.join(ROOT, 'rl', 'curriculum.py'), 'utf8');
  const block = py.match(/STAGE_NODE = \{([\s\S]*?)\n\}/)[1];
  assert.deepStrictEqual([...block.matchAll(/^\s+"([a-z_]+)":/gm)].map((m) => m[1]), STAGE_IDS);
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'), 'utf8'));
  assert.deepStrictEqual(cfg.curriculum.stages, STAGE_IDS);
  assert.deepStrictEqual(stageList().map((s) => s.short), ['1/6', '2/6', '3/6', '4/6', '5/6', '6/6']);
});

test('parseStage / parseCurriculumRequest accept 1-6, "3/6", a stage name and auto; anything else is a readable error', () => {
  assert.strictEqual(parseStage(1), 1);
  assert.strictEqual(parseStage('3/6'), 3);
  assert.strictEqual(parseStage('team_selfplay'), 6);
  assert.strictEqual(parseStage('auto'), null);
  for (const bad of [0, 7, '9/6', 'nope', 2.5]) assert.throws(() => parseStage(bad), /stage must be 1-6/);
  assert.deepStrictEqual(parseCurriculumRequest({ stage: 4 }), { stage: 4, auto: null });
  assert.deepStrictEqual(parseCurriculumRequest({ stage: 'auto' }), { stage: null, auto: true });
  assert.deepStrictEqual(parseCurriculumRequest({ stage: 2, auto: false }), { stage: 2, auto: false });
  assert.throws(() => parseCurriculumRequest({}), /nothing to change/);
  assert.throws(() => parseCurriculumRequest({ auto: 'yes' }), /true or false/);
  assert.throws(() => parseCurriculumRequest([]), /JSON object/);
});

function setup(manager) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-stage-'));
  const settingsFile = path.join(dir, 'settings.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.default.json'), settingsFile);
  const rewardsFile = path.join(dir, 'rewards.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'rewards.default.json'), rewardsFile);
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile)), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { settingsFile, rewardsFile, share: { pinHint: null }, access: { pin: '0000' } });
  return { viewer, settingsFile };
}

test('POST /api/curriculum/stage while training pushes a live jump; Auto is saved to config/settings.json', async () => {
  const pushed = [];
  const manager = { push: (m) => (pushed.push(m), true), arenas: [], setKit() {}, hasTrainer: () => true, mode: 'selfplay' };
  const { viewer, settingsFile } = setup(manager);
  viewer.info = { curriculum: { stage: 'standing_dummy', index: 1, of: 6, auto: true } };
  let r = await viewer._post('/api/curriculum/stage', { stage: 5, auto: false }, {});
  assert.deepStrictEqual(pushed.at(-1), { type: 'curriculum', stage: 'parallel_selfplay', auto: false, source: 'dashboard' });
  assert.match(r.message, /Jumping to LEARN 5\/6/);
  assert.strictEqual(r.stage, 5);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile)).curriculum.enabled, false);
  r = await viewer._post('/api/curriculum/stage', { stage: 'auto' }, {});
  assert.deepStrictEqual(pushed.at(-1), { type: 'curriculum', stage: null, auto: true, source: 'dashboard' });
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile)).curriculum.enabled, true);
  await assert.rejects(viewer._post('/api/curriculum/stage', { stage: 8 }, {}), /stage must be 1-6/);
});

test('a pick made before training is remembered and sent with the next Start Training', async () => {
  const pushed = [];
  const manager = { push: (m) => (pushed.push(m), true), arenas: [], setKit() {}, hasTrainer: () => true, mode: 'idle' };
  const { viewer } = setup(manager);
  const r = await viewer._post('/api/curriculum/stage', { stage: '3/6' }, {});
  assert.strictEqual(pushed.length, 0, 'nothing is pushed to an idle trainer');
  assert.match(r.message, /LEARN 3\/6 \(jump_dummy\) picked: used when training starts/);
  assert.strictEqual(viewer.curriculumState().pending, 3);
  await viewer._post('/api/start', { mode: 'train' }, {});
  const start = pushed.find((m) => m.mode === 'train');
  assert.ok(start, 'Start Training reached the trainer');
  assert.strictEqual(start.stage, 'jump_dummy');
  assert.strictEqual(start.curriculum, true);
  assert.strictEqual(viewer.curriculumState().pending, null);
});

test('the selector is on the training control bar and in Control Hub > Brains', () => {
  for (const id of ['stage-ctl', 'stage-select', 'stage-auto', 'hub-stage', 'stage-select-hub', 'stage-auto-hub']) assert.match(html, new RegExp(`id="${id}"`));
  const opts = html.match(/<select id="stage-select"[^>]*>([\s\S]*?)<\/select>/)[1];
  assert.deepStrictEqual([...opts.matchAll(/value="(\d)"/g)].map((m) => m[1]), ['1', '2', '3', '4', '5', '6']);
  const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(app, /\/api\/curriculum\/stage/);
});
