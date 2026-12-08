'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Models } = require('../../bot/models');
const { SkillStore, discover, resolveModes } = require('../../bot/skills');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-'));
function brain(dir, name, meta = {}) {
  fs.mkdirSync(path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, name, 'weights.pt'), 'w');
  fs.writeFileSync(path.join(dir, name, 'metadata.json'), JSON.stringify({ model_name: name, display_name: name, elo: 1000, total_steps: 5, ...meta }));
}

test('brains list, rename, duplicate keep metadata and selection in sync', () => {
  const dir = tmp();
  const m = new Models({}, dir);
  brain(dir, 'one');
  m.select({ active: 'one' });
  assert.strictEqual(m.rename('one', 'two'), 'two');
  assert.strictEqual(m.selection().active, 'two');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'two', 'metadata.json'))).model_name, 'two');
  assert.strictEqual(m.duplicate('two', 'copy'), 'copy');
  assert.deepStrictEqual(m.names(), ['copy', 'two']);
  assert.throws(() => m.rename('two', 'copy'), /already exists/);
  assert.throws(() => m.folder('../escape'), /not a valid brain name/);
});

test('soft delete goes to trash_backups, restore never overwrites, purge removes one entry, housekeeping is hidden', () => {
  const dir = tmp();
  const m = new Models({}, dir);
  brain(dir, 'gone');
  fs.mkdirSync(path.join(dir, 'trash_backups', 'legacy_zips'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'trash_backups', 'update_backups'), { recursive: true });
  const id = m.softDelete('gone');
  assert.ok(fs.existsSync(path.join(dir, 'trash_backups', id, 'weights.pt')));
  assert.deepStrictEqual(m.trash().map((t) => t.name), ['gone']);
  brain(dir, 'gone'); // re-created meanwhile
  assert.strictEqual(m.restore(id), 'gone-restored');
  const id2 = m.softDelete('gone');
  m.purge(id2);
  assert.deepStrictEqual(m.trash(), []);
  assert.throws(() => m.restore('legacy_zips'), /not a valid trash id/);
  assert.throws(() => m.purge('update_backups'), /not a valid trash id/);
});

test('create asks Python for a fresh brain and refuses duplicates', async () => {
  const dir = tmp();
  const m = new Models({}, dir);
  let args = null;
  const ok = async (a) => {
    args = a;
    brain(dir, 'fresh', { total_steps: 0 });
    return { code: 0, stdout: '', stderr: '' };
  };
  assert.strictEqual(await m.create('fresh', ok), 'fresh');
  assert.deepStrictEqual(args, ['-m', 'rl.brains', 'create', 'fresh', '--models-dir', dir], 'the brain lands in this Models folder, never the configured one');
  await assert.rejects(m.create('fresh', ok), /already exists/);
  await assert.rejects(m.create('nope', async () => ({ code: 1, stdout: '', stderr: 'No module named torch' })), /could not create the brain: No module named torch/);
});

function skillsDir() {
  const root = tmp();
  const add = (id, extra = {}) => {
    fs.mkdirSync(path.join(root, id));
    fs.writeFileSync(path.join(root, id, 'skill.json'), JSON.stringify({ id, name: id, ...extra }));
  };
  return { root, add };
}

test('every shipped skill manifest is valid and discovered without a hard-coded list', () => {
  const { skills, problems } = discover();
  assert.deepStrictEqual(problems, []);
  assert.deepStrictEqual(Object.keys(skills).sort(), ['axe_pvp', 'shield_pvp', 'sword_pvp'], 'only the core Sword / Axe / Shield skills ship');
  assert.ok(fs.existsSync(path.join(__dirname, '..', '..', 'skills', '_template', 'skill.json')));
});

test('new skill folders appear automatically; invalid ones are reported and skipped', () => {
  const { root, add } = skillsDir();
  add('mine', { category: 'utility', enabled_by_default: false });
  add('bad', { items: ['laser'] });
  fs.mkdirSync(path.join(root, '_template'));
  const d = discover(root);
  assert.deepStrictEqual(Object.keys(d.skills), ['mine']);
  assert.strictEqual(d.problems[0].folder, 'bad');
  assert.deepStrictEqual(resolveModes(d.skills, null), { mine: 'off' });
});

test('toggling a skill persists to settings.json and the active brain metadata, and follows brain switches', () => {
  const { root, add } = skillsDir();
  add('a');
  add('b', { enabled_by_default: false });
  const dir = tmp();
  const models = new Models({}, dir);
  brain(dir, 'x');
  brain(dir, 'y', { skills: ['b'] });
  models.select({ active: 'x' });
  const settingsFile = path.join(tmp(), 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({ parallel_arenas: 3 }));
  const store = new SkillStore({ dir: root, settingsFile, models });
  assert.deepStrictEqual(store.enabledIds(), ['a']);
  store.set({ id: 'b', enabled: true });
  store.set({ id: 'a', enabled: false });
  const saved = JSON.parse(fs.readFileSync(settingsFile));
  assert.deepStrictEqual(saved.skills, { modes: { a: 'off', b: 'active' }, enabled: ['b'], disabled: ['a'] });
  assert.strictEqual(saved.parallel_arenas, 3, 'other settings are untouched');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'x', 'metadata.json'))).skills, ['b']);
  store.set({ enabled: ['a'] });
  models.select({ active: 'y' });
  assert.deepStrictEqual(store.syncFromBrain('y').enabled, ['b']);
  assert.throws(() => store.set({ id: 'nope', enabled: true }), /unknown skill/);
});

test('switched-off skills block their reward flashes', () => {
  const { root, add } = skillsDir();
  add('wind', { rewards: ['wind_charge_play_bonus'] });
  const store = new SkillStore({ dir: root, settingsFile: path.join(tmp(), 's.json'), models: null });
  assert.strictEqual(store.blocked().size, 0);
  fs.writeFileSync(store.settingsFile, JSON.stringify({ skills: { enabled: [], disabled: ['wind'] } }));
  store._blocked.at = 0;
  assert.ok(store.blocked().has('wind_charge_play_bonus'));
});

test('freeze: snapshot folder is created, the skill keeps acting but is not paid; unfreeze unlocks; off keeps the snapshot; reset wipes it', () => {
  const { root, add } = skillsDir();
  add('wind', { rewards: ['wind_charge_play_bonus'], items: ['wind_charge'] });
  const dir = tmp();
  const models = new Models({}, dir);
  brain(dir, 'x');
  models.select({ active: 'x' });
  const settingsFile = path.join(tmp(), 'settings.json');
  const store = new SkillStore({ dir: root, settingsFile, models });
  const snap = path.join(dir, 'x', 'frozen_skills', 'wind');

  let l = store.set({ id: 'wind', mode: 'frozen' });
  assert.ok(fs.existsSync(path.join(snap, 'policy.pt')) && fs.existsSync(path.join(snap, 'skill_snapshot.json')));
  assert.strictEqual(l.skills[0].mode, 'frozen');
  assert.ok(l.enabled.includes('wind'), 'a frozen skill keeps acting');
  assert.ok(store.blocked().has('wind_charge_play_bonus'), 'its rewards are no longer paid');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'x', 'metadata.json'))).skill_modes.wind, 'frozen');
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile)).skills.modes.wind, 'frozen');

  fs.writeFileSync(path.join(snap, 'policy.pt'), 'trained-bytes'); // a live snapshot written by the trainer
  store.set({ id: 'wind', mode: 'off' });
  assert.strictEqual(fs.readFileSync(path.join(snap, 'policy.pt'), 'utf8'), 'trained-bytes', 'off keeps the snapshot');
  assert.strictEqual(store.list().skills[0].snapshot !== null, true);
  store.set({ id: 'wind', mode: 'frozen' });
  assert.strictEqual(fs.readFileSync(path.join(snap, 'policy.pt'), 'utf8'), 'trained-bytes', 're-freezing restores the saved skill, not a new copy');

  l = store.set({ id: 'wind', mode: 'active' });
  assert.ok(!store.blocked().has('wind_charge_play_bonus'), 'unlocked: rewards can retrain it');
  assert.ok(fs.existsSync(snap));
  assert.throws(() => store.set({ id: 'wind', mode: 'sideways' }), /mode must be/);

  store.set({ id: 'wind', mode: 'frozen' });
  l = store.reset('wind');
  assert.ok(!fs.existsSync(snap));
  assert.strictEqual(l.skills[0].mode, 'active');
  assert.strictEqual(l.skills[0].snapshot, null);
});
