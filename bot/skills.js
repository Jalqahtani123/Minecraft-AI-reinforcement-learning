'use strict';

// Modular skills: every folder in skills/ with a valid skill.json is one toggleable PvP skill (rules identical to
// rl/skills.py, which gates the rewards / item actions during training). The dashboard lists them here and stores the
// choice per brain (models/<name>/metadata.json "skills") and as the session value in config/settings.json:
//   "skills": { "enabled": ["sword_pvp", ...], "disabled": ["ender_pearl", ...] }
// Three modes per skill: active (train & use), frozen (use & protect: rewards stop, a snapshot in
// models/<brain>/frozen_skills/<id>/ is enforced by the trainer, see rl/frozen.py) and off (snapshot stays on disk).
// settings.json: "skills": {"modes": {id: mode}, "enabled": [active+frozen], "disabled": [off]}; metadata.json: "skill_modes".
// A skill without a saved mode uses its `enabled_by_default` (active / off).

const fs = require('fs');
const path = require('path');
const { ROOT, CONFIG_DIR, writeJsonAtomic, readJson, updateSettings } = require('./config');
const { ITEM_ACTIONS } = require('./kit');
const { DEFAULT_REWARDS, categoryBlocked } = require('./rewards');

const SKILLS_DIR = path.join(ROOT, 'skills');
const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');
const ID_RE = /^[a-z][a-z0-9_]{0,47}$/;
const CATEGORIES = ['combat', 'movement', 'utility', 'team'];
const MODES = ['active', 'frozen', 'off'];
const FROZEN_DIR = 'frozen_skills';
// The shipped skills (tracked in git) keep their skill.json as shipped: the dashboard sets their mode and tunes their rewards.
const SHIPPED_SKILLS = ['sword_pvp', 'axe_pvp', 'shield_pvp'];
const TEMPLATE = '_template';

const strList = (v, field) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && x)) throw new Error(`'${field}' must be a list of strings`);
  return [...new Set(v)];
};
const hookDefs = (v, field) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((x) => x && typeof x === 'object' && typeof x.name === 'string')) throw new Error(`'${field}' must be a list of objects with a 'name'`);
  return v.map((x) => ({ name: x.name, description: String(x.description || '') }));
};

/** Normalised manifest or throws a readable Error. The folder name is the skill id. */
function validateManifest(data, folder) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('skill.json must be a JSON object');
  if (data.id !== folder) throw new Error(`id '${data.id}' must equal the folder name '${folder}'`);
  if (!ID_RE.test(data.id)) throw new Error('id: lowercase letters, digits and _ only (start with a letter)');
  if (typeof data.name !== 'string' || !data.name.trim()) throw new Error("'name' is required");
  const category = data.category === undefined ? 'combat' : data.category;
  if (!CATEGORIES.includes(category)) throw new Error(`'category' must be one of ${CATEGORIES.join(', ')}`);
  const items = strList(data.items, 'items');
  const bad = items.filter((i) => !ITEM_ACTIONS.includes(i));
  if (bad.length) throw new Error(`unknown item(s) ${bad.join(', ')} (valid: ${ITEM_ACTIONS.filter(Boolean).join(', ')})`);
  const rewards = strList(data.rewards, 'rewards');
  const unknown = rewards.filter((k) => !(k in DEFAULT_REWARDS));
  if (unknown.length) throw new Error(`unknown reward key(s) ${unknown.join(', ')} (see config/rewards.default.json)`);
  const hooks = data.hooks === undefined || data.hooks === null ? {} : data.hooks;
  if (typeof hooks !== 'object' || Array.isArray(hooks)) throw new Error('\'hooks\' must be an object like {"python": "hooks.py"}');
  if (hooks.python !== undefined && !/^[A-Za-z0-9_]+\.py$/.test(String(hooks.python))) throw new Error('hooks.python must be a plain file name inside the skill folder, e.g. hooks.py');
  const heads = data.heads === undefined || data.heads === null ? [] : data.heads;
  if (!Array.isArray(heads) || !heads.every((x) => Number.isInteger(x) && x >= 0 && x < 32)) throw new Error("'heads' must be a list of action-head indices");
  return {
    id: data.id,
    name: data.name.trim(),
    description: String(data.description || ''),
    category,
    enabled_by_default: data.enabled_by_default === undefined ? true : !!data.enabled_by_default,
    version: String(data.version || '1.0.0'),
    rewards,
    items,
    heads: [...new Set(heads)].sort((a, b) => a - b),
    observation_hooks: hookDefs(data.observation_hooks, 'observation_hooks'),
    action_hooks: hookDefs(data.action_hooks, 'action_hooks'),
    reward_hooks: hookDefs(data.reward_hooks, 'reward_hooks'),
    hooks: hooks.python ? { python: hooks.python } : {},
  };
}

/** {skills: {id: manifest}, problems: [{folder, error}]} for every valid skills/<id>/skill.json (folders starting with _ or . are ignored). */
function discover(dir = SKILLS_DIR) {
  const skills = {};
  const problems = [];
  if (!fs.existsSync(dir)) return { skills, problems };
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory() || e.name.startsWith('_') || e.name.startsWith('.')) continue;
    const file = path.join(dir, e.name, 'skill.json');
    if (!fs.existsSync(file)) continue;
    try {
      const m = validateManifest(JSON.parse(fs.readFileSync(file, 'utf8')), e.name);
      skills[m.id] = m;
    } catch (err) {
      problems.push({ folder: e.name, error: err.message });
    }
  }
  return { skills, problems };
}

/** {id: mode}: explicit modes, then the legacy enabled / disabled lists, then enabled_by_default. */
function resolveModes(manifests, saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const modes = s.modes && typeof s.modes === 'object' ? s.modes : {};
  const on = new Set((s.enabled || []).filter((x) => typeof x === 'string'));
  const off = new Set((s.disabled || []).filter((x) => typeof x === 'string'));
  const out = {};
  for (const [id, m] of Object.entries(manifests)) {
    if (MODES.includes(modes[id])) out[id] = modes[id];
    else out[id] = on.has(id) || (!off.has(id) && m.enabled_by_default) ? 'active' : 'off';
  }
  return out;
}

/** Ids that act in rollouts (active + frozen). */

/** The skills section for settings.json from {id: mode} (an id list means those are active, the rest off). */
function stateFor(manifests, modes) {
  const given = Array.isArray(modes) ? Object.fromEntries(modes.map((id) => [id, 'active'])) : modes;
  const full = Object.fromEntries(Object.keys(manifests).map((id) => [id, MODES.includes(given[id]) ? given[id] : 'off']));
  const ids = (pred) => Object.keys(full).filter((id) => pred(full[id]));
  return { modes: full, enabled: ids((m) => m !== 'off'), disabled: ids((m) => m === 'off') };
}

/** Reward keys that some skill claims but no ACTIVE skill does: those rewards are not paid (and show no flash). A frozen skill is not paid. */
function blockedRewards(manifests, enabled) {
  const claimed = new Set(Object.values(manifests).flatMap((m) => m.rewards));
  const live = new Set(enabled.flatMap((id) => manifests[id].rewards));
  return new Set([...claimed].filter((k) => !live.has(k)));
}

class SkillStore {
  constructor({ dir = SKILLS_DIR, settingsFile = SETTINGS_FILE, models = null } = {}) {
    this.dir = dir;
    this.settingsFile = settingsFile;
    this.models = models;
    this._blocked = { at: 0, set: new Set() };
  }

  _saved() {
    return (readJson(this.settingsFile, {}) || {}).skills;
  }

  _write(state) {
    updateSettings(this.settingsFile, (s) => {
      s.skills = state;
    });
  }

  modes() {
    return resolveModes(discover(this.dir).skills, this._saved());
  }

  enabledIds() {
    return Object.entries(this.modes()).filter(([, m]) => m !== 'off').map(([id]) => id);
  }

  _brainDir() {
    if (!this.models) return null;
    const active = this.models.selection().active;
    return this.models.has(active) ? this.models.folder(active) : null;
  }

  /** skill_snapshot.json of the active brain's saved skill, or null. */
  snapshot(id, brainDir = this._brainDir()) {
    if (!brainDir || !ID_RE.test(id)) return null;
    const dir = path.join(brainDir, FROZEN_DIR, id);
    const meta = readJson(path.join(dir, 'skill_snapshot.json'), null);
    return meta && fs.existsSync(path.join(dir, 'policy.pt')) ? meta : null;
  }

  list() {
    const { skills, problems } = discover(this.dir);
    const modes = resolveModes(skills, this._saved());
    const brainDir = this._brainDir();
    return {
      skills: Object.values(skills).map((m) => {
        const snap = this.snapshot(m.id, brainDir);
        return { ...m, shipped: SHIPPED_SKILLS.includes(m.id), mode: modes[m.id], enabled: modes[m.id] !== 'off', snapshot: snap ? { created_at: snap.created_at, total_steps: snap.total_steps, provisional: !!snap.provisional } : null };
      }),
      enabled: Object.keys(modes).filter((id) => modes[id] !== 'off'),
      modes,
      problems,
      // what the Skill Selector Modal's editor offers
      catalog: { categories: CATEGORIES, items: ITEM_ACTIONS.filter(Boolean), rewards: Object.keys(DEFAULT_REWARDS) },
    };
  }

  /**
   * Changes skill modes: {id, mode: active|frozen|off} for one (legacy {id, enabled} still works), or {modes: {id: mode}} / {enabled: [ids]}
   * for several. Switching to frozen creates models/<brain>/frozen_skills/<id>/ at once (a copy of the saved weights; the trainer
   * replaces it by a snapshot of the live model on its next rollout). Off never deletes a snapshot.
   */
  set(body = {}) {
    const { skills } = discover(this.dir);
    const modes = resolveModes(skills, this._saved());
    const unknown = (ids) => {
      const bad = ids.filter((id) => !skills[id]);
      if (bad.length) throw Object.assign(new Error(`unknown skill(s): ${bad.join(', ')}`), { status: 404 });
    };
    const apply = (id, mode) => {
      if (!MODES.includes(mode)) throw new Error(`mode must be one of ${MODES.join(', ')}`);
      modes[id] = mode;
    };
    if (body.modes && typeof body.modes === 'object') {
      unknown(Object.keys(body.modes));
      for (const [id, mode] of Object.entries(body.modes)) apply(id, mode);
    } else if (Array.isArray(body.enabled)) {
      unknown(body.enabled);
      for (const id of Object.keys(modes)) modes[id] = body.enabled.includes(id) ? (modes[id] === 'frozen' ? 'frozen' : 'active') : 'off';
    } else {
      unknown([body.id]);
      apply(body.id, body.mode !== undefined ? body.mode : body.enabled ? (modes[body.id] === 'frozen' ? 'frozen' : 'active') : 'off');
    }
    this._write(stateFor(skills, modes));
    this._saveToBrain(modes);
    this._freezeNew(modes);
    this._blocked.at = 0;
    return this.list();
  }

  _freezeNew(modes) {
    const dir = this._brainDir();
    if (!dir) return;
    for (const [id, mode] of Object.entries(modes)) {
      if (mode !== 'frozen' || this.snapshot(id, dir)) continue; // an existing snapshot is never replaced here
      const target = path.join(dir, FROZEN_DIR, id);
      fs.mkdirSync(target, { recursive: true });
      fs.copyFileSync(path.join(dir, 'weights.pt'), path.join(target, 'policy.pt'));
      const meta = readJson(path.join(dir, 'metadata.json'), {}) || {};
      writeJsonAtomic(path.join(target, 'skill_snapshot.json'), {
        skill_id: id, brain: path.basename(dir), format: 1, created_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
        total_steps: meta.total_steps || 0, heads: discover(this.dir).skills[id].heads || [], method: 'kl_preservation', provisional: true,
      });
    }
  }

  /**
   * Skill Selector Modal > Save: {id, name, description, category, rewards, items, enabled_by_default, create}.
   * create = a new custom skill: skills/<id>/ is built from skills/_template/ (hooks.py) in a temp folder and renamed into
   * place (git-ignored, backed up by bot/vault.js). Otherwise an existing custom skill's skill.json is rewritten atomically,
   * keeping every field the form does not edit (hooks, heads, version). The shipped skills are read-only here (403).
   */
  save(body = {}) {
    const id = String(body.id || '').trim();
    if (!ID_RE.test(id)) throw Object.assign(new Error('id: lowercase letters, digits and _ only, starting with a letter (max 48)'), { status: 400 });
    if (SHIPPED_SKILLS.includes(id)) {
      throw Object.assign(new Error(`${id} is a shipped skill: its skill.json stays as shipped. Set its mode here and tune its rewards in Tuning.`), { status: 403 });
    }
    const folder = path.join(this.dir, id);
    const file = path.join(folder, 'skill.json');
    const exists = fs.existsSync(file);
    if (body.create && fs.existsSync(folder)) throw Object.assign(new Error(`skills/${id}/ already exists: pick it in the list to edit it`), { status: 409 });
    if (!body.create && !exists) throw Object.assign(new Error(`unknown skill "${id}"`), { status: 404 });
    const base = exists ? readJson(file, {}) || {} : { ...(readJson(path.join(this.dir, TEMPLATE, 'skill.json'), {}) || {}), enabled_by_default: false };
    const pick = (k, fallback) => (body[k] === undefined ? fallback : body[k]);
    const manifest = validateManifest({
      ...base,
      id,
      name: String(pick('name', base.name || id)),
      description: String(pick('description', base.description || '')),
      category: pick('category', base.category || 'combat'),
      rewards: pick('rewards', base.rewards || []),
      items: pick('items', base.items || []),
      enabled_by_default: !!pick('enabled_by_default', base.enabled_by_default),
    }, id);
    const out = { ...base, ...manifest };
    if (!exists) {
      const tmp = path.join(this.dir, `.${id}.tmp-${process.pid}-${Date.now()}`);
      fs.mkdirSync(tmp, { recursive: true });
      try {
        const hooks = path.join(this.dir, TEMPLATE, 'hooks.py');
        if (out.hooks && out.hooks.python && fs.existsSync(hooks)) fs.copyFileSync(hooks, path.join(tmp, out.hooks.python));
        else out.hooks = {};
        writeJsonAtomic(path.join(tmp, 'skill.json'), out);
        fs.renameSync(tmp, folder);
      } catch (e) {
        fs.rmSync(tmp, { recursive: true, force: true });
        throw e;
      }
    } else writeJsonAtomic(file, out);
    this._blocked.at = 0;
    return { ...this.list(), saved: id, created: !exists };
  }

  /** "Reset Skill": wipes ONE skill's snapshot in the active brain (and drops a frozen skill back to active). */
  reset(id) {
    const { skills } = discover(this.dir);
    if (!skills[id]) throw Object.assign(new Error(`unknown skill "${id}"`), { status: 404 });
    const dir = this._brainDir();
    if (dir) fs.rmSync(path.join(dir, FROZEN_DIR, id), { recursive: true, force: true });
    if (resolveModes(skills, this._saved())[id] === 'frozen') this.set({ id, mode: 'active' });
    return this.list();
  }

  _saveToBrain(modes) {
    const dir = this._brainDir();
    if (!dir) return;
    const file = path.join(dir, 'metadata.json');
    const meta = readJson(file, null);
    if (meta) writeJsonAtomic(file, { ...meta, skill_modes: modes, skills: Object.keys(modes).filter((id) => modes[id] !== 'off') });
  }

  /** A brain was selected: its saved skills become the session skills (a brain without a list keeps the current ones). */
  syncFromBrain(name) {
    if (!this.models || !this.models.has(name)) return this.list();
    const meta = readJson(path.join(this.models.folder(name), 'metadata.json'), {}) || {};
    const skills = discover(this.dir).skills;
    if (meta.skill_modes && typeof meta.skill_modes === 'object') this._write(stateFor(skills, resolveModes(skills, { modes: meta.skill_modes })));
    else if (Array.isArray(meta.skills)) this._write(stateFor(skills, meta.skills));
    this._blocked.at = 0;
    return this.list();
  }

  /** Cached (1 s) set of reward keys currently switched off by skills or by a frozen reward category (settings.json
   *  rewards_enabled, Category Reward Freeze Switches); used for the dashboard's reward flashes and replay tags. */
  blocked() {
    const t = Date.now();
    if (t - this._blocked.at > 1000) {
      const { skills } = discover(this.dir);
      const settings = readJson(this.settingsFile, {}) || {};
      const modes = resolveModes(skills, settings.skills);
      const set = blockedRewards(skills, Object.keys(modes).filter((id) => modes[id] === 'active'));
      for (const k of categoryBlocked(settings.rewards_enabled)) set.add(k);
      this._blocked = { at: t, set };
    }
    return this._blocked.set;
  }
}

module.exports = { SkillStore, discover, validateManifest, resolveModes, stateFor, MODES, CATEGORIES, SHIPPED_SKILLS, blockedRewards, SKILLS_DIR };
