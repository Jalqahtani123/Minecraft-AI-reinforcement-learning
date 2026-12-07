'use strict';

// Compute Hardware Selector (dashboard side): validates the choice and saves it atomically to
// config/settings.json ("compute_device" / "custom_device"). The Python trainer resolves it with
// rl/device.py (safe CPU fallback) and switches devices live between rollouts.

const fs = require('fs');
const path = require('path');
const { CONFIG_DIR, readSettings, readObject, updateSettings } = require('./config');

const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');
const COMPUTE_OPTIONS = [
  { id: 'auto', label: 'Auto (Fastest Available)' },
  { id: 'cpu', label: 'CPU (Any PC)' },
  { id: 'xpu', label: 'Integrated Graphics (Intel Arc / iGPU)' },
  { id: 'cuda', label: 'NVIDIA GPU (CUDA)' },
  { id: 'other', label: 'Other GPU (AMD / Apple / Custom)' },
];
const COMPUTE_IDS = COMPUTE_OPTIONS.map((o) => o.id);
const CUSTOM_DEVICE_RE = /^(cpu|cuda|xpu|mps|privateuseone|dml)(:\d{1,2})?$/; // same rule as rl/device.py

/** {compute_device, custom_device} from a POST body; throws a plain-English error. */
function validateHardware(body = {}) {
  const compute = String(body.compute_device === undefined ? '' : body.compute_device).trim().toLowerCase();
  if (!COMPUTE_IDS.includes(compute)) throw new Error(`compute_device must be one of: ${COMPUTE_IDS.join(', ')}`);
  let custom = String(body.custom_device === undefined || body.custom_device === null ? '' : body.custom_device).trim().toLowerCase();
  if (compute !== 'other') custom = '';
  if (custom && !CUSTOM_DEVICE_RE.test(custom)) {
    throw new Error(`"${custom.slice(0, 40)}" is not a device name. Use something like mps, cuda:1, xpu:0 or privateuseone:0 (or leave it empty).`);
  }
  return { compute_device: compute, custom_device: custom };
}

function readHardware(file = SETTINGS_FILE) {
  const s = readSettings(file);
  return { compute_device: s.compute_device || 'auto', custom_device: s.custom_device || '' };
}

/** Rewrites only the two keys (the rest of the hand-formatted file stays byte-identical), temp file + rename. */
function writeHardwareAtomic(file, hw) {
  if (!readObject(file)) updateSettings(file, () => {}); // deleted / broken while running: rebuilt from the defaults first
  let text = fs.readFileSync(file, 'utf8');
  for (const key of ['compute_device', 'custom_device']) {
    const re = new RegExp(`("${key}"\\s*:\\s*)"[^"\\n]*"`);
    const value = JSON.stringify(hw[key]);
    text = re.test(text) ? text.replace(re, `$1${value}`) : text.replace(/^\{\s*\n/, (m) => `${m}  "${key}": ${value},\n`);
  }
  const parsed = JSON.parse(text); // never write a broken settings file
  if (parsed.compute_device !== hw.compute_device || parsed.custom_device !== hw.custom_device) throw new Error('could not update config/settings.json');
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  return readHardware(file);
}

module.exports = { SETTINGS_FILE, COMPUTE_OPTIONS, COMPUTE_IDS, CUSTOM_DEVICE_RE, validateHardware, readHardware, writeHardwareAtomic };
