'use strict';

// Repository updater: the update half of Update & Repair (UPDATE_REPAIR.bat / update-repair.sh = `scripts/launcher.js --choice 3`;
// `--choice 4` is an alias). The launcher has already copied models/, custom skills/ and config/settings.json into the
// external backup vault (~/.mc-rl-bot-backups/, bot/vault.js) before this runs; run on its own it refreshes the vault first.
//   node scripts/updater.js [--dry-run] [--no-pull] [--force]
// Never runs `git clean`, `git reset` or `git checkout .`: untracked / git-ignored models/, skills/, config/settings.json,
// config/rewards.json and local_server/ are never deleted or overwritten. Exit codes: 0 ok, 1 failed, 3 = the bot is running.
// 0. refuses to run while the bot server / trainer is running (it autosaves brains and would race the file checks); --force skips that check
// 0b. puts brain folders that an older updater left inside models/trash_backups/update_backups/ back into models/
// 1. fingerprints and backs up models/<brain>/ folders (weights.pt, metadata.json, rewards_snapshot.json, frozen_skills/),
//    models/.active.json, config/*.json and the whole skills/ folder into
//    models/trash_backups/update_backups/pre_update_<timestamp>/ (inside models/, so the repository root stays clean);
//    legacy models/*.zip checkpoints are copied to the OS temp folder instead (no .zip is ever created inside models/)
// 2. git pull --ff-only (a failed pull changes nothing). NOTE: git deletes files that the new version no longer tracks,
//    e.g. the old tracked models/checkpoint_starter.zip - that is why step 3 exists.
// 3. puts back anything of yours that went missing in models/ (brain folders, their files, legacy zips, .active.json),
//    converts legacy zips into brain folders, and checks every brain folder is bit-for-bit what it was before
// 4. only after that check passes are the redundant brain copies removed from the backup (nothing is ever left behind
//    in a backup subfolder, and nothing is deleted before it is proven to be in place in models/)
// 5. merges new keys of the *.default.json files into your config/*.json; npm / pip install only when they changed
// 6. verifies that every brain folder still loads

const crypto = require('crypto');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ROOT, CONFIG_DIR } = require('../bot/config');
const { ensureConfig, describe } = require('../bot/defaults');
const { findPython, venvPython, npmCommand } = require('../bot/python');
const vault = require('../bot/vault');

const opts = { dryRun: process.argv.includes('--dry-run'), noPull: process.argv.includes('--no-pull'), force: process.argv.includes('--force') };
const say = (m) => console.log(`[update] ${m}`);
const run = (cmd, args, extra = {}) => {
  const [c, a] = cmd === 'npm' ? npmCommand(args) : [cmd, args]; // no `shell: true` with an args array (Node DEP0190)
  return spawnSync(c, a, { cwd: ROOT, encoding: 'utf8', ...extra });
};
const git = (...args) => run('git', args);

const SKIP_DIRS = new Set(['trash_backups', 'backup_pre_refactor']);
const SHIPPED_ZIP = 'checkpoint_starter.zip'; // the old shipped warm-up checkpoint: not user data, never restored or backed up (no starter models are kept)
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
    for (const e of fs.readdirSync(models, { withFileTypes: true })) if (e.isFile() && /\.zip$/i.test(e.name) && e.name !== SHIPPED_ZIP) items.push(path.join('models', e.name)); // legacy checkpoints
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

/** {path relative to the repo root: sha256} for every file under `target` (added to `out`). */
function fingerprint(target, out = {}) {
  if (!fs.existsSync(target)) return out;
  if (fs.statSync(target).isFile()) out[path.relative(ROOT, target)] = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
  else for (const n of fs.readdirSync(target)) fingerprint(path.join(target, n), out);
  return out;
}
const modelItems = () => backupItems().filter((r) => r.startsWith('models') && path.basename(r) !== '.migrated.json');
const brainDirs = () => modelItems().filter((r) => fs.statSync(path.join(ROOT, r)).isDirectory());

const isZip = (rel) => /\.zip$/i.test(rel);

function backup() {
  const items = backupItems();
  const id = `pre_update_${stamp()}`;
  const dest = path.join(BACKUP_ROOT, id);
  const zipDest = path.join(os.tmpdir(), `mc-rl-bot-update-${id}`); // legacy .zip copies live OUTSIDE models/ (never a new zip in models/)
  say(`backing up ${items.length} item(s) to ${path.relative(ROOT, dest)}/${items.some(isZip) ? ` (legacy .zip copies: ${zipDest})` : ''}`);
  if (opts.dryRun) return { dest, zipDest, items };
  fs.mkdirSync(dest, { recursive: true });
  for (const rel of items) {
    const target = path.join(isZip(rel) ? zipDest : dest, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.join(ROOT, rel), target, { recursive: true });
    if (sizeOf(path.join(ROOT, rel)) !== sizeOf(target)) throw new Error(`backup of ${rel} is incomplete - nothing was changed`);
  }
  return { dest, zipDest, items };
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

/** Copies back anything the update removed or hid: whole brain folders, single files inside them, legacy zips, .active.json.
 *  Existing files are never overwritten. Returns what was restored. */
function restoreModels(...dirs) {
  const restored = [];
  let backupDir = dirs[0];
  const walk = (rel) => {
    const src = path.join(backupDir, rel);
    const dst = path.join(ROOT, rel);
    if (fs.statSync(src).isDirectory()) {
      for (const n of fs.readdirSync(src)) walk(path.join(rel, n));
    } else if (!fs.existsSync(dst)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const tmp = `${dst}.${process.pid}.restore.tmp`; // atomic: a crash never leaves half a weights.pt in place
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dst);
      restored.push(rel);
    }
  };
  for (const dir of dirs) {
    const root = path.join(dir, 'models');
    if (!fs.existsSync(root)) continue;
    backupDir = dir;
    for (const n of fs.readdirSync(root)) if (n !== '.migrated.json' && n !== SHIPPED_ZIP) walk(path.join('models', n));
  }
  return restored;
}

/** Legacy checkpoint_*.zip -> models/<name>/ folders (zips are kept in models/trash_backups/legacy_zips/). Needs Python + PyTorch. */
function migrateLegacy() {
  const zips = fs.existsSync(path.join(ROOT, 'models')) ? fs.readdirSync(path.join(ROOT, 'models')).filter((n) => /^checkpoint_.*\.zip$/.test(n)) : [];
  if (!zips.length) return;
  const r = run(findPython(), ['-m', 'rl.brains', 'migrate']);
  if (r.status === 0) for (const l of (r.stdout || '').split('\n').filter(Boolean)) say(l);
  else say(`${zips.length} old .zip checkpoint(s) are kept in models/ and will be converted into brain folders the next time you start (START.bat / start.sh)`);
}

/** Every file of every brain folder (and every legacy zip) that existed before the update must exist now, unchanged. */
function checkIntact(before) {
  const now = {};
  for (const r of modelItems()) fingerprint(path.join(ROOT, r), now);
  const hashes = new Set(Object.values(fingerprint(path.join(ROOT, 'models', 'trash_backups', 'legacy_zips'))));
  const bad = [];
  for (const [rel, h] of Object.entries(before)) {
    const rel2 = rel.split(path.sep).join('/');
    const zip = /^models\/[^/]+\.zip$/i.test(rel2);
    const ok = now[rel] === h || (zip && hashes.has(h)); // a converted zip now lives in models/trash_backups/legacy_zips/
    if (!ok) bad.push(rel2);
  }
  return bad;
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
    const py = venvPython();
    if (!fs.existsSync(py)) return say('rl/requirements.txt changed but .venv is missing - the repair step sets it up (or run START.bat / ./start.sh once)');
    say('Python dependencies changed: pip install -r rl/requirements.txt');
    if (run(py, ['-m', 'pip', 'install', '-r', 'rl/requirements.txt'], { stdio: 'inherit' }).status !== 0) say('WARNING: pip install failed - run it manually');
  }
}

function verifyBrains() {
  const py = findPython();
  const r = run(py, ['-m', 'rl.brains', 'verify']);
  if (r.error || /No module named/.test(r.stderr || '')) return say('could not verify brains (Python / PyTorch not set up yet) - skipped');
  for (const line of (r.stdout || '').split('\n').filter(Boolean)) say(`brain ${line}`);
  say(r.status === 0 ? 'all brains load cleanly' : 'WARNING: some brains failed to load - restore them from the backup folder above');
  return r.status === 0;
}

/** True when something listens on the bridge port: the bot server / trainer is up and autosaves brains. */
function botRunning() {
  let port = 8765;
  try {
    port = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'settings.json'), 'utf8')).bridge.port || port;
  } catch (_) {
    /* defaults */
  }
  const probe = `const s=require('net').connect(${Number(port)},'127.0.0.1');s.on('connect',()=>{process.stdout.write('1');process.exit(0)});s.on('error',()=>process.exit(0));setTimeout(()=>process.exit(0),1500)`;
  return (spawnSync(process.execPath, ['-e', probe], { encoding: 'utf8', timeout: 4000 }).stdout || '').trim() === '1';
}

/** The warm-up brain that older versions shipped (2,500 steps, never rated): not user data, never put back. */
const isShippedStarter = (meta) => meta && meta.total_steps === 2500 && (meta.elo === null || meta.elo === undefined) && !meta.stage;

/** Brain folders stranded by an older updater in update_backups (pre_update_STAMP/models/NAME) are moved back into models/<name>/.
 *  The newest backup wins, a brain that already exists in models/ is never touched, and nothing is deleted. */
function recoverStrandedBrains() {
  const recovered = [];
  if (!fs.existsSync(BACKUP_ROOT)) return recovered;
  for (const b of fs.readdirSync(BACKUP_ROOT).sort().reverse()) {
    const root = path.join(BACKUP_ROOT, b, 'models');
    if (!fs.existsSync(root)) continue;
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const src = path.join(root, e.name);
      if (!fs.existsSync(path.join(src, 'weights.pt'))) continue;
      let meta = null;
      try {
        meta = JSON.parse(fs.readFileSync(path.join(src, 'metadata.json'), 'utf8'));
      } catch (_) {
        /* no metadata: still a brain */
      }
      const dst = path.join(ROOT, 'models', e.name);
      if (isShippedStarter(meta) || fs.existsSync(dst)) continue;
      if (!opts.dryRun) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.renameSync(src, dst);
      }
      recovered.push(`${e.name} (from ${b})`);
    }
  }
  return recovered;
}

const RUNNING = 3;

function main() {
  for (const r of recoverStrandedBrains()) say(`recovered brain ${r}: moved back into models/`);
  if (!opts.dryRun && !opts.force && botRunning()) {
    throw Object.assign(new Error('the bot server / trainer is running (it autosaves your brains while the update copies and checks them). Stop it first (Ctrl+C in its window), then update again. Nothing was changed. (--force skips this check.)'), { code: RUNNING });
  }
  if (!opts.dryRun) for (const l of vault.describeSync(vault.quietSync({}, say))) say(l); // cheap when the launcher just did it
  const before = {};
  for (const rel of modelItems()) fingerprint(path.join(ROOT, rel), before);
  const { dest, zipDest } = backup();
  if (!opts.dryRun) releaseTrackedConfig();
  let pulled = { changed: [], head: null };
  let pullError = null;
  try {
    pulled = opts.dryRun ? pulled : pull();
  } catch (err) {
    pullError = err; // still verify / restore below: a failed pull must never cost a brain either
  }
  if (!opts.dryRun) {
    const restored = restoreModels(dest, zipDest);
    for (const rel of restored) say(`restored ${rel.split(path.sep).join('/')} (the update had removed it)`);
    migrateLegacy();
    const bad = checkIntact(before);
    if (bad.length) {
      say(`WARNING: ${bad.length} file(s) could not be verified in models/: ${bad.slice(0, 5).join(', ')}. The full backup is kept in ${path.relative(ROOT, dest)}/${fs.existsSync(zipDest) ? ` and ${zipDest}` : ''} - copy it back by hand.`);
    } else {
      const names = brainDirs().map((r) => path.basename(r));
      say(`verified: ${names.length} brain folder(s) are intact in models/ (${names.join(', ') || 'none'})`);
      fs.rmSync(path.join(dest, 'models'), { recursive: true, force: true }); // proven in place (or in legacy_zips/): no stray copies
      fs.rmSync(zipDest, { recursive: true, force: true }); // (the temp copies of legacy zips, outside the repository)
    }
    restoreMissingConfig(dest);
    if (pullError) throw pullError;
    // The pulled bot/defaults.js (fresh process: this one still runs the old code) recreates / repairs config/; never fatal.
    const fresh = run(process.execPath, [path.join(ROOT, 'bot', 'defaults.js')]);
    if (fresh.status === 0) for (const l of (fresh.stdout || '').split('\n').filter(Boolean)) say(l.replace(/^\[config\] /, ''));
    else for (const l of describe(ensureConfig())) say(l);
    syncDependencies(pulled.changed);
    verifyBrains();
  }
  const { changed, head } = pulled;
  say(head ? `done. Now at ${head.slice(0, 7)} (${changed.length} file(s) changed). Backup (config, skills): ${path.relative(ROOT, dest)}/` : `done${opts.dryRun ? ' (dry run, nothing changed)' : ''}. Backup: ${path.relative(ROOT, dest)}/`);
}

try {
  main();
} catch (err) {
  console.error(`[update] ${err.message}`);
  process.exit(err.code === RUNNING ? RUNNING : 1);
}
