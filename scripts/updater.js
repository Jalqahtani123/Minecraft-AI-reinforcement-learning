'use strict';

// One-click repository updater (update-repository.bat / update-repository.sh).
//   node scripts/updater.js [--dry-run] [--no-pull]
// 1. backs up models/<brain>/ folders, config/*.json and the whole skills/ folder (your custom skills) into
//    models/trash_backups/update_backups/pre_update_<timestamp>/ (inside models/, so the repository root stays clean)
// 2. git pull --ff-only (your local files are never overwritten; a failed pull changes nothing)
// 3. merges keys that are new in config/settings.default.json / rewards.default.json into your config/*.json
// 4. npm install / pip install -r only when package.json, package-lock.json or rl/requirements.txt changed
// 5. verifies that every brain folder still loads

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ROOT, CONFIG_DIR, ensureLocalConfig } = require('../bot/config');

const isWin = process.platform === 'win32';
const opts = { dryRun: process.argv.includes('--dry-run'), noPull: process.argv.includes('--no-pull') };
const say = (m) => console.log(`[update] ${m}`);
const run = (cmd, args, extra = {}) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', shell: isWin && cmd === 'npm', ...extra });
const git = (...args) => run('git', args);

const SKIP_DIRS = new Set(['trash_backups', 'backup_pre_refactor']);
const BACKUP_ROOT = path.join(ROOT, 'models', 'trash_backups', 'update_backups');
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** Files / folders worth protecting, relative to the repo root. */
function backupItems() {
  const items = [];
  const models = path.join(ROOT, 'models');
  if (fs.existsSync(models)) {
    for (const e of fs.readdirSync(models, { withFileTypes: true })) {
      if (e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) items.push(path.join('models', e.name));
    }
    for (const f of ['.active.json', '.migrated.json']) if (fs.existsSync(path.join(models, f))) items.push(path.join('models', f));
  }
  if (fs.existsSync(CONFIG_DIR)) for (const f of fs.readdirSync(CONFIG_DIR)) if (f.endsWith('.json')) items.push(path.join('config', f));
  if (fs.existsSync(path.join(ROOT, 'skills'))) items.push('skills'); // shipped skills + any folder you added
  return items;
}

const sizeOf = (p) => {
  const st = fs.statSync(p);
  return st.isDirectory() ? fs.readdirSync(p).reduce((s, n) => s + sizeOf(path.join(p, n)), 0) : st.size;
};

function backup() {
  const items = backupItems();
  const dest = path.join(BACKUP_ROOT, `pre_update_${stamp()}`);
  say(`backing up ${items.length} item(s) to ${path.relative(ROOT, dest)}/`);
  if (opts.dryRun) return { dest, items };
  fs.mkdirSync(dest, { recursive: true });
  for (const rel of items) {
    const target = path.join(dest, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.join(ROOT, rel), target, { recursive: true });
    if (sizeOf(path.join(ROOT, rel)) !== sizeOf(target)) throw new Error(`backup of ${rel} is incomplete - nothing was changed`);
  }
  return { dest, items };
}

/** Old versions tracked config/settings.json / rewards.json: put the committed copy back so the pull cannot conflict (your copy is in the backup). */
function releaseTrackedConfig() {
  for (const f of ['config/settings.json', 'config/rewards.json']) {
    if (git('ls-files', '--error-unmatch', f).status === 0 && git('diff', '--quiet', '--', f).status !== 0) {
      say(`${f} is tracked by this old version; your edited copy is in the backup and is restored after the pull`);
      if (!opts.dryRun) git('checkout', 'HEAD', '--', f);
    }
  }
}

function restoreMissingConfig(backupDir) {
  for (const f of ['settings.json', 'rewards.json']) {
    const local = path.join(CONFIG_DIR, f);
    const saved = path.join(backupDir, 'config', f);
    if (!fs.existsSync(local) && fs.existsSync(saved)) {
      fs.copyFileSync(saved, local);
      say(`restored your config/${f}`);
    }
  }
}

function pull() {
  if (opts.noPull) return { changed: [], head: null };
  if (git('rev-parse', '--is-inside-work-tree').status !== 0) throw new Error('this folder is not a git checkout (clone the repository to use the updater)');
  const before = git('rev-parse', 'HEAD').stdout.trim();
  say('git pull --ff-only');
  const r = git('pull', '--ff-only');
  process.stdout.write(r.stdout || '');
  if (r.status !== 0) {
    process.stderr.write(r.stderr || '');
    throw new Error('git pull --ff-only failed (local commits or conflicting edits?). Nothing was changed; your backup is kept.');
  }
  const after = git('rev-parse', 'HEAD').stdout.trim();
  const changed = before === after ? [] : git('diff', '--name-only', before, after).stdout.split('\n').filter(Boolean);
  return { changed, head: after };
}

function syncDependencies(changed) {
  if (changed.some((f) => f === 'package.json' || f === 'package-lock.json')) {
    say('npm dependencies changed: npm install');
    if (run('npm', ['install', '--no-audit', '--no-fund'], { stdio: 'inherit' }).status !== 0) say('WARNING: npm install failed - run it manually');
  }
  if (changed.includes('rl/requirements.txt')) {
    const py = isWin ? path.join(ROOT, '.venv', 'Scripts', 'python.exe') : path.join(ROOT, '.venv', 'bin', 'python');
    if (!fs.existsSync(py)) return say('rl/requirements.txt changed but .venv is missing - run START.bat / start.sh once to set up');
    say('Python dependencies changed: pip install -r rl/requirements.txt');
    if (run(py, ['-m', 'pip', 'install', '-r', 'rl/requirements.txt'], { stdio: 'inherit' }).status !== 0) say('WARNING: pip install failed - run it manually');
  }
}

function verifyBrains() {
  const venv = isWin ? path.join(ROOT, '.venv', 'Scripts', 'python.exe') : path.join(ROOT, '.venv', 'bin', 'python');
  const py = fs.existsSync(venv) ? venv : isWin ? 'python' : 'python3';
  const r = run(py, ['-m', 'rl.brains', 'verify']);
  if (r.error || /No module named/.test(r.stderr || '')) return say('could not verify brains (Python / PyTorch not set up yet) - skipped');
  for (const line of (r.stdout || '').split('\n').filter(Boolean)) say(`brain ${line}`);
  say(r.status === 0 ? 'all brains load cleanly' : 'WARNING: some brains failed to load - restore them from the backup folder above');
  return r.status === 0;
}

function main() {
  const { dest } = backup();
  if (!opts.dryRun) releaseTrackedConfig();
  const { changed, head } = opts.dryRun ? { changed: [], head: null } : pull();
  if (!opts.dryRun) {
    restoreMissingConfig(dest);
    const rep = ensureLocalConfig();
    for (const [name, v] of Object.entries(rep)) say(v === 'created' ? `config/${name}.json created from its defaults` : `config/${name}.json: ${v} new default key(s) merged (your values kept)`);
    syncDependencies(changed);
    verifyBrains();
  }
  say(head ? `done. Now at ${head.slice(0, 7)} (${changed.length} file(s) changed). Backup: ${path.relative(ROOT, dest)}/` : `done${opts.dryRun ? ' (dry run, nothing changed)' : ''}. Backup: ${path.relative(ROOT, dest)}/`);
}

try {
  main();
} catch (err) {
  console.error(`[update] ${err.message}`);
  process.exit(1);
}
