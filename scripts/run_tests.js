'use strict';

// `npm test`: JSON validity, JS/Python syntax checks and offline unit tests.
// Never launches Minecraft, a server or a GPU workload.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
let failures = 0;

function step(name, fn) {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${name}\n       ${String(err.message).split('\n').join('\n       ')}`);
  }
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited ${r.status}\n${r.stdout}${r.stderr}`);
  return r;
}

function jsFiles(dir) {
  return fs
    .readdirSync(path.join(ROOT, dir))
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join(dir, f));
}

console.log('JSON configs');
for (const f of ['config/settings.json', 'config/rewards.json', 'package.json']) {
  step(f, () => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')));
}

console.log('JavaScript syntax');
for (const f of [...jsFiles('bot'), ...jsFiles('scripts'), ...jsFiles('tests')]) {
  step(f, () => run(process.execPath, ['--check', f]));
}
// The dashboard frontend is ES modules (Three.js r187 is bundled in viewer/vendor/, no CDN).
for (const f of ['app.js', 'errors.js']) {
  step(`viewer/${f} (ES module)`, () => run(process.execPath, ['--input-type=module', '--check'], { input: fs.readFileSync(path.join(ROOT, 'viewer', f), 'utf8') }));
}

console.log('JavaScript unit tests');
for (const f of jsFiles('tests').filter((x) => x.endsWith('.test.js'))) {
  step(f, () => run(process.execPath, [f]));
}

console.log('Python syntax + unit tests');
step('python tests', () => {
  const py = ['python3', 'python'].find((c) => spawnSync(c, ['--version']).status === 0);
  if (!py) throw new Error('python not found on PATH');
  run(py, ['-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_*.py'], {
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
});

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nAll checks passed');
