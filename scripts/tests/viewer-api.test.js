'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Viewer } = require('../../bot/viewer');
const { Models } = require('../../bot/models');
const { SkillStore } = require('../../bot/skills');

const CONFIG = path.resolve(__dirname, '..', '..', 'config');

/** A Viewer wired to temp files and a fake manager; _post is the same code path the HTTP API uses. */
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-api-'));
  const cfgDir = path.join(dir, 'config');
  fs.mkdirSync(cfgDir);
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(CONFIG, f), path.join(cfgDir, f));
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), path.join(cfgDir, 'settings.json'));
  fs.copyFileSync(path.join(CONFIG, 'rewards.default.json'), path.join(cfgDir, 'rewards.json'));
  const modelsDir = path.join(dir, 'models');
  fs.mkdirSync(modelsDir);
  const models = new Models({}, modelsDir);
  const create = models.create.bind(models);
  models.create = (name) =>
    create(name, async () => {
      fs.mkdirSync(path.join(modelsDir, name));
      fs.writeFileSync(path.join(modelsDir, name, 'weights.pt'), 'w');
      fs.writeFileSync(path.join(modelsDir, name, 'metadata.json'), JSON.stringify({ model_name: name, total_steps: 0 }));
      return { code: 0, stdout: '', stderr: '' };
    });
  const pushed = [];
  const manager = { push: (m) => (pushed.push(m), true), arenas: [], setKit() {} };
  const settingsFile = path.join(cfgDir, 'settings.json');
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile)), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, {
    models,
    rewardsFile: path.join(cfgDir, 'rewards.json'),
    settingsFile,
    skills: new SkillStore({ settingsFile, models }),
    share: { pinHint: null },
    access: { pin: '0000' },
  });
  return { viewer, models, pushed, cfgDir, modelsDir, settingsFile };
}

test('brain management API: create (fresh), duplicate, rename, switch, delete to trash, restore, purge', async () => {
  const { viewer, models, pushed, modelsDir } = setup();
  const post = (p, b) => viewer._post(p, b, {});
  let r = await post('/api/models/create', { name: 'fresh' });
  assert.strictEqual(r.active, 'fresh');
  assert.match(r.message, /fresh, untrained/);
  r = await post('/api/models/duplicate', { name: 'fresh', to: 'twin' });
  assert.deepStrictEqual(models.names(), ['fresh', 'twin']);
  r = await post('/api/models/rename', { name: 'twin', to: 'renamed' });
  assert.deepStrictEqual(models.names(), ['fresh', 'renamed']);
  r = await post('/api/models/select', { name: 'renamed' });
  assert.strictEqual(r.active, 'renamed');
  r = await post('/api/models/delete', { name: 'fresh' });
  assert.strictEqual(r.trash.length, 1);
  assert.ok(fs.existsSync(path.join(modelsDir, 'trash_backups', r.trash[0].id, 'weights.pt')));
  r = await post('/api/models/restore', { id: r.trash[0].id });
  assert.ok(models.has('fresh'));
  const id = (await post('/api/models/delete', { name: 'fresh' })).trash[0].id;
  r = await post('/api/models/purge', { id });
  assert.deepStrictEqual(r.trash, []);
  assert.ok(pushed.some((m) => m.type === 'brain'), 'the trainer is told to reload the brain');
  await assert.rejects(post('/api/models/create', { name: 'renamed' }), /already exists/);
});

test('skills API persists to settings.json and the active brain, and Reset to Defaults restores rewards + combat', async () => {
  const { viewer, models, cfgDir, settingsFile } = setup();
  const post = (p, b) => viewer._post(p, b, {});
  await post('/api/models/create', { name: 'b1' });
  let r = await post('/api/skills', { id: 'shield_pvp', enabled: false });
  assert.strictEqual(r.skills.find((s) => s.id === 'shield_pvp').enabled, false);
  r = await post('/api/skills', { id: 'axe_pvp', mode: 'frozen' });
  assert.match(r.message, /Frozen/);
  assert.ok(fs.existsSync(path.join(models.dir, 'b1', 'frozen_skills', 'axe_pvp', 'skill_snapshot.json')));
  r = await post('/api/skills/reset', { id: 'axe_pvp' });
  assert.strictEqual(r.skills.find((s) => s.id === 'axe_pvp').snapshot, null);
  assert.ok(JSON.parse(fs.readFileSync(settingsFile)).skills.disabled.includes('shield_pvp'));
  assert.ok(!JSON.parse(fs.readFileSync(path.join(models.dir, 'b1', 'metadata.json'))).skills.includes('shield_pvp'));
  assert.ok(viewer.skills.blocked().has('shield_block_bonus'));

  await post('/api/tuning', { rewards: { missed_swing_penalty: -1.5, hit_landed: 2 }, combat: { 'combat.min_attack_cooldown': 0.95 } });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(cfgDir, 'rewards.json'))).missed_swing_penalty, -1.5);
  r = await post('/api/tuning/reset', {}); // the old name of /api/tuning/best
  const rewards = JSON.parse(fs.readFileSync(path.join(cfgDir, 'rewards.json')));
  assert.deepStrictEqual([rewards.missed_swing_penalty, rewards.hit_landed, rewards.early_swing_penalty, rewards.optimal_spacing_per_tick, rewards.facing_away_per_tick], [-0.12, 1.6, -0.15, 0.03, -0.05]);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile)).combat.min_attack_cooldown, 0.9);
  assert.deepStrictEqual(rewards, JSON.parse(fs.readFileSync(path.join(cfgDir, 'rewards.default.json'))), 'Reset to Defaults == config/rewards.default.json');
  // Save & Apply is all-or-nothing: one bad value (a rewarded air swing) writes nothing.
  await assert.rejects(post('/api/tuning', { rewards: { hit_landed: 2, missed_swing_penalty: 1 } }), /between/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(cfgDir, 'rewards.json'))), rewards);
});

test('the brain being trained cannot be deleted or renamed under the trainer; inverted spacing is refused', async () => {
  const { viewer, models } = setup();
  const post = (p, b) => viewer._post(p, b, {});
  await post('/api/models/create', { name: 'live' });
  await post('/api/models/create', { name: 'idle' });
  await post('/api/models/select', { name: 'live' });
  viewer.manager.hasTrainer = () => true;
  await assert.rejects(post('/api/models/delete', { name: 'live' }), /being trained/);
  await assert.rejects(post('/api/models/rename', { name: 'live', to: 'moved' }), /being trained/);
  assert.ok(models.has('live'), 'still there');
  await post('/api/models/delete', { name: 'idle' }); // other brains are fine
  viewer.manager.hasTrainer = () => false;
  await post('/api/models/rename', { name: 'live', to: 'moved' }); // no trainer: allowed
  await assert.rejects(post('/api/rewards', { spacing_min: 5, spacing_max: 3 }), /spacing_min/);
});

test('picking a number in the Arenas dropdown saves parallel_arenas to config/settings.json (also before a trainer is connected)', async () => {
  const { viewer, pushed, settingsFile } = setup();
  const post = (p, b) => viewer._post(p, b, {});
  let r = await post('/api/arenas', { n: 33 });
  assert.strictEqual(r.arenas, 33);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile)).parallel_arenas, 33);
  assert.ok(pushed.some((m) => m.type === 'resize' && m.n === 33));
  await assert.rejects(post('/api/arenas', { n: 61 }), /1 to 60/);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile)).parallel_arenas, 33, 'an invalid count is never saved');
  viewer.manager.push = () => false; // no trainer yet: still remembered
  r = await post('/api/arenas', { n: 7 });
  assert.match(r.message, /saved/);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile)).parallel_arenas, 7);
});
