'use strict';

// Doctor: `npm run doctor` (the launcher runs the quick form on every START.bat / start.sh start). It checks this folder and
// repairs only what is safe to repair; it never touches a brain's weights, metadata or your tuned settings.
//
//   folders      creates replays/, replays/human_demos/, models/ and config/ when missing
//   models/      a .zip anywhere in models/ is only REPORTED (never moved, extracted or deleted: move or delete it yourself);
//                a stray *.tmp (an interrupted atomic save) older than 15 minutes is moved OUT of models/ to
//                replays/quarantine/<time>/models/... (kept, never deleted). --check only reports it.
//   config/      self-heal (bot/defaults.js ensureConfig): a missing / unreadable file is recreated (an unreadable one is kept as
//                <name>.broken), newer default keys are merged, your values are kept
//   settings     an out-of-range parallel_arenas / auto_optimize.max_arenas in config/settings.json is clamped to 1-60 (a value
//                that is not a number becomes 20 / 60); valid values are never changed
//   contract     every brain's metadata.json (models/<name>/ with weights.pt, default_brain and yours) must describe the frozen
//                network: 172 inputs, heads [3,3,2,2,2,9,7,2,10], pi / vf [256, 256]. Read only: a mismatch is a warning, the
//                brain is never touched (python -m rl.brains inspect <brain> proves a strict load)
//   PaperMC      local_server/: view-distance = max(2, ceil(arenas.width * 1.45 / 16)) and the low-MSPT tuning
//                (scripts/setup_local_server.js tuneServerFiles: the same patch every PaperMC start applies)
//   hardware     CPU cores / model and RAM; the full run also asks PyTorch for CUDA / Intel XPU / Apple MPS / DirectML
//                (`python -m rl.device --json`, skipped with --quick)
//
//   node scripts/doctor.js [--check] [--quick] [--json]
//     --check  report only, change nothing        --quick  skip the PyTorch probe        --json  one JSON object on stdout
// Exit code 0 unless a folder could not be created (warnings, such as a .zip in models/, never fail).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const defaults = require('../bot/defaults');
const { viewDistanceFor, tuneServerFiles } = require('./setup_local_server');

const ROOT = defaults.ROOT;
const FOLDERS = ['models', 'config', 'replays', path.join('replays', 'human_demos')];
const STALE_TMP_MS = 15 * 60 * 1000; // an atomic writer renames its temp file within milliseconds
const MAX_DEPTH = 8;
const PROBE_TIMEOUT_MS = 30000;
const isWin = process.platform === 'win32';
const rel = (root, p) => path.relative(root, p).split(path.sep).join('/');
const CONTRACT = Object.freeze({ obs_shape: [172], action_dims: [3, 3, 2, 2, 2, 9, 7, 2, 10], net_arch: [256, 256] });
const MAX_ARENAS = 60;
const DEFAULT_ARENAS = 20;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** An integer arena count clamped to 1-60 (anything that is not a number becomes `fallback`). */
function clampArenas(v, fallback = DEFAULT_ARENAS) {
  const n = Number(v);
  if (v === null || v === '' || typeof v === 'boolean' || !Number.isFinite(n)) return fallback;
  return Math.min(MAX_ARENAS, Math.max(1, Math.round(n)));
}

/** config/settings.json: clamps parallel_arenas and auto_optimize.max_arenas to 1-60 (only invalid values change). */
function clampSettings(root = ROOT, { check = false } = {}) {
  const file = path.join(root, 'config', 'settings.json');
  const settings = defaults.readObject(file);
  const out = { clamped: [] };
  if (!settings) return out;
  const n = clampArenas(settings.parallel_arenas);
  if (settings.parallel_arenas !== undefined && settings.parallel_arenas !== n) out.clamped.push(['parallel_arenas', settings.parallel_arenas, n]);
  const ao = settings.auto_optimize;
  if (isObj(ao) && ao.max_arenas !== undefined && ao.max_arenas !== clampArenas(ao.max_arenas, MAX_ARENAS)) {
    out.clamped.push(['auto_optimize.max_arenas', ao.max_arenas, clampArenas(ao.max_arenas, MAX_ARENAS)]);
  }
  if (out.clamped.length && !check) {
    defaults.updateSettings(file, (st) => {
      for (const [key, , v] of out.clamped) {
        if (key === 'parallel_arenas') st.parallel_arenas = v;
        else st.auto_optimize = { ...(st.auto_optimize || {}), max_arenas: v };
      }
    });
  }
  out.lines = out.clamped.map(([k, from, to]) => `${k} ${JSON.stringify(from)} -> ${to}`);
  return out;
}

/** The network contract a metadata.json describes: null = it does not say (nothing to compare). */
function brainSignature(meta) {
  const sig = isObj(meta && meta.shape_signature) ? meta.shape_signature : null;
  if (!sig) return null;
  const arch = sig.net_arch;
  const pi = Array.isArray(arch) ? arch : isObj(arch) ? arch.pi : null;
  const vf = isObj(arch) ? arch.vf : pi;
  return { obs_shape: sig.obs_shape || null, action_dims: sig.action_dims || null, pi: pi || null, vf: vf || null };
}

/** Mismatched contract fields of a metadata.json (empty = it matches or says nothing). */
function contractProblems(meta) {
  const s = brainSignature(meta);
  if (!s) return [];
  const bad = [];
  if (s.obs_shape && !same(s.obs_shape.map(Number), CONTRACT.obs_shape)) bad.push(`inputs ${JSON.stringify(s.obs_shape)} (want [172])`);
  if (s.action_dims && !same(s.action_dims.map(Number), CONTRACT.action_dims)) bad.push(`action heads ${JSON.stringify(s.action_dims)} (want [3,3,2,2,2,9,7,2,10])`);
  for (const [k, v] of [['pi', s.pi], ['vf', s.vf]]) if (v && !same(v.map(Number), CONTRACT.net_arch)) bad.push(`${k} ${JSON.stringify(v)} (want [256,256])`);
  return bad;
}

/** Every brain in models/ (a folder with weights.pt) against the frozen contract. Read only. */
function checkContracts(root = ROOT) {
  const dir = path.join(root, 'models');
  const out = { brains: [], mismatched: [], unreadable: [], unsigned: [] };
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'trash_backups') continue;
    if (!fs.existsSync(path.join(dir, e.name, 'weights.pt'))) continue;
    out.brains.push(e.name);
    const meta = defaults.readObject(path.join(dir, e.name, 'metadata.json'));
    if (!meta) out.unreadable.push(e.name);
    else if (!brainSignature(meta)) out.unsigned.push(e.name);
    else {
      const bad = contractProblems(meta);
      if (bad.length) out.mismatched.push(`${e.name}: ${bad.join(', ')}`);
    }
  }
  return out;
}

/** Creates the folders the bot writes into. Returns {created: [...], failed: [...]} (relative paths). */
function ensureFolders(root = ROOT, { check = false } = {}) {
  const out = { created: [], missing: [], failed: [] };
  for (const f of FOLDERS) {
    const dir = path.join(root, f);
    if (fs.existsSync(dir)) continue;
    if (check) {
      out.missing.push(f.split(path.sep).join('/'));
      continue;
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
      out.created.push(f.split(path.sep).join('/'));
    } catch (err) {
      out.failed.push(`${f.split(path.sep).join('/')}: ${err.message}`);
    }
  }
  return out;
}

/** Every file under `dir` (no symlinks followed), depth-limited. */
function walk(dir, depth = 0, out = []) {
  if (depth > MAX_DEPTH) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walk(p, depth + 1, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

const stamp = (now) => new Date(now).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');

/** Moves `src` to `dst` (rename, or copy + remove across drives). */
function moveFile(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    fs.renameSync(src, dst);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.copyFileSync(src, dst);
    fs.rmSync(src, { force: true });
  }
}

/**
 * models/: .zip files (reported only) and *.tmp files (stale ones quarantined outside models/ unless `check`).
 * Returns {zips, tmps, fresh_tmps, quarantined, quarantine_dir, errors} with paths relative to `root`.
 */
function scanModels(root = ROOT, { check = false, now = Date.now(), staleMs = STALE_TMP_MS } = {}) {
  const modelsDir = path.join(root, 'models');
  const out = { zips: [], tmps: [], fresh_tmps: [], quarantined: [], quarantine_dir: null, errors: [] };
  if (!fs.existsSync(modelsDir)) return out;
  const qdir = path.join(root, 'replays', 'quarantine', stamp(now));
  for (const file of walk(modelsDir)) {
    const name = path.basename(file).toLowerCase();
    if (name.endsWith('.zip')) out.zips.push(rel(root, file));
    else if (name.endsWith('.tmp')) {
      let age = Infinity;
      try {
        age = now - fs.statSync(file).mtimeMs;
      } catch (_) {
        continue; // renamed into place while we looked: it was a live save
      }
      if (age < staleMs) {
        out.fresh_tmps.push(rel(root, file)); // a save may be writing it right now: leave it
        continue;
      }
      out.tmps.push(rel(root, file));
      if (check) continue;
      try {
        moveFile(file, path.join(qdir, path.relative(root, file)));
        out.quarantined.push(rel(root, file));
        out.quarantine_dir = rel(root, qdir);
      } catch (err) {
        out.errors.push(`${rel(root, file)}: ${err.message}`);
      }
    }
  }
  return out;
}

/** config/ self-heal. `check`: which files are missing / unreadable, nothing written. */
function healConfig(root = ROOT, { check = false } = {}) {
  const dir = path.join(root, 'config');
  if (check) {
    const problems = [];
    for (const name of ['settings.default.json', 'rewards.default.json', 'settings.json', 'rewards.json']) {
      const f = path.join(dir, name);
      if (!fs.existsSync(f)) problems.push(`config/${name} is missing`);
      else if (!defaults.readObject(f)) problems.push(`config/${name} is unreadable`);
    }
    return { repaired: [], problems };
  }
  return { repaired: defaults.describe(defaults.ensureConfig(dir)), problems: [] };
}

/** local_server/: the view distance for this arena width plus the headless MSPT tuning, when PaperMC files exist. */
function tuneServer(root = ROOT, settings = {}, { check = false } = {}) {
  const arenas = settings.arenas || {};
  const width = Number(arenas.width) || 33;
  const want = viewDistanceFor(width);
  const dir = path.join(root, ((settings.local_server || {}).dir) || 'local_server');
  const props = path.join(dir, 'server.properties');
  const out = { width, view_distance: want, current: null, changed: [], present: fs.existsSync(props) };
  if (!out.present) return out;
  const m = /^view-distance=(\d+)\s*$/m.exec(fs.readFileSync(props, 'utf8'));
  out.current = m ? Number(m[1]) : null;
  if (!check) {
    try {
      out.changed = tuneServerFiles(dir, arenas);
      out.current = want;
    } catch (err) {
      out.error = err.message;
    }
  }
  return out;
}

/** The project's Python: .venv first, then the one on PATH. */
function pythonFor(root = ROOT) {
  const venv = path.join(root, '.venv', isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python');
  return fs.existsSync(venv) ? venv : isWin ? 'python' : 'python3';
}

/** CPU / RAM from the OS; with `torch` the PyTorch build (python -m rl.device --json). Never throws. `root` is the code
 *  folder the probe runs in (where rl/ lives), not the folder being checked. */
function hardware({ root = ROOT, torch = true, run = spawnSync, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const cpus = os.cpus() || [];
  const out = {
    platform: `${process.platform}-${process.arch}`,
    cpu_cores: cpus.length,
    cpu_model: (cpus[0] && cpus[0].model ? cpus[0].model : 'unknown CPU').replace(/\s+/g, ' ').trim(),
    ram_gb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    free_ram_gb: Math.round((os.freemem() / 1024 ** 3) * 10) / 10,
    node: process.version,
    torch: null,
  };
  if (!torch) return out;
  try {
    const r = run(pythonFor(root), ['-m', 'rl.device', '--json'], { cwd: root, encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
    const line = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
    out.torch = line ? JSON.parse(line) : { torch: null, error: String(r.stderr || (r.error && r.error.message) || 'no output').trim().slice(0, 200) };
  } catch (err) {
    out.torch = { torch: null, error: err.message.slice(0, 200) };
  }
  return out;
}

/** Recommended PaperMC heap for this RAM (4G / 6G / 8G / 12G; half the RAM at most). */
function suggestRam(ramGb) {
  const fit = [12, 8, 6, 4].find((g) => g <= ramGb / 2);
  return `${fit || 4}G`;
}

/** Runs every check. `opts`: {root, check, quick, now, run}. */
function runDoctor(opts = {}) {
  const root = opts.root || ROOT;
  const check = !!opts.check;
  const t0 = Date.now();
  const folders = ensureFolders(root, { check });
  const config = healConfig(root, { check });
  const clamp = clampSettings(root, { check });
  const contract = checkContracts(root);
  const settings = defaults.readObject(path.join(root, 'config', 'settings.json')) || defaults.loadDefaults('settings', path.join(root, 'config'));
  const models = scanModels(root, { check, now: opts.now || Date.now() });
  const server = tuneServer(root, settings, { check });
  const hw = hardware({ torch: !opts.quick, run: opts.run }); // probed with this checkout's rl/, whatever folder is checked
  const warnings = [];
  for (const z of models.zips) warnings.push(`${z}: a .zip inside models/ (left as it is: the bot never moves, extracts or deletes zips; delete or move it yourself if you do not need it)`);
  for (const t of check ? models.tmps : []) warnings.push(`${t}: an interrupted save (.tmp older than 15 minutes); run npm run doctor to move it to replays/quarantine/`);
  for (const p of config.problems) warnings.push(p);
  for (const l of check ? clamp.lines || [] : []) warnings.push(`config/settings.json: ${l} needed (out of range)`);
  for (const b of contract.mismatched) warnings.push(`models/${b} does not match the frozen contract (the brain was not touched)`);
  for (const b of contract.unreadable) warnings.push(`models/${b}/metadata.json is unreadable (the brain was not touched; python -m rl.brains verify)`);
  for (const e of models.errors) warnings.push(`could not quarantine ${e}`);
  if (server.error) warnings.push(`local_server/: ${server.error}`);
  if (hw.torch && !hw.torch.torch) warnings.push(`PyTorch: ${hw.torch.error || 'not installed'} (run UPDATE_REPAIR.bat / ./update-repair.sh)`);
  if (hw.ram_gb && hw.ram_gb < 8) warnings.push(`only ${hw.ram_gb} GB RAM: use --server-ram 4G and fewer arenas`);
  return {
    ok: folders.failed.length === 0,
    check,
    folders,
    config,
    clamp,
    contract,
    models,
    server,
    hardware: hw,
    suggestions: { server_ram: suggestRam(hw.ram_gb), device: hw.torch && hw.torch.torch ? hw.torch.best : null },
    warnings,
    ms: Date.now() - t0,
  };
}

function deviceLine(t) {
  if (!t) return 'not probed (--quick)';
  if (!t.torch) return `PyTorch not available (${t.error || 'not installed'})`;
  const gpus = [t.cuda && `CUDA: ${t.cuda_name || 'GPU'}${t.rocm ? ' [ROCm]' : ''}`, t.xpu && `Intel XPU: ${t.xpu_name || 'Arc'}`, t.mps && 'Apple MPS', t.directml && 'DirectML'].filter(Boolean);
  return `torch ${t.torch} - ${gpus.length ? gpus.join(', ') : 'CPU only'} (Auto uses ${t.best})`;
}

/** Human-readable report lines. */
function formatReport(r) {
  const lines = [`Doctor${r.check ? ' (check only: nothing changed)' : ''}`];
  const f = r.folders;
  lines.push(`  folders   ${f.created.length ? `created ${f.created.join(', ')}` : f.missing.length ? `missing ${f.missing.join(', ')}` : 'models/, config/, replays/, replays/human_demos/ OK'}${f.failed.length ? `; FAILED ${f.failed.join('; ')}` : ''}`);
  lines.push(`  config    ${r.config.repaired.length ? r.config.repaired.join('; ') : r.config.problems.length ? r.config.problems.join('; ') : 'settings / rewards OK (your values kept)'}`);
  if (r.clamp && r.clamp.lines && r.clamp.lines.length && !r.check) lines.push(`  settings  clamped ${r.clamp.lines.join('; ')}`);
  const c = r.contract || { brains: [], mismatched: [], unreadable: [], unsigned: [] };
  lines.push(`  contract  ${c.brains.length ? `${c.brains.length - c.mismatched.length - c.unreadable.length}/${c.brains.length} brain(s) match 172 inputs, heads [3,3,2,2,2,9,7,2,10], [256, 256]${c.unsigned.length ? ` (${c.unsigned.length} without a signature: checked on load)` : ''}` : 'no brain in models/ yet'}`);
  const m = r.models;
  lines.push(`  models/   ${m.zips.length} .zip, ${m.tmps.length} stale .tmp${m.quarantined.length ? ` (moved to ${m.quarantine_dir}/)` : ''}${m.fresh_tmps.length ? `, ${m.fresh_tmps.length} recent .tmp left alone` : ''}`);
  const s = r.server;
  lines.push(`  PaperMC   view-distance ${s.view_distance} for arena width ${s.width}${s.present ? (s.changed.length ? ` (tuned: ${s.changed.join(', ')})` : s.current === s.view_distance ? ' (OK)' : ` (now ${s.current})`) : ' (applied when PaperMC is first set up)'}`);
  const h = r.hardware;
  lines.push(`  hardware  ${h.cpu_cores} x ${h.cpu_model}, ${h.ram_gb} GB RAM (${h.free_ram_gb} GB free), ${h.platform}, Node ${h.node}`);
  lines.push(`  compute   ${deviceLine(h.torch)}`);
  lines.push(`  suggest   PaperMC heap ${r.suggestions.server_ram}${r.suggestions.device ? `, compute device ${r.suggestions.device}` : ''}`);
  for (const w of r.warnings) lines.push(`  WARNING   ${w}`);
  lines.push(`  ${r.ok ? 'OK' : 'PROBLEM'} in ${r.ms} ms`);
  return lines;
}

/** The launcher's start check: quick (no PyTorch probe), prints only what it changed or found. Never throws. `check`
 *  (the launcher's --dry-run): report only. */
function quickDoctor(root = ROOT, log = console.log, { check = false } = {}) {
  try {
    const r = runDoctor({ root, quick: true, check });
    const said = [];
    if (r.folders.created.length) said.push(`created ${r.folders.created.join(', ')}`);
    if (!check && r.clamp.lines && r.clamp.lines.length) said.push(`clamped config/settings.json ${r.clamp.lines.join('; ')}`);
    if (r.models.quarantined.length) said.push(`moved ${r.models.quarantined.length} interrupted save(s) out of models/ to ${r.models.quarantine_dir}/`);
    for (const w of r.warnings) said.push(w);
    for (const line of said) log(`[doctor] ${line}`);
    return r;
  } catch (err) {
    log(`[doctor] skipped: ${err.message}`);
    return null;
  }
}

module.exports = { runDoctor, quickDoctor, formatReport, ensureFolders, scanModels, healConfig, clampSettings, clampArenas, checkContracts, contractProblems, brainSignature, tuneServer, hardware, suggestRam, viewDistanceFor, CONTRACT, FOLDERS, STALE_TMP_MS };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const r = runDoctor({ check: argv.includes('--check'), quick: argv.includes('--quick') });
  if (argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else for (const line of formatReport(r)) console.log(line);
  process.exit(r.ok ? 0 : 1);
}
