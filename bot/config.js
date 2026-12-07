'use strict';

// config/settings.default.json and config/rewards.default.json are tracked; config/settings.json and
// config/rewards.json are your local copies (git-ignored). They are created on first start and any key added
// by a newer version is merged in without touching the values you changed.

const fs = require('fs');
const path = require('path');

const ROOT = process.env.VEXBOT_ROOT ? path.resolve(process.env.VEXBOT_ROOT) : path.resolve(__dirname, '..'); // VEXBOT_ROOT: tests run the real updater on a scratch checkout
const CONFIG_DIR = path.join(ROOT, 'config');
const LOCAL_FILES = ['settings', 'rewards'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Add keys of `defaults` that `local` lacks (recursively). Values already in `local` always win. Returns the number added. */
function mergeMissing(local, defaults) {
  let added = 0;
  for (const [k, v] of Object.entries(defaults)) {
    if (!(k in local)) {
      local[k] = JSON.parse(JSON.stringify(v));
      added += 1;
    } else if (isObj(local[k]) && isObj(v)) added += mergeMissing(local[k], v);
  }
  return added;
}

/** 2-space JSON, written to a temp file and renamed so a crash never leaves a half-written file. */
function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

/** Create / repair the local config files from the defaults. Returns {name: keysAdded|'created'}. */
function ensureLocalConfig(dir = CONFIG_DIR) {
  const report = {};
  for (const name of LOCAL_FILES) {
    const def = readJson(path.join(dir, `${name}.default.json`), null);
    if (!def) continue;
    const file = path.join(dir, `${name}.json`);
    const local = readJson(file, null);
    if (!isObj(local)) {
      if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.unreadable-${Date.now()}`); // never destroy a hand-edited (but broken) file
      writeJsonAtomic(file, def);
      report[name] = 'created';
    } else {
      const added = mergeMissing(local, def);
      if (added) {
        writeJsonAtomic(file, local);
        report[name] = added;
      }
    }
  }
  return report;
}

ensureLocalConfig();

function load() {
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'settings.json'), 'utf8'));
}

module.exports = { ROOT, CONFIG_DIR, load, mergeMissing, writeJsonAtomic, readJson, ensureLocalConfig };
