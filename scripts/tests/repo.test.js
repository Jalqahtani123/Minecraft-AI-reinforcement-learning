'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { DEFAULT_REWARDS } = require('../../bot/rewards');
const { javaMajor, pythonVersion, report, MESSAGES } = require('../setup');
const { buildPlan, parseServer, parseArenas, parseArgs } = require('../launcher');
const { validateCount } = require('../../bot/counts');

const ROOT = path.resolve(__dirname, '..', '..');

test('LICENSE is MIT with the project attribution and README points to it with the responsible-use notice', () => {
  const lic = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
  assert.match(lic, /^MIT License/);
  assert.match(lic, /Copyright \(c\) 2026 Jassem \/ GGKJassem & Contributors/);
  assert.match(lic, /WITHOUT WARRANTY OF ANY KIND/);
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /\(LICENSE\)/);
  assert.match(readme, /Terms of Service/);
});

test('the repository root stays clean: only the allowed entries, no .zip anywhere', () => {
  const allowedFiles = new Set(['START.bat', 'start.sh', 'update-repository.bat', 'update-repository.sh', 'README.md', 'LICENSE', '.gitignore', '.gitattributes', 'package.json', 'package-lock.json']);
  const allowedDirs = new Set(['bot', 'rl', 'viewer', 'scripts', 'config', 'models', 'skills', 'local_server', 'node_modules', '.git', '.venv', 'logs']);
  for (const e of fs.readdirSync(ROOT, { withFileTypes: true })) {
    assert.ok(e.isDirectory() ? allowedDirs.has(e.name) : allowedFiles.has(e.name), `unexpected root entry: ${e.name}`);
  }
  // No archive is tracked, none sits in the root or directly in models/ (migrated legacy zips live in models/trash_backups/legacy_zips/).
  const tracked = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  if (tracked.status === 0) assert.deepStrictEqual(tracked.stdout.split('\n').filter((f) => f.endsWith('.zip')), []);
  const strays = [ROOT, path.join(ROOT, 'models')].flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.zip')).map((f) => path.join(d, f)) : []));
  assert.deepStrictEqual(strays.map((f) => path.relative(ROOT, f)), []);
});

test('anti-pacifist reward defaults are identical in config/rewards.default.json and bot/rewards.js', () => {
  const want = { optimal_spacing_per_tick: 0.003, facing_away_per_tick: -0.05, missed_swing: -0.25, early_swing_penalty: -0.25 };
  const shipped = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rewards.default.json'), 'utf8'));
  for (const [k, v] of Object.entries(want)) {
    assert.strictEqual(shipped[k], v, `rewards.default.json ${k}`);
    assert.strictEqual(DEFAULT_REWARDS[k], v, `bot/rewards.js ${k}`);
  }
  assert.deepStrictEqual(Object.keys(DEFAULT_REWARDS).sort(), Object.keys(shipped).sort());
});

test('Java / Python version parsing and the combined missing-requirements message', () => {
  assert.strictEqual(javaMajor('openjdk version "21.0.4" 2024-07-16'), 21);
  assert.strictEqual(javaMajor('java version "1.8.0_391"'), 8);
  assert.strictEqual(javaMajor('openjdk version "17"'), 17);
  assert.strictEqual(javaMajor('command not found'), 0);
  assert.deepStrictEqual(pythonVersion('Python 3.12.4'), [3, 12]);
  assert.strictEqual(pythonVersion('Python was not found; run without arguments to install from the Microsoft Store'), null);
  const r = report({ java: { ok: false }, python: { ok: false }, node: { ok: true } });
  const text = r.lines.join('\n');
  assert.deepStrictEqual(r.missing, ['java', 'python']);
  assert.match(text, /https:\/\/adoptium\.net/);
  assert.match(text, /winget install -e --id EclipseAdoptium\.Temurin\.21\.JRE/);
  assert.match(text, /Add python\.exe to PATH/);
  assert.match(text, /winget install -e --id Python\.Python\.3\.12/);
  assert.match(text, /The project will not work until the requirement\(s\) above are installed\./);
  assert.match(text, /CLOSE this terminal/);
  assert.match(MESSAGES.node.join(' '), /OpenJS\.NodeJS\.LTS/);
  assert.deepStrictEqual(report({ java: { ok: true }, python: { ok: true }, node: { ok: true } }).missing, []);
});

test('launcher plans: training with up to 60 arenas, join a server, screen control with the F8 safety stop', () => {
  const settings = { server: { port: 25565 }, parallel_arenas: 20 };
  assert.deepStrictEqual(buildPlan(1, { arenas: '60' }, settings).request, { mode: 'train', arenas: 60 });
  assert.throws(() => buildPlan(1, { arenas: '61' }, settings), /1 to 60/);
  assert.throws(() => validateCount(61), /1 to 60/);
  assert.deepStrictEqual(buildPlan(2, { server: 'play.example.net' }, settings).request, { mode: 'play', bots: 1, kit: 'sword', host: 'play.example.net', port: 25565 });
  const screen = buildPlan(2, { server: '127.0.0.1:25566', screen: true, player: 'Steve_1' }, settings);
  assert.strictEqual(screen.request.mode, 'screen');
  assert.match(screen.text, /F8/);
  assert.throws(() => buildPlan(2, { server: 'x:1', screen: true, player: 'a' }, settings), /player name/);
  assert.throws(() => parseServer('bad host!'), /not a server address/);
  assert.strictEqual(parseArenas(undefined), undefined);
  assert.throws(() => parseArgs(['--nope']), /unknown flag/);
});

test('START.bat: runs from its own folder, checks Node first, quotes paths, pauses on failure and calls only files that exist', () => {
  const bat = fs.readFileSync(path.join(__dirname, '..', '..', 'START.bat'), 'utf8');
  assert.match(bat, /cd \/d "%~dp0"/);
  assert.match(bat, /where node/);
  assert.match(bat, /node "%~dp0scripts\\launcher\.js" %\*/);
  assert.match(bat, /pause/);
  assert.ok(bat.includes('\r\n'), 'CRLF line endings');
  for (const m of bat.matchAll(/%~dp0([\w\\.]+)/g)) assert.ok(fs.existsSync(path.join(__dirname, '..', '..', m[1].replace(/\\/g, '/'))), `START.bat references missing ${m[1]}`);
  for (const gone of ['bootstrap.bat', 'open_when_ready.bat', 'start.bat']) assert.ok(!fs.existsSync(path.join(__dirname, '..', gone)), `${gone} was folded into the launcher`);
});

test('launcher dry runs: menu choices 1-4 only, update / setup need no brain, unknown choice falls back to dashboard-only', () => {
  const { spawnSync } = require('child_process');
  const run = (...a) => spawnSync(process.execPath, [path.join(__dirname, '..', 'launcher.js'), '--skip-check', '--dry-run', ...a], { encoding: 'utf8', env: { ...process.env, VEXBOT_NO_BROWSER: '1' } });
  const train = run('--choice', '1', '--arenas', '60');
  assert.strictEqual(train.status, 0, train.stderr);
  assert.match(train.stdout, /rl\.hub/);
  assert.match(train.stdout, /"arenas":60/);
  assert.match(train.stdout, /Ctrl\+C \(the active brain is saved first\)/);
  assert.notStrictEqual(run('--choice', '1', '--arenas', '61').status, 0);
  assert.match(run('--choice', '2', '--server', 'play.example.net:25565').stdout, /"mode":"play"/);
  assert.match(run('--choice', '99').stdout, /Dashboard only/);
});
