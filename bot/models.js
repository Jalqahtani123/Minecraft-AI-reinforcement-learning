'use strict';

// Self-contained brain folders: models/<name>/{weights.pt, metadata.json, rewards_snapshot.json}.
// No .zip files, no size cap and no folder-count cap. Brains dropped into models/ are discovered automatically;
// deleting is a soft delete into models/trash_backups/<name>_<timestamp>/ that can be restored.
// Weights are read / written by Python (rl/brains.py); this module lists, selects, renames, duplicates, soft-deletes and
// restores brain folders, and asks Python (create) to build a genuinely fresh, randomly initialised brain.

const fs = require('fs');
const path = require('path');
const { ROOT, writeJsonAtomic, readJson } = require('./config');
const { runPython } = require('./python');
const vault = require('./vault');

const WEIGHTS = 'weights.pt';
const META = 'metadata.json';
const TRASH = 'trash_backups';
const RESERVED = new Set([TRASH, 'backup_pre_refactor', 'backups']);
const TRASH_HOUSEKEEPING = new Set(['legacy_zips', 'update_backups']); // live inside trash_backups/ but are not brains
const ACTIVE_FILE = '.active.json';
const DEFAULT_BRAIN = 'default_brain';
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i; // cannot be folders on Windows
const validName = (n) => NAME_RE.test(n) && !n.endsWith('.') && !WINDOWS_DEVICE.test(n); // 'x.' loses its dot on Windows
const TRASH_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/;

const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const fail = (status, message) => Object.assign(new Error(message), { status });

class Models {
  constructor(cfg, dir) {
    this.dir = dir || path.join(ROOT, (cfg && cfg.storage && cfg.storage.model_dir) || 'models');
  }

  /** Validated brain folder path (throws on anything that is not a plain folder name: no traversal). */
  folder(name) {
    const n = String(name || '');
    if (!validName(n) || RESERVED.has(n.toLowerCase())) throw fail(400, 'not a valid brain name (letters, digits, _ - . only)');
    return path.join(this.dir, n);
  }

  has(name) {
    try {
      return fs.existsSync(path.join(this.folder(name), WEIGHTS));
    } catch (_) {
      return false;
    }
  }

  names() {
    if (!fs.existsSync(this.dir)) return [];
    return fs
      .readdirSync(this.dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && NAME_RE.test(e.name) && !RESERVED.has(e.name) && fs.existsSync(path.join(this.dir, e.name, WEIGHTS)))
      .map((e) => e.name)
      .sort();
  }

  /** Brains with Elo / steps from metadata.json, newest save first. */
  brains() {
    return this.names()
      .map((name) => {
        const m = readJson(path.join(this.dir, name, META), {}) || {};
        let size = 0;
        try {
          size = fs.statSync(path.join(this.dir, name, WEIGHTS)).size;
        } catch (_) {
          /* vanished between readdir and stat */
        }
        return {
          name,
          display_name: m.display_name || name,
          elo: m.elo === undefined ? null : m.elo,
          total_steps: m.total_steps || 0,
          episodes: m.episodes || 0,
          device: m.device || null,
          skills: Array.isArray(m.skills) ? m.skills : null,
          kit_preset: m.kit_preset || null,
          last_updated: m.last_updated || m.updated_at || null,
          size,
          gauntlet_last: lastGauntlet(m), // latest 50-Match Pro Gauntlet (rl/gauntlet.py): tier, win %, when
          gauntlet_runs: Array.isArray(m.gauntlet_history) ? m.gauntlet_history.length : 0,
          last_history: lastPoint(m), // newest training_history point: Win %, Hit %, Early-Swing %, Avg Combo (Compare Brains)
          best_peak: bestPeak(m, path.join(this.dir, name)), // best_peak/ snapshot (Peak-Elo & Best-Gauntlet Snapshot Guard, rl/brains.py)
        };
      })
      .sort((a, b) => String(b.last_updated || '').localeCompare(String(a.last_updated || '')) || a.name.localeCompare(b.name));
  }

  /** metadata.json training_history of one brain (newest last; one point per autosave), [] for none. */
  history(name) {
    if (!this.has(name)) throw fail(404, `brain "${name}" does not exist`);
    const m = readJson(path.join(this.dir, name, META), {}) || {};
    return Array.isArray(m.training_history) ? m.training_history.filter((p) => p && typeof p === 'object') : [];
  }

  /** Free name for Clone Brain: default_brain -> default_brain_pro (then _pro2, _pro3 ...). */
  cloneName(src) {
    const base = `${String(src).slice(0, 58)}_pro`;
    let name = base;
    for (let n = 2; fs.existsSync(path.join(this.dir, name)); n += 1) name = `${base}${n}`;
    return name;
  }

  /** metadata.json gauntlet_history of one brain (newest last), [] for none. */
  gauntlet(name) {
    if (!this.has(name)) throw fail(404, `brain "${name}" does not exist`);
    const m = readJson(path.join(this.dir, name, META), {}) || {};
    return Array.isArray(m.gauntlet_history) ? m.gauntlet_history.filter((c) => c && typeof c === 'object') : [];
  }

  /** Anti-forgetting state of a brain (rl/stability.py): metadata.json stability, rollback_history and benchmark_history. */
  stability(name) {
    if (!this.has(name)) throw fail(404, `brain "${name}" does not exist`);
    const m = readJson(path.join(this.dir, name, META), {}) || {};
    const list = (v) => (Array.isArray(v) ? v.filter((c) => c && typeof c === 'object') : []);
    return { state: m.stability && typeof m.stability === 'object' ? m.stability : {}, rollbacks: list(m.rollback_history), benchmarks: list(m.benchmark_history) };
  }

  selection() {
    const sel = readJson(path.join(this.dir, ACTIVE_FILE), {}) || {};
    const names = this.names();
    // `new: true` = a brain the launcher just named: it does not exist until training saves it for the first time.
    const pending = sel.new === true && NAME_RE.test(String(sel.active)) && !names.includes(sel.active);
    const active = names.includes(sel.active) || pending ? sel.active : names.includes(DEFAULT_BRAIN) ? DEFAULT_BRAIN : names[0] || DEFAULT_BRAIN;
    const out = { active, opponent: names.includes(sel.opponent) ? sel.opponent : null };
    return pending ? { ...out, new: true } : out;
  }

  /** Set the active brain and / or the sparring opponent (`opponent: null` clears it). */
  select({ active, opponent } = {}) {
    const sel = this.selection();
    if (active !== undefined && active !== null) {
      if (!this.has(active)) throw fail(404, `brain "${active}" does not exist`);
      sel.active = active;
    }
    if (opponent !== undefined) {
      if (opponent && !this.has(opponent)) throw fail(404, `brain "${opponent}" does not exist`);
      sel.opponent = opponent || null;
    }
    if (active) delete sel.new; // an existing brain was picked
    writeJsonAtomic(path.join(this.dir, ACTIVE_FILE), sel);
    return this.list();
  }

  trash() {
    const root = path.join(this.dir, TRASH);
    if (!fs.existsSync(root)) return [];
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && TRASH_RE.test(e.name) && !TRASH_HOUSEKEEPING.has(e.name))
      .map((e) => ({ id: e.name, name: e.name.replace(/_[^_]*$/, ''), deleted_at: new Date(fs.statSync(path.join(root, e.name)).mtimeMs).toISOString() }))
      .sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));
  }

  /** Move a brain folder into models/trash_backups/<name>_<timestamp>/ (never deletes anything). */
  softDelete(name) {
    const src = this.folder(name);
    if (!fs.existsSync(src)) throw fail(404, `brain "${name}" does not exist`);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const id = `${name}_${stamp}`;
    fs.mkdirSync(path.join(this.dir, TRASH), { recursive: true });
    fs.renameSync(src, path.join(this.dir, TRASH, id));
    this.backup([name]); // the vault keeps its copy in its own trash/
    return id;
  }

  restore(id) {
    const tid = String(id || '');
    if (!TRASH_RE.test(tid) || TRASH_HOUSEKEEPING.has(tid)) throw fail(400, 'not a valid trash id');
    const src = path.join(this.dir, TRASH, tid);
    if (!fs.existsSync(src)) throw fail(404, `"${tid}" is not in ${TRASH}/`);
    const base = tid.replace(/_[^_]*$/, '');
    let target = base;
    for (let n = 2; fs.existsSync(path.join(this.dir, target)); n += 1) target = `${base}-restored${n > 2 ? n : ''}`; // never overwrite
    fs.renameSync(src, path.join(this.dir, target));
    this.backup();
    return target;
  }

  /** Permanently removes ONE trashed brain (only the "Delete forever" button calls this). */
  purge(id) {
    const tid = String(id || '');
    if (!TRASH_RE.test(tid) || TRASH_HOUSEKEEPING.has(tid)) throw fail(400, 'not a valid trash id');
    const src = path.join(this.dir, TRASH, tid);
    if (!fs.existsSync(src)) throw fail(404, `"${tid}" is not in ${TRASH}/`);
    fs.rmSync(src, { recursive: true, force: true });
  }

  /** Renames models/<old>/ -> models/<new>/; metadata.json and the active / sparring selection follow. */
  rename(oldName, newName) {
    const src = this.folder(oldName);
    if (!this.has(oldName)) throw fail(404, `brain "${oldName}" does not exist`);
    const dest = this.folder(newName);
    if (fs.existsSync(dest)) throw fail(409, `a brain called "${newName}" already exists`);
    fs.renameSync(src, dest);
    const metaFile = path.join(dest, META);
    const meta = readJson(metaFile, {}) || {};
    if (!meta.display_name || meta.display_name === oldName) meta.display_name = newName;
    meta.model_name = newName;
    meta.last_updated = now();
    writeJsonAtomic(metaFile, meta);
    const sel = readJson(path.join(this.dir, ACTIVE_FILE), {}) || {};
    for (const key of ['active', 'opponent']) if (sel[key] === oldName) sel[key] = newName;
    writeJsonAtomic(path.join(this.dir, ACTIVE_FILE), sel);
    this.backup([oldName]);
    return newName;
  }

  /** Copies models/<src>/ to a new, independent brain folder (same weights). */
  duplicate(srcName, dstName) {
    const src = this.folder(srcName);
    if (!this.has(srcName)) throw fail(404, `brain "${srcName}" does not exist`);
    let target = dstName ? String(dstName) : `${srcName}-copy`;
    if (!dstName) for (let n = 2; fs.existsSync(path.join(this.dir, target)); n += 1) target = `${srcName}-copy${n}`;
    const dest = this.folder(target);
    if (fs.existsSync(dest)) throw fail(409, `a brain called "${target}" already exists`);
    // Copied into a hidden temp folder first, then renamed: a crash mid-copy never leaves a half brain in the list, and the
    // source brain is only ever read.
    const tmp = path.join(this.dir, `.${target}.cloning-${process.pid}`);
    fs.rmSync(tmp, { recursive: true, force: true });
    try {
      fs.cpSync(src, tmp, { recursive: true, filter: (p) => !/\.tmp$/.test(p) });
      const metaFile = path.join(tmp, META);
      const meta = readJson(metaFile, {}) || {};
      Object.assign(meta, { model_name: target, display_name: target, created_at: now(), last_updated: now(), cloned_from: srcName });
      writeJsonAtomic(metaFile, meta);
      fs.renameSync(tmp, dest);
    } catch (err) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw err;
    }
    this.backup();
    return target;
  }

  /** Creates a genuinely fresh (randomly initialised, 0 steps) brain via `python -m rl.brains create`. Never copies another brain. */
  async create(name, run = runPython) {
    const folder = this.folder(name);
    if (fs.existsSync(folder)) throw fail(409, `a brain called "${name}" already exists`);
    const r = await run(['-m', 'rl.brains', 'create', String(name), '--models-dir', this.dir]); // Python writes where this store looks
    if (r.code !== 0 || !this.has(name)) {
      const why = (r.stderr || r.stdout || '').trim().split('\n').filter((l) => !/^Picked up|^\[brains\]/.test(l)).pop() || 'Python / PyTorch is not set up yet (run UPDATE_REPAIR.bat, or ./update-repair.sh on Linux / macOS)';
      throw fail(500, `could not create the brain: ${why}`);
    }
    this.backup(); // (Python's save already synced it; cheap when nothing changed)
    return String(name);
  }

  /** Mirrors every brain (and skills / settings) into the external backup vault (bot/vault.js); never throws. */
  backup(forget = []) {
    return vault.quietSync({ models: this.dir, forget });
  }

  list() {
    const sel = this.selection();
    return { models: this.brains().map((b) => ({ ...b, active: b.name === sel.active, opponent: b.name === sel.opponent })), active: sel.active, opponent: sel.opponent, trash: this.trash() };
  }
}

/** Summary of the newest Pro Gauntlet card in a metadata.json, or null. */
/** metadata.json best_peak + whether models/<name>/best_peak/weights.pt exists: {elo, gauntlet_win_pct, reason, at} or null. */
function bestPeak(meta, folder) {
  const p = meta && meta.best_peak;
  if (!p || typeof p !== 'object' || !fs.existsSync(path.join(folder, 'best_peak', WEIGHTS))) return null;
  const snap = p.snapshot || {};
  return { elo: p.elo ?? null, gauntlet_win_pct: p.gauntlet_win_pct ?? null, reason: snap.reason || null, at: snap.at || null, snapshot_elo: snap.elo ?? null };
}

function lastGauntlet(meta) {
  const h = Array.isArray(meta.gauntlet_history) ? meta.gauntlet_history : [];
  const c = h.length ? h[h.length - 1] : null;
  if (!c || typeof c !== 'object') return null;
  return { tier: String(c.tier || '?'), win_pct: typeof c.win_pct === 'number' ? c.win_pct : null, matches: c.matches || 0, at: c.at || null };
}

/** The newest training_history point of a metadata.json (or null). */
function lastPoint(meta) {
  const h = Array.isArray(meta.training_history) ? meta.training_history : [];
  const p = h.length ? h[h.length - 1] : null;
  if (!p || typeof p !== 'object') return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return { win_pct: num(p.win_pct), hit_pct: num(p.hit_pct), early_pct: num(p.early_pct), avg_combo: num(p.avg_combo), steps: num(p.steps), t: p.t || null };
}

module.exports = { bestPeak, Models, lastGauntlet, lastPoint, NAME_RE, validName, DEFAULT_BRAIN };
