'use strict';

// Modular skills: every folder in skills/ with a valid skill.json is one toggleable PvP skill (rules identical to
// rl/skills.py, which gates the rewards / item actions during training). The dashboard lists them here and stores the
// choice per brain (models/<name>/metadata.json "skills") and as the session value in config/settings.json:
//   "skills": { "enabled": ["sword_pvp", ...], "disabled": ["ender_pearl", ...] }
// A skill missing from both lists uses its `enabled_by_default`.

const fs = require('fs');
const path = require('path');
const { ROOT, writeJsonAtomic, readJson } = require('./config');
const { ITEM_ACTIONS } = require('./kit');
const { DEFAULT_REWARDS } = require('./rewards');

const SKILLS_DIR = path.join(ROOT, 'skills');
const SETTINGS_FILE = path.join(ROOT, 'config', 'settings.json');
const ID_RE = /^[a-z][a-z0-9_]{0,47}$/;
const CATEGORIES = ['combat', 'movement', 'utility', 'team'];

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
  return {
    id: data.id,
    name: data.name.trim(),
    description: String(data.description || ''),
    category,
    enabled_by_default: data.enabled_by_default === undefined ? true : !!data.enabled_by_default,
    version: String(data.version || '1.0.0'),
    rewards,
    items,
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

function resolveEnabled(manifests, saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const on = new Set((s.enabled || []).filter((x) => typeof x === 'string'));
  const off = new Set((s.disabled || []).filter((x) => typeof x === 'string'));
  return Object.keys(manifests).filter((id) => on.has(id) || (!off.has(id) && manifests[id].enabled_by_default));
}

const stateFor = (manifests, enabled) => {
  const on = Object.keys(manifests).filter((id) => enabled.includes(id));
  return { enabled: on, disabled: Object.keys(manifests).filter((id) => !on.includes(id)) };
};

/** Reward keys that some skill claims but no enabled skill does: those rewards are not paid (and show no flash). */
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
    const settings = readJson(this.settingsFile, {}) || {};
    settings.skills = state;
    writeJsonAtomic(this.settingsFile, settings);
  }

  enabledIds() {
    return resolveEnabled(discover(this.dir).skills, this._saved());
  }

  list() {
    const { skills, problems } = discover(this.dir);
    const enabled = resolveEnabled(skills, this._saved());
    return { skills: Object.values(skills).map((m) => ({ ...m, enabled: enabled.includes(m.id) })), enabled, problems };
  }

  /** Switches skills on / off: {id, enabled} for one, or {enabled: [ids]} for the whole set. Persists to settings.json and the active brain. */
  set(body = {}) {
    const { skills } = discover(this.dir);
    let enabled = resolveEnabled(skills, this._saved());
    if (Array.isArray(body.enabled)) {
      const unknown = body.enabled.filter((id) => !skills[id]);
      if (unknown.length) throw Object.assign(new Error(`unknown skill(s): ${unknown.join(', ')}`), { status: 404 });
      enabled = body.enabled.slice();
    } else {
      if (!skills[body.id]) throw Object.assign(new Error(`unknown skill "${body.id}"`), { status: 404 });
      enabled = enabled.filter((id) => id !== body.id);
      if (body.enabled) enabled.push(body.id);
    }
    this._write(stateFor(skills, enabled));
    this._saveToBrain(Object.keys(skills).filter((id) => enabled.includes(id)));
    this._blocked.at = 0;
    return this.list();
  }

  _saveToBrain(ids) {
    if (!this.models) return;
    const active = this.models.selection().active;
    if (!this.models.has(active)) return;
    const file = path.join(this.models.folder(active), 'metadata.json');
    const meta = readJson(file, null);
    if (meta) writeJsonAtomic(file, { ...meta, skills: ids });
  }

  /** A brain was selected: its saved skills become the session skills (a brain without a list keeps the current ones). */
  syncFromBrain(name) {
    if (!this.models || !this.models.has(name)) return this.list();
    const meta = readJson(path.join(this.models.folder(name), 'metadata.json'), {}) || {};
    if (Array.isArray(meta.skills)) this._write(stateFor(discover(this.dir).skills, meta.skills));
    this._blocked.at = 0;
    return this.list();
  }

  /** Cached (1 s) set of reward keys currently switched off by skills; used for the dashboard's reward flashes. */
  blocked() {
    const t = Date.now();
    if (t - this._blocked.at > 1000) {
      const { skills } = discover(this.dir);
      this._blocked = { at: t, set: blockedRewards(skills, resolveEnabled(skills, this._saved())) };
    }
    return this._blocked.set;
  }
}

module.exports = { SkillStore, discover, validateManifest, resolveEnabled, stateFor, blockedRewards, SKILLS_DIR };
