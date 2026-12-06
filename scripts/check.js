'use strict';
// `npm test`: syntax check only (node --check for every JS file, python -m py_compile for every Python file).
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
for (const f of ['bot', 'viewer', 'scripts'].flatMap((d) => walk(d, '.js'))) run(process.execPath, ['--check', f], f);
const py = process.platform === 'win32' ? 'python' : 'python3';
for (const f of walk('rl', '.py')) run(py, ['-B', '-c', 'import sys;compile(open(sys.argv[1],encoding="utf-8").read(),sys.argv[1],"exec")', f], f);
if (process.platform !== 'win32') for (const f of ['start.sh', 'update-repository.sh', 'setup.sh', 'scripts/setup.sh']) run('bash', ['-n', f], f);
for (const f of ['config/settings.default.json', 'config/rewards.default.json', 'package.json']) run(process.execPath, ['-e', `JSON.parse(require('fs').readFileSync(${JSON.stringify(f)},'utf8'))`], f);
if (failed) process.exit(1);
console.log('All checks passed');
