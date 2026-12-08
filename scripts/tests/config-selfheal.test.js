'use strict';
// Regression: deleting (or corrupting) config/settings.json, config/settings.default.json and config/rewards.default.json must
// never crash an entry point with ENOENT. Every launcher option (1-3, plus the --choice 4 alias), scripts/setup_local_server.js, scripts/setup.js and the
// Python side boot in a scratch copy of the repository and recreate the files from the defaults built into bot/defaults.js.

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const FILES = ['settings.json', 'settings.default.json', 'rewards.default.json'];
const py = process.platform === 'win32' ? 'python' : 'python3';

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-heal-'));
  for (const d of ['bot', 'scripts', 'rl', 'skills']) {
    fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true, filter: (src) => !/__pycache__/.test(src) });
  }
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  fs.mkdirSync(path.join(dir, 'config'));
  fs.mkdirSync(path.join(dir, 'models'));
  return dir;
}

const run = (dir, cmd, args) => spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', timeout: 120000, env: { ...process.env, VEXBOT_ROOT: dir, VEXBOT_NO_BROWSER: '1' } });
const cfg = (dir, f) => path.join(dir, 'config', f);
const wipe = (dir) => {
  for (const f of fs.readdirSync(path.join(dir, 'config'))) fs.rmSync(cfg(dir, f));
};

function assertHealed(dir, label, r) {
  assert.ok(!/ENOENT/.test(`${r.stdout}${r.stderr}`), `${label}: ENOENT\n${r.stdout}\n${r.stderr}`);
  assert.strictEqual(r.status, 0, `${label}: exit ${r.status}\n${r.stdout}\n${r.stderr}`);
  const { CANONICAL_SETTINGS, CANONICAL_REWARDS } = require('../../bot/defaults');
  for (const f of [...FILES, 'rewards.json']) assert.ok(fs.existsSync(cfg(dir, f)), `${label}: config/${f} was not recreated`);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(cfg(dir, 'settings.default.json'))), CANONICAL_SETTINGS);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(cfg(dir, 'settings.json'))), CANONICAL_SETTINGS);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(cfg(dir, 'rewards.default.json'))), CANONICAL_REWARDS);
}

test('the defaults built into bot/defaults.js are exactly the tracked config/*.default.json files', () => {
  const { CANONICAL_SETTINGS, CANONICAL_REWARDS } = require('../../bot/defaults');
  assert.deepStrictEqual(CANONICAL_SETTINGS, JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'))));
  assert.deepStrictEqual(CANONICAL_REWARDS, JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rewards.default.json'))));
  assert.ok(Object.isFrozen(CANONICAL_SETTINGS) && Object.isFrozen(CANONICAL_SETTINGS.training), 'the built-in copy cannot be mutated');
});

test('options 1-3 (and the --choice 4 alias), setup_local_server.js, setup.js and Python boot with every config file deleted and recreate them', () => {
  const dir = sandbox();
  try {
    const node = process.execPath;
    const launcher = ['scripts/launcher.js', '--skip-check', '--dry-run', '--no-browser'];
    const cases = [
      ['option 1 (Start Training)', node, [...launcher, '--choice', '1', '--brain', 'demo', '--arenas', '2']],
      ['option 2 (Screen Control)', node, [...launcher, '--choice', '2', '--brain', 'demo']],
      ['option 3 (Update & Repair)', node, [...launcher, '--choice', '3']],
      ['--choice 4 (alias of option 3)', node, [...launcher, '--choice', '4']],
      ['scripts/setup_local_server.js', node, ['scripts/setup_local_server.js', '--no-download']],
      ['bot/defaults.js CLI', node, ['bot/defaults.js']],
      ['rl.config.load_settings', py, ['-B', '-c', 'from rl.config import load_settings; assert load_settings()["parallel_arenas"] == 20']],
      ['rl.rewards defaults', py, ['-B', '-c', 'from rl.rewards import DEFAULTS; assert len(DEFAULTS) == 35']],
    ];
    for (const [label, cmd, args] of cases) {
      wipe(dir);
      assertHealed(dir, label, run(dir, cmd, args));
    }
    assert.ok(fs.existsSync(path.join(dir, 'local_server', 'server.properties')), 'setup_local_server.js wrote the server files');
    assert.ok(!fs.existsSync(path.join(dir, 'models', 'trash_backups')), 'a dry-run update changes nothing');
    wipe(dir);
    const r = run(dir, node, ['scripts/setup.js', '--json']); // exit 1 is fine here (a runtime may be missing); stdout stays JSON
    assert.ok(JSON.parse(r.stdout).node, r.stdout);
    for (const f of FILES) assert.ok(fs.existsSync(cfg(dir, f)), `setup.js: ${f}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('corrupted config files are kept as <name>.broken and restored, user values in a valid settings.json are never touched', () => {
  const dir = sandbox();
  try {
    fs.writeFileSync(cfg(dir, 'settings.json'), '{ hand edited, broken');
    fs.writeFileSync(cfg(dir, 'settings.default.json'), 'not json');
    fs.writeFileSync(cfg(dir, 'rewards.default.json'), '[1, 2]');
    const r = run(dir, process.execPath, ['scripts/setup_local_server.js', '--no-download']);
    assertHealed(dir, 'corrupt', r);
    assert.strictEqual(fs.readFileSync(cfg(dir, 'settings.json.broken'), 'utf8'), '{ hand edited, broken');
    assert.strictEqual(fs.readFileSync(cfg(dir, 'settings.default.json.broken'), 'utf8'), 'not json');
    assert.strictEqual(fs.readFileSync(cfg(dir, 'rewards.default.json.broken'), 'utf8'), '[1, 2]');

    const mine = JSON.parse(fs.readFileSync(cfg(dir, 'settings.json')));
    mine.parallel_arenas = 37;
    delete mine.elo; // a key a newer version added
    fs.writeFileSync(cfg(dir, 'settings.json'), JSON.stringify(mine));
    fs.rmSync(cfg(dir, 'settings.default.json'));
    assert.strictEqual(run(dir, process.execPath, ['scripts/launcher.js', '--skip-check', '--dry-run', '--choice', '3']).status, 0);
    const after = JSON.parse(fs.readFileSync(cfg(dir, 'settings.json')));
    assert.strictEqual(after.parallel_arenas, 37, 'your value is kept');
    assert.ok(after.elo, 'the missing key is merged back in');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runtime writers rebuild a settings.json that was deleted while the bot runs (never a one-key file)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-heal-rt-'));
  try {
    const file = path.join(dir, 'settings.json');
    const { persistArenaCount } = require('../../bot/counts');
    const { persistRequireNameplate } = require('../../bot/config');
    const { writeCombatAtomic } = require('../../bot/combat');
    const { readHardware, writeHardwareAtomic } = require('../../bot/hardware');
    persistArenaCount(12, file);
    let s = JSON.parse(fs.readFileSync(file));
    assert.strictEqual(s.parallel_arenas, 12);
    assert.ok(s.training && s.bridge && s.screen, 'the rest of the defaults are there');
    fs.rmSync(file);
    persistRequireNameplate(file, true);
    s = JSON.parse(fs.readFileSync(file));
    assert.strictEqual(s.screen.require_nameplate, true);
    assert.ok(s.training);
    fs.rmSync(file);
    assert.strictEqual(readHardware(file).compute_device, 'auto');
    writeHardwareAtomic(file, { compute_device: 'cpu', custom_device: '' });
    assert.strictEqual(JSON.parse(fs.readFileSync(file)).compute_device, 'cpu');
    fs.rmSync(file);
    writeCombatAtomic(file, {});
    assert.ok(JSON.parse(fs.readFileSync(file)).training);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a section replaced by null / a string / a list is restored from the defaults (Node and Python agree), user values are kept', () => {
  const dir = sandbox();
  try {
    const mine = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json')));
    Object.assign(mine, { viewer: null, match: 'oops', screen: [1, 2], parallel_arenas: 7 });
    mine.training.net_arch = [64, 64]; // a user value inside an intact section
    fs.writeFileSync(cfg(dir, 'settings.json'), JSON.stringify(mine));
    const r = run(dir, process.execPath, ['-e', 'const c = require("./bot/config").load(); console.log(JSON.stringify([c.viewer.port, c.match.target, c.screen.fps, c.parallel_arenas]))']);
    assert.strictEqual(r.status, 0, r.stderr);
    const { CANONICAL_SETTINGS } = require('../../bot/defaults');
    assert.deepStrictEqual(JSON.parse(r.stdout), [CANONICAL_SETTINGS.viewer.port, 'local', CANONICAL_SETTINGS.screen.fps, 7]);
    const saved = JSON.parse(fs.readFileSync(cfg(dir, 'settings.json')));
    assert.deepStrictEqual(saved.viewer, CANONICAL_SETTINGS.viewer, 'the repaired section is written back');
    assert.deepStrictEqual(saved.training.net_arch, [64, 64], 'user values are never overwritten');
    const p = run(dir, py, ['-B', '-c', 'import json; from rl.config import load_settings; s = load_settings(); print(json.dumps([s["viewer"]["port"], s["match"]["target"], s["parallel_arenas"], s["training"]["net_arch"]]))']);
    assert.strictEqual(p.status, 0, p.stderr);
    assert.deepStrictEqual(JSON.parse(p.stdout), [CANONICAL_SETTINGS.viewer.port, 'local', 7, [64, 64]]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
