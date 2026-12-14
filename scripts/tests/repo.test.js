'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { DEFAULT_REWARDS, REWARD_META, REWARD_PRESETS, EVENT_REWARD, mergeRewards } = require('../../bot/rewards');
const { javaMajor, pythonVersion, report, MESSAGES } = require('../setup');
const { buildPlan, parseArenas, parseArgs, CHOICES } = require('../launcher');
const { validateCount } = require('../../bot/counts');

const ROOT = path.resolve(__dirname, '..', '..');

test('LICENSE is the attribution license, README points to it with the Ownership section, package.json credits Jassem', () => {
  const lic = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
  assert.match(lic, /^MC-RL-bot Attribution & Derivative Notice License\n/);
  assert.ok(lic.includes('Copyright (c) 2026 Jassem. All rights reserved except as granted below.'));
  assert.match(lic, /Jassem is the original creator and owner of MC-RL-bot/);
  assert.match(lic, /Claude/);
  for (const item of ['Original Creator', 'Inspiration Credit', 'Reason for Modification']) assert.ok(lic.includes(item), item);
  assert.match(lic, /"AS IS"/);
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /\(LICENSE\)/);
  assert.match(readme, /^## Ownership, Credits & License$/m);
  assert.ok(!/released under the \*\*MIT License/.test(readme));
  assert.match(readme, /Terms of Service/);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.author, 'Jassem');
  assert.strictEqual(pkg.license, 'SEE LICENSE IN LICENSE');
});

test('the repository root stays clean: only the allowed entries, no .zip anywhere', () => {
  const allowedFiles = new Set(['START.bat', 'start.sh', 'UPDATE_REPAIR.bat', 'update-repair.sh', 'README.md', 'CLAUDE.md', 'HANDOFF.md', 'LICENSE', '.gitignore', '.gitattributes', 'package.json', 'package-lock.json']);
  // .claude/ holds the tracked subagent definitions in .claude/agents/
  // replays/ is git-ignored runtime data (Replay Studio, replays/human_demos/, the doctor's replays/quarantine/), created on demand
  const allowedDirs = new Set(['bot', 'rl', 'scripts', 'config', 'models', 'skills', 'local_server', 'node_modules', '.git', '.venv', 'logs', 'replays', '.claude', 'docs']);
  for (const e of fs.readdirSync(ROOT, { withFileTypes: true })) {
    assert.ok(e.isDirectory() ? allowedDirs.has(e.name) : allowedFiles.has(e.name), `unexpected root entry: ${e.name}`);
  }
  // No archive is tracked, none sits in the root or directly in models/ (migrated legacy zips live in models/trash_backups/legacy_zips/).
  const tracked = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  if (tracked.status === 0) assert.deepStrictEqual(tracked.stdout.split('\n').filter((f) => f.endsWith('.zip')), []);
  const strays = [ROOT, path.join(ROOT, 'models')].flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.zip')).map((f) => path.join(d, f)) : []));
  assert.deepStrictEqual(strays.map((f) => path.relative(ROOT, f)), []);
});

test('rewards: one source of defaults (rewards.default.json), anti-pacifist values pinned, JS / Python / events / presets agree', () => {
  const want = { optimal_spacing_per_tick: 0.03, facing_away_per_tick: -0.04, missed_swing_penalty: -0.12, early_swing_penalty: -0.15 };
  const shipped = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rewards.default.json'), 'utf8'));
  for (const [k, v] of Object.entries(want)) {
    assert.strictEqual(shipped[k], v, `rewards.default.json ${k}`);
    assert.strictEqual(DEFAULT_REWARDS[k], v, `bot/rewards.js ${k}`);
  }
  const keys = Object.keys(shipped).sort();
  assert.deepStrictEqual(Object.keys(REWARD_META).sort(), keys, 'every default has a slider spec and vice versa');
  const py = require('child_process').spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', 'import json;from rl.rewards import DEFAULTS;print(json.dumps(DEFAULTS))'], { cwd: ROOT, encoding: 'utf8' });
  if (py.status === 0) assert.deepStrictEqual(JSON.parse(py.stdout), shipped, 'Python trainer uses the same defaults');
  for (const key of Object.values(EVENT_REWARD)) assert.ok(key in shipped, `event reward ${key} exists`);
  for (const [id, p] of Object.entries(REWARD_PRESETS)) for (const [k, v] of Object.entries(p.values)) assert.ok(v >= REWARD_META[k].min && v <= REWARD_META[k].max, `preset ${id}.${k} within slider range`);
  assert.deepStrictEqual(REWARD_PRESETS.best.values, shipped, 'Best Optimization (Recommended) == the defaults');
  assert.throws(() => mergeRewards({}, { missed_swing_penalty: 3 }), /between/, 'a positive missed_swing_penalty (rewarding air swings) is refused');
  assert.throws(() => mergeRewards({}, { nope: 1 }), /unknown reward/);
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

test('launcher plans: training with up to 60 arenas, Screen Control with zero host / port input and the F8 start / stop', () => {
  const settings = { server: { port: 25565 }, parallel_arenas: 20 };
  assert.deepStrictEqual(buildPlan(1, { arenas: '60' }, settings).request, { mode: 'train', arenas: 60 });
  assert.throws(() => buildPlan(1, { arenas: '61' }, settings), /1 to 60/);
  assert.throws(() => validateCount(61), /1 to 60/);
  assert.strictEqual(CHOICES[2], 'Screen Control Mode (control your live Minecraft window)');
  const screen = buildPlan(2, {}, settings);
  assert.deepStrictEqual(screen.request, { mode: 'screen', standby: true });
  assert.ok(!('host' in screen.request) && !('port' in screen.request), 'Screen Control has no host / port');
  assert.match(screen.text, /F8/);
  assert.match(screen.text, /options\.txt/);
    for (const gone of ['--server', '--microsoft', '--screen']) assert.throws(() => parseArgs([gone, 'x']), /unknown flag/, `${gone} is gone: servers are picked in the dashboard (Fight Bot / 1v1 Match)`);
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
  for (const gone of ['bootstrap.bat', 'open_when_ready.bat', 'start.bat', 'setup.bat']) assert.ok(!fs.existsSync(path.join(__dirname, '..', gone)), `${gone} was folded into the launcher`);
});

test('launcher dry runs: no flags = the dashboard start (no PaperMC), --choice 1-3 / --mode for scripts (4 = alias of 3), update & repair needs no brain', () => {
  const { spawnSync } = require('child_process');
  const run = (...a) => spawnSync(process.execPath, [path.join(__dirname, '..', 'launcher.js'), '--skip-check', '--dry-run', ...a], { encoding: 'utf8', env: { ...process.env, VEXBOT_NO_BROWSER: '1', MCRL_VAULT: 'off' } });
  const train = run('--choice', '1', '--arenas', '60');
  assert.strictEqual(train.status, 0, train.stderr);
  assert.match(train.stdout, /rl\.hub/);
  assert.match(train.stdout, /"arenas":60/);
  assert.match(train.stdout, /Ctrl\+C \(the active brain is saved first\)/);
  assert.notStrictEqual(run('--choice', '1', '--arenas', '61').status, 0);
  for (const args of [['--choice', '2'], ['--mode', 'screen']]) {
    const screen = run(...args);
    assert.strictEqual(screen.status, 0, screen.stderr);
    assert.match(screen.stdout, /"mode":"screen","standby":true/);
    assert.ok(!/"host"|"port"/.test(screen.stdout.split('\n').find((l) => l.includes('rl.hub'))), 'no host / port in the Screen Control command');
  }
  assert.match(run('--mode', 'train', '--arenas', '7').stdout, /--local-server .*--mode train .*"mode":"train","arenas":7/);
  assert.match(run('--mode', 'match').stdout, /--lazy-server .*--mode match --standalone .*"mode":"idle"/);
  assert.notStrictEqual(run('--mode', 'nope').status, 0);
  assert.notStrictEqual(run('--mode', 'train', '--choice', '1').status, 0);
  for (const f of ['update-repository.bat', 'update-repository.sh']) assert.ok(!fs.existsSync(path.join(ROOT, f)), `${f}: UPDATE_REPAIR.bat / update-repair.sh are the only updater entry points`);
  assert.match(fs.readFileSync(path.join(ROOT, 'START.bat'), 'utf8'), /launcher\.js/);
  for (const out of [run().stdout, run('--choice', '99').stdout]) {
    assert.match(out, /pick Training, Screen Control or 1v1 Match \(No Training; Me \(Human Player\) fights the bot\) at the top/);
    assert.match(out, /--lazy-server .*--mode idle --standalone .*"mode":"idle"/);
  }
  const repair = run('--choice', '3');
  assert.strictEqual(repair.status, 0, repair.stderr);
  assert.ok(!/Brain:/.test(repair.stdout), 'Update & Repair never picks a brain');
  assert.match(repair.stdout, /would back up models\/, custom skills\/ and config\/settings\.json|external backup vault is off/);
});

test('shipped skills stay focused: sword_pvp, axe_pvp, shield_pvp and the _template', () => {
  // the TRACKED skill folders (your own skills/<id>/ folders are git-ignored, so they never fail this test or ship)
  const { spawnSync } = require('child_process');
  const tracked = spawnSync('git', ['ls-files', 'skills'], { cwd: ROOT, encoding: 'utf8' });
  const dirs = tracked.status === 0 && tracked.stdout.trim()
    ? [...new Set(tracked.stdout.trim().split('\n').map((f) => f.split('/')[1]))].sort()
    : fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true }).filter((e) => e.isDirectory() && require('../../bot/vault').SHIPPED_SKILLS.has(e.name)).map((e) => e.name).sort();
  assert.deepStrictEqual(dirs, ['_template', 'axe_pvp', 'shield_pvp', 'sword_pvp']);
});
