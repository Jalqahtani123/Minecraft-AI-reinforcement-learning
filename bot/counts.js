'use strict';

const MAX_ARENAS = 60;
const MAX_TEAM = 10;

/** Any whole number of parallel arenas from 1 upward (1, 4, 10, 20, 40, ...). */
function validateCount(n) {
  const v = typeof n === 'boolean' || n === null || (typeof n === 'string' && !n.trim()) ? NaN : Number(n); // true / null / '' are not counts
  if (!Number.isInteger(v) || v < 1 || v > MAX_ARENAS) {
    throw new Error(`arena count must be an integer from 1 to ${MAX_ARENAS}`);
  }
  return v;
}

/** Bots per team: 1 (1v1) up to 10 (10v10). */
function validateTeamSize(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1 || v > MAX_TEAM) {
    throw new Error(`team size must be an integer from 1 to ${MAX_TEAM}`);
  }
  return v;
}

const DEFAULT_ARENAS = 20;

/** Saves the chosen arena count as `parallel_arenas` in config/settings.json (atomic; every other setting is kept). */
function persistArenaCount(n, file) {
  const { CONFIG_DIR, writeJsonAtomic, readJson } = require('./config');
  const target = file || require('path').join(CONFIG_DIR, 'settings.json');
  const settings = readJson(target, {}) || {};
  settings.parallel_arenas = validateCount(n);
  writeJsonAtomic(target, settings);
  return settings.parallel_arenas;
}

module.exports = { validateCount, validateTeamSize, persistArenaCount, MAX_ARENAS, MAX_TEAM, DEFAULT_ARENAS };
