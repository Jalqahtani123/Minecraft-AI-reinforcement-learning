'use strict';
// The repository updater must never lose, hide or strand a brain: it runs the real scripts/updater.js on a scratch clone.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REAL = path.resolve(__dirname, '..', '..');
const sh = (cwd, cmd, args) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `${cmd} ${args.join(' ')}\n${r.stdout}${r.stderr}`);
  return r.stdout;
};
const git = (cwd, ...a) => sh(cwd, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a]);
const put = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};

test('updating keeps every models/<name>/ folder (weights, metadata, rewards snapshot, frozen_skills), restores what git removes, strands nothing in backups', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-upd-'));
  const origin = path.join(dir, 'origin.git');
  const work = path.join(dir, 'work');
  const clone = path.join(dir, 'clone');
  sh(dir, 'git', ['init', '-q', '--bare', origin]);
  sh(dir, 'git', ['clone', '-q', origin, work]);
  put(work, '.gitignore', 'models/*\n!models/.gitkeep\nconfig/settings.json\nconfig/rewards.json\n');
  fs.mkdirSync(path.join(work, 'config'), { recursive: true });
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(REAL, 'config', f), path.join(work, 'config', f));
  put(work, 'models/.gitkeep', '');
  put(work, 'models/checkpoint_starter.zip', 'OLD TRACKED STARTER');       // an old version tracked this brain
  put(work, 'rl/requirements.txt', 'x\n');
  git(work, 'add', '-A', '-f'); // (the real repo tracked the starter zip before it ignored models/*)
  git(work, '-c', 'core.safecrlf=false', 'commit', '-qm', 'v1');
  git(work, 'push', '-q', 'origin', 'HEAD:main');
  sh(dir, 'git', ['clone', '-q', '-b', 'main', origin, clone]);

  // the user's own brains (ignored by git) and a legacy zip
  const brains = {
    'models/mine/weights.pt': 'W1', 'models/mine/metadata.json': '{"elo":1200}', 'models/mine/rewards_snapshot.json': '{}',
    'models/mine/frozen_skills/sword_pvp/policy.pt': 'FROZEN', 'models/mine/frozen_skills/sword_pvp/skill_snapshot.json': '{}',
    'models/other/weights.pt': 'W2', 'models/other/metadata.json': '{}',
    'models/.active.json': '{"active":"mine","opponent":null}',
  };
  for (const [rel, text] of Object.entries(brains)) put(clone, rel, text);
  put(clone, 'models/checkpoint_latest.zip', 'USER TRAINED ZIP');

  // upstream: the new version no longer tracks the starter zip (git will delete it on pull) and ships new files
  fs.rmSync(path.join(work, 'models', 'checkpoint_starter.zip'));
  put(work, 'README.md', 'v2');
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'v2');
  git(work, 'push', '-q', 'origin', 'HEAD:main');

  const r = spawnSync(process.execPath, [path.join(REAL, 'scripts', 'updater.js'), '--force'], { cwd: dir, encoding: 'utf8', env: { ...process.env, VEXBOT_ROOT: clone } });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /verified: 2 brain folder\(s\) are intact/);
  assert.ok(fs.existsSync(path.join(clone, 'README.md')), 'the pull happened');

  for (const [rel, text] of Object.entries(brains)) assert.strictEqual(fs.readFileSync(path.join(clone, rel), 'utf8'), text, `${rel} unchanged in place`);
  // git deleted the shipped starter zip on purpose: it is NOT put back (no starter models / zips are kept), unlike the user's own zip
  assert.ok(!fs.existsSync(path.join(clone, 'models', 'checkpoint_starter.zip')), 'the shipped starter zip stays gone');
  assert.ok(fs.existsSync(path.join(clone, 'models', 'checkpoint_latest.zip')));
  // nothing stranded: the backup holds config / skills only, no copies of brains
  const backups = path.join(clone, 'models', 'trash_backups', 'update_backups');
  for (const b of fs.readdirSync(backups)) assert.ok(!fs.existsSync(path.join(backups, b, 'models')), `${b} must not keep brain copies`);
  assert.deepStrictEqual(fs.readdirSync(path.join(clone, 'models')).filter((n) => /\.zip$/.test(n) && fs.statSync(path.join(clone, 'models', n)).isDirectory()), []);
  // the update never creates a .zip inside models/: the legacy zip's safety copy went to the OS temp folder, and is gone again
  const zips = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.zip$/i.test(e.name) && zips.push(path.relative(clone, path.join(d, e.name)).split(path.sep).join('/'))));
  walk(path.join(clone, 'models'));
  assert.deepStrictEqual(zips, ['models/checkpoint_latest.zip'], 'only the user\'s own zip, untouched');
  assert.match(r.stdout, /legacy \.zip copies: /);
});

test('if files of a brain vanish during the update, they are restored from the pre-update backup and the backup is kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-upd2-'));
  const origin = path.join(dir, 'origin.git');
  const work = path.join(dir, 'work');
  const clone = path.join(dir, 'clone');
  sh(dir, 'git', ['init', '-q', '--bare', origin]);
  sh(dir, 'git', ['clone', '-q', origin, work]);
  fs.mkdirSync(path.join(work, 'config'), { recursive: true });
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(REAL, 'config', f), path.join(work, 'config', f));
  put(work, '.gitignore', 'config/settings.json\nconfig/rewards.json\n');
  put(work, 'models/oldbrain/weights.pt', 'TRACKED W');   // an even older version tracked a brain folder
  put(work, 'models/oldbrain/metadata.json', '{"elo":900}');
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'v1');
  git(work, 'push', '-q', 'origin', 'HEAD:main');
  sh(dir, 'git', ['clone', '-q', '-b', 'main', origin, clone]);
  put(clone, 'models/oldbrain/frozen_skills/sword_pvp/policy.pt', 'F');
  fs.rmSync(path.join(work, 'models'), { recursive: true });   // upstream removes the tracked brain files
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'v2');
  git(work, 'push', '-q', 'origin', 'HEAD:main');

  const r = spawnSync(process.execPath, [path.join(REAL, 'scripts', 'updater.js'), '--force'], { cwd: dir, encoding: 'utf8', env: { ...process.env, VEXBOT_ROOT: clone } });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /restored models\/oldbrain\/weights\.pt/);
  assert.strictEqual(fs.readFileSync(path.join(clone, 'models', 'oldbrain', 'weights.pt'), 'utf8'), 'TRACKED W');
  assert.strictEqual(fs.readFileSync(path.join(clone, 'models', 'oldbrain', 'metadata.json'), 'utf8'), '{"elo":900}');
  assert.ok(fs.existsSync(path.join(clone, 'models', 'oldbrain', 'frozen_skills', 'sword_pvp', 'policy.pt')));
});

test('the updater refuses to run while the bot server / trainer is up (it autosaves brains), and --force overrides', async () => {
  const net = require('net');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-upd3-'));
  fs.mkdirSync(path.join(dir, 'config'));
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(REAL, 'config', f), path.join(dir, 'config', f));
  put(dir, 'models/mine/weights.pt', 'W');
  const server = net.createServer((s) => s.destroy());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const settings = JSON.parse(fs.readFileSync(path.join(REAL, 'config', 'settings.default.json'), 'utf8'));
  settings.bridge.port = server.address().port;
  put(dir, 'config/settings.json', JSON.stringify(settings));
  const run = (...args) =>
    new Promise((resolve) => {
      const p = require('child_process').spawn(process.execPath, [path.join(REAL, 'scripts', 'updater.js'), ...args], { cwd: dir, env: { ...process.env, VEXBOT_ROOT: dir } });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('close', (code) => resolve({ code, out }));
    });
  try {
    const blocked = await run('--no-pull');
    assert.strictEqual(blocked.code, 3, blocked.out); // exit 3 = running: launcher option 3 then skips the repair step too
    assert.match(blocked.out, /trainer is running/);
    assert.ok(!fs.existsSync(path.join(dir, 'models', 'trash_backups')), 'nothing was touched');
    const forced = await run('--no-pull', '--force');
    assert.strictEqual(forced.code, 0, forced.out);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'models', 'mine', 'weights.pt'), 'utf8'), 'W');
  } finally {
    server.close();
  }
});

test('brain folders stranded in update_backups/ by an older updater are moved back into models/ (never over an existing brain, never the old starter)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-upd4-'));
  fs.mkdirSync(path.join(dir, 'config'));
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(REAL, 'config', f), path.join(dir, 'config', f));
  const old = 'models/trash_backups/update_backups/pre_update_20250101-000000/models';
  put(dir, `${old}/lost/weights.pt`, 'LOST W');
  put(dir, `${old}/lost/metadata.json`, '{"elo":1300,"total_steps":99999}');
  put(dir, `${old}/starter/weights.pt`, 'S');
  put(dir, `${old}/starter/metadata.json`, '{"elo":null,"total_steps":2500}');
  put(dir, `${old}/kept/weights.pt`, 'OLD COPY');
  put(dir, 'models/kept/weights.pt', 'CURRENT');
  const r = spawnSync(process.execPath, [path.join(REAL, 'scripts', 'updater.js'), '--no-pull', '--force'], { cwd: dir, encoding: 'utf8', env: { ...process.env, VEXBOT_ROOT: dir } });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /recovered brain lost/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'models', 'lost', 'weights.pt'), 'utf8'), 'LOST W');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'models', 'kept', 'weights.pt'), 'utf8'), 'CURRENT', 'an existing brain is never overwritten');
  assert.ok(!fs.existsSync(path.join(dir, 'models', 'starter')), 'the old starter is not resurrected');
});
