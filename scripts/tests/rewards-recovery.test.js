'use strict';
// A deleted or corrupted config/rewards.default.json is recreated from the built-in canonical copy instead of crashing (ENOENT).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { CANONICAL_REWARDS, loadDefaultRewards } = require('../../bot/rewards');
const { findPython } = require('../../bot/python');

const ROOT = path.resolve(__dirname, '..', '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-rw-'));

test('the built-in canonical defaults are identical to config/rewards.default.json', () => {
  assert.deepStrictEqual({ ...CANONICAL_REWARDS }, JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rewards.default.json'), 'utf8')));
});

test('a missing rewards.default.json is recreated, not an ENOENT crash', () => {
  const file = path.join(tmp(), 'config', 'rewards.default.json');
  const got = loadDefaultRewards(file);
  assert.deepStrictEqual(got, { ...CANONICAL_REWARDS });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...CANONICAL_REWARDS });
  assert.ok(!fs.existsSync(`${file}.broken`));
});

test('a corrupted defaults file is restored and the broken copy is kept; valid files are read as they are', () => {
  const file = path.join(tmp(), 'rewards.default.json');
  fs.writeFileSync(file, '{ not json');
  assert.deepStrictEqual(loadDefaultRewards(file), { ...CANONICAL_REWARDS });
  assert.strictEqual(fs.readFileSync(`${file}.broken`, 'utf8'), '{ not json');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...CANONICAL_REWARDS });
  fs.writeFileSync(file, JSON.stringify({ hit_landed: 2 }));
  assert.strictEqual(loadDefaultRewards(file).hit_landed, 2);
});

test('the Python trainer recovers the same way (it asks bot/rewards.js to recreate the file)', () => {
  const file = path.join(tmp(), 'rewards.default.json');
  const code = 'import sys\nfrom pathlib import Path\nfrom rl.rewards import load_defaults\nd = load_defaults(Path(sys.argv[1]))\nprint(len(d), d["hit_landed"])';
  const r = spawnSync(findPython(), ['-c', code, file], { cwd: ROOT, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), `${Object.keys(CANONICAL_REWARDS).length} ${CANONICAL_REWARDS.hit_landed}`);
  assert.ok(fs.existsSync(file));
});
