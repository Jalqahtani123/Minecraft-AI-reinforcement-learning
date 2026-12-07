'use strict';

// config/settings.default.json and config/rewards.default.json are tracked; config/settings.json and
// config/rewards.json are your local copies (git-ignored). Everything here is delegated to bot/defaults.js, which embeds the
// shipped defaults in code: any of these files (or the whole config/ folder) may be missing or corrupted and is recreated
// on start (a corrupted file is kept as <name>.broken); keys added by a newer version are merged in without touching your values.

const fs = require('fs');
const path = require('path');
const defaults = require('./defaults');

const { ROOT, CONFIG_DIR, mergeMissing, writeJsonAtomic, ensureConfig, readSettings, updateSettings, readObject } = defaults;

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

ensureConfig();

/** The local settings (config/settings.json); repaired from the defaults first, so it never throws ENOENT. */
function load() {
  ensureConfig(CONFIG_DIR);
  return readJson(path.join(CONFIG_DIR, 'settings.json'), null) || defaults.loadDefaults('settings', CONFIG_DIR);
}

/** Saves screen.require_nameplate (dashboard toggle) in config/settings.json; every other key is kept. */
function persistRequireNameplate(file, value) {
  updateSettings(file, (s) => {
    s.screen = { ...(s.screen || {}), require_nameplate: !!value };
  });
}

module.exports = { ROOT, CONFIG_DIR, load, mergeMissing, writeJsonAtomic, readJson, readObject, readSettings, updateSettings, ensureConfig, persistRequireNameplate };
