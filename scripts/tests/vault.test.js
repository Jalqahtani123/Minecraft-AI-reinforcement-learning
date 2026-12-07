'use strict';
// Update & Repair (UPDATE_REPAIR.bat / update-repair.sh = launcher --choice 3) and the external backup vault (~/.mc-rl-bot-backups/, bot/vault.js):
//  - Update & Repair backs up to the vault BEFORE git, pulls, repairs, and keeps models/, custom skills/,
//    config/settings.json and local_server/ (`--choice 4` is a silent alias)
//  - a deleted / moved / re-cloned repository folder gets its brains, custom skills and settings back automatically
// Every test uses its own scratch vault (MCRL_VAULT); the real one in the home folder is never touched.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const vault = require('../../bot/vault');
const { CHOICES, ALIASES } = require('../launcher');

const REAL = path.resolve(__dirname, '..', '..');
const LAUNCHER = path.join(REAL, 'scripts', 'launcher.js');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `mcrl-vault-${p}-`));
const put = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const hashTree = (dir) => {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out[path.relative(dir, f).split(path.sep).join('/')] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
};
const sh = (cwd, cmd, args) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `${cmd} ${args.join(' ')}\n${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};
const git = (cwd, ...a) => sh(cwd, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...a]);
const rm = (...dirs) => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
async function freePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

const CUSTOM_SKILL = JSON.stringify({ id: 'my_combo', name: 'My Combo', category: 'utility', enabled_by_default: false, rewards: [], items: [] }, null, 2);
/** A user's data: two brains (one with a frozen skill), a custom skill, edited settings / rewards. */
function userData(root, settingsPatch = {}) {
  put(root, 'models/pro/weights.pt', crypto.randomBytes(4096).toString('hex'));
  put(root, 'models/pro/metadata.json', JSON.stringify({ model_name: 'pro', total_steps: 123456, elo: 1337 }));
  put(root, 'models/pro/rewards_snapshot.json', '{"hit":1}');
  put(root, 'models/pro/frozen_skills/sword_pvp/policy.pt', 'FROZEN');
  put(root, 'models/pro/frozen_skills/sword_pvp/skill_snapshot.json', '{"skill_id":"sword_pvp"}');
  put(root, 'models/rookie/weights.pt', 'W2');
  put(root, 'models/rookie/metadata.json', JSON.stringify({ model_name: 'rookie', total_steps: 7 }));
  put(root, 'models/.active.json', '{"active":"pro","opponent":"rookie"}');
  put(root, 'skills/my_combo/skill.json', CUSTOM_SKILL);
  put(root, 'skills/my_combo/hooks.py', '# my hooks\n');
  const settings = { ...JSON.parse(read(REAL, 'config/settings.default.json')), parallel_arenas: 7, ...settingsPatch };
  put(root, 'config/settings.json', JSON.stringify(settings, null, 2));
  put(root, 'config/rewards.json', JSON.stringify({ ...JSON.parse(read(REAL, 'config/rewards.default.json')), hit: 9.5 }, null, 2));
}

test('--choice 1-3 for scripts (no terminal menu); 3 is Update & Repair and 4 is only a hidden alias of it', () => {
  assert.deepStrictEqual(Object.keys(CHOICES), ['1', '2', '3']);
  assert.strictEqual(CHOICES[1], 'Start Training (backend + arenas + dashboard)');
  assert.strictEqual(CHOICES[2], 'Screen Control Mode (control your live Minecraft window)');
  assert.strictEqual(CHOICES[3], 'Update & Repair Repository (latest code + dependencies + config — keeps brains & skills)');
  assert.deepStrictEqual(ALIASES, { 4: 3 });
  const env = { ...process.env, MCRL_VAULT: 'off', VEXBOT_NO_BROWSER: '1' };
  const dry = (c) => spawnSync(process.execPath, [LAUNCHER, '--skip-check', '--dry-run', '--choice', c], { encoding: 'utf8', env });
  const three = dry('3');
  const four = dry('4');
  assert.strictEqual(three.status, 0, three.stderr);
  assert.strictEqual(four.status, 0, four.stderr);
  const steps = (o) => o.replace(/pre_update_\d{8}-\d{6}/g, 'pre_update_X');
  assert.strictEqual(steps(four.stdout), steps(three.stdout), '--choice 4 runs exactly what --choice 3 runs');
  assert.match(three.stdout, /1\) back up to the external vault {2}2\) update the code {2}3\) repair dependencies, config and the local server/);
  assert.match(three.stdout, /\[update\] done \(dry run, nothing changed\)/);
  assert.match(three.stdout, /would run scripts\/setup\.(sh|ps1)/);
  const src = fs.readFileSync(LAUNCHER, 'utf8');
  assert.ok(!/choice === 4|runUpdater\(opts\.dryRun\)\);\s*\}/.test(src), 'no separate option-4 code path');
  for (const f of ['scripts/updater.js', 'scripts/launcher.js', 'bot/vault.js']) {
    assert.ok(!/['"`]clean['"`]|git clean|reset', '--hard|reset --hard/.test(fs.readFileSync(path.join(REAL, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')), `${f} never runs git clean / reset --hard`);
  }
});

test('option 3: backs up to the external vault BEFORE git, pulls, repairs (deps, config self-heal, local server) in one run, keeps every user file', { skip: process.platform === 'win32' && 'uses the bash setup script' }, async () => {
  const dir = tmp('opt3');
  const V = path.join(dir, 'vault');
  try {
    const origin = path.join(dir, 'origin.git');
    const up = path.join(dir, 'upstream');
    const clone = path.join(dir, 'clone');
    sh(dir, 'git', ['init', '-q', '--bare', origin]);
    sh(dir, 'git', ['clone', '-q', origin, up]);
    // a minimal copy of the repository: the real updater + what it requires, the real .gitignore, shipped skills, defaults
    for (const f of ['.gitignore', 'scripts/updater.js', 'scripts/setup_local_server.js', 'bot/config.js', 'bot/defaults.js', 'bot/python.js', 'bot/vault.js', 'config/settings.default.json', 'config/rewards.default.json', 'skills/sword_pvp/skill.json', 'skills/_template/skill.json', 'models/.gitkeep', 'local_server/.gitkeep']) {
      put(up, f, read(REAL, f));
    }
    // the repair step: records that it ran AFTER the pull, then the real config self-heal and local-server setup
    put(up, 'scripts/setup.sh', '#!/usr/bin/env bash\nset -euo pipefail\ncd "$(dirname "$0")/.."\nif [ -f NEW_IN_V2.txt ]; then echo after-pull > .repair-ran; else echo before-pull > .repair-ran; fi\nnode bot/defaults.js\nnode scripts/setup_local_server.js --no-download\n');
    put(up, 'README.md', 'v1');
    git(up, 'add', '-A');
    git(up, 'commit', '-qm', 'v1');
    git(up, 'push', '-q', 'origin', 'HEAD:main');
    sh(dir, 'git', ['clone', '-q', '-b', 'main', origin, clone]);

    userData(clone, { bridge: { ...JSON.parse(read(REAL, 'config/settings.default.json')).bridge, port: await freePort() } });
    put(clone, 'local_server/world/level.dat', 'MY WORLD');
    const before = { models: hashTree(path.join(clone, 'models')), skill: hashTree(path.join(clone, 'skills', 'my_combo')), world: read(clone, 'local_server/world/level.dat') };
    assert.strictEqual(git(clone, 'status', '--porcelain'), '', '.gitignore: brains, custom skills, settings.json and local_server/ are never tracked');

    // upstream v2: new files and a new default setting (merged into your settings.json by the repair)
    put(up, 'README.md', 'v2');
    put(up, 'NEW_IN_V2.txt', 'new');
    const def = JSON.parse(read(up, 'config/settings.default.json'));
    def.brand_new_feature = { enabled: true };
    put(up, 'config/settings.default.json', JSON.stringify(def, null, 2));
    git(up, 'add', '-A');
    git(up, 'commit', '-qm', 'v2');
    git(up, 'push', '-q', 'origin', 'HEAD:main');

    const r = spawnSync(process.execPath, [LAUNCHER, '--choice', '3', '--skip-check'], { cwd: dir, encoding: 'utf8', env: { ...process.env, VEXBOT_ROOT: clone, MCRL_VAULT: V } });
    const out = r.stdout + r.stderr;
    assert.strictEqual(r.status, 0, out);
    // 1. vault snapshot first
    const iVault = out.indexOf('[vault] backed up 2 brain(s) (pro, rookie), 1 custom skill(s), settings.json + rewards.json');
    const iPull = out.indexOf('[update] git pull --ff-only');
    assert.ok(iVault >= 0 && iPull > iVault, `the vault backup comes before any git command\n${out}`);
    assert.deepStrictEqual(hashTree(path.join(V, 'models', 'pro')), hashTree(path.join(clone, 'models', 'pro')));
    assert.strictEqual(read(V, 'skills/my_combo/skill.json'), CUSTOM_SKILL);
    assert.strictEqual(JSON.parse(read(V, 'config/settings.json')).parallel_arenas, 7);
    // 2. updated
    assert.strictEqual(git(clone, 'rev-parse', 'HEAD'), git(up, 'rev-parse', 'HEAD'));
    assert.strictEqual(read(clone, 'NEW_IN_V2.txt'), 'new');
    // 3. repaired after the pull, in the same run
    assert.strictEqual(read(clone, '.repair-ran').trim(), 'after-pull');
    assert.ok(fs.existsSync(path.join(clone, 'local_server', 'server.properties')), 'scripts/setup_local_server.js ran');
    const settings = JSON.parse(read(clone, 'config/settings.json'));
    assert.strictEqual(settings.parallel_arenas, 7, 'your settings are kept');
    assert.deepStrictEqual(settings.brand_new_feature, { enabled: true }, 'new default keys are merged in');
    assert.strictEqual(JSON.parse(read(clone, 'config/rewards.json')).hit, 9.5);
    // nothing of yours lost
    assert.deepStrictEqual(hashTree(path.join(clone, 'models')).constructor, Object);
    for (const [rel, h] of Object.entries(before.models)) assert.strictEqual(hashTree(path.join(clone, 'models'))[rel], h, `models/${rel} unchanged`);
    assert.deepStrictEqual(hashTree(path.join(clone, 'skills', 'my_combo')), before.skill);
    assert.strictEqual(read(clone, 'local_server/world/level.dat'), before.world);
    assert.match(out, /Update & Repair complete/);
    assert.ok(!/ D /.test(git(clone, 'status', '--porcelain')), 'no tracked file deleted');

    // --choice 4 (old "Update Repository") still works and does the same three steps
    const again = spawnSync(process.execPath, [LAUNCHER, '--choice', '4', '--skip-check'], { cwd: dir, encoding: 'utf8', env: { ...process.env, VEXBOT_ROOT: clone, MCRL_VAULT: V } });
    assert.strictEqual(again.status, 0, again.stdout + again.stderr);
    assert.match(again.stdout, /Update & Repair Repository: 1\) back up/);
    assert.match(again.stdout, /\[vault\] backed up 2 brain\(s\)/);
    assert.match(again.stdout, /Update & Repair complete/);
    for (const [rel, h] of Object.entries(before.models)) assert.strictEqual(hashTree(path.join(clone, 'models'))[rel], h);
  } finally {
    rm(dir);
  }
});

test('a deleted / moved / re-cloned repository folder gets its brains, custom skills and settings back from the vault automatically', () => {
  const V = tmp('vault');
  const A = tmp('old-folder');
  const B = tmp('new-folder');
  try {
    // the old folder: brains + custom skill + settings, and a dashboard action (duplicate) that syncs the vault
    userData(A);
    const env = { ...process.env, MCRL_VAULT: V };
    const dup = spawnSync(process.execPath, ['-e', "const {Models}=require('./bot/models');const {load}=require('./bot/config');console.log(new Models(load()).duplicate('pro','pro-copy'))"], { cwd: REAL, encoding: 'utf8', env: { ...env, VEXBOT_ROOT: A } });
    assert.strictEqual(dup.status, 0, dup.stderr);
    assert.deepStrictEqual(vault.brainNames(path.join(V, 'models')), ['pro', 'pro-copy', 'rookie'], 'duplicating a brain synced the vault');
    const saved = hashTree(path.join(A, 'models'));
    rm(A); // the folder is deleted (or moved away)

    // the new folder: a fresh clone (empty models/, settings.json fresh from the defaults), set up, nothing of yours in it
    put(B, 'models/.gitkeep', '');
    fs.mkdirSync(path.join(B, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin'), { recursive: true });
    put(B, path.join('.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python'), '');
    fs.mkdirSync(path.join(B, 'node_modules'));
    put(B, 'scripts/supervisor.js', "console.log('SUPERVISOR STARTED');"); // stands in for the real stack
    const r = spawnSync(process.execPath, [LAUNCHER, '--choice', '1', '--skip-check', '--no-browser', '--arenas', '3'], { cwd: B, encoding: 'utf8', env: { ...env, VEXBOT_ROOT: B } });
    const out = r.stdout + r.stderr;
    assert.strictEqual(r.status, 0, out);
    assert.match(out, /\[vault\] restored 3 brain\(s\) \(pro, pro-copy, rookie\), custom skill\(s\) my_combo, settings\.json \+ rewards\.json, the active-brain selection from the external backup/);
    assert.match(out, /Brain: pro - pick, create or switch brains on the dashboard/);
    assert.match(out, /SUPERVISOR STARTED/);
    const now = hashTree(path.join(B, 'models'));
    for (const [rel, h] of Object.entries(saved)) if (rel !== '.active.json') assert.strictEqual(now[rel], h, `models/${rel} restored byte for byte`); // (.active.json: rewritten by the start, checked below)
    assert.strictEqual(read(B, 'skills/my_combo/skill.json'), CUSTOM_SKILL);
    assert.strictEqual(read(B, 'skills/my_combo/hooks.py'), '# my hooks\n');
    const settings = JSON.parse(read(B, 'config/settings.json'));
    assert.strictEqual(settings.parallel_arenas, 3, 'the restored settings.json, then the arena count typed at this start');
    assert.strictEqual(JSON.parse(read(B, 'config/rewards.json')).hit, 9.5);
    assert.strictEqual(JSON.parse(read(B, 'models/.active.json')).active, 'pro', 'the saved active brain came back with the vault');

    // the dashboard started on its own (bot/index.js) does the same: same function, CLI form
    rm(path.join(B, 'models', 'pro'), path.join(B, 'models', 'pro-copy'), path.join(B, 'models', 'rookie'));
    const cli = spawnSync(process.execPath, [path.join(REAL, 'bot', 'vault.js'), 'auto-restore'], { encoding: 'utf8', env: { ...env, VEXBOT_ROOT: B } });
    assert.strictEqual(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /restored 3 brain\(s\)/);
    assert.match(fs.readFileSync(path.join(REAL, 'bot', 'index.js'), 'utf8'), /vault\.autoRestore\(\)[\s\S]*const cfg = load\(\)/, 'bot/index.js restores before it loads the settings');
  } finally {
    rm(V, A, B);
  }
});

test('vault rules: never overwrites a brain, skill or setting of yours; rename / delete keep the old copy in the vault trash; defaults never replace saved settings', () => {
  const V = tmp('vault');
  const R = tmp('repo');
  try {
    userData(R);
    const opts = { root: R, vault: V };
    let s = vault.sync(opts);
    assert.deepStrictEqual(s.brains, ['pro', 'rookie']);
    assert.ok(s.copied >= 9);
    assert.strictEqual(vault.sync(opts).copied, 0, 'unchanged files are not copied again');

    // a fresh default settings.json never replaces the settings saved in the vault
    put(R, 'config/settings.json', read(REAL, 'config/settings.default.json'));
    vault.sync(opts);
    assert.strictEqual(JSON.parse(read(V, 'config/settings.json')).parallel_arenas, 7);

    // restore never overwrites: a different local brain with the same name stays as it is
    put(R, 'models/pro/weights.pt', 'MY NEWER LOCAL WEIGHTS');
    rm(path.join(R, 'models', 'rookie'), path.join(R, 'skills', 'my_combo'));
    put(R, 'config/settings.json', JSON.stringify({ ...JSON.parse(read(REAL, 'config/settings.default.json')), parallel_arenas: 11 }));
    assert.strictEqual(vault.autoRestore(opts), null, 'automatic restore only when models/ has no brain at all');
    const r = vault.restore(opts); // the dashboard button
    assert.deepStrictEqual(r.brains, ['rookie']);
    assert.deepStrictEqual(r.skills, ['my_combo']);
    assert.deepStrictEqual(r.config, [], 'an edited settings.json is never replaced');
    assert.strictEqual(read(R, 'models/pro/weights.pt'), 'MY NEWER LOCAL WEIGHTS');
    assert.strictEqual(JSON.parse(read(R, 'config/settings.json')).parallel_arenas, 11);

    // rename / delete on the dashboard: the vault keeps the old copy in its trash/, not in models/ (no auto-restore of deleted brains)
    process.env.MCRL_VAULT = V;
    try {
      const { Models } = require('../../bot/models');
      const m = new Models({}, path.join(R, 'models'));
      m.rename('rookie', 'veteran');
      assert.deepStrictEqual(vault.brainNames(path.join(V, 'models')), ['pro', 'veteran']);
      m.softDelete('veteran');
      assert.deepStrictEqual(vault.brainNames(path.join(V, 'models')), ['pro']);
      const trash = fs.readdirSync(path.join(V, 'trash')).sort();
      assert.ok(trash.some((t) => t.startsWith('rookie_')) && trash.some((t) => t.startsWith('veteran_')), trash.join(', '));
    } finally {
      delete process.env.MCRL_VAULT;
    }

    // the vault must live outside the repository, and `node --test` never uses the real home folder by default
    assert.throws(() => vault.sync({ root: R, vault: path.join(R, 'models', 'vault') }), /outside the repository/);
    assert.strictEqual(vault.vaultDir({ NODE_TEST_CONTEXT: 'child-v8' }), null);
    assert.strictEqual(vault.vaultDir({ MCRL_VAULT: 'off' }), null);
    assert.strictEqual(vault.vaultDir({}), path.join(os.homedir(), '.mc-rl-bot-backups'));
  } finally {
    rm(V, R);
  }
});

test('dashboard: Brains & Skills shows the external backup and Restore From External Backup copies back what is missing', async () => {
  const V = tmp('vault');
  const R = tmp('dash');
  process.env.MCRL_VAULT = V;
  try {
    userData(R);
    vault.sync({ root: R, vault: V });
    rm(path.join(R, 'models', 'pro'), path.join(R, 'models', 'rookie'), path.join(R, 'skills', 'my_combo'));
    for (const f of ['settings.default.json', 'rewards.default.json']) put(R, `config/${f}`, read(REAL, `config/${f}`));
    const { Viewer } = require('../../bot/viewer');
    const { Models } = require('../../bot/models');
    const { SkillStore } = require('../../bot/skills');
    const models = new Models({}, path.join(R, 'models'));
    const settingsFile = path.join(R, 'config', 'settings.json');
    const cfg = { ...JSON.parse(read(R, 'config/settings.json')), viewer: { enabled: false, port: 0, ws_port: 0 } };
    const pushed = [];
    const viewer = new Viewer(cfg, { push: (m) => (pushed.push(m), true), arenas: [], setKit() {} }, {
      models, settingsFile, rewardsFile: path.join(R, 'config', 'rewards.json'), skills: new SkillStore({ dir: path.join(R, 'skills'), settingsFile, models }), share: { pinHint: null }, access: { pin: '0000' },
    });
    const st = vault.status(viewer.vaultScope());
    assert.deepStrictEqual(st.missing, ['pro', 'rookie', 'skills/my_combo']);
    const r = await viewer._post('/api/models/vault-restore', {}, {});
    assert.deepStrictEqual(r.models.map((b) => b.name).sort(), ['pro', 'rookie']);
    assert.match(r.message, /^Restored 2 brain\(s\) \(pro, rookie\), custom skill\(s\) my_combo/);
    assert.deepStrictEqual(r.vault.missing, []);
    assert.ok(fs.existsSync(path.join(R, 'skills', 'my_combo', 'skill.json')));
    assert.deepStrictEqual(pushed, [{ type: 'brain', source: 'dashboard' }]);
    assert.match((await viewer._post('/api/models/vault-restore', {}, {})).message, /nothing to restore/);
    const page = require('../../bot/ui/page');
    assert.match(page, /<section class="tab" data-pane="brains"[\s\S]*id="vault-restore"[^>]*>Restore From External Backup<\/button>[\s\S]*id="vault-info"/);
    const app = fs.readFileSync(path.join(REAL, 'bot', 'ui', 'app.js'), 'utf8');
    assert.match(app, /\$\('vault-restore'\)\.addEventListener\('click'[\s\S]*post\('\/api\/models\/vault-restore'/);
  } finally {
    delete process.env.MCRL_VAULT;
    rm(V, R);
  }
});

test('Python saves sync the vault too (one implementation: python -> node bot/vault.js sync)', () => {
  const V = tmp('vault');
  const M = tmp('pymodels');
  try {
    put(M, 'alpha/weights.pt', 'A');
    put(M, 'alpha/metadata.json', '{"model_name":"alpha"}');
    const py = process.platform === 'win32' ? 'python' : 'python3';
    const code = `from rl.brains import BrainStore\ns = BrainStore(${JSON.stringify(M)})\nprint(s.duplicate('alpha', 'beta'))\nprint(s.rename('alpha', 'gamma'))`;
    const r = spawnSync(py, ['-B', '-c', code], { cwd: REAL, encoding: 'utf8', env: { ...process.env, MCRL_VAULT: V } });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(vault.brainNames(path.join(V, 'models')), ['beta', 'gamma'], 'duplicate + rename reached the vault; the old name moved to its trash');
    assert.ok(fs.readdirSync(path.join(V, 'trash')).some((t) => t.startsWith('alpha_')));
    const brains = fs.readFileSync(path.join(REAL, 'rl', 'brains.py'), 'utf8');
    const save = brains.slice(brains.indexOf('    def save('), brains.indexOf('    def unique_name('));
    assert.match(save, /backup_to_vault\(self\.dir\)/, 'every save (autosave, Stop / Ctrl+C) also lands in the vault');
  } finally {
    rm(V, M);
  }
});

let chromium = null;
try {
  ({ chromium } = require('playwright'));
} catch (e) {
  /* optional: the live drawer check runs where Playwright is installed */
}

test('live dashboard: Brains & Skills rows show the name and stats (never squeezed to 0 px), the backup row fits, Restore From External Backup brings a brain back', { skip: !chromium && 'playwright not installed' }, async () => {
  const V = tmp('vault');
  const R = tmp('live');
  process.env.MCRL_VAULT = V;
  const { Viewer } = require('../../bot/viewer');
  const { Models } = require('../../bot/models');
  const { SkillStore } = require('../../bot/skills');
  const { Access } = require('../../bot/access');
  for (const f of ['settings.default.json', 'rewards.default.json']) put(R, `config/${f}`, read(REAL, `config/${f}`));
  put(R, 'config/settings.json', read(REAL, 'config/settings.default.json'));
  const models = new Models({}, path.join(R, 'models'));
  for (const n of ['alpha', 'pro_brain_with_a_long_name']) {
    put(R, `models/${n}/weights.pt`, 'w');
    put(R, `models/${n}/metadata.json`, JSON.stringify({ model_name: n, total_steps: 123456, elo: 1100, episodes: 40, kit_preset: 'sword' }));
  }
  const settingsFile = path.join(R, 'config', 'settings.json');
  const cfg = { ...JSON.parse(read(R, 'config/settings.json')), viewer: { enabled: true, port: 0, ws_port: 0, host: '127.0.0.1' } };
  const manager = { push: () => true, arenas: [], setKit() {}, currentArena: () => null, arenaCount: () => 0, bridge: null, kit: 'sword', mode: 'idle', paused: false, play: null, screen: null, serverReady: false, speed: 1, teamSize: 1, watchIndex: 0 };
  const viewer = new Viewer(cfg, manager, { models, rewardsFile: path.join(R, 'config', 'rewards.json'), settingsFile, skills: new SkillStore({ settingsFile, models }), share: { pinHint: null, status: () => ({}), stop() {}, start: async () => {} }, access: new Access({ pin: '0000' }) });
  vault.sync(viewer.vaultScope());
  rm(path.join(R, 'models', 'pro_brain_with_a_long_name'));
  await viewer.start();
  const browser = await chromium.launch();
  try {
    for (const [w, h, scale] of [[1920, 1080, 1], [1536, 864, 1.25], [1280, 720, 1.5]]) {
      const page = await browser.newPage({ viewport: { width: Math.round(w / scale), height: Math.round(h / scale) }, deviceScaleFactor: scale });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`http://127.0.0.1:${viewer.server.address().port}/`);
      await page.click('#save-chip'); // the brain status shortcut opens Control Hub > Brains & Skills
      await page.waitForFunction(() => /missing here: pro_brain_with_a_long_name/.test(document.getElementById('vault-info').textContent));
      await page.waitForTimeout(400); // drawer slide-in
      const rows = await page.evaluate(() => [...document.querySelectorAll('#brain-list li')].map((li) => {
        const meta = li.querySelector('.meta');
        const lh = parseFloat(getComputedStyle(meta).lineHeight) || 14;
        return { nm: li.querySelector('.nm').getBoundingClientRect().width, meta: meta.getBoundingClientRect().width, lines: Math.round(meta.getBoundingClientRect().height / lh), over: li.scrollWidth > li.clientWidth + 1 };
      }));
      for (const r of rows) {
        assert.ok(r.nm >= 150 && r.meta >= 150, `${w}@${scale}: name / stats get real width ${JSON.stringify(r)}`);
        assert.ok(r.lines <= 3 && !r.over, `${w}@${scale}: stats are not one word per line ${JSON.stringify(r)}`);
      }
      const box = await page.evaluate(() => {
        const b = document.getElementById('vault-box');
        b.scrollIntoView({ block: 'center' });
        const r = b.getBoundingClientRect();
        const d = document.getElementById('drawer').getBoundingClientRect();
        return { l: r.left, r: r.right, dl: d.left, dr: d.right, over: b.scrollWidth > b.clientWidth + 1, disabled: document.getElementById('vault-restore').disabled };
      });
      assert.ok(box.l >= box.dl && box.r <= box.dr + 0.5 && !box.over, `${w}@${scale}: the backup row fits the drawer ${JSON.stringify(box)}`);
      assert.strictEqual(box.disabled, false);
      await page.click('#vault-restore');
      await page.waitForFunction(() => /^Restored 1 brain\(s\) \(pro_brain_with_a_long_name\)/.test(document.getElementById('brains-status').textContent));
      assert.deepStrictEqual(await page.$$eval('#brain-list .nm', (n) => n.map((x) => x.textContent).sort()), ['alpha', 'pro_brain_with_a_long_name']);
      assert.deepStrictEqual(errors, []);
      rm(path.join(R, 'models', 'pro_brain_with_a_long_name'));
      await page.close();
    }
  } finally {
    await browser.close();
    await viewer.stop();
    delete process.env.MCRL_VAULT;
    rm(V, R);
  }
});
