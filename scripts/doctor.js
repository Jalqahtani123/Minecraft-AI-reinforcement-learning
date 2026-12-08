'use strict';

// Preflight Doctor: a self-healing health check that runs before anything boots (scripts/launcher.js calls it on every start,
// `npm run doctor` runs it by hand). Every check is safe to repeat and never touches a brain:
//   folders        replays/, replays/human_demos/, models/ and config/ exist (created when missing)
//   models hygiene a stray .zip in models/ is only REPORTED (never moved, extracted or deleted: CLAUDE.md rule 2); orphaned
//                  *.tmp files of an interrupted atomic save (older than TMP_STALE_MS) are moved to logs/quarantine/<time>/
//   config         bot/defaults.js ensureConfig(): missing / corrupted files recreated, missing keys merged, unmodified legacy
//                  defaults migrated (java_args, the 3.35 / 38 / 0.90 swing gate, missed_swing); out-of-range values clamped
//                  (parallel_arenas and auto_optimize.max_arenas 1-60). Values you tuned yourself are never overwritten.
//   view-distance  the PaperMC view-distance the arena width needs (viewDistanceFor: the arena diagonal stays inside every
//                  fighter's entity-tracking radius); a generated local_server/server.properties below it is raised
//   brain contract models/default_brain/metadata.json (when present) must describe 172 inputs, heads [3,3,2,2,2,9,7,2,10] and
//                  [256, 256] hidden layers; a mismatch is reported (exit 1 from `npm run doctor`), the brain is never changed
// Usage: node scripts/doctor.js [--check] [--json]   (--check: report only, repair nothing)

const fs = require('fs');
const path = require('path');
const { ensureConfig, describe, readObject, writeJsonAtomic, ROOT: DEFAULT_ROOT } = require('../bot/defaults');
const { viewDistanceFor, patchProperties } = require('./setup_local_server');

const MIN_ARENAS = 1;
const MAX_ARENAS = 60;
const DEFAULT_ARENAS = 20;
const TMP_STALE_MS = 10 * 60 * 1000; // a *.tmp younger than this may belong to a save in progress: left alone
const CONTRACT = Object.freeze({ obs_shape: [172], action_dims: [3, 3, 2, 2, 2, 9, 7, 2, 10], net_arch: [256, 256] });
const DIRS = ['config', 'models', 'replays', path.join('replays', 'human_demos')];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** An integer arena count clamped to 1-60 (anything that is not a number becomes the default 20). */
function clampArenas(v, fallback = DEFAULT_ARENAS) {
  const n = Number(v);
  if (v === null || v === '' || typeof v === 'boolean' || !Number.isFinite(n)) return fallback;
  return Math.min(MAX_ARENAS, Math.max(MIN_ARENAS, Math.round(n)));
}

/** Files under models/ up to two levels deep (models/*, models/<brain>/*), never following links. */
function modelFiles(dir) {
  const out = [];
  const walk = (d, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isFile()) out.push(p);
      else if (e.isDirectory() && depth < 1) walk(p, depth + 1);
    }
  };
  walk(dir, 0);
  return out;
}

/** The network contract a brain's metadata.json describes: null = it does not say (nothing to compare). */
function brainSignature(meta) {
  const sig = isObj(meta && meta.shape_signature) ? meta.shape_signature : null;
  if (!sig) return null;
  const arch = sig.net_arch;
  const pi = Array.isArray(arch) ? arch : isObj(arch) ? arch.pi : null;
  const vf = isObj(arch) ? arch.vf : pi;
  return { obs_shape: sig.obs_shape || null, action_dims: sig.action_dims || null, pi: pi || null, vf: vf || null };
}

/** Mismatched contract fields of a metadata.json (empty = matches or says nothing). */
function contractProblems(meta) {
  const s = brainSignature(meta);
  if (!s) return [];
  const bad = [];
  if (s.obs_shape && !same(s.obs_shape.map(Number), CONTRACT.obs_shape)) bad.push(`inputs ${JSON.stringify(s.obs_shape)} (want [172])`);
  if (s.action_dims && !same(s.action_dims.map(Number), CONTRACT.action_dims)) bad.push(`action heads ${JSON.stringify(s.action_dims)} (want [3,3,2,2,2,9,7,2,10])`);
  for (const [k, v] of [['pi', s.pi], ['vf', s.vf]]) if (v && !same(v.map(Number), CONTRACT.net_arch)) bad.push(`${k} ${JSON.stringify(v)} (want [256,256])`);
  return bad;
}

/**
 * Runs every check. opts: {root, fix (default true), now (ms, tests), tmpStaleMs}. Never throws: a check that cannot run is
 * reported as 'warn'. Returns {checks: [{name, status: 'pass' | 'repaired' | 'warn' | 'fail', detail}], ok}.
 */
function runDoctor(opts = {}) {
  const root = path.resolve(opts.root || DEFAULT_ROOT);
  const fix = opts.fix !== false;
  const now = opts.now || Date.now();
  const staleMs = opts.tmpStaleMs === undefined ? TMP_STALE_MS : opts.tmpStaleMs;
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, detail });
  const guard = (name, fn) => {
    try {
      fn();
    } catch (e) {
      add(name, 'warn', `could not check: ${e.message}`);
    }
  };

  guard('folders', () => {
    const missing = DIRS.filter((d) => !fs.existsSync(path.join(root, d)));
    if (fix) for (const d of missing) fs.mkdirSync(path.join(root, d), { recursive: true });
    if (!missing.length) add('folders', 'pass', 'config/, models/, replays/, replays/human_demos/ present');
    else add('folders', fix ? 'repaired' : 'warn', `${fix ? 'created' : 'missing'}: ${missing.map((d) => `${d.replace(/\\/g, '/')}/`).join(', ')}`);
  });

  guard('models hygiene', () => {
    const models = path.join(root, 'models');
    const files = modelFiles(models);
    const zips = files.filter((f) => /\.zip$/i.test(f));
    const tmps = files.filter((f) => /\.tmp$/i.test(f) && now - fs.statSync(f).mtimeMs >= staleMs);
    const notes = [];
    let status = 'pass';
    if (zips.length) {
      status = 'warn';
      notes.push(`${zips.length} .zip file(s) in models/ left untouched (${zips.slice(0, 3).map((f) => path.relative(models, f).replace(/\\/g, '/')).join(', ')}${zips.length > 3 ? ', ...' : ''}); move them out yourself if they are not needed`);
    }
    if (tmps.length) {
      if (fix) {
        const q = path.join(root, 'logs', 'quarantine', new Date(now).toISOString().replace(/[:.]/g, '-'));
        for (const f of tmps) {
          const dest = path.join(q, path.relative(models, f));
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.renameSync(f, dest);
        }
        if (status === 'pass') status = 'repaired';
        notes.push(`${tmps.length} orphaned *.tmp file(s) moved to ${path.relative(root, q).replace(/\\/g, '/')}/`);
      } else {
        status = 'warn';
        notes.push(`${tmps.length} orphaned *.tmp file(s) of an interrupted save`);
      }
    }
    add('models hygiene', status, notes.join('; ') || 'no stray .zip, no orphaned *.tmp');
  });

  let settings = null;
  guard('config', () => {
    const cfgDir = path.join(root, 'config');
    const report = fix ? ensureConfig(cfgDir) : {};
    const lines = describe(report);
    const file = path.join(cfgDir, 'settings.json');
    settings = readObject(file);
    const clamped = [];
    if (settings) {
      const n = clampArenas(settings.parallel_arenas);
      if (settings.parallel_arenas !== n) {
        clamped.push(`parallel_arenas ${JSON.stringify(settings.parallel_arenas)} -> ${n}`);
        settings.parallel_arenas = n;
      }
      const ao = settings.auto_optimize;
      if (isObj(ao) && ao.max_arenas !== undefined && ao.max_arenas !== clampArenas(ao.max_arenas, MAX_ARENAS)) {
        const m = clampArenas(ao.max_arenas, MAX_ARENAS);
        clamped.push(`auto_optimize.max_arenas ${JSON.stringify(ao.max_arenas)} -> ${m}`);
        ao.max_arenas = m;
      }
      if (clamped.length && fix) writeJsonAtomic(file, settings);
    }
    const all = [...lines, ...clamped];
    if (!all.length) add('config', settings ? 'pass' : 'warn', settings ? 'settings.json and rewards.json valid and complete' : 'config/settings.json missing (run without --check)');
    else add('config', fix ? 'repaired' : 'warn', all.join('; '));
  });

  guard('view-distance', () => {
    const width = Number(((settings || {}).arenas || {}).width) || 33;
    const need = viewDistanceFor(width);
    const props = path.join(root, ((settings || {}).local_server || {}).dir || 'local_server', 'server.properties');
    let text = null;
    try {
      text = fs.readFileSync(props, 'utf8');
    } catch (_) {
      add('view-distance', 'pass', `arena width ${width} needs view-distance ${need} (applied when the local server is set up)`);
      return;
    }
    const m = /^view-distance=(\d+)\s*$/m.exec(text);
    const have = m ? Number(m[1]) : null;
    if (have !== null && have >= need) {
      add('view-distance', 'pass', `view-distance ${have} covers arena width ${width} (needs ${need})`);
      return;
    }
    if (!fix) {
      add('view-distance', 'warn', `view-distance ${have === null ? 'unset' : have} < ${need} for arena width ${width}: fighters can vanish from each other`);
      return;
    }
    const tmp = `${props}.tmp`;
    fs.writeFileSync(tmp, patchProperties(text, { 'view-distance': need }));
    fs.renameSync(tmp, props);
    add('view-distance', 'repaired', `view-distance ${have === null ? 'unset' : have} -> ${need} for arena width ${width}`);
  });

  guard('brain contract', () => {
    const meta = path.join(root, 'models', 'default_brain', 'metadata.json');
    if (!fs.existsSync(meta)) {
      add('brain contract', 'pass', 'models/default_brain/ not on disk (nothing to check)');
      return;
    }
    const data = readObject(meta);
    if (!data) {
      add('brain contract', 'warn', 'models/default_brain/metadata.json is unreadable (the brain was not touched; python -m rl.brains verify)');
      return;
    }
    const bad = contractProblems(data);
    if (bad.length) add('brain contract', 'fail', `default_brain does not match the frozen contract: ${bad.join(', ')} (the brain was not touched)`);
    else add('brain contract', 'pass', brainSignature(data) ? 'default_brain: 172 inputs, heads [3,3,2,2,2,9,7,2,10], [256, 256]' : 'default_brain metadata has no shape signature (checked on load)');
  });

  return { checks, ok: !checks.some((c) => c.status === 'fail') };
}

/** The pass / repaired summary table. */
function formatReport(result) {
  const icon = { pass: 'PASS', repaired: 'FIXED', warn: 'WARN', fail: 'FAIL' };
  const w = Math.max(...result.checks.map((c) => c.name.length), 5);
  const lines = result.checks.map((c) => `  ${icon[c.status].padEnd(5)}  ${c.name.padEnd(w)}  ${c.detail}`);
  const n = (s) => result.checks.filter((c) => c.status === s).length;
  return [`[doctor] preflight: ${n('pass')} pass, ${n('repaired')} repaired, ${n('warn')} warning(s), ${n('fail')} failed`, ...lines].join('\n');
}

module.exports = { runDoctor, formatReport, clampArenas, contractProblems, brainSignature, viewDistanceFor, CONTRACT, TMP_STALE_MS };

if (require.main === module) {
  const args = process.argv.slice(2);
  const result = runDoctor({ fix: !args.includes('--check') });
  console.log(args.includes('--json') ? JSON.stringify(result, null, 2) : formatReport(result));
  process.exit(result.ok ? 0 : 1);
}
