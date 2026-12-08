'use strict';
// One source of truth: config/*.default.json drive bot/, rl/ and the dashboard in bot/ui/ (arena default 20, cap 60, anti-pacifist rewards).
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const json = (...p) => JSON.parse(read(...p));
const { DEFAULT_ARENAS, MAX_ARENAS } = require('../../bot/counts');
const { DEFAULT_REWARDS } = require('../../bot/rewards');
const { mergeMissing } = require('../../bot/config');
const { SkillStore } = require('../../bot/skills');
const { Models } = require('../../bot/models');
const py = process.platform === 'win32' ? 'python' : 'python3';

test('arena defaults agree everywhere: 20 on Enter, 1-60, default config, dropdown, Python', () => {
  const settings = json('config', 'settings.default.json');
  assert.strictEqual(DEFAULT_ARENAS, 20);
  assert.strictEqual(MAX_ARENAS, 60);
  assert.strictEqual(settings.parallel_arenas, DEFAULT_ARENAS);
  const html = require('../../bot/ui/page');
  const select = html.match(/<select id="arena-select"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(select, 'the Arenas dropdown exists');
  assert.deepStrictEqual([...select[1].matchAll(/<option value="(\d+)"/g)].map((x) => Number(x[1])), Array.from({ length: 60 }, (_, i) => i + 1));
  assert.match(select[1], /<option value="20" selected>20<\/option>/);
  assert.match(read('rl', 'scaling.py'), /MAX_ARENAS = 60/);
  assert.match(read('scripts', 'launcher.js'), /press Enter|Enter = \$\{DEFAULT_ARENAS\}/);
  const r = spawnSync(py, ['-B', '-c', 'import json; from rl.scaling import MAX_ARENAS, validate_arenas; print(MAX_ARENAS, json.load(open("config/settings.default.json"))["parallel_arenas"])'], { cwd: ROOT, encoding: 'utf8' });
  assert.strictEqual(r.stdout.trim(), '60 20', r.stderr);
});

test('reward defaults: one file, identical in Node and Python, anti-pacifist values intact', () => {
  const file = json('config', 'rewards.default.json');
  assert.deepStrictEqual(DEFAULT_REWARDS, file);
  assert.deepStrictEqual([file.optimal_spacing_per_tick, file.facing_away_per_tick, file.missed_swing_penalty, file.early_swing_penalty], [0.03, -0.05, -0.18, -0.28]);
  const r = spawnSync(py, ['-B', '-c', 'import json; from rl.rewards import DEFAULTS; print(json.dumps(DEFAULTS))'], { cwd: ROOT, encoding: 'utf8' });
  assert.deepStrictEqual(JSON.parse(r.stdout), Object.fromEntries(Object.entries(file).map(([k, v]) => [k, Number(v)])), r.stderr);
});

test('local config: created from defaults when missing, merged without touching customisations, a broken file is kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-cfg-'));
  const cfgDir = path.join(dir, 'config');
  fs.mkdirSync(cfgDir);
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(ROOT, 'config', f), path.join(cfgDir, f));
  const run = () => spawnSync(process.execPath, ['-e', "console.log(JSON.stringify(require('./bot/config').ensureConfig()))"], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, VEXBOT_ROOT: dir } });
  assert.strictEqual(run().status, 0); // requiring bot/config already creates both files
  const settings = path.join(cfgDir, 'settings.json');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(settings)), json('config', 'settings.default.json'));
  const custom = JSON.parse(fs.readFileSync(settings));
  custom.parallel_arenas = 41;
  custom.training.n_steps = 999;
  delete custom.elo.k; // a key a newer version added
  fs.writeFileSync(settings, JSON.stringify(custom));
  run();
  const merged = JSON.parse(fs.readFileSync(settings));
  assert.strictEqual(merged.parallel_arenas, 41);
  assert.strictEqual(merged.training.n_steps, 999);
  assert.strictEqual(merged.elo.k, json('config', 'settings.default.json').elo.k);
  fs.writeFileSync(path.join(cfgDir, 'rewards.json'), '{ broken by hand');
  run();
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(cfgDir, 'rewards.json'))), DEFAULT_REWARDS);
  assert.strictEqual(fs.readdirSync(cfgDir).filter((n) => n === 'rewards.json.broken').length, 1);
  assert.strictEqual(mergeMissing({ a: 1 }, { a: 2, b: 3 }), 1);
});

test('skill modes: a brain\'s metadata.json becomes the session state in settings.json exactly as the Python CLI does it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-skillsync-'));
  const modelsDir = path.join(dir, 'models');
  fs.mkdirSync(path.join(modelsDir, 'b'), { recursive: true });
  fs.writeFileSync(path.join(modelsDir, 'b', 'weights.pt'), 'w');
  fs.writeFileSync(path.join(modelsDir, 'b', 'metadata.json'), JSON.stringify({ skill_modes: { sword_pvp: 'frozen', axe_pvp: 'off', shield_pvp: 'active' } }));
  const settingsFile = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsFile, '{}');
  new SkillStore({ settingsFile, models: new Models({}, modelsDir) }).syncFromBrain('b');
  const js = JSON.parse(fs.readFileSync(settingsFile)).skills;
  const code = [
    'import json,sys',
    'from pathlib import Path',
    'from rl.brains import BrainStore',
    'from rl.skills import discover',
    'f=Path(sys.argv[2]); f.write_text("{}")',
    'BrainStore(sys.argv[1]).sync_skills_from_brain("b", discover(), f)',
    'print(f.read_text())',
  ].join('\n');
  const r = spawnSync(py, ['-B', '-c', code, modelsDir, path.join(dir, 'py.json')], { cwd: ROOT, encoding: 'utf8' });
  assert.deepStrictEqual(JSON.parse(r.stdout).skills, js, r.stderr);
  assert.deepStrictEqual(js.modes, { axe_pvp: 'off', shield_pvp: 'active', sword_pvp: 'frozen' });
});

test('reward presets: Best Optimization is the shipped default, the others genuinely differ from it', () => {
  const { REWARD_PRESETS, DEFAULT_REWARDS: D } = require('../../bot/rewards');
  assert.deepStrictEqual(REWARD_PRESETS.best.values, D);
  assert.strictEqual(Object.keys(REWARD_PRESETS)[0], 'best', 'listed first');
  for (const id of Object.keys(REWARD_PRESETS).filter((k) => k !== 'best')) {
    assert.notDeepStrictEqual(REWARD_PRESETS[id].values, D, `${id} must not be a copy of the defaults`);
    assert.strictEqual(Object.keys(REWARD_PRESETS[id].values).length, 35);
  }
  assert.ok(REWARD_PRESETS.aggressive_combo.values.hit_landed > D.hit_landed && REWARD_PRESETS.aggressive_combo.values.damage_taken > D.damage_taken);
});
