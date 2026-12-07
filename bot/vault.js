'use strict';

// External backup vault for your data, OUTSIDE the repository folder:
//   ~/.mc-rl-bot-backups/            (%USERPROFILE%\.mc-rl-bot-backups\ on Windows; MCRL_VAULT=<dir> moves it, =off disables it)
//     models/<brain>/                every brain folder (weights.pt, metadata.json, rewards_snapshot.json, frozen_skills/)
//     models/.active.json            the active / sparring selection
//     skills/<id>/                   your own skill folders (everything in skills/ except the shipped sword_pvp, axe_pvp,
//                                    shield_pvp and _template)
//     config/settings.json, config/rewards.json
//     trash/<brain>_<timestamp>/     brains you deleted or renamed on the dashboard (never removed by the vault)
//     manifest.json                  what the last sync wrote and from which folder
//
// sync() only adds and refreshes (a changed file is copied to a temp name, then renamed: a crash never leaves a half file);
// nothing in the vault is ever deleted. It runs on Update & Repair (UPDATE_REPAIR.bat / update-repair.sh, before any git or setup command), on every start, and
// whenever a brain is saved (autosave, Stop / Ctrl+C), created, duplicated, renamed, deleted or restored and whenever skills change.
// restore() copies back what is MISSING in the repository and never overwrites a file of yours; autoRestore() does that on
// start when models/ has no brain at all (the folder was moved, re-cloned or wiped) while the vault holds brains.
//
//   node bot/vault.js status | where | sync [--models <dir>] [--forget <brain>]... | restore | auto-restore

const fs = require('fs');
const os = require('os');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const { ROOT, ensureConfig, loadDefaults, readObject, writeJsonAtomic } = require('./defaults');

const SHIPPED_SKILLS = new Set(['sword_pvp', 'axe_pvp', 'shield_pvp', '_template']);
const NOT_BRAINS = new Set(['trash_backups', 'backup_pre_refactor', 'backups']);
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const SKIP_FILES = /(^__pycache__$|\.pyc$|\.tmp$|^\.DS_Store$|^Thumbs\.db$)/;
const CONFIG_FILES = ['settings.json', 'rewards.json'];
const ACTIVE = '.active.json';

/** The vault folder, or null when disabled. `node --test` never touches the real one unless a test names a vault. */
function vaultDir(env = process.env) {
  const v = String(env.MCRL_VAULT || '').trim();
  if (/^(0|off|false|no)$/i.test(v)) return null;
  if (v) return path.resolve(v);
  if (env.NODE_TEST_CONTEXT) return null;
  return path.join(os.homedir(), '.mc-rl-bot-backups');
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

function modelsDirOf(root) {
  const s = readObject(path.join(root, 'config', 'settings.json')) || {};
  return path.join(root, (s.storage && s.storage.model_dir) || 'models');
}

/** Brain folder names (a folder with weights.pt) in a models directory. */
function brainNames(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && NAME_RE.test(e.name) && !NOT_BRAINS.has(e.name) && fs.existsSync(path.join(dir, e.name, 'weights.pt')))
    .map((e) => e.name)
    .sort();
}

/** Your own skill folders (skills/<id>/ with a skill.json, not one of the shipped ones). */
function customSkills(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !SHIPPED_SKILLS.has(e.name) && !e.name.startsWith('.') && !SKIP_FILES.test(e.name) && fs.existsSync(path.join(dir, e.name, 'skill.json')))
    .map((e) => e.name)
    .sort();
}

const same = (a, b) => a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 1;

/** Copies one file unless the destination already has the same size and modification time. Atomic: temp file, then rename. */
function copyFile(src, dst, counter) {
  const st = fs.statSync(src);
  if (fs.existsSync(dst) && same(st, fs.statSync(dst))) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = `${dst}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.copyFileSync(src, tmp);
    fs.chmodSync(tmp, 0o644); // a read-only source (models/<brain>/best_peak/) must stay replaceable in the vault (Windows)
    fs.utimesSync(tmp, st.atime, st.mtime);
    if (fs.existsSync(dst)) fs.chmodSync(dst, 0o644);
    fs.renameSync(tmp, dst);
    counter.files += 1;
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** Every file under src -> dst (added / refreshed; files only in dst are kept). */
function mirror(src, dst, counter) {
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP_FILES.test(e.name)) continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) mirror(s, d, counter);
    else if (e.isFile()) copyFile(s, d, counter);
  }
}

/** Copies a folder that does not exist at dst yet (restore never merges into a folder of yours). */
function copyNew(src, dst) {
  if (fs.existsSync(dst)) return false;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = `${dst}.restoring-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(src, tmp, { recursive: true, preserveTimestamps: true, filter: (p) => !SKIP_FILES.test(path.basename(p)) });
  fs.renameSync(tmp, dst);
  return true;
}

/** A config file that is still exactly the shipped defaults (a fresh clone or a recreated file). */
function isDefaultConfig(file) {
  const data = readObject(file);
  if (!data) return true;
  const name = path.basename(file, '.json');
  return isDeepStrictEqual(data, loadDefaults(name, path.dirname(file)));
}

/** opts: root (repository folder), models / configDir / skillsDir (default: inside root), vault (default: vaultDir()). */
function resolve(opts = {}) {
  const root = path.resolve(opts.root || ROOT);
  return {
    root,
    models: path.resolve(opts.models || modelsDirOf(root)),
    configDir: path.resolve(opts.configDir || path.join(root, 'config')),
    skillsDir: path.resolve(opts.skillsDir || path.join(root, 'skills')),
    vault: opts.vault === undefined ? vaultDir() : opts.vault && path.resolve(opts.vault),
  };
}

/** Moves vault/models/<name>/ into vault/trash/<name>_<timestamp>/ (a brain deleted or renamed in the repository). */
function forgetIn(vault, name) {
  if (!NAME_RE.test(String(name))) return false;
  const src = path.join(vault, 'models', String(name));
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.join(vault, 'trash'), { recursive: true });
  let dst = path.join(vault, 'trash', `${name}_${stamp()}`);
  for (let n = 2; fs.existsSync(dst); n += 1) dst = path.join(vault, 'trash', `${name}_${stamp()}-${n}`);
  fs.renameSync(src, dst);
  return true;
}

/**
 * Brings the vault up to date with the repository: brains, .active.json, custom skills, settings.json / rewards.json.
 * `forget`: brains that were deleted / renamed here (moved to the vault's trash/ AFTER the sync, so a rename is never lost).
 * Returns null when the vault is disabled. Throws only when the vault folder cannot be written at all.
 */
function sync(opts = {}) {
  const { root, models, configDir, skillsDir, vault } = resolve(opts);
  if (!vault) return null;
  if (path.resolve(vault).startsWith(path.resolve(root) + path.sep) || path.resolve(vault) === path.resolve(root)) throw new Error(`the backup vault ${vault} must be outside the repository folder`);
  fs.mkdirSync(path.join(vault, 'models'), { recursive: true });
  const counter = { files: 0 };
  const out = { vault, brains: [], skills: [], config: [], forgotten: [], errors: [] };
  const attempt = (label, fn) => {
    try {
      fn();
      return true;
    } catch (err) {
      out.errors.push(`${label}: ${err.message}`);
      return false;
    }
  };
  for (const name of brainNames(models)) if (attempt(`brain ${name}`, () => mirror(path.join(models, name), path.join(vault, 'models', name), counter))) out.brains.push(name);
  if (fs.existsSync(path.join(models, ACTIVE))) attempt(ACTIVE, () => copyFile(path.join(models, ACTIVE), path.join(vault, 'models', ACTIVE), counter));
  for (const id of customSkills(skillsDir)) if (attempt(`skill ${id}`, () => mirror(path.join(skillsDir, id), path.join(vault, 'skills', id), counter))) out.skills.push(id);
  for (const f of CONFIG_FILES) {
    const local = path.join(configDir, f);
    const saved = path.join(vault, 'config', f);
    if (!readObject(local)) continue; // missing / broken: nothing worth keeping
    if (fs.existsSync(saved) && isDefaultConfig(local)) continue; // a fresh default copy never replaces your saved settings
    if (attempt(f, () => copyFile(local, saved, counter))) out.config.push(f);
  }
  const live = new Set(brainNames(models));
  for (const name of [].concat(opts.forget || [])) if (!live.has(String(name)) && attempt(`forget ${name}`, () => forgetIn(vault, name) && out.forgotten.push(String(name))));
  out.copied = counter.files;
  attempt('manifest.json', () => {
    const prev = readObject(path.join(vault, 'manifest.json')) || {};
    writeJsonAtomic(path.join(vault, 'manifest.json'), {
      note: 'MC-RL-bot backup vault: your brains, custom skills and settings. Restored automatically into a fresh / moved repository folder (or with Restore From External Backup on the dashboard).',
      updated_at: new Date().toISOString(),
      source: root,
      brains: brainNames(path.join(vault, 'models')),
      skills: customSkills(path.join(vault, 'skills')),
      created_at: prev.created_at || new Date().toISOString(),
    });
  });
  if (!out.brains.length && !out.skills.length && !out.config.length && out.errors.length) throw new Error(out.errors.join('; '));
  return out;
}

/** What the vault holds (for the dashboard and `node bot/vault.js status`). */
function status(opts = {}) {
  const { models, skillsDir, vault } = resolve(opts);
  if (!vault) return { enabled: false, path: null, brains: [], skills: [], config: [], updated_at: null, missing: [] };
  const brains = brainNames(path.join(vault, 'models'));
  const local = new Set(brainNames(models));
  const manifest = readObject(path.join(vault, 'manifest.json')) || {};
  return {
    enabled: true,
    path: vault,
    exists: fs.existsSync(vault),
    brains,
    skills: customSkills(path.join(vault, 'skills')),
    config: CONFIG_FILES.filter((f) => fs.existsSync(path.join(vault, 'config', f))),
    updated_at: manifest.updated_at || null,
    missing: brains.filter((b) => !local.has(b)).concat(customSkills(path.join(vault, 'skills')).filter((s) => !fs.existsSync(path.join(skillsDir, s))).map((s) => `skills/${s}`)),
  };
}

/**
 * Copies back from the vault everything the repository is missing: brain folders, models/.active.json, custom skill folders,
 * and config/settings.json / rewards.json when the local copy is missing or still exactly the shipped defaults. A brain, skill
 * or setting of yours is never overwritten. New default keys are merged into a restored config file afterwards.
 */
function restore(opts = {}) {
  const { models, configDir, skillsDir, vault } = resolve(opts);
  const out = { vault, brains: [], skills: [], config: [], active: false };
  if (!vault || !fs.existsSync(vault)) return out;
  for (const name of brainNames(path.join(vault, 'models'))) if (copyNew(path.join(vault, 'models', name), path.join(models, name))) out.brains.push(name);
  const active = path.join(vault, 'models', ACTIVE);
  if (fs.existsSync(active) && !fs.existsSync(path.join(models, ACTIVE))) {
    fs.mkdirSync(models, { recursive: true });
    fs.copyFileSync(active, path.join(models, ACTIVE));
    out.active = true;
  }
  const vaultSkills = path.join(vault, 'skills');
  for (const id of customSkills(vaultSkills)) if (copyNew(path.join(vaultSkills, id), path.join(skillsDir, id))) out.skills.push(id);
  for (const f of CONFIG_FILES) {
    const saved = path.join(vault, 'config', f);
    const local = path.join(configDir, f);
    if (!readObject(saved) || !isDefaultConfig(local) || isDeepStrictEqual(readObject(saved), readObject(local))) continue;
    fs.mkdirSync(path.dirname(local), { recursive: true });
    writeJsonAtomic(local, readObject(saved));
    out.config.push(f);
  }
  if (out.config.length) ensureConfig(configDir); // keys added by this version are merged in, your values kept
  return out;
}

/** On start: restore from the vault only when models/ has no brain at all but the vault has some (moved / re-cloned folder). */
function autoRestore(opts = {}) {
  const r = resolve(opts);
  if (!r.vault || brainNames(r.models).length || !brainNames(path.join(r.vault, 'models')).length) return null;
  return restore({ ...opts, ...r });
}

/** Best effort for runtime hooks: a vault problem is reported, never thrown. */
function quietSync(opts = {}, warn = (m) => console.warn(`[vault] ${m}`)) {
  try {
    const r = sync(opts);
    for (const e of (r && r.errors) || []) warn(`not backed up: ${e}`);
    return r;
  } catch (err) {
    warn(`backup skipped: ${err.message}`);
    return null;
  }
}

const list = (a) => a.join(', ') || 'none';

function describeSync(r) {
  if (!r) return ['external backup vault is off (MCRL_VAULT=off)'];
  return [`backed up ${r.brains.length} brain(s) (${list(r.brains)}), ${r.skills.length} custom skill(s)${r.config.length ? `, ${r.config.join(' + ')}` : ''} to ${r.vault} (${r.copied} file(s) copied)`, ...r.errors.map((e) => `WARNING not backed up: ${e}`)];
}

function describeRestore(r) {
  if (!r || (!r.brains.length && !r.skills.length && !r.config.length && !r.active)) return [];
  const parts = [r.brains.length && `${r.brains.length} brain(s) (${list(r.brains)})`, r.skills.length && `custom skill(s) ${list(r.skills)}`, r.config.length && r.config.join(' + '), r.active && 'the active-brain selection'].filter(Boolean);
  return [`restored ${parts.join(', ')} from the external backup ${r.vault}`];
}

module.exports = { vaultDir, sync, quietSync, restore, autoRestore, status, brainNames, customSkills, describeSync, describeRestore, SHIPPED_SKILLS };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || 'status';
  const opts = { forget: [] };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--models') opts.models = argv[++i];
    else if (argv[i] === '--forget') opts.forget.push(argv[++i]);
    else if (argv[i] === '--root') opts.root = argv[++i];
  }
  const say = (lines) => lines.forEach((l) => console.log(`[vault] ${l}`));
  try {
    if (cmd === 'sync') say(describeSync(sync(opts)));
    else if (cmd === 'restore') say(describeRestore(restore(opts)).concat(vaultDir() ? [] : ['external backup vault is off']));
    else if (cmd === 'auto-restore') say(describeRestore(autoRestore(opts)));
    else if (cmd === 'status') console.log(JSON.stringify(status(opts), null, 2));
    else if (cmd === 'where') console.log(vaultDir() || ''); // the vault folder (empty when off): used by `python -m rl.brains inspect`
    else throw new Error(`unknown command ${cmd} (status | where | sync | restore | auto-restore)`);
  } catch (err) {
    console.error(`[vault] ${err.message}`);
    process.exit(1);
  }
}
