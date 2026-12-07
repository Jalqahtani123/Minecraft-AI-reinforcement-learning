'use strict';
// `npm test`: syntax checks (node --check for every JS file, a Python compile for every Python file, JSON manifests), then the Node and Python unit tests.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const walk = (dir, ext) =>
  fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'vendor' || e.name === '__pycache__' ? [] : walk(rel, ext);
    return e.name.endsWith(ext) ? [rel] : [];
  });

let failed = 0;
const run = (cmd, args, label) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) {
    failed++;
    console.error(`FAIL ${label}\n${r.stderr || r.error}`);
  } else console.log(`  ok   ${label}`);
};
for (const f of ['bot', 'scripts'].flatMap((d) => walk(d, '.js'))) run(process.execPath, ['--check', f], f);
const py = process.platform === 'win32' ? 'python' : 'python3';
for (const f of walk('rl', '.py')) run(py, ['-B', '-c', 'import sys;compile(open(sys.argv[1],encoding="utf-8").read(),sys.argv[1],"exec")', f], f);
// The four root launchers: START.bat / start.sh (one click into http://localhost:3001, no terminal menu) and UPDATE_REPAIR.bat /
// update-repair.sh (backup -> git pull --ff-only -> repair). The .bat files must keep CRLF (cmd.exe), the .sh files LF.
const LAUNCHERS = { 'START.bat': '\r\n', 'UPDATE_REPAIR.bat': '\r\n', 'start.sh': '\n', 'update-repair.sh': '\n' };
for (const [f, eol] of Object.entries(LAUNCHERS)) {
  const text = fs.existsSync(path.join(ROOT, f)) ? fs.readFileSync(path.join(ROOT, f), 'utf8') : null;
  const ok = text !== null && (eol === '\r\n' ? !/(^|[^\r])\n/.test(text) : !text.includes('\r'));
  if (ok) console.log(`  ok   ${f} (${eol === '\r\n' ? 'CRLF' : 'LF'})`);
  else {
    failed++;
    console.error(`FAIL ${f}: ${text === null ? 'missing' : `must use ${eol === '\r\n' ? 'CRLF' : 'LF'} line endings (.gitattributes)`}`);
  }
}
if (process.platform !== 'win32') for (const f of ['start.sh', 'update-repair.sh', 'scripts/setup.sh']) run('bash', ['-n', f], f);
require('../bot/defaults').ensureConfig(); // a deleted / broken default file is recreated first (self-healing)
const skillManifests = fs.existsSync(path.join(ROOT, 'skills')) ? walk('skills', '.json') : [];
for (const f of ['config/settings.default.json', 'config/rewards.default.json', 'package.json', ...skillManifests]) run(process.execPath, ['-e', `JSON.parse(require('fs').readFileSync(${JSON.stringify(f)},'utf8'))`], f);
// Unit tests: Node (node:test) and Python (unittest; the PyTorch tests skip themselves when torch is missing).
// The tests never write to the real external backup vault (~/.mc-rl-bot-backups/): tests of the vault name their own folder.
const testEnv = { ...process.env, MCRL_VAULT: 'off' };
const unit = (cmd, args, label) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', env: testEnv });
  if (r.status !== 0) {
    failed++;
    console.error(`FAIL ${label}\n${r.stdout || ''}${r.stderr || r.error}`);
  } else console.log(`  ok   ${label}`);
};
const nodeTests = fs.readdirSync(path.join(ROOT, 'scripts', 'tests')).filter((f) => f.endsWith('.test.js')).map((f) => path.join('scripts', 'tests', f));
unit(process.execPath, ['--test', ...nodeTests], 'node --test scripts/tests');
unit(py, ['-B', '-m', 'unittest', 'discover', '-s', 'rl/tests', '-t', '.'], 'python -m unittest rl/tests');
if (failed) process.exit(1);
console.log('All checks passed');
