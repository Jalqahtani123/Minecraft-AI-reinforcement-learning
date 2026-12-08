'use strict';
// The end-to-end showcase test (npm run test:showcase = scripts/e2e_showcase_test.js + python -m rl.showcase) stays wired up:
// the npm script, Tests A-F + H + I, the vault switched off before anything is required, the models/ guard, and the Python half's
// fastest check (every reward category frozen pays 0) run on a temp config. The full showcase is not run here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { findPython } = require('../../bot/python');
const { REWARD_CATEGORIES } = require('../../bot/rewards');

const ROOT = path.resolve(__dirname, '..', '..');
const RUNNER = fs.readFileSync(path.join(ROOT, 'scripts', 'e2e_showcase_test.js'), 'utf8');
const PY = fs.readFileSync(path.join(ROOT, 'rl', 'showcase.py'), 'utf8');

test('npm run test:showcase runs scripts/e2e_showcase_test.js: Tests A-F + H + I, temp folders, vault off, models/ guard', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.scripts['test:showcase'], 'node scripts/e2e_showcase_test.js');
  const firstRequire = RUNNER.indexOf('require(');
  for (const env of ["process.env.MCRL_VAULT = 'off'", "process.env.MCRL_OVERLAY = 'off'", "process.env.MCPVP_FAKE_SCREEN = '1'"]) {
    assert.ok(RUNNER.includes(env) && RUNNER.indexOf(env) < firstRequire, `${env} before the first require`);
  }
  for (const id of ['A', 'B', 'C', 'D', 'E', 'F', 'H', 'I']) assert.match(RUNNER, new RegExp(`async function test${id}\\(\\)`), `Test ${id}`);
  assert.match(RUNNER, /fingerprint\(models\)/, 'the repository models/ is fingerprinted before and after');
  assert.match(RUNNER, /\/\\\.zip\$\/i\.test\(f\)/, 'and checked for .zip files');
  assert.match(RUNNER, /fs\.mkdtempSync\(path\.join\(os\.tmpdir\(\)/, 'every test works in a temp folder');
  assert.doesNotMatch(RUNNER, /[A-Za-z]:\\\\/, 'no drive-letter paths');
  for (const cmd of ['categories', 'ppo', 'throughput', 'screen', 'roam']) assert.match(PY, new RegExp(`"${cmd}"`), `rl.showcase ${cmd}`);
  assert.match(PY, /tempfile\.TemporaryDirectory\(\)/, 'the PPO brain store is a temp folder');
});

test('python -m rl.showcase categories: every frozen category pays 0, the slider values are kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-showcase-unit-'));
  const settings = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'), 'utf8'));
  settings.rewards_enabled = Object.fromEntries(Object.keys(REWARD_CATEGORIES).map((id) => [id, false]));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings));
  fs.copyFileSync(path.join(ROOT, 'config', 'rewards.default.json'), path.join(dir, 'rewards.json'));
  const r = spawnSync(findPython(), ['-m', 'rl.showcase', 'categories', '--settings', path.join(dir, 'settings.json'), '--rewards', path.join(dir, 'rewards.json')],
    { cwd: ROOT, encoding: 'utf8', timeout: 120000, env: { ...process.env, MCRL_VAULT: 'off' } });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.strictEqual(r.status, 0, r.stderr || r.stdout);
  const out = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
  assert.strictEqual(out.blocked_keys, 37);
  assert.ok(out.checks.length >= 3 && out.checks.every((c) => c.ok), JSON.stringify(out.checks));
});
