'use strict';

// "Live Reward & Combat Tuning" backend: the combat / episode / aim keys of config/settings.json that are safe to
// change while training. Validated here, written atomically (2-space JSON, every other key untouched) and applied
// to the running Node process in place; Python reloads the file at the start of the next rollout.

const fs = require('fs');
const path = require('path');
const { CONFIG_DIR, writeJsonAtomic } = require('./config');
const { PRESETS, presetName } = require('./kit');

const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');

// key (dot path in settings.json) -> {type, min, max, step, label, group, options}
const SPEC = {
  'combat.min_attack_cooldown': { type: 'number', min: 0.5, max: 1, step: 0.01, label: 'Min swing charge (anti spam-click)', group: 'Combat' },
  reaction_delay_ticks: { type: 'int', min: 0, max: 3, step: 1, label: 'Reaction delay (ticks, 1 = 50 ms)', group: 'Combat' },
  humanize_aim: { type: 'bool', label: 'Humanize aim (mouse acceleration + sensitivity GCD)', group: 'Combat' },
  'episode.max_steps': { type: 'int', min: 200, max: 20000, step: 100, label: 'Max steps per round', group: 'Rounds' },
  'episode.stalemate_s': { type: 'int', min: 5, max: 120, step: 1, label: 'Stalemate timeout (s without damage)', group: 'Rounds' },
  'kit.preset': { type: 'enum', options: Object.keys(PRESETS), label: 'Kit preset', group: 'Rounds' },
  'aim.sensitivity': { type: 'number', min: 0, max: 1, step: 0.01, label: 'Aim sensitivity', group: 'Aim' },
  'aim.acceleration': { type: 'number', min: 0.05, max: 1, step: 0.01, label: 'Aim acceleration', group: 'Aim' },
  'aim.max_yaw_snap_deg': { type: 'number', min: 5, max: 90, step: 1, label: 'Max yaw snap (deg/tick)', group: 'Aim' },
  'aim.max_pitch_snap_deg': { type: 'number', min: 5, max: 60, step: 1, label: 'Max pitch snap (deg/tick)', group: 'Aim' },
};

const AIM_PRESETS = {
  smooth: { label: 'Smooth', about: 'Gentle, slow-turning mouse.', values: { 'aim.sensitivity': 0.35, 'aim.acceleration': 0.35, 'aim.max_yaw_snap_deg': 25, 'aim.max_pitch_snap_deg': 18 } },
  human: { label: 'Human', about: 'The default human-like mouse.', values: { 'aim.sensitivity': 0.5, 'aim.acceleration': 0.55, 'aim.max_yaw_snap_deg': 35, 'aim.max_pitch_snap_deg': 25 } },
  snappy: { label: 'Snappy', about: 'Fast flicks for aggressive tracking.', values: { 'aim.sensitivity': 0.65, 'aim.acceleration': 0.8, 'aim.max_yaw_snap_deg': 50, 'aim.max_pitch_snap_deg': 35 } },
};

const getPath = (obj, key) => key.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);
function setPath(obj, key, value) {
  const parts = key.split('.');
  const last = parts.pop();
  const target = parts.reduce((o, k) => (o[k] = o[k] && typeof o[k] === 'object' ? o[k] : {}), obj);
  target[last] = value;
}

/** Current values of every tunable key (defaults from SPEC bounds are not invented: a missing key reads as null). */
function readCombat(file = SETTINGS_FILE) {
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    /* unreadable file -> nulls */
  }
  return Object.fromEntries(Object.keys(SPEC).map((k) => [k, getPath(s, k) === undefined ? null : getPath(s, k)]));
}

/** Validate a partial update. Throws a readable error; returns the cleaned {key: value}. */
function validateCombat(update) {
  if (!update || typeof update !== 'object' || Array.isArray(update)) throw new Error('expected a JSON object');
  const out = {};
  for (const [k, raw] of Object.entries(update)) {
    const spec = SPEC[k];
    if (!spec) throw new Error(`unknown setting "${k}"`);
    if (spec.type === 'bool') {
      if (typeof raw !== 'boolean') throw new Error(`"${k}" must be true or false`);
      out[k] = raw;
    } else if (spec.type === 'enum') {
      let v = raw;
      if (k === 'kit.preset') {
        try {
          v = presetName(raw); // accepts the aliases (axe, uhc, ...)
        } catch (_) {
          v = null;
        }
      }
      if (!spec.options.includes(v)) throw new Error(`"${k}" must be one of: ${spec.options.join(', ')}`);
      out[k] = v;
    } else {
      const v = typeof raw === 'string' && raw.trim() === '' ? NaN : Number(raw);
      if (!Number.isFinite(v)) throw new Error(`"${k}" must be a number`);
      if (v < spec.min || v > spec.max) throw new Error(`"${k}" must be between ${spec.min} and ${spec.max}`);
      if (spec.type === 'int' && !Number.isInteger(v)) throw new Error(`"${k}" must be a whole number`);
      out[k] = spec.type === 'int' ? v : Math.round(v * 1000) / 1000;
    }
  }
  return out;
}

/** Merge into config/settings.json (temp file + rename; keys that are not tunable stay byte-for-byte equal in value). */
function writeCombatAtomic(file, values) {
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const [k, v] of Object.entries(values)) setPath(s, k, v);
  writeJsonAtomic(file, s);
  return readCombat(file);
}

/** Apply to the live config object (shared by arenas / agents) and to existing agents' aim model. */
function applyLive(cfg, values, manager) {
  for (const [k, v] of Object.entries(values)) setPath(cfg, k, v);
  const agents = [...(manager.arenas || []).flatMap((a) => a.agents()), ...((manager.play && manager.play.agents) || [])];
  for (const a of agents) if (a && a.aim && a.aim.configure) a.aim.configure(cfg.aim || {}, cfg.humanize_aim !== false);
  if (values['kit.preset'] && manager.kit !== values['kit.preset']) manager.setKit(values['kit.preset']);
}

module.exports = { SETTINGS_FILE, SPEC, AIM_PRESETS, readCombat, validateCombat, writeCombatAtomic, applyLive };
