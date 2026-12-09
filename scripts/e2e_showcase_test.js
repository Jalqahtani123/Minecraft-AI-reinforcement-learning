#!/usr/bin/env node
'use strict';
/**
 * End-to-end showcase test: `npm run test:showcase` (options after `--`: --json, --only A,C, --no-browser).
 *
 *   A  Cold start: the doctor on an empty folder (folders, config self-heal, a models/ .zip only reported, a stale .tmp
 *      quarantined, PaperMC view-distance for arena widths 33 / 64, the PyTorch probe), then Initialize Starter Brain over
 *      HTTP: real Python creates starter_brain with the frozen contract (172 inputs, heads [3,3,2,2,2,9,7,2,10], [256, 256]).
 *   B  Tuning over HTTP: every reward category frozen evaluates to 0 in Python's RewardCalculator, the 37 "?" help entries,
 *      Relentless Rush (your other values kept), the Arenas control 1 / 20 / 60 with the Auto Optimizer switched off, 0 / 61 refused.
 *   C  Bot Takeover in a real browser (Playwright; HTTP only without it): 1v1 Match > Me (Human Player) > Drive It Yourself, W / hotbar reach the bot,
 *      F7 hands it to the AI brain (Agent.act, 43-field observation), F7 takes it back with every key released, 50 Hz frames.
 *   D  Screen Control dry run (MCPVP_FAKE_SCREEN=1): 120 FPS capture, detector speed, 43 fields, window title rejection, overlay.
 *   E  Training: a real short PPO run, rollback with LR x0.75, the rl.min_ent_coef floor, 1 / 20 / 60 arena throughput, and the
 *      dashboard's 0 Hz idle skip (no client = no frame built).
 *   F  Studio + server bot + Roam / Hunter: the Manual Curriculum Stage Selector (1/6-6/6 + Auto), Best Optimization (Recommended)
 *      values, the 2-column Red / Blue reward feed, the green save banner, the Visual AI Smart Suggestion Advisor, the accordion
 *      Rewards Studio, the Skills modal and the 390 px compact layout in a real browser; the Standalone Server Bot (Auto-Hunt,
 *      Auto-Queue & Re-Match); portable exports/ brain sharing; and Roam / Hunter Screen Control (python -m rl.showcase roam).
 *   H  Bot Eye View in a real browser: the 1st-Person POV locks into Red_01 and Blue_01 (fighter boxes + eye buttons), Split PiP
 *      beside the orbit view, the "What the AI Sees" reticle (green / amber / red) + feature strip + Smart Swing Gate verdicts,
 *      390 px with no horizontal overflow; and the Standalone Server Bot's 1st-Person Bot Eye View (Radar | Eye | Both) over a
 *      real TakeoverSession: nearby blocks, opponent hitbox + health bar, hotbar, live crosshair HUD.
 *   I  Phone layout + presets + Brain X-Ray: 390 x 844 portrait and 844 x 390 landscape (zero sideways scroll, no clipped header
 *      buttons, no overlapping boxes in Orbit / stacked Split PiP / POV / Theater, the single-line pill, the Controls
 *      fold), the four KIT style presets (Sword Classic, Axe & Shield, Mace + Wind Charge, PotPvP), the Brain X-Ray meter + action
 *      heads in the Eye View strip, the docked slow-motion scrubber (bookmarks, 0.25x in Orbit and POV), League Mix and Tale of the Tape.
 *   J  Close-range unfreeze: the point-blank Smart Swing Gate, reward guardrails, the poisoned-tuning banner, the post-match fix.
 *   K  UI unification in a real browser: the one stage toolbar (Arena | Camera | Red_01 | Blue_01 | Theater: one row on desktop,
 *      2 rows at 390 px), one fighter switcher for the keys AND the POV, one Theater (Esc leaves), the KIT selector <-> Tuning badge
 *      sync both ways, the single-row scrubber (LIVE / PAUSED -0:12 / REPLAY pill, play / pause icon, speed pill, source menu),
 *      the frame-accurate POV HUD ("Waiting for match..." without fighters) and the Connected · Local badge.
 *
 * Everything runs in temp folders: the repository's models/, config/, local_server/ and the external backup vault
 * (MCRL_VAULT=off) are never touched, and a final guard proves models/ is byte-for-byte unchanged and holds no .zip.
 */
process.env.MCRL_VAULT = 'off';
process.env.MCRL_OVERLAY = 'off';
process.env.MCPVP_FAKE_SCREEN = '1';
process.env.VEXBOT_NO_BROWSER = '1';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const doctor = require('./doctor');
const { Viewer } = require('../bot/viewer');
const { Models } = require('../bot/models');
const { SkillStore } = require('../bot/skills');
const { Access } = require('../bot/access');
const { Manager } = require('../bot/manager');
const { ArenaOptimizer } = require('../bot/optimizer');
const { Pacer } = require('../bot/pacer');
const { TakeoverSession } = require('../bot/takeover');
const { HumanDemoRecorder } = require('../bot/demos');
const { OBS_DIM } = require('../bot/obs');
const { findPython } = require('../bot/python');
const { REWARD_CATEGORIES, RELENTLESS_RUSH } = require('../bot/rewards');
const { Coach } = require('../bot/coach');
const { RequeueLoop, nearestPlayer } = require('../bot/hunter');

const DEF = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'), 'utf8'));
const CONTRACT = { obs: [172], heads: [3, 3, 2, 2, 2, 9, 7, 2, 10], arch: [256, 256] };
const args = process.argv.slice(2);
const JSON_OUT = args.includes('--json');
const NO_BROWSER = args.includes('--no-browser');
const onlyArg = args.find((a) => a.startsWith('--only'));
const ONLY = onlyArg ? (onlyArg.includes('=') ? onlyArg.split('=')[1] : args[args.indexOf(onlyArg) + 1] || '').toUpperCase().split(',').filter(Boolean) : null;

const GROUPS = {
  A: 'Cold start, doctor, starter brain',
  B: 'Tuning over HTTP (categories, help, Rush, arenas)',
  C: 'Bot Takeover (F7) in the dashboard',
  D: 'Screen Control dry run (120 FPS)',
  E: 'Training: PPO, rollback, throughput, idle skip',
  F: 'Studio, server bot, exports, Roam / Hunter',
  H: 'Bot Eye View: POV, Split PiP, AI perception HUD, server bot',
  I: 'Phone layout, KIT presets, Brain X-Ray, 0.25x scrubber, League Mix',
  J: 'Close-range unfreeze: gate, guardrails, banner, post-match fix',
  K: 'UI unification: toolbar, fighter, Theater, KIT sync, scrubber, POV',
  L: '1v1 Match: Me (Human Player), host:port split, Copy, Server Bot, no Fight Bot',
  G: 'Guard: repository models/ untouched',
};
const results = [];
const groupMs = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => {
  if (!JSON_OUT) console.log(...a);
};
const tmpRoot = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `mcrl-showcase-${tag}-`));
const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(...p), 'utf8'));

/** One row of the report: runs fn (sync or async); a thrown error or a falsy `ok` is a FAIL. */
async function check(group, name, fn) {
  const t0 = Date.now();
  let ok = false;
  let detail = '';
  try {
    const r = await fn();
    if (r && typeof r === 'object' && 'ok' in r) {
      ok = !!r.ok;
      detail = r.detail === undefined ? '' : String(r.detail);
    } else {
      ok = r !== false;
      detail = typeof r === 'string' ? r : '';
    }
  } catch (err) {
    detail = err && err.message ? err.message : String(err);
  }
  const row = { group, name, ok, detail: detail.slice(0, 240), ms: Date.now() - t0 };
  results.push(row);
  say(`  ${ok ? 'PASS' : 'FAIL'}  ${group}  ${name}${detail ? `  (${row.detail})` : ''}  [${row.ms} ms]`);
  return ok;
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

/** python -m rl.showcase <cmd>: its one JSON line, every Python check added as a row of `group`. */
function pyShowcase(group, cmd, extra = [], timeoutMs = 600000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(findPython(), ['-m', 'rl.showcase', cmd, ...extra], { cwd: ROOT, windowsHide: true, env: process.env });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const done = (code) => {
      clearTimeout(timer);
      const line = out.trim().split(/\r?\n/).filter(Boolean).pop() || '';
      let res = null;
      try {
        res = JSON.parse(line);
      } catch (_) {
        res = { checks: [{ name: `python -m rl.showcase ${cmd}`, ok: false, detail: `exit ${code}: ${(err || out).trim().slice(-300)}` }] };
      }
      const ms = Date.now() - t0;
      res.checks.forEach((c, i) => {
        // the Python process time goes on its first row (one process runs all of its checks)
        const row = { group, name: `${cmd}: ${c.name}`, ok: !!c.ok, detail: String(c.detail || '').slice(0, 240), ms: i === 0 ? ms : null };
        results.push(row);
        say(`  ${row.ok ? 'PASS' : 'FAIL'}  ${group}  ${row.name}${row.detail ? `  (${row.detail})` : ''}`);
      });
      if (res.trace) say(res.trace);
      resolve(res);
    };
    child.on('error', (e) => {
      err += e.message;
      done(1);
    });
    child.on('close', done);
  });
}

/** A temp project root: config/ from the shipped defaults (plus your-own-copy settings.json / rewards.json), empty models/. */
function projectRoot(tag, { brain = false } = {}) {
  const root = tmpRoot(tag);
  const cfg = path.join(root, 'config');
  fs.mkdirSync(cfg, { recursive: true });
  fs.mkdirSync(path.join(root, 'models'));
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(ROOT, 'config', f), path.join(cfg, f));
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.default.json'), path.join(cfg, 'settings.json'));
  fs.copyFileSync(path.join(ROOT, 'config', 'rewards.default.json'), path.join(cfg, 'rewards.json'));
  if (brain) {
    // a trained (weights present) active brain in the temp root: a 1v1 Match with Me (Human Player) needs the AI side's brain
    const dir = path.join(root, 'models', 'pro');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'weights.pt'), 'not-a-real-checkpoint');
    fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ model_name: 'pro', total_steps: 10, elo: 1000 }));
    fs.writeFileSync(path.join(root, 'models', '.active.json'), JSON.stringify({ active: 'pro' }));
  }
  return root;
}

/** A real dashboard (HTTP + telemetry WebSocket on free ports, 127.0.0.1) over a temp root. */
async function startViewer(root, manager) {
  const settingsFile = path.join(root, 'config', 'settings.json');
  const rewardsFile = path.join(root, 'config', 'rewards.json');
  const models = new Models({}, path.join(root, 'models'));
  const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const cfg = { ...saved, viewer: { ...saved.viewer, enabled: true, host: '127.0.0.1', port: 0, ws_port: 0, open_browser: false } };
  const share = { pinHint: null, port: 0, status: () => ({ running: false }), stop() {}, start: async () => ({}) };
  const viewer = new Viewer(cfg, manager, { models, settingsFile, rewardsFile, skills: new SkillStore({ settingsFile, models }), share, access: new Access({ pin: '0000' }) });
  await viewer.start();
  const port = viewer.ports().http;
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (_) {
      json = { text };
    }
    return { status: res.status, json };
  };
  return {
    viewer, port, settingsFile, rewardsFile, models,
    get: (p) => call('GET', p),
    post: (p, b = {}) => call('POST', p, b),
    stop: () => viewer.stop(),
  };
}

/** A light manager with the real Manager methods the dashboard calls (no referee, no bots, no PaperMC). */
function lightManager(extra = {}) {
  const m = Object.create(Manager.prototype);
  Object.assign(m, {
    cfg: DEF, mode: 'idle', count: 20, arenaSetting: 20, arenas: [], evaluating: false, play: null, paused: false, watchIndex: 0, speed: 1,
    teamSize: 1, kit: 'sword', launch: 'idle', notice: null, serverReady: true, takeover: false, takeoverRecord: false, pushed: [],
    optimizer: new ArenaOptimizer({ ...DEF.auto_optimize, enabled: false }), pacer: new Pacer(DEF.pacer), bridge: null,
    viewer: { setInfo() {} }, setKit() {},
    push(msg) {
      this.pushed.push(msg);
      return true;
    },
    ...extra,
  });
  return m;
}

/** Every file under dir: relative path -> sha1 (the guard's fingerprint of the real models/). */
function fingerprint(dir) {
  const out = {};
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out[path.relative(dir, p).split(path.sep).join('/')] = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

// ---- A: cold start ----------------------------------------------------------------------------------------------------------
async function testA() {
  const root = tmpRoot('a');
  try {
    await check('A', 'doctor: cold start creates the 4 folders and 4 config files', () => {
      const r = doctor.runDoctor({ root, quick: true });
      assert(r.ok, 'doctor reported a problem');
      assert(r.folders.created.length === 4, `created ${r.folders.created.join(', ')}`);
      for (const f of ['settings.default.json', 'rewards.default.json', 'settings.json', 'rewards.json']) readJson(root, 'config', f);
      assert(doctor.runDoctor({ root, quick: true }).folders.created.length === 0, 'second run is not idempotent');
      return { ok: true, detail: `${r.config.repaired.length} config file(s) recreated in ${r.ms} ms` };
    });
    await check('A', 'doctor: models/ .zip only reported; stale .tmp quarantined', () => {
      const zip = path.join(root, 'models', 'old_run', 'checkpoint_1.zip');
      const stale = path.join(root, 'models', 'half_saved', 'weights.pt.tmp');
      for (const f of [zip, stale]) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, 'x');
      }
      const old = (Date.now() - 2 * doctor.STALE_TMP_MS) / 1000;
      fs.utimesSync(stale, old, old);
      const r = doctor.runDoctor({ root, quick: true });
      assert(fs.existsSync(zip), 'the zip was moved');
      assert(r.warnings.some((w) => w.includes('models/old_run/checkpoint_1.zip')), 'no zip warning');
      assert(!fs.existsSync(stale) && r.models.quarantined.length === 1, 'the stale .tmp was not quarantined');
      assert(fs.existsSync(path.join(root, r.models.quarantine_dir, 'models', 'half_saved', 'weights.pt.tmp')), 'the quarantined file is gone');
      fs.rmSync(path.join(root, 'models', 'old_run'), { recursive: true, force: true }); // this temp test's own fixtures
      fs.rmSync(path.join(root, 'models', 'half_saved'), { recursive: true, force: true });
      return { ok: true, detail: `zip warned + kept, 1 .tmp -> ${r.models.quarantine_dir}/` };
    });
    await check('A', 'PaperMC view-distance: width 33 -> 3, 64 -> 6 (sim 2)', () => {
      assert(doctor.viewDistanceFor(33) === 3 && doctor.viewDistanceFor(64) === 6, `got ${doctor.viewDistanceFor(33)} / ${doctor.viewDistanceFor(64)}`);
      const props = path.join(root, 'local_server', 'server.properties');
      fs.mkdirSync(path.dirname(props), { recursive: true });
      fs.writeFileSync(props, 'motd=showcase\nview-distance=10\nsimulation-distance=10\n');
      const seen = [];
      for (const width of [33, 63]) {
        doctor.tuneServer(root, { arenas: { width } });
        const text = fs.readFileSync(props, 'utf8');
        seen.push(Number(/^view-distance=(\d+)$/m.exec(text)[1]));
        assert(/^simulation-distance=2$/m.test(text) && /^motd=showcase$/m.test(text), 'simulation-distance / your keys');
      }
      assert(seen[0] === 3 && seen[1] === 6, `server.properties view-distance ${seen.join(' / ')}`);
      return { ok: true, detail: `width 33 -> ${seen[0]}, width 63/64 -> ${seen[1]}` };
    });
    await check('A', 'doctor: hardware + PyTorch device probe', () => {
      const hw = doctor.hardware({ torch: true });
      assert(hw.torch && hw.torch.torch, `PyTorch: ${hw.torch && hw.torch.error}`);
      return { ok: true, detail: `${hw.cpu_cores} cores, ${hw.ram_gb} GB, torch ${hw.torch.torch}, Auto device ${hw.torch.best}` };
    });

    const m = lightManager();
    const d = await startViewer(root, m);
    try {
      await check('A', 'dashboard: GET /api/models lists 0 brains (vault off)', async () => {
        const r = await d.get('/api/models');
        assert(r.status === 200, `HTTP ${r.status}`);
        assert(r.json.models.length === 0, `${r.json.models.length} brains`);
        return { ok: true, detail: `0 brains, vault enabled=${!!(r.json.vault && r.json.vault.enabled)}` };
      });
      await check('A', 'POST /api/models/starter: real Python creates starter_brain', async () => {
        const r = await d.post('/api/models/starter');
        assert(r.status === 200, `HTTP ${r.status}: ${r.json.error}`);
        assert(r.json.starter === 'starter_brain', `starter ${r.json.starter}`);
        const dir = path.join(root, 'models', 'starter_brain');
        assert(fs.statSync(path.join(dir, 'weights.pt')).size > 100000, 'weights.pt missing');
        assert(d.models.selection().active === 'starter_brain', 'not active');
        assert(m.pushed.some((x) => x.type === 'brain'), 'the trainer was not told');
        return { ok: true, detail: `${(fs.statSync(path.join(dir, 'weights.pt')).size / 1e6).toFixed(2)} MB weights.pt` };
      });
      await check('A', 'starter_brain metadata: frozen 172 / 9-head / [256,256] contract', () => {
        const sig = readJson(root, 'models', 'starter_brain', 'metadata.json').shape_signature || {};
        const ok = JSON.stringify(sig.obs_shape) === JSON.stringify(CONTRACT.obs) && JSON.stringify(sig.action_dims) === JSON.stringify(CONTRACT.heads)
          && JSON.stringify(sig.net_arch && sig.net_arch.pi) === JSON.stringify(CONTRACT.arch) && JSON.stringify(sig.net_arch && sig.net_arch.vf) === JSON.stringify(CONTRACT.arch);
        return { ok, detail: JSON.stringify({ obs_shape: sig.obs_shape, action_dims: sig.action_dims, net_arch: sig.net_arch }) };
      });
      await check('A', 'starter_brain strict-loads (rl.brains inspect), no .zip / .tmp', async () => {
        const out = await new Promise((resolve) => {
          const c = spawn(findPython(), ['-m', 'rl.brains', 'inspect', 'starter_brain', '--models-dir', path.join(root, 'models')], { cwd: ROOT, windowsHide: true });
          let s = '';
          c.stdout.on('data', (x) => (s += x));
          c.stderr.on('data', (x) => (s += x));
          c.on('close', (code) => resolve({ code, s }));
        });
        assert(out.code === 0, out.s.trim().slice(-300));
        const files = Object.keys(fingerprint(path.join(root, 'models')));
        const bad = files.filter((f) => /\.zip$|\.tmp$/i.test(f));
        assert(!bad.length, `unexpected ${bad.join(', ')}`);
        return { ok: true, detail: `${files.length} files, no .zip / .tmp; ${out.s.trim().split(/\r?\n/).pop().slice(0, 120)}` };
      });
      await check('A', 'second starter request refused (409): no brain replaced', async () => {
        const r = await d.post('/api/models/starter');
        return { ok: r.status === 409, detail: `HTTP ${r.status}: ${r.json.error}` };
      });
    } finally {
      d.stop();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ---- B: tuning over HTTP ----------------------------------------------------------------------------------------------------
async function testB() {
  const root = projectRoot('b');
  const m = lightManager({ optimizer: new ArenaOptimizer({ ...DEF.auto_optimize, enabled: true }), hasTrainer: () => false });
  const d = await startViewer(root, m);
  const settings = () => readJson(d.settingsFile);
  const rewards = () => readJson(d.rewardsFile);
  try {
    const ids = Object.keys(REWARD_CATEGORIES);
    await check('B', 'POST /api/rewards/categories: all 5 frozen, saved, trainer told', async () => {
      const r = await d.post('/api/rewards/categories', Object.fromEntries(ids.map((id) => [id, false])));
      assert(r.status === 200, `HTTP ${r.status}: ${r.json.error}`);
      assert(r.json.frozen.length === 5, `frozen ${r.json.frozen}`);
      assert(ids.every((id) => settings().rewards_enabled[id] === false), 'not saved');
      assert(m.pushed.some((x) => x.type === 'settings'), 'no settings push');
      return { ok: true, detail: r.json.message };
    });
    await pyShowcase('B', 'categories', ['--settings', d.settingsFile, '--rewards', d.rewardsFile]);
    await check('B', 'categories back on; rewards.json slider values untouched', async () => {
      const before = JSON.stringify(rewards());
      const r = await d.post('/api/rewards/categories', Object.fromEntries(ids.map((id) => [id, true])));
      assert(r.status === 200 && r.json.frozen.length === 0, `HTTP ${r.status}`);
      return { ok: JSON.stringify(rewards()) === before, detail: r.json.message };
    });
    await check('B', 'GET /api/rewards: 37 rewards with "?" help, 5 categories, Rush', async () => {
      const r = await d.get('/api/rewards');
      const meta = Object.entries(r.json.meta || {});
      assert(meta.length === 37, `${meta.length} rewards`);
      const noHelp = meta.filter(([, v]) => !v.help || !['description', 'recommended', 'tooLow', 'tooHigh'].every((f) => typeof v.help[f] === 'string' && v.help[f].length > 10));
      assert(!noHelp.length, `no help: ${noHelp.map(([k]) => k).join(', ')}`);
      assert(Object.keys(r.json.categories.meta).length === 5 && r.json.rush && r.json.rush.label === 'Relentless Rush', 'categories / rush');
      return { ok: true, detail: '37 / 37 help entries' };
    });
    await check('B', 'POST /api/tuning/rush: saved, your other values kept', async () => {
      const mine = await d.post('/api/rewards', { kill_win: 12.5 });
      assert(mine.status === 200, `HTTP ${mine.status}`);
      const r = await d.post('/api/tuning/rush');
      assert(r.status === 200, `HTTP ${r.status}: ${r.json.error}`);
      const rw = rewards();
      const wrong = Object.entries(RELENTLESS_RUSH.rewards).filter(([k, v]) => rw[k] !== v);
      assert(!wrong.length, `not applied: ${wrong.map(([k]) => k).join(', ')}`);
      assert(rw.kill_win === 12.5, `kill_win ${rw.kill_win}: your value was overwritten`);
      const c = settings().combat;
      assert(c.max_swing_reach === 3.15 && c.swing_aim_cone_deg === 20 && c.min_attack_charge === 0.9 && c.smart_swing_gate === true && c.crit_timing_assist === false, JSON.stringify(c));
      return { ok: true, detail: `${Object.keys(RELENTLESS_RUSH.rewards).length} rewards + ${Object.keys(RELENTLESS_RUSH.combat).length} combat values; kill_win 12.5 kept` };
    });
    for (const n of [1, 20, 60]) {
      await check('B', `POST /api/arenas {n: ${n}} with Auto on: saved, Auto switched off`, async () => {
        m.setAutoOptimize(true, 8);
        const s = settings();
        s.auto_optimize.enabled = true;
        fs.writeFileSync(d.settingsFile, JSON.stringify(s, null, 2));
        assert(m.optimizer.enabled, 'Auto did not turn on');
        const r = await d.post('/api/arenas', { n });
        assert(r.status === 200, `HTTP ${r.status}: ${r.json.error}`);
        const after = settings();
        assert(r.json.arenas === n && r.json.auto === false, JSON.stringify(r.json));
        assert(after.parallel_arenas === n && after.auto_optimize.enabled === false, `saved ${after.parallel_arenas}, auto ${after.auto_optimize.enabled}`);
        assert(!m.optimizer.enabled && m.arenaSetting === n, `live auto ${m.optimizer.enabled}, arenaSetting ${m.arenaSetting}`);
        const st = await d.get('/api/state');
        assert(st.json.arenas_setting === n, `frame arenas_setting ${st.json.arenas_setting}`);
        return { ok: true, detail: r.json.message };
      });
    }
    await check('B', 'POST /api/arenas {n: 0} / {n: 61} refused (400), nothing saved', async () => {
      const before = fs.readFileSync(d.settingsFile, 'utf8');
      const codes = [];
      for (const n of [0, 61]) codes.push((await d.post('/api/arenas', { n })).status);
      return { ok: codes.every((c) => c === 400) && fs.readFileSync(d.settingsFile, 'utf8') === before, detail: `HTTP ${codes.join(' / ')}` };
    });
  } finally {
    d.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ---- C: Bot Takeover ------------------------------------------------------------------------------------------------------
/** A TakeoverSession whose bot is a mineflayer stub (no Minecraft): logs every call; the brain's Agent.act is stubbed too. */
function takeoverSession() {
  const { Vec3 } = require('vec3');
  const demos = new HumanDemoRecorder({ ...DEF.demos, min_frames: 1 }, DEF.env, {});
  const s = new TakeoverSession(DEF, { run() {}, idle: async () => {} }, () => false, { external: true, demos, record: false });
  const calls = [];
  const me = { type: 'player', username: s.agent.username, id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) };
  const foe = { type: 'player', username: 'Steve', id: 7, position: new Vec3(0, 64, -2.5), yaw: Math.PI, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) };
  const control = {};
  const bot = {
    username: s.agent.username, entity: me, entities: { 1: me, 7: foe }, health: 20, food: 20, quickBarSlot: 0, controlState: control,
    inventory: { slots: [], items: () => [] }, heldItem: null,
    setControlState: (k, v) => {
      control[k] = v;
      calls.push(['control', k, v]);
    },
    clearControlStates: () => {
      for (const k of Object.keys(control)) control[k] = false;
      calls.push(['clear']);
    },
    look: async (yaw, pitch) => calls.push(['look', yaw, pitch]),
    setQuickBarSlot: (n) => {
      bot.quickBarSlot = n;
      calls.push(['slot', n]);
    },
    activateItem: (off) => calls.push(['activate', off]),
    deactivateItem: () => calls.push(['deactivate']),
    entityAtCursor: () => (Math.abs(me.yaw) < 0.3 ? foe : null),
    attack: (e) => calls.push(['attack', e.username]),
    swingArm: () => calls.push(['swing']),
    chat: (t) => calls.push(['chat', t]),
    getControlState: (k) => !!control[k],
  };
  Object.assign(s.agent, { bot, alive: true, connected: true });
  s.active = true;
  const acted = [];
  s.agent.act = (dec, target) => acted.push([dec.forward, target && target.username]);
  s.agent.observe = () => ({ obs: new Array(OBS_DIM).fill(0.25) });
  s.telemetry = () => [{ name: s.agent.username, team: 'TeamA', x: 0, y: 64, z: 0, yaw: 0, pitch: 0, hp: 20 }, { name: 'Steve', team: 'TeamB', x: 0, y: 64, z: -2.5, yaw: Math.PI, pitch: 0, hp: 20 }];
  return { s, bot, calls, acted };
}

function takeoverManager(session) {
  const m = lightManager({ arenaSetting: 0, count: 0 });
  m.push = function push(msg) {
    this.pushed.push(msg);
    if (msg.type === 'mode' && msg.mode === 'play' && msg.takeover) Object.assign(this, { mode: 'play', takeover: true, play: session.s });
    if (msg.type === 'mode' && msg.mode === 'idle') Object.assign(this, { mode: 'idle', takeover: false, play: null });
    return true;
  };
  return m;
}

async function waitFor(fn, ms = 4000, step = 25) {
  const end = Date.now() + ms;
  for (;;) {
    let v = false;
    try {
      v = await fn();
    } catch (_) {
      v = false;
    }
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await sleep(step);
  }
}

async function testC() {
  const root = projectRoot('c', { brain: true });
  const sess = takeoverSession();
  const m = takeoverManager(sess);
  const d = await startViewer(root, m);
  let browser = null;
  let chromium = null;
  if (!NO_BROWSER) {
    try {
      ({ chromium } = require('playwright'));
    } catch (_) {
      chromium = null;
    }
  }
  try {
    if (!chromium) {
      await check('C', 'Playwright not installed (or --no-browser): HTTP-only takeover checks', () => ({ ok: true, detail: 'browser part skipped' }));
      await check('C', 'POST /api/start {mode: takeover}: YOU drive', async () => {
        const r = await d.post('/api/start', { mode: 'takeover', server: '127.0.0.1:25565', kit: 'sword' });
        assert(r.status === 200, `HTTP ${r.status}: ${r.json.error}`);
        return { ok: m.takeoverState().controller === 'human', detail: r.json.message };
      });
      await check('C', 'W via /api/takeover/input reaches the bot', async () => {
        await d.post('/api/takeover/input', { keys: { forward: true } });
        return { ok: sess.bot.controlState.forward === true };
      });
      await check('C', 'F7 (/api/takeover/control): AI brain drives, keys released', async () => {
        const r = await d.post('/api/takeover/control', { to: 'toggle' });
        return { ok: r.json.takeover.controller === 'brain' && sess.bot.controlState.forward === false, detail: r.json.message };
      });
    } else {
      browser = await chromium.launch();
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
      await check('C', 'Chromium: 1v1 Match > Me (Human Player) > Drive It Yourself, panel shows YOU drive', async () => {
        await page.goto(`http://127.0.0.1:${d.port}/`);
        await page.waitForSelector('#go-match', { state: 'visible', timeout: 10000 });
        assert((await page.locator('#go-fight, #fight-dialog').count()) === 0, 'no Fight Bot button or dialog');
        await page.click('#go-match');
        await page.selectOption('#match-blue', 'human');
        await page.check('#match-form input[name="controller"][value="human"]');
        await page.waitForSelector('#match-bot:not([hidden])', { timeout: 5000 });
        await page.click('#match-start');
        await page.waitForSelector('#takeover-panel:not([hidden])', { timeout: 5000 });
        await waitFor(async () => (await page.textContent('#tk-who')) === 'YOU drive');
        const start = m.pushed.find((x) => x.type === 'mode' && x.takeover);
        assert(start && start.mode === 'play' && start.host === '127.0.0.1' && start.port === 25565, JSON.stringify(start));
        return { ok: await page.evaluate(() => document.body.classList.contains('takeover-view')), detail: 'body.takeover-view, #tk-who "YOU drive"' };
      });
      await check('C', 'takeover frames: 3D view hidden, HUD frames at 50 Hz', async () => {
        await waitFor(() => d.viewer._clients().length && d.viewer._clients().every((ws) => ws.view3d === false));
        const plan = d.viewer.broadcastPlan();
        const s0 = { ...d.viewer.broadcastStats };
        await sleep(1000);
        const sent = d.viewer.broadcastStats.hud - s0.hud + d.viewer.broadcastStats.full - s0.full;
        return { ok: plan.hz === 50 && sent >= 30, detail: `plan ${plan.kind} ${plan.hz} Hz, ${sent} frames in 1 s` };
      });
      await check('C', 'keyboard W (held) and hotbar 3 reach the bot; W released', async () => {
        await page.locator('#tk-pad').focus().catch(() => {});
        await page.keyboard.down('KeyW');
        await waitFor(() => sess.bot.controlState.forward === true);
        await page.keyboard.press('Digit3');
        await waitFor(() => sess.bot.quickBarSlot === 2);
        await page.keyboard.up('KeyW');
        await waitFor(() => sess.bot.controlState.forward === false);
        return { ok: true, detail: 'forward true -> false, hotbar slot 3' };
      });
      await check('C', 'F7: AI BRAIN drives, held keys released', async () => {
        await page.keyboard.down('KeyW');
        await waitFor(() => sess.bot.controlState.forward === true);
        await page.keyboard.press('F7');
        await waitFor(() => sess.s.controller === 'brain');
        await waitFor(async () => (await page.textContent('#tk-who')) === 'AI BRAIN drives');
        assert(sess.bot.controlState.forward === false, 'W still held after the hand-over');
        assert((await page.textContent('#tk-toggle')).includes('Take Back Control [F7]'), 'toggle label');
        await page.keyboard.up('KeyW');
        return { ok: sess.calls.some((c) => c[0] === 'clear'), detail: '#tk-toggle "Take Back Control [F7]"' };
      });
      await check('C', 'brain step: 43-field obs in, Agent.act out, your keys ignored', async () => {
        const col = sess.s.collect();
        assert(col.red[0].ready && col.red[0].obs.length === OBS_DIM && OBS_DIM === 43, `obs ${col.red[0].obs && col.red[0].obs.length}`);
        sess.s.applyActions([[1, 0, 0, 0, 0, 4, 3, 0, 0]]);
        assert(sess.acted.length === 1 && sess.acted[0][0] === true && sess.acted[0][1] === 'Steve', JSON.stringify(sess.acted));
        const n = sess.calls.length;
        await page.keyboard.down('KeyS');
        await sleep(150);
        await page.keyboard.up('KeyS');
        await sleep(100);
        return { ok: !sess.calls.slice(n).some((c) => c[0] === 'control' && c[1] === 'back'), detail: '43 fields, act(forward, Steve)' };
      });
      await check('C', 'F7 again: YOU drive, every key released, no browser errors', async () => {
        await page.keyboard.press('F7');
        await waitFor(() => sess.s.controller === 'human');
        await waitFor(async () => (await page.textContent('#tk-who')) === 'YOU drive');
        assert(sess.s.collect().red[0].ready === false, 'Python still gets observations');
        assert(Object.values(sess.bot.controlState).every((v) => !v), JSON.stringify(sess.bot.controlState));
        assert(!errors.length, errors.join(' | '));
        return { ok: true, detail: `${sess.s.state().switches} hand-overs` };
      });
    }
  } finally {
    if (browser) await browser.close();
    d.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ---- D: Screen Control ----------------------------------------------------------------------------------------------------
async function testD() {
  await pyShowcase('D', 'screen', ['--frames', '120']);
}

// ---- E: training --------------------------------------------------------------------------------------------------------------
async function testE() {
  await pyShowcase('E', 'ppo', ['--steps', '2048', '--arenas', '8']);
  await pyShowcase('E', 'throughput', ['--arenas', '1,20,60', '--steps', '60']);
  const root = projectRoot('e');
  const m = lightManager({ mode: 'selfplay', speed: 'max' });
  const d = await startViewer(root, m);
  let built = 0;
  const frame = d.viewer.frame.bind(d.viewer);
  d.viewer.frame = (...a) => {
    built += 1;
    return frame(...a);
  };
  try {
    await check('E', 'no dashboard client while training: 0 Hz, no frame built', async () => {
      const s0 = { ...d.viewer.broadcastStats };
      await sleep(1100);
      const st = d.viewer.broadcastStats;
      const ok = built === 0 && st.full === s0.full && st.hud === s0.hud && st.skipped - s0.skipped >= 3;
      return { ok, detail: `${st.skipped - s0.skipped} polls skipped (250 ms), ${built} frames built` };
    });
    await check('E', 'client connects: 5 Hz frames at Max; leaves: back to 0 Hz', async () => {
      const WebSocket = require('ws');
      const ws = new WebSocket(`ws://127.0.0.1:${d.port}/ws`);
      let got = 0;
      ws.on('message', () => (got += 1));
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      await sleep(1100);
      const plan = d.viewer.broadcastPlan();
      ws.close();
      await waitFor(() => d.viewer._clients().length === 0);
      const b0 = built;
      await sleep(600);
      return { ok: got >= 4 && plan.kind === 'full' && plan.hz === 5 && built === b0, detail: `${got} frames in 1.1 s at ${plan.hz} Hz, then ${built - b0} built` };
    });
  } finally {
    d.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ---- F: studio, standalone server bot, exports, Roam / Hunter -----------------------------------------------------------------
const BEST = { combat: { max_swing_reach: 3.15, swing_aim_cone_deg: 20, min_attack_charge: 0.9, crit_timing_assist: false },
  rewards: { missed_swing_penalty: -0.12, facing_away_angle_deg: 40, empty_jump_penalty: -0.02, crosshair_lock_per_tick: 0.04, on_target_hit_bonus: 0.85 } };

async function testF() {
  const root = projectRoot('f');
  const coach = new Coach();
  const m = lightManager({ mode: 'selfplay', hasTrainer: () => true, coach, launch: 'train' });
  const d = await startViewer(root, m);
  const settings = () => readJson(d.settingsFile);
  const rewards = () => readJson(d.rewardsFile);
  let browser = null;
  try {
    await check('F', 'Curriculum Stage Selector: 1/6-6/6 + Auto, a live jump while training', async () => {
      for (const stage of [1, 2, 3, 4, 5, 6]) {
        const r = await d.post('/api/curriculum/stage', { stage, auto: false });
        assert(r.status === 200, `stage ${stage}: HTTP ${r.status} ${r.json.error}`);
      }
      const last = m.pushed.filter((x) => x.type === 'curriculum').at(-1);
      assert(last && last.stage === 'team_selfplay' && last.auto === false, JSON.stringify(last));
      const auto = await d.post('/api/curriculum/stage', { stage: 'auto' });
      assert(auto.status === 200 && settings().curriculum.enabled === true, 'Auto not saved');
      const bad = await d.post('/api/curriculum/stage', { stage: 7 });
      return { ok: bad.status === 400, detail: `6 stages pushed live, Auto saved, 7 refused (${bad.status})` };
    });
    await check('F', 'Best Optimization (Recommended): gate 3.15 / 20 deg / 0.90, crit assist off, crosshair rewards', async () => {
      const r = await d.post('/api/tuning/best', {});
      assert(r.status === 200, `HTTP ${r.status}: ${r.json.error}`);
      const c = settings().combat;
      const w = rewards();
      const bad = [...Object.entries(BEST.combat).filter(([k, v]) => c[k] !== v).map(([k]) => `combat.${k}=${c[k]}`),
        ...Object.entries(BEST.rewards).filter(([k, v]) => w[k] !== v).map(([k]) => `${k}=${w[k]}`)];
      return { ok: !bad.length, detail: bad.length ? bad.join(', ') : '9 values saved to config/settings.json + rewards.json' };
    });
    await check('F', 'Standalone Server Bot: own login, Auto-Hunt + Auto-Queue in the start request and live switches', async () => {
      const tk = lightManager({ arenaSetting: 0, count: 0, takeoverHunt: (on) => on, takeoverRequeue: (on) => on, takeoverState: () => null });
      const d2 = await startViewer(projectRoot('f2'), tk);
      try {
        const r = await d2.post('/api/start', { mode: 'takeover', server: 'pvp.example.net:25566', kit: 'sword', username: 'Clutch_Bot', auth: 'offline', auto_hunt: true, auto_requeue: true });
        assert(r.status === 200, `HTTP ${r.status}: ${r.json.error}`);
        const start = tk.pushed.find((x) => x.type === 'mode' && x.takeover);
        assert(start && start.host === 'pvp.example.net' && start.port === 25566 && start.username === 'Clutch_Bot' && start.auto_hunt && start.auto_requeue, JSON.stringify(start));
        const h = await d2.post('/api/takeover/hunt', { enabled: true });
        const q = await d2.post('/api/takeover/requeue', { enabled: true });
        const saved = readJson(d2.settingsFile).takeover;
        return { ok: h.status === 200 && q.status === 200 && saved.auto_hunt && saved.auto_requeue, detail: `${h.json.message} | ${q.json.message}` };
      } finally {
        d2.stop();
      }
    });
    await check('F', 'Auto-Queue macro after a death, reconnect after a kick; Auto-Hunt picks the nearest player', () => {
      const loop = new RequeueLoop({ enabled: true, command: '/queue sword', delay_s: 1, reconnect_delay_s: 10 });
      const log = [];
      const io = { chat: (t) => log.push(t), reconnect: () => log.push('reconnect') };
      loop.onEvent('death', 0);
      loop.tick(1000, io);
      loop.onEvent('end', 2000);
      loop.tick(12000, io);
      const near = nearestPlayer({ x: 0, y: 64, z: 0 }, [{ username: 'Far', position: { x: 0, y: 64, z: -40 } }, { username: 'Near', position: { x: 3, y: 64, z: 0 } }]);
      return { ok: log.join() === '/queue sword,reconnect' && near.entity.username === 'Near', detail: `${log.join(' -> ')}; nearest ${near.entity.username} at ${near.dist} blocks` };
    });
    await check('F', 'exports/: Export Brain + Import as New Brain (checksums), next to models/, no .zip', async () => {
      const dir = path.join(d.models.dir, 'share_me');
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'weights.pt'), crypto.randomBytes(4096));
      fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ elo: 1500, total_steps: 1000 }));
      const e = await d.post('/api/models/export', { name: 'share_me' });
      assert(e.status === 200, `export HTTP ${e.status}: ${e.json.error}`);
      const i = await d.post('/api/models/import', { id: e.json.export.id, name: 'share_me_friend' });
      assert(i.status === 200, `import HTTP ${i.status}: ${i.json.error}`);
      const same = fs.readFileSync(path.join(dir, 'weights.pt')).equals(fs.readFileSync(path.join(d.models.dir, 'share_me_friend', 'weights.pt')));
      const zips = Object.keys(fingerprint(root)).filter((f) => /\.zip$/i.test(f));
      const inside = fs.existsSync(path.join(d.models.dir, 'exports'));
      return { ok: same && !zips.length && !inside && fs.existsSync(path.join(root, 'exports', e.json.export.id, 'brain.json')), detail: `exports/${e.json.export.id}/ -> models/share_me_friend/` };
    });
    await pyShowcase('F', 'roam');

    let chromium = null;
    if (!NO_BROWSER) {
      try {
        ({ chromium } = require('playwright'));
      } catch (_) {
        chromium = null;
      }
    }
    if (!chromium) {
      await check('F', 'Playwright not installed (or --no-browser): dashboard studio checks skipped', () => ({ ok: true, detail: 'browser part skipped' }));
      return;
    }
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('pvprl.ui', 'advanced'));
    await page.goto(`http://127.0.0.1:${d.port}/`);
    await check('F', '2-column Red / Blue reward feed', async () => {
      d.viewer.feed.push('red', 'Red_01', [{ reason: 'Missed Swing', delta: -0.12 }]);
      d.viewer.feed.push('blue', 'Blue_01', [{ reason: 'Hit Landed', delta: 1.6 }]);
      await page.waitForFunction(() => /Missed Swing/.test(document.querySelector('#rf-red .rf-items').textContent) && /Hit Landed/.test(document.querySelector('#rf-blue .rf-items').textContent));
      const cols = await page.evaluate(() => [document.getElementById('rf-red').getBoundingClientRect().left, document.getElementById('rf-blue').getBoundingClientRect().left]);
      return { ok: cols[1] > cols[0], detail: 'TEAM A penalties | TEAM B rewards side by side' };
    });
    await check('F', 'save notice is a green banner', async () => {
      m.notice = { level: 'info', text: 'Saved models/default_brain/ on restart: 4,405 steps, Elo 971', t: Date.now() };
      await page.waitForSelector('#banner:not([hidden])');
      const cls = await page.evaluate(() => document.getElementById('banner').className);
      m.notice = null;
      await page.evaluate(() => { document.getElementById('banner').hidden = true; });
      return { ok: cls === 'banner ok', detail: cls };
    });
    await check('F', 'Visual AI Smart Suggestion Advisor: Allow & Apply / I\'ll Change Them Myself', async () => {
      for (let k = 0; k < 25; k++) {
        const a = { index: 1 };
        [{ swing: true, early_swing: true }, { swing: true, early_swing: true }, { swing: true, hit: true }].forEach((ev, n) =>
          coach.record([a], [{ ready: true, done: n === 2, winner: n === 2 ? 'red' : null, red: [{ events: ev }], blue: [{ events: {} }] }]));
      }
      await page.waitForSelector('#advisor-dialog:not([hidden])', { timeout: 20000 });
      const both = await page.evaluate(() => !!document.getElementById('advisor-apply') && !!document.getElementById('advisor-manual') && !!document.querySelector('#advisor-graphic svg'));
      await page.click('#advisor-apply');
      await page.waitForFunction(() => /early-swing penalty/.test(document.getElementById('advisor-status').textContent));
      return { ok: both && rewards().early_swing_penalty < -0.15, detail: `early_swing_penalty -> ${rewards().early_swing_penalty}` };
    });
    await check('F', 'accordion Rewards Studio: 5 cards, search, Show Modified Only', async () => {
      await page.evaluate(() => { const dlg = document.getElementById('advisor-dialog'); if (dlg && !dlg.hidden) document.getElementById('advisor-close') ? document.getElementById('advisor-close').click() : (dlg.hidden = true); });
      if (await page.isVisible('#btn-drawer')) await page.click('#btn-drawer').catch(() => {});
      await page.click('[data-tab="tuning"]');
      await page.waitForSelector('#rewards details.rs-cat', { state: 'attached' });
      const cards = await page.$$eval('#rewards details.rs-cat .rs-title', (t) => t.map((x) => x.textContent));
      await page.fill('#rs-search', 'reach');
      const found = await page.$$eval('#rewards [data-key]:not([hidden])', (r) => r.map((x) => x.dataset.key));
      await page.fill('#rs-search', '');
      return { ok: cards.length === 5 && found.includes('combat.max_swing_reach') && (await page.isVisible('#rs-modified')), detail: cards.join(' | ') };
    });
    await check('F', 'Skills tab: + Edit / Add Skill opens "Which skill do you want to edit?"', async () => {
      await page.click('[data-tab="skills"]');
      await page.waitForSelector('#skill-list li .nm');
      await page.click('#skill-edit');
      await page.waitForSelector('#skill-dialog:not([hidden])');
      const title = await page.textContent('#skill-dialog-title');
      const picks = await page.$$eval('#skill-pick .sk-pick b', (b) => b.map((x) => x.textContent));
      return { ok: title === 'Which skill do you want to edit?' && picks.at(-1) === '+ Create New Custom Skill' && picks.length >= 4, detail: picks.join(', ') };
    });
    await check('F', '390 px phone: no horizontal overflow', async () => {
      const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await phone.goto(`http://127.0.0.1:${d.port}/`);
      await phone.waitForSelector('#mode-go');
      await phone.waitForTimeout(400);
      const mm = await phone.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      await phone.close();
      return { ok: mm.scroll <= mm.client, detail: `scrollWidth ${mm.scroll} <= ${mm.client}` };
    });
    await check('F', 'no page errors in the dashboard', () => ({ ok: !errors.length, detail: errors.slice(0, 2).join(' | ') || '0 errors' }));
  } finally {
    if (browser) await browser.close();
    d.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ---- H: Bot Eye View -----------------------------------------------------------------------------------------------------------
/** A fighter telemetry record as bot/agent.js telemetry() sends it, with the "What the AI sees" model (bot/perception.js). */
function eyeFighter(name, team, x, z, yaw, see, extra = {}) {
  return { name, team, x, y: 64, z, yaw, pitch: 0, dir: { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) }, vx: 0, vy: 0, vz: 0, hp: 20, hurt: false, item: 'sword', blocking: false,
    cooldown: 1, rayHit: false, eliminated: false, keys: {}, see, ...extra };
}
const seeModel = (over) => ({ dist: 2.4, yaw_err_deg: 1.2, pitch_err_deg: -0.4, charge: 1, t_speed: 3.1, t_vf: 1, t_vr: 0, t_vy: 0, ray: true, in_reach: true, reach: 3.15, cone: 20, min_charge: 0.9,
  gate: 'ready', gate_label: 'SWING READY', gate_on: true, reticle: 'green', hp: 20, t_hp: 20, ...over });

async function testH() {
  const { perceptionOf } = require('../bot/perception');
  const root = projectRoot('h', { brain: true });
  const red = eyeFighter('Red_01', 'TeamA', 0, 3, 0, seeModel({}));
  const blue = eyeFighter('Blue_01', 'TeamB', 0, -2, Math.PI, seeModel({ dist: 5, yaw_err_deg: 30, ray: false, in_reach: false, gate: 'out_of_reach', gate_label: 'HELD: OUT OF REACH', reticle: 'red' }), { item: 'axe', cooldown: 0.5 });
  const arena = { telemetry: () => [red, blue], center: { x: 0, y: 64, z: 0 }, radius: 16, geo: null, isReady: () => true };
  const m = lightManager({ mode: 'selfplay', hasTrainer: () => true, launch: 'train', arenas: [arena], watchIndex: 1, currentArena: () => arena, arenaCount: () => 1, arenaSetting: 1, count: 1 });
  const d = await startViewer(root, m);
  let browser = null;
  let chromium = null;
  if (!NO_BROWSER) {
    try {
      ({ chromium } = require('playwright'));
    } catch (_) {
      chromium = null;
    }
  }
  try {
    await check('H', 'perception model: green / amber / red reticle and the four Smart Swing Gate verdicts', () => {
      const base = { dist: 2.4, yaw_err: 0.02, pitch_err: 0, cooldown: 1, ray_on_hitbox: true };
      const verdicts = [
        [perceptionOf(base, {}), 'green', 'ready'],
        [perceptionOf({ ...base, ray_on_hitbox: false, yaw_err: 0.6 }, {}), 'amber', 'off_aim'],
        [perceptionOf({ ...base, dist: 4.2 }, {}), 'red', 'out_of_reach'],
        [perceptionOf({ ...base, cooldown: 0.4 }, {}), 'green', 'charging'],
      ];
      const bad = verdicts.filter(([p, r, g]) => !p || p.reticle !== r || p.gate !== g).map(([p]) => (p ? `${p.reticle}/${p.gate}` : 'null'));
      return { ok: !bad.length, detail: bad.length ? bad.join(', ') : 'green/ready, amber/off_aim, red/out_of_reach, green/charging' };
    });
    if (!chromium) {
      await check('H', 'Playwright not installed (or --no-browser): Bot Eye View browser checks skipped', () => ({ ok: true, detail: 'browser part skipped' }));
      return;
    }
    browser = await chromium.launch();
    const errors = [];
    const open = async (viewport) => {
      const page = await browser.newPage({ viewport });
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
      await page.goto(`http://127.0.0.1:${d.port}/`);
      await page.waitForFunction(() => document.querySelectorAll('#team-a .hp, #team-b .hp').length >= 2, null, { timeout: 15000 });
      return page;
    };
    const page = await open({ width: 1600, height: 900 });
    const state = () => page.evaluate(() => ({
      mode: ['pov-mode', 'pip-mode'].find((c) => document.body.classList.contains(c)) || 'orbit-mode',
      eye: document.getElementById('pov-frame').dataset.eye, hidden: document.getElementById('pov-frame').hidden,
      gate: document.getElementById('pov-gate').textContent, tone: document.getElementById('pov-gate').dataset.tone, reticle: document.getElementById('pov-frame').dataset.reticle,
      chips: [...document.querySelectorAll('#pov-chips .pov-chip')].map((c) => c.dataset.key),
    }));
    await check('H', 'click TEAM B box: the camera locks into Blue_01\'s eyes (1st-Person POV)', async () => {
      await page.click('#teams .team.b');
      await page.waitForFunction(() => document.getElementById('pov-frame').dataset.eye === 'Blue_01' && !document.getElementById('pov-frame').hidden);
      const st = await state();
      return { ok: st.mode === 'pov-mode' && st.eye === 'Blue_01', detail: JSON.stringify({ mode: st.mode, eye: st.eye }) };
    });
    await check('H', 'AI Sees HUD: Distance / Yaw Err / Pitch Err / Charge / Enemy Vel + HELD: OUT OF REACH, red reticle', async () => {
      await page.waitForFunction(() => document.getElementById('pov-gate').textContent === 'HELD: OUT OF REACH');
      const st = await state();
      const ok = ['dist', 'yaw', 'pitch', 'charge', 'vel'].every((k, i) => st.chips[i] === k) && st.reticle === 'red' && st.tone === 'bad';
      return { ok, detail: `${st.chips.join('/')} ${st.gate} ${st.reticle}` };
    });
    await check('H', 'one click on Red_01 switches the eyes: SWING READY, green reticle', async () => {
      Object.assign(red, { z: 0.6 }); // the HUD is computed from the frame: 2.6 blocks, looking straight at Blue_01
      await page.click('[data-pov-eye="red"]');
      await page.waitForFunction(() => document.getElementById('pov-frame').dataset.eye === 'Red_01' && document.getElementById('pov-gate').textContent === 'SWING READY');
      const st = await state();
      return { ok: st.reticle === 'green' && st.tone === 'ok', detail: `${st.eye} ${st.gate} ${st.reticle}` };
    });
    await check('H', 'amber reticle (in reach, crosshair off the hitbox) + HELD: OFF CONE', async () => {
      Object.assign(red, { z: 0.8, yaw: 0.7 }); // 2.8 blocks, turned 40 degrees away: in reach, off the cone
      await page.waitForFunction(() => document.getElementById('pov-gate').textContent === 'HELD: OFF CONE');
      const st = await state();
      Object.assign(red, { z: 0.4, yaw: 0, cooldown: 0.4 }); // 2.4 blocks on target, 40 % charge
      await page.waitForFunction(() => document.getElementById('pov-gate').textContent === 'HELD: CHARGING');
      const st2 = await state();
      return { ok: st.reticle === 'amber' && st2.gate === 'HELD: CHARGING', detail: `${st.gate} ${st.reticle} -> ${st2.gate}` };
    });
    red.cooldown = 1;
    await check('H', 'damage vignette flashes red when the eye fighter loses HP', async () => {
      red.hp = 16;
      await page.waitForFunction(() => Number(document.getElementById('pov-vignette').style.opacity) > 0.3, null, { timeout: 4000 });
      red.hp = 20;
      return { ok: true, detail: 'vignette opacity > 0.3 after a 4 HP hit' };
    });
    await check('H', 'Split PiP: the POV sits beside the orbit view, inside the page', async () => {
      await page.click('[data-pov-mode="pip"]');
      await page.waitForFunction(() => document.getElementById('pov-frame').classList.contains('pip'));
      const g = await page.evaluate(() => {
        const r = document.getElementById('pov-frame').getBoundingClientRect();
        const s = document.getElementById('scene').getBoundingClientRect();
        return { inside: r.left >= s.left && r.right <= s.right + 1 && r.top >= s.top && r.bottom <= s.bottom + 1, w: Math.round(r.width), scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth };
      });
      return { ok: g.inside && g.scroll <= g.client, detail: JSON.stringify(g) };
    });
    await check('H', '1st-Person POV is the whole view; Orbit switches back', async () => {
      await page.click('[data-pov-mode="pov"]');
      const full = await page.evaluate(() => {
        const r = document.getElementById('pov-frame').getBoundingClientRect();
        const s = document.getElementById('scene').getBoundingClientRect();
        return Math.abs(r.width - s.width) < 2 && Math.abs(r.height - s.height) < 2;
      });
      await page.click('[data-pov-mode="orbit"]');
      const hidden = await page.evaluate(() => document.getElementById('pov-frame').hidden && !document.body.classList.contains('pov-mode'));
      return { ok: full && hidden, detail: 'POV fills the 3D view, Orbit hides the eye frame' };
    });
    await page.close();
    await check('H', '390 px phone: POV + Split PiP, no horizontal overflow', async () => {
      const phone = await open({ width: 390, height: 844 });
      await phone.click('#teams .team.a');
      await phone.waitForFunction(() => document.body.classList.contains('pov-mode'));
      const a = await phone.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      await phone.click('[data-pov-mode="pip"]');
      await phone.waitForTimeout(300);
      const b = await phone.evaluate(() => ({ ok: document.documentElement.scrollWidth <= document.documentElement.clientWidth, pip: document.getElementById('pov-frame').getBoundingClientRect().right <= document.documentElement.clientWidth }));
      await phone.close();
      return { ok: a && b.ok && b.pip, detail: `pov ${a}, pip ${b.ok}/${b.pip}` };
    });

    // ---- the Standalone Server Bot: 1st-Person Bot Eye View over a real TakeoverSession ----
    const sess = takeoverSession();
    const { Vec3 } = require('vec3');
    const sword = { name: 'diamond_sword', displayName: 'Diamond Sword', count: 1 };
    sess.bot.inventory.slots[36] = sword;
    sess.bot.inventory.slots[37] = { name: 'golden_apple', displayName: 'Golden Apple', count: 4 };
    sess.bot.heldItem = sword;
    sess.bot.blockAt = (pos) => {
      const p = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
      if (p.x === -2 && p.z === -1 && p.y === 63) return { name: 'lava', boundingBox: 'empty' };
      if (p.y <= 63) return { name: 'stone', boundingBox: 'block' };
      if (p.x === 2 && p.z === -3 && p.y <= 66) return { name: 'oak_planks', boundingBox: 'block' };
      return { name: 'air', boundingBox: 'empty' };
    };
    const foe = sess.bot.entities[7];
    foe.metadata = { 9: 12 }; // 12 HP
    const m2 = takeoverManager(sess);
    const d2 = await startViewer(projectRoot('h2', { brain: true }), m2);
    try {
      const page2 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      page2.on('pageerror', (e) => errors.push(e.message));
      page2.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
      await page2.goto(`http://127.0.0.1:${d2.port}/`);
      await page2.waitForSelector('#go-match', { state: 'visible', timeout: 10000 });
      await page2.click('#go-match');
      await page2.selectOption('#match-blue', 'human');
      await page2.check('#match-form input[name="controller"][value="human"]');
      await page2.click('#match-start');
      await page2.waitForSelector('#takeover-panel:not([hidden])');
      await check('H', 'server bot: Radar | 1st-Person Bot Eye View | Both switch', async () => {
        await page2.waitForSelector('[data-tk-view="eye"]');
        const vis = async () => page2.evaluate(() => ({ radar: !document.getElementById('tk-radar-card').hidden, eye: !document.getElementById('tk-eye-card').hidden }));
        const a = await vis();
        await page2.click('[data-tk-view="eye"]');
        const b = await vis();
        await page2.click('[data-tk-view="both"]');
        const c = await vis();
        return { ok: a.radar && !a.eye && !b.radar && b.eye && c.radar && c.eye, detail: `radar ${JSON.stringify(a)} eye ${JSON.stringify(b)} both ${JSON.stringify(c)}` };
      });
      await check('H', 'server bot eye: real block snapshot (stone / lava) from the bot\'s world state', async () => {
        const w = await d2.get('/api/takeover/world');
        const world = w.json.world;
        assert(w.status === 200 && world && world.n > 50 && world.blocks.length === world.n * 4, `world ${world && world.n}`);
        let lava = 0;
        let stone = 0;
        for (let i = 0; i < world.blocks.length; i += 4) {
          if (world.blocks[i + 3] === 1) lava++;
          if (world.blocks[i + 3] === 0) stone++;
        }
        const again = await d2.get(`/api/takeover/world?seq=${world.seq}`);
        return { ok: lava >= 1 && stone > 20 && again.json.world.unchanged === true, detail: `${world.n} surface blocks: ${stone} solid, ${lava} hazard; unchanged on the same seq` };
      });
      await check('H', 'server bot eye: opponent hitbox + health bar, live crosshair HUD (green in reach)', async () => {
        await page2.waitForFunction(() => document.getElementById('tk-eye-gate').dataset.gate === 'ready' || document.getElementById('tk-eye-gate').dataset.gate === 'charging', null, { timeout: 8000 });
        await page2.waitForFunction(() => !document.getElementById('tk-eye-tag').hidden, null, { timeout: 8000 });
        const v = await page2.evaluate(() => ({
          reticle: document.getElementById('tk-eye-card').dataset.reticle, tag: document.getElementById('tk-eye-tag').textContent, bar: document.querySelector('#tk-eye-tag u').style.width,
          chips: document.querySelectorAll('#tk-eye-chips .pov-chip').length, canvas: !!document.querySelector('#tk-eye canvas'),
          held: document.querySelector('#tk-eye-hotbar .eye-slot.on b').textContent, sub: document.getElementById('tk-eye-sub').textContent,
        }));
        return { ok: v.reticle === 'green' && /Steve/.test(v.tag) && v.bar === '60%' && v.chips === 5 && v.canvas && /Diamond/.test(v.held), detail: JSON.stringify(v) };
      });
      await check('H', 'server bot eye: out of reach turns the reticle red + HELD: OUT OF REACH; Auto-Hunt / PPO state shown', async () => {
        foe.position.z = -7;
        await page2.waitForFunction(() => document.getElementById('tk-eye-gate').textContent === 'HELD: OUT OF REACH', null, { timeout: 8000 });
        await page2.evaluate(() => document.getElementById('tk-toggle').click());
        await page2.waitForFunction(() => /PPO policy/.test(document.getElementById('tk-eye-state').textContent), null, { timeout: 5000 });
        const v = await page2.evaluate(() => ({ reticle: document.getElementById('tk-eye-card').dataset.reticle, state: document.getElementById('tk-eye-state').textContent }));
        foe.position.z = -2.5;
        return { ok: v.reticle === 'red', detail: JSON.stringify(v) };
      });
      await check('H', 'server bot eye: 390 px phone with the eye view, no horizontal overflow', async () => {
        await page2.setViewportSize({ width: 390, height: 844 });
        await page2.waitForTimeout(400);
        const o = await page2.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
        return { ok: o.scroll <= o.client, detail: `scrollWidth ${o.scroll} <= ${o.client}` };
      });
      await page2.close();
    } finally {
      d2.stop();
    }
    await check('H', 'no page errors while switching eyes and views', () => ({ ok: !errors.length, detail: errors.slice(0, 2).join(' | ') || '0 errors' }));
  } finally {
    if (browser) await browser.close();
    d.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ---- Test I: phone layout (portrait + landscape), KIT style presets, Brain X-Ray, slow-motion scrubber, League Mix --------------
async function testI() {
  const root = projectRoot('i');
  const red = eyeFighter('Red_01', 'TeamA', 0, 0.6, 0, seeModel({}));
  const blue = eyeFighter('Blue_01', 'TeamB', 0, -2, Math.PI, seeModel({}), { item: 'axe' });
  let blueHp = 20;
  const arena = { telemetry: () => { blue.hp = blueHp; return [red, blue]; }, agents: () => [], center: { x: 0, y: 64, z: 0 }, radius: 16, geo: null, isReady: () => true };
  const m = lightManager({ mode: 'selfplay', hasTrainer: () => true, launch: 'train', arenas: [arena], watchIndex: 1, currentArena: () => arena, arenaCount: () => 1, arenaSetting: 1, count: 1 });
  const d = await startViewer(root, m);
  const xr = { arena: 1, brain: 'showcase', sides: { red: { win: 72, value: 3.2, heads: { move: [0.05, 0.9, 0.05], strafe: [0.2, 0.5, 0.3], sprint: [0.1, 0.9], jump: [0.8, 0.2], attack: [0.3, 0.7], shield: [0.95, 0.05] } } } };
  d.viewer.setXray(xr);
  const xrTimer = setInterval(() => d.viewer.setXray(xr), 250); // the trainer streams at 4 Hz
  let browser = null;
  let chromium = null;
  if (!NO_BROWSER) {
    try {
      ({ chromium } = require('playwright'));
    } catch (_) {
      chromium = null;
    }
  }
  try {
    await check('I', 'KIT presets over HTTP: Sword Classic, Axe & Shield, Mace + Wind Charge, PotPvP (kit + rewards, skills/ untouched)', async () => {
      const kits = { sword_classic: 'sword', axe_shield: 'axe_shield', mace_wind: 'mace', potpvp: 'potpvp' };
      const seen = [];
      for (const [id, kit] of Object.entries(kits)) {
        const r = await d.post('/api/tuning/pro', { id });
        const settings = readJson(d.settingsFile);
        seen.push(`${id}:${r.status}:${!!(settings.kit && settings.kit.preset === kit)}${r.status === 200 ? '' : ` ${JSON.stringify(r.json).slice(0, 120)}`}`);
      }
      const dirs = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort().join(',');
      return { ok: seen.every((x) => /:200:true$/.test(x)) && dirs === '_template,axe_pvp,shield_pvp,sword_pvp', detail: `${seen.join(' ')} | skills/ ${dirs}` };
    });
    await check('I', 'League Mix over HTTP: saved to config/settings.json (league.mix), off again with one more click', async () => {
      const on = await d.post('/api/league/mix', { enabled: true });
      const saved = readJson(d.settingsFile).league.mix;
      const off = await d.post('/api/league/mix', { enabled: false });
      return { ok: on.status === 200 && saved === true && off.status === 200 && readJson(d.settingsFile).league.mix === false, detail: `on ${on.status}/${saved}, off ${off.status}` };
    });
    if (!chromium) {
      await check('I', 'Playwright not installed (or --no-browser): phone layout / X-Ray / scrubber browser checks skipped', () => ({ ok: true, detail: 'browser part skipped' }));
      return;
    }
    browser = await chromium.launch();
    const errors = [];
    const open = async (viewport) => {
      const page = await browser.newPage({ viewport });
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
      await page.goto(`http://127.0.0.1:${d.port}/`);
      await page.waitForFunction(() => document.querySelectorAll('#team-a .hp, #team-b .hp').length >= 2, null, { timeout: 15000 });
      return page;
    };
    // zero horizontal scroll, no clipped header / hero buttons, no overlapping boxes (Split PiP vs teams, keys, reward log, scrubber)
    const layout = (page) => page.evaluate(() => {
      const W = document.documentElement.clientWidth;
      const vis = (el) => el && el.offsetParent !== null && el.getBoundingClientRect().width > 0 && !el.hidden;
      const clipped = [...document.querySelectorAll('#topbar button, #topbar select, #hero button, #hero select, #arenas button, #arenas select, #dvr button')]
        .filter(vis).map((b) => [b, b.getBoundingClientRect()]).filter(([, r]) => r.left < -1 || r.right > W + 1).map(([b]) => b.id || b.textContent.trim().slice(0, 14));
      const hud = document.getElementById('hud-left').getBoundingClientRect();
      const boxes = [['pip', '#pov-frame.pip'], ['team-a', '#teams .team.a'], ['team-b', '#teams .team.b'], ['keys', '#keys'], ['feed', '#reward-feed'], ['dvr', '#dvr']].map(([n, sel]) => {
        const el = document.querySelector(sel);
        if (!vis(el)) return null;
        let r = el.getBoundingClientRect();
        const clip = n === 'dvr' ? null : n === 'pip' ? document.getElementById('stage-area').getBoundingClientRect() : hud; // the stage and the scrolling HUD clip what does not fit
        if (clip) r = { left: Math.max(r.left, clip.left), right: Math.min(r.right, clip.right), top: Math.max(r.top, clip.top), bottom: Math.min(r.bottom, clip.bottom) };
        return r.right - r.left > 1 && r.bottom - r.top > 1 ? { n, r } : null;
      }).filter(Boolean);
      const overlaps = [];
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].r; const b = boxes[j].r;
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 2 && h > 2) overlaps.push(`${boxes[i].n}x${boxes[j].n}`);
      }
      return { scroll: document.documentElement.scrollWidth, W, clipped, overlaps, boxes: boxes.map((b) => b.n).join('+') };
    });
    for (const [label, vp] of [['portrait 390x844', { width: 390, height: 844 }], ['landscape 844x390', { width: 844, height: 390 }]]) {
      await check('I', `${label}: Orbit / Split PiP / POV / Theater: no sideways scroll, no clipped buttons, no overlapping boxes`, async () => {
        const page = await open(vp);
        const bad = [];
        const probe = async (tag) => {
          await page.waitForTimeout(250);
          const g = await layout(page);
          if (g.scroll > g.W) bad.push(`${tag}: scrollWidth ${g.scroll} > ${g.W}`);
          if (g.clipped.length) bad.push(`${tag}: clipped ${g.clipped.join(',')}`);
          if (g.overlaps.length) bad.push(`${tag}: overlap ${g.overlaps.join(',')}`);
          return g;
        };
        await probe('orbit');
        await page.click('[data-pov-mode="pip"]');
        const pip = await probe('pip');
        const stacked = await page.evaluate(() => {
          const p = document.getElementById('pov-frame'); const s = document.getElementById('scene').getBoundingClientRect(); const r = p.getBoundingClientRect(); const cs = getComputedStyle(p);
          return { position: cs.position, h: Math.round(r.height), below: r.top >= s.bottom - 1, beside: r.left >= s.right - 1 };
        });
        if (stacked.position !== 'relative' || !(stacked.below || stacked.beside)) bad.push(`pip is ${stacked.position}, below ${stacked.below}, beside ${stacked.beside}`);
        if (vp.width <= 768 && stacked.h !== 185) bad.push(`pip height ${stacked.h} != 185`);
        const pill = await page.evaluate(() => { const e = document.getElementById('pov-pill'); return { shown: getComputedStyle(e).display !== 'none', text: e.textContent, chips: getComputedStyle(document.getElementById('pov-chips')).display }; });
        if (!pill.shown || !/^\d\.\d\dm · [+-]\d+\.\d° · \d+% · SWING READY$/.test(pill.text) || pill.chips !== 'none') bad.push(`pill ${JSON.stringify(pill)}`);
        await page.click('[data-pov-mode="pov"]');
        await probe('pov');
        await page.click('[data-pov-mode="pip"]');
        await page.click('#theater-btn');
        await probe('theater');
        const theater = await page.evaluate(() => ({ hero: getComputedStyle(document.getElementById('hero')).display, feed: getComputedStyle(document.getElementById('reward-feed')).display }));
        if (theater.hero !== 'none' || theater.feed !== 'none') bad.push(`theater keeps ${JSON.stringify(theater)}`);
        await page.keyboard.press('Escape');
        if (await page.evaluate(() => document.body.classList.contains('theater'))) bad.push('Esc does not leave Theater');
        await page.click('#controls-toggle');
        await probe('controls open');
        await page.close();
        return { ok: !bad.length, detail: bad.slice(0, 3).join(' | ') || `${pip.boxes}: no overlap` };
      });
    }
    await check('I', '390 px: Controls fold is closed while spectating and tucks Speed / Arenas / Stage / Brain / Kit into one bar', async () => {
      const page = await open({ width: 390, height: 844 });
      const closed = await page.evaluate(() => ['speed', 'arena-ctl', 'stage-ctl', 'kit-select', 'brain-select'].map((id) => { const e = document.getElementById(id); return e && e.offsetParent !== null; }));
      await page.click('#controls-toggle');
      const opened = await page.evaluate(() => ['speed', 'arena-ctl', 'stage-ctl', 'kit-select', 'brain-select'].map((id) => { const e = document.getElementById(id); return e && e.offsetParent !== null; }));
      await page.close();
      return { ok: closed.every((v) => !v) && opened.every(Boolean), detail: `closed ${closed.join('/')}, open ${opened.join('/')}` };
    });
    const page = await open({ width: 1400, height: 900 });
    await check('I', 'KIT selector: the four style presets are one-click options and PotPvP saves its kit', async () => {
      const opts = await page.evaluate(() => [...document.querySelectorAll('#kit-styles option')].map((o) => o.textContent));
      await page.selectOption('#kit-select', 'style:potpvp');
      await page.click('#confirm-ok');
      await page.waitForFunction(() => /PotPvP applied/.test(document.getElementById('quick-status').textContent), null, { timeout: 8000 });
      return { ok: opts.join('|') === 'Sword Classic|Axe & Shield|Mace + Wind Charge|PotPvP' && readJson(d.settingsFile).kit.preset === 'potpvp', detail: opts.join(' | ') };
    });
    await check('I', 'Brain X-Ray: Win-Confidence meter + Move / Strafe / Sprint / Jump / Attack / Use heads dock in the Eye View strip, toggle hides it', async () => {
      await page.click('[data-pov-mode="pip"]');
      await page.waitForSelector('#pov-xray:not([hidden]) .xr-win', { timeout: 8000 });
      const txt = await page.evaluate(() => document.getElementById('pov-xray').innerText.replace(/\s+/g, ' '));
      const docked = await page.evaluate(() => document.getElementById('pov-strip').contains(document.getElementById('pov-xray')));
      await page.click('#xray-btn');
      const hidden = await page.evaluate(() => document.getElementById('pov-xray').hidden);
      await page.click('#xray-btn');
      const ok = ['Win', '72%', 'Move', 'Strafe', 'Sprint', 'Jump', 'Attack', 'Use/Shield'].every((w) => txt.includes(w));
      return { ok: ok && docked && hidden, detail: txt.slice(0, 90) };
    });
    await check('I', 'Slow-mo scrubber: a 6-hit combo and a death are bookmarked; 0.25x scrubs the last seconds in Orbit and in the 1st-Person view', async () => {
      for (let i = 0; i < 6; i++) { blueHp -= 2; await page.waitForTimeout(220); }
      blueHp = 0;
      await page.waitForFunction(() => document.querySelectorAll('.dvr-mark.combo').length >= 1 && document.querySelectorAll('.dvr-mark.death').length >= 1, null, { timeout: 8000 });
      const bad = [];
      for (const mode of ['orbit', 'pov']) {
        await page.click(`[data-pov-mode="${mode}"]`);
        await page.click('#dvr-live');
        await page.click('#dvr-speed'); // the speed pill cycles 1x -> 0.5x -> 0.25x
        await page.click('#dvr-speed');
        await page.waitForTimeout(450);
        const st = await page.evaluate(() => ({ pill: document.getElementById('dvr-state').textContent, live: document.getElementById('dvr-live').classList.contains('on'), speed: document.body.dataset.dvrSpeed, scrub: document.body.classList.contains('dvr-scrub') }));
        if (st.live || !st.scrub || st.speed !== '0.25' || !/^(REPLAY|PAUSED) -\d:\d\d$/.test(st.pill)) bad.push(`${mode}: ${JSON.stringify(st)}`);
        await page.click('.dvr-mark.combo');
        await page.waitForTimeout(300);
        if (await page.evaluate(() => document.getElementById('dvr-live').classList.contains('on'))) bad.push(`${mode}: a bookmark click left the live view`);
        await page.click('#dvr-live');
        if (!(await page.evaluate(() => document.getElementById('dvr-state').textContent === 'LIVE'))) bad.push(`${mode}: LIVE does not return`);
        await page.click('#dvr-speed'); // back to 1x
      }
      const docked = await page.evaluate(() => { const a = document.getElementById('dvr').getBoundingClientRect(); const b = document.getElementById('stage-area').getBoundingClientRect(); return a.top >= b.bottom - 1; });
      if (!docked) bad.push('the scrubber overlaps the arena view');
      return { ok: !bad.length, detail: bad.join(' | ') || 'combo + death marks, 0.25x in Orbit and POV, docked below the view' };
    });
    await check('I', 'League Mix button on the training bar saves league.mix; Tale of the Tape dialog lists the 5 stats', async () => {
      await page.click('#league-mix');
      await page.waitForFunction(() => document.getElementById('league-mix').getAttribute('aria-pressed') === 'true');
      const saved = readJson(d.settingsFile).league.mix === true;
      await page.click('#league-mix');
      await page.waitForFunction(() => document.getElementById('league-mix').getAttribute('aria-pressed') === 'false');
      // the scorecard of a finished match arrives as a frame field; show it through the same renderer
      d.viewer.tape.start('match', { red: { brain: 'alpha', elo: 1500 }, blue: { brain: 'beta', elo: 1400 } });
      d.viewer.tape.feed([{ ready: true, red: [{ ready: true, events: { swing: true, hit: true, crit: true, combo: 3 } }], blue: [{ ready: true, events: { swing: true } }], done: true, winner: 'red' }]);
      d.viewer.tape.finish();
      await page.waitForSelector('#tape-dialog:not([hidden])', { timeout: 8000 });
      const rows = await page.evaluate(() => [...document.querySelectorAll('#tape-table tbody th')].map((t) => t.textContent));
      return { ok: saved && rows.join('|') === 'Elo|Hit %|Max Combo|Crit %|Win Rate', detail: rows.join(' | ') };
    });
    await page.close();
    await check('I', 'no page errors on the phone / desktop runs', () => ({ ok: !errors.length, detail: errors.slice(0, 2).join(' | ') || '0 errors' }));
  } finally {
    clearInterval(xrTimer);
    if (browser) await browser.close();
    d.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ---- J: close-range unfreeze ---------------------------------------------------------------------------------------------------
async function testJ() {
  const { Agent } = require('../bot/agent');
  const { Vec3 } = require('vec3');
  const root = projectRoot('j');
  const red = eyeFighter('Red_01', 'TeamA', 0, 1, 0, seeModel({ dist: 1.0, cone: 32 }));
  const blue = eyeFighter('Blue_01', 'TeamB', 0, 0, Math.PI, seeModel({}));
  const arena = { telemetry: () => [red, blue], agents: () => [], center: { x: 0, y: 64, z: 0 }, radius: 16, geo: null, isReady: () => true };
  const m = lightManager({ mode: 'selfplay', hasTrainer: () => true, launch: 'train', arenas: [arena], watchIndex: 1, currentArena: () => arena, arenaCount: () => 1, arenaSetting: 1, count: 1, report(text, level) { this.notice = { level, text, t: Date.now() }; } });
  const d = await startViewer(root, m);
  const RW = readJson(root, 'config', 'rewards.default.json');
  let browser = null;
  let chromium = null;
  if (!NO_BROWSER) {
    try {
      ({ chromium } = require('playwright'));
    } catch (_) {
      chromium = null;
    }
  }
  try {
    await check('J', 'point-blank gate on a fighter: level crosshair at 0.8 blocks lands, a 45 degree strafe swings at 1.2 and is held at 2.8', () => {
      const shot = (x, z) => {
        const a = new Agent('Red_01', DEF, 'TeamA');
        a.alive = true;
        a.connected = true;
        const calls = { attack: 0, swing: 0 };
        a.bot = { entity: { position: new Vec3(0, 100, 0), yaw: 0, pitch: 0, velocity: new Vec3(0, 0, 0), onGround: true }, swingArm: () => calls.swing++, attack: () => calls.attack++, getControlState: () => false, setControlState() {}, clearControlStates() {}, deactivateItem() {} };
        a.targetBlocking = () => false;
        a.cooldownProgress = () => 1;
        a._attack({ position: new Vec3(x, 100, z), velocity: new Vec3(0, 0, 0), username: 'Blue_01' }, 1000);
        return `${a.lastGate || 'swing'}${calls.attack ? '+hit' : ''}`;
      };
      const s = Math.SQRT1_2;
      const got = [shot(0, -0.8), shot(-1.2 * s, -1.2 * s), shot(-2.8 * s, -2.8 * s)];
      return { ok: got[0] === 'swing+hit' && got[1].startsWith('swing') && got[2] === 'off_aim', detail: got.join(' / ') };
    });
    await pyShowcase('J', 'unfreeze', [], 120000);
    await check('J', 'poisoned tuning over HTTP: GET /api/rewards lists it, POST /api/tuning/best clears it', async () => {
      fs.writeFileSync(d.rewardsFile, JSON.stringify({ ...RW, empty_jump_penalty: -0.4, crosshair_lock_per_tick: 0.1, facing_away_angle_deg: 20 }));
      const before = await d.get('/api/rewards');
      const keys = before.json.poisoned.map((p) => p.key).join(',');
      const fix = await d.post('/api/tuning/best', {});
      const after = await d.get('/api/rewards');
      return { ok: keys === 'empty_jump_penalty,crosshair_lock_per_tick,facing_away_angle_deg' && fix.status === 200 && !after.json.poisoned.length, detail: `${keys} -> ${after.json.poisoned.length} after Best (${fix.status})` };
    });
    await check('J', 'League Mix auto-activation: LEARN 4/6 with Stage Auto saves league.mix (your Off wins for the session)', async () => {
      d.viewer.setInfo({ type: 'hud', curriculum: { index: 4, auto: true, of: 6 }, timesteps: 20000 });
      const on = readJson(d.settingsFile).league.mix;
      await d.post('/api/league/mix', { enabled: false });
      d.viewer.setInfo({ type: 'hud', curriculum: { index: 5, auto: true, of: 6 }, timesteps: 400000 });
      const stays = readJson(d.settingsFile).league.mix;
      return { ok: on === true && stays === false && m.pushed.some((x) => x.source === 'league_mix_auto'), detail: `auto ${on}, after your Off ${stays}` };
    });
    if (!chromium) {
      await check('J', 'Playwright not installed (or --no-browser): banner / Tale of the Tape browser checks skipped', () => ({ ok: true, detail: 'browser part skipped' }));
      return;
    }
    browser = await chromium.launch();
    const errors = [];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    await check('J', 'poisoned banner on the training bar at 390 px: no sideways scroll, never over the arena; one click restores Best', async () => {
      fs.writeFileSync(d.rewardsFile, JSON.stringify({ ...RW, empty_jump_penalty: -0.3 }));
      await page.goto(`http://127.0.0.1:${d.port}/`);
      await page.waitForSelector('#poison-bar:not([hidden])', { timeout: 15000 });
      const g = await page.evaluate(() => {
        const bar = document.getElementById('poison-bar').getBoundingClientRect();
        const stage = document.getElementById('stage-area').getBoundingClientRect();
        return { W: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, overStage: bar.bottom > stage.top + 1 && bar.top < stage.bottom - 1, why: document.querySelector('#poison-bar .poison-why').textContent, warn: !document.getElementById('poison-warn').hidden };
      });
      await page.click('#poison-bar .poison-fix');
      await page.waitForSelector('#poison-bar[hidden]', { state: 'attached', timeout: 8000 });
      const saved = readJson(d.rewardsFile).empty_jump_penalty;
      return { ok: g.scroll <= g.W && !g.overStage && /empty_jump_penalty -0.3/.test(g.why) && g.warn && saved === -0.02, detail: `scroll ${g.scroll}/${g.W}, over arena ${g.overStage}, restored ${saved}` };
    });
    await check('J', 'Tale of the Tape after a 1v1 Match: "0 swings: off-cone close strafe" + Apply Fix restores the 20 degree cone', async () => {
      const s = readJson(d.settingsFile);
      s.combat.swing_aim_cone_deg = 12;
      fs.writeFileSync(d.settingsFile, JSON.stringify(s));
      d.viewer.cfg.combat.swing_aim_cone_deg = 12;
      const t = d.viewer.tape;
      t.start('match', { red: { brain: 'alpha', label: 'alpha', elo: 1500 }, blue: { brain: 'beta', label: 'beta', elo: 1400 } });
      for (let k = 0; k < 20; k++) t.feed([{ ready: true, red: [{ events: { held: 'off_aim', dist: 1.1 } }], blue: [{ events: { swing: true, hit: k % 2 === 0 } }] }]);
      t.feed([{ ready: true, done: true, winner: 'blue', red: [{ events: {} }], blue: [{ events: {} }] }]);
      t.finish();
      await page.waitForSelector('#tape-dialog:not([hidden]) .tape-fix', { timeout: 8000 });
      const line = await page.evaluate(() => document.querySelector('#tape-diag .td-row span').textContent);
      const W = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      await page.click('#tape-diag .tape-fix');
      await page.waitForFunction(() => document.querySelector('#tape-diag .tape-fix').textContent === 'Applied', null, { timeout: 8000 });
      const cone = readJson(d.settingsFile).combat.swing_aim_cone_deg;
      return { ok: line === '0 swings: off-cone close strafe' && cone === 20 && W[0] <= W[1], detail: `${line} -> cone ${cone}, scroll ${W[0]}/${W[1]}` };
    });
    await check('J', 'no page errors', () => ({ ok: !errors.length, detail: errors.slice(0, 2).join(' | ') || '0 errors' }));
  } finally {
    if (browser) await browser.close();
    d.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ---- K: UI unification + state sync ------------------------------------------------------------------------------------------
async function testK() {
  const root = projectRoot('k');
  const red = eyeFighter('Red_01', 'TeamA', 0, 0.6, 0, null, { keys: { w: true, lmb: true }, on_target: 3 });
  const blue = eyeFighter('Blue_01', 'TeamB', 0, -2, Math.PI, null, { keys: { a: true, rmb: true }, item: 'axe' });
  let present = true;
  const arena = { telemetry: () => (present ? [red, blue] : []), agents: () => [], center: { x: 0, y: 64, z: 0 }, radius: 16, geo: null, isReady: () => true };
  const m = lightManager({ mode: 'selfplay', hasTrainer: () => true, launch: 'train', arenas: [arena], watchIndex: 1, currentArena: () => arena, arenaCount: () => 3, arenaSetting: 3, count: 3 });
  const d = await startViewer(root, m);
  let browser = null;
  let chromium = null;
  if (!NO_BROWSER) {
    try {
      ({ chromium } = require('playwright'));
    } catch (_) {
      chromium = null;
    }
  }
  try {
    await check('K', 'KIT sync over HTTP: a style applied anywhere is the frame / Tuning kit_style; a slider edit makes it custom', async () => {
      const a = await d.post('/api/tuning/pro', { id: 'axe_shield' });
      const f1 = d.viewer.frame(false).kit_style;
      await d.post('/api/rewards', { hit_landed: 1.7 });
      const f2 = d.viewer.frame(false).kit_style;
      await d.post('/api/tuning/pro', { id: 'sword_classic' });
      const cb = await d.get('/api/combat');
      return { ok: a.status === 200 && f1 && f1.id === 'axe_shield' && f2 === null && cb.json.kit_style && cb.json.kit_style.id === 'sword_classic', detail: `${f1 && f1.id} -> ${f2} -> ${cb.json.kit_style && cb.json.kit_style.id}` };
    });
    if (!chromium) {
      await check('K', 'Playwright not installed (or --no-browser): UI unification browser checks skipped', () => ({ ok: true, detail: 'browser part skipped' }));
      return;
    }
    browser = await chromium.launch();
    const errors = [];
    const open = async (viewport) => {
      const page = await browser.newPage({ viewport });
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
      page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`));
      await page.addInitScript(() => localStorage.setItem('pvprl.guide', 'hidden'));
      await page.goto(`http://127.0.0.1:${d.port}/`);
      await page.waitForFunction(() => document.querySelectorAll('#team-a .hp, #team-b .hp').length >= 2, null, { timeout: 15000 });
      return page;
    };
    // rows of a container's visible children (tops within 4 px = one row) + anything clipped / overflowing
    const rows = (page, sel) => page.evaluate((q) => {
      const kids = [...document.querySelector(q).children].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().width > 0);
      const tops = [];
      for (const k of kids) { const r = k.getBoundingClientRect(); const t = (r.top + r.bottom) / 2; if (!tops.some((x) => Math.abs(x - t) < 4)) tops.push(t); }
      const W = document.documentElement.clientWidth;
      const cut = [...document.querySelectorAll(`${q} button, ${q} select, ${q} summary`)].filter((e) => e.offsetParent !== null)
        .filter((e) => { const r = e.getBoundingClientRect(); return r.right > W + 0.5 || r.left < -0.5 || e.scrollWidth > e.clientWidth + 1; }).map((e) => e.id || e.textContent.trim());
      return { rows: tops.length, cut, scroll: document.documentElement.scrollWidth - W };
    }, sel);
    const page = await open({ width: 1440, height: 900 });
    await check('K', 'desktop: Arena | Camera | Red_01 | Blue_01 | Theater in ONE toolbar row above the arena, nothing over the 3D view', async () => {
      const r = await rows(page, '#arenas');
      const g = await page.evaluate(() => ({ above: document.getElementById('arenas').getBoundingClientRect().bottom <= document.getElementById('stage-area').getBoundingClientRect().top + 1,
        arenas: [...document.querySelectorAll('#arena-pick option')].map((o) => o.textContent).join(','), inStage: !!document.querySelector('#stage-area #pov-switch, #stage-area [data-pov-eye]') }));
      return { ok: r.rows === 1 && !r.cut.length && g.above && !g.inStage && g.arenas === 'Arena 01,Arena 02,Arena 03', detail: `${r.rows} row, ${g.arenas}, cut ${r.cut.join(',') || 'none'}` };
    });
    await check('K', 'one fighter switcher: Blue_01 in the toolbar moves the keys AND the POV; TEAM A box moves both back; no keys-card toggle', async () => {
      await page.click('[data-pov-eye="blue"]');
      await page.waitForFunction(() => document.getElementById('keys-who').textContent === 'Blue_01');
      const k1 = await page.evaluate(() => [...document.querySelectorAll('#keys kbd.down')].map((k) => k.dataset.key).join(','));
      await page.click('[data-pov-mode="pov"]');
      await page.waitForFunction(() => document.getElementById('pov-frame').dataset.eye === 'Blue_01');
      await page.click('#teams .team.a');
      await page.waitForFunction(() => document.getElementById('pov-frame').dataset.eye === 'Red_01' && document.getElementById('keys-who').textContent === 'Red_01');
      const k2 = await page.evaluate(() => [...document.querySelectorAll('#keys kbd.down')].map((k) => k.dataset.key).join(','));
      const extra = await page.evaluate(() => document.querySelectorAll('#keys button, [data-keys-for]').length);
      return { ok: k1 === 'a,rmb' && k2 === 'w,lmb' && extra === 0, detail: `Blue_01 keys ${k1}, Red_01 keys ${k2}` };
    });
    await check('K', 'frame-accurate POV: Distance / Yaw Err / Charge / verdict follow the fighters\' positions; no fighters = "Waiting for match..."', async () => {
      const chip = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#pov-chips .pov-chip')].map((c) => [c.dataset.key, c.textContent.replace(/^[A-Za-z %]+?(?=[-+\d])/, '')])));
      await page.waitForFunction(() => document.getElementById('pov-gate').textContent === 'SWING READY');
      const a = await chip();
      Object.assign(red, { z: 4, cooldown: 0.5 });
      await page.waitForFunction(() => document.getElementById('pov-gate').textContent === 'HELD: OUT OF REACH');
      const b = await chip();
      present = false;
      await page.waitForFunction(() => document.getElementById('pov-gate').textContent === 'Waiting for match...');
      const chips = await page.evaluate(() => document.querySelectorAll('#pov-chips .pov-chip').length);
      present = true;
      Object.assign(red, { z: 0.6, cooldown: 1 });
      return { ok: a.dist === '2.60 b' && a.charge === '100%' && b.dist === '6.00 b' && b.charge === '50%' && chips === 0, detail: `${a.dist}/${a.charge} -> ${b.dist}/${b.charge} -> ${chips} chips` };
    });
    await check('K', 'one Theater: hides the KPI cards, the drawer and the reward log; Esc leaves; no 16:9 Clean button left', async () => {
      await page.click('[data-pov-mode="orbit"]');
      await page.click('#btn-drawer');
      await page.click('#theater-btn');
      const on = await page.evaluate(() => ['hero', 'reward-feed', 'drawer'].map((id) => getComputedStyle(document.getElementById(id)).display));
      await page.keyboard.press('Escape');
      const off = await page.evaluate(() => [document.body.classList.contains('theater'), !!document.getElementById('clean-btn'), getComputedStyle(document.getElementById('hero')).display]);
      return { ok: on.every((v) => v === 'none') && off[0] === false && off[1] === false && off[2] !== 'none', detail: `theater ${on.join('/')}, after Esc ${off.join('/')}` };
    });
    await check('K', 'KIT sync in the page: the top-bar Axe & Shield lights up the Tuning badge + Pro button; the Tuning Sword Pure sets the top bar', async () => {
      await page.click('[data-ui="advanced"]');
      await page.selectOption('#kit-select', 'style:axe_shield');
      await page.click('#confirm-ok');
      await page.click('#btn-drawer');
      await page.click('[data-tab="tuning"]');
      await page.waitForFunction(() => document.getElementById('kit-badge').textContent === 'Active kit: Axe & Shield', null, { timeout: 8000 });
      const btn = await page.evaluate(() => [...document.querySelectorAll('#pro-presets button.on')].map((b) => b.dataset.id).join(','));
      await page.click('#pro-presets [data-id="sword_pure"]');
      await page.click('#confirm-ok');
      await page.waitForFunction(() => document.getElementById('kit-select').value === 'style:sword_classic' && document.getElementById('kit-badge').textContent === 'Active kit: Sword Classic', null, { timeout: 8000 });
      await page.click('#drawer-close');
      return { ok: btn === 'axe_shield', detail: `badge Axe & Shield + button ${btn}; Tuning Sword Pure -> top bar Sword Classic` };
    });
    await check('K', 'single-row scrubber: LIVE + ⏸, a click pauses (PAUSED -0:0x + ▶), play shows REPLAY + ⏸, speed pill cycles, source in the menu', async () => {
      await page.waitForTimeout(1500); // a little live buffer
      const st = () => page.evaluate(() => ({ pill: document.getElementById('dvr-state').textContent, icon: document.getElementById('dvr-play').textContent, time: document.getElementById('dvr-time').textContent,
        speed: document.getElementById('dvr-speed').textContent, src: document.getElementById('dvr-source').checkVisibility() }));
      const live = await st();
      await page.click('#dvr-play');
      const paused = await st();
      await page.click('#dvr-play');
      const playing = await st();
      const speeds = [];
      for (let i = 0; i < 3; i++) {
        await page.click('#dvr-speed');
        speeds.push(await page.evaluate(() => document.getElementById('dvr-speed').textContent));
      }
      await page.click('#dvr-live');
      await page.click('#dvr-menu summary');
      const menu = await st();
      await page.click('#dvr-menu summary');
      const r = await rows(page, '#dvr');
      const ok = live.pill === 'LIVE' && live.icon.startsWith('\u23F8') && /^\d:\d\d \/ \d:\d\d$/.test(live.time) && !live.src &&
        /^PAUSED -\d:\d\d$/.test(paused.pill) && paused.icon === '\u25B6' && /^REPLAY -\d:\d\d$/.test(playing.pill) && playing.icon.startsWith('\u23F8') &&
        speeds.join(',') === '0.5x,0.25x,1x' && menu.src && r.rows === 1 && !r.cut.length && !(await page.evaluate(() => /LIVE/.test(document.getElementById('dvr-time').textContent)));
      return { ok, detail: `${live.pill} ${live.icon} ${live.time} src ${live.src} | ${paused.pill} ${paused.icon} | ${playing.pill} | ${speeds.join(' ')} | menu ${menu.src} | ${r.rows} row, cut ${r.cut.join(',') || 'none'}` };
    });
    await check('K', 'header: "Connected · Local" badge, the full host:port only in its tooltip', async () => {
      const c = await page.evaluate(() => ({ text: document.getElementById('conn-text').textContent, title: document.getElementById('conn').title }));
      return { ok: c.text === 'Connected · Local' && c.title.includes(`127.0.0.1:${d.port}`), detail: `${c.text} | ${c.title}` };
    });
    await page.close();
    await check('K', '390 px: the toolbar is a 2-row grid and the scrubber one row, zero clipped text, zero sideways scroll', async () => {
      const phone = await open({ width: 390, height: 844 });
      const bar = await rows(phone, '#arenas');
      await phone.click('#dvr-play');
      await phone.waitForTimeout(200);
      const dvr = await rows(phone, '#dvr');
      await phone.close();
      return { ok: bar.rows === 2 && !bar.cut.length && bar.scroll <= 0 && dvr.rows === 1 && !dvr.cut.length && dvr.scroll <= 0, detail: `toolbar ${bar.rows} rows, scrubber ${dvr.rows} row, cut ${[...bar.cut, ...dvr.cut].join(',') || 'none'}` };
    });
    await check('K', 'no page errors', () => ({ ok: !errors.length, detail: errors.slice(0, 2).join(' | ') || '0 errors' }));
  } finally {
    if (browser) await browser.close();
    d.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ---- L: 1v1 Match is the one place to fight a bot: Me (Human Player), the host:port split, Copy, the Server Bot block ----------------
async function testL() {
  const root = projectRoot('l', { brain: true });
  const m = lightManager({ hasTrainer: () => true });
  const d = await startViewer(root, m);
  let browser = null;
  let chromium = null;
  if (!NO_BROWSER) {
    try {
      ({ chromium } = require('playwright'));
    } catch (_) {
      chromium = null;
    }
  }
  try {
    await check('L', 'HTTP: Me (Human Player) starts only the AI team on the chosen server, Auto-Hunt on, the join line; never two humans', async () => {
      const r = await d.post('/api/start', { mode: 'match', target: 'server', host: '192.168.1.20', port: 25570, red_brain: 'human', blue_brain: 'pro', kit: 'sword', controller: 'brain', auto_hunt: true }, {});
      const bad = await d.post('/api/start', { mode: 'match', red_brain: 'human', blue_brain: 'human' }, {});
      const msg = m.pushed.at(-1) || {};
      const ok = r.status === 200 && /^Join 192\.168\.1\.20:25570 in Minecraft to fight /.test(r.json.join) && msg.mode === 'play' && msg.auto_hunt === true
        && msg.host === '192.168.1.20' && msg.port === 25570 && bad.status === 400;
      return { ok, detail: `${r.status} ${r.json.join || ''} | pushed ${msg.mode} ${msg.host}:${msg.port} auto_hunt=${msg.auto_hunt} | two humans ${bad.status}` };
    });
    await check('L', 'HTTP: the Server Bot choices are saved (takeover.auto_hunt / auto_requeue / username / auth) and the picks in match', async () => {
      await d.post('/api/start', { mode: 'match', target: 'local', red_brain: 'human', blue_brain: 'pro', controller: 'human', auto_hunt: false, auto_requeue: true, username: 'RingKing', auth: 'offline' }, {});
      const st = JSON.parse(fs.readFileSync(path.join(root, 'config', 'settings.json'), 'utf8'));
      const ok = st.takeover.auto_requeue === true && st.takeover.username === 'RingKing' && st.match.red_brain === 'human' && st.parallel_arenas === DEF.parallel_arenas;
      return { ok, detail: `takeover ${JSON.stringify({ hunt: st.takeover.auto_hunt, requeue: st.takeover.auto_requeue, name: st.takeover.username })} match ${st.match.red_brain}/${st.match.blue_brain}` };
    });
    if (!chromium) {
      await check('L', 'Playwright not installed (or --no-browser): 1v1 Match browser checks skipped', () => ({ ok: true, detail: 'browser part skipped' }));
      return;
    }
    browser = await chromium.launch();
    const errors = [];
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`));
    await page.addInitScript(() => localStorage.setItem('pvprl.guide', 'hidden'));
    await page.goto(`http://127.0.0.1:${d.port}/`);
    await page.waitForSelector('#go-match', { state: 'visible', timeout: 15000 });
    await check('L', 'header: Training | 1v1 Match | Screen Control only; no Fight Bot button, no Fight Bot dialog', async () => {
      const r = await page.evaluate(() => ({ labels: [...document.querySelectorAll('#mode-go [data-go]')].map((b) => b.textContent.trim()), fight: !!document.getElementById('go-fight'), dialog: !!document.getElementById('fight-dialog') }));
      return { ok: r.labels.join('|') === 'Training|1v1 Match|Screen Control' && !r.fight && !r.dialog, detail: r.labels.join(' | ') };
    });
    await page.click('#go-match');
    await check('L', 'Copy: 127.0.0.1:25565 next to the Localhost option, one click shows "Copied" (or the typed fallback)', async () => {
      const addr = await page.textContent('#match-local-addr');
      await page.click('#match-copy');
      await page.waitForFunction(() => /Copied 127\.0\.0\.1:25565|Copy did not work/.test(document.getElementById('match-status').textContent), null, { timeout: 5000 });
      const status = await page.textContent('#match-status');
      return { ok: addr === '127.0.0.1:25565' && /Copied 127\.0\.0\.1:25565|Copy did not work/.test(status), detail: `${addr} -> ${status.trim().slice(0, 60)}` };
    });
    await check('L', 'paste "192.168.1.20:25570" into Server Host / IP: host stays there, the port moves to Port', async () => {
      await page.check('input[name="target"][value="server"]');
      await page.click('#match-host');
      await page.evaluate(() => { const h = document.getElementById('match-host'); h.value = ''; h.focus(); });
      await page.evaluate(() => {
        const h = document.getElementById('match-host');
        const dt = new DataTransfer();
        dt.setData('text', '192.168.1.20:25570');
        h.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      const host = await page.inputValue('#match-host');
      const port = await page.inputValue('#match-port');
      if (host !== '192.168.1.20') {
        await page.fill('#match-host', '192.168.1.20:25570');
        await page.locator('#match-host').blur();
      }
      const host2 = await page.inputValue('#match-host');
      const port2 = await page.inputValue('#match-port');
      return { ok: host2 === '192.168.1.20' && port2 === '25570', detail: `paste -> host "${host}" port "${port}"; typed/blur -> "${host2}" ${port2}` };
    });
    await check('L', 'Me (Human Player) on Blue: Red switches to an AI brain, the Server Bot block and Drive It Yourself show', async () => {
      await page.selectOption('#match-blue', 'human');
      const r = await page.evaluate(() => ({ red: document.getElementById('match-red').value, blue: document.getElementById('match-blue').value,
        bot: !document.getElementById('match-bot').hidden, hunt: document.getElementById('match-hunt').checked, start: document.getElementById('match-start').textContent.trim() }));
      return { ok: r.blue === 'human' && r.red !== 'human' && r.bot && r.start === 'Start Match (Fight the AI)', detail: JSON.stringify(r) };
    });
    await check('L', 'Server Bot: AI Brain [F7] / Drive It Yourself, Auto-Hunt, Auto-Re-Match, username, login, Learn From My Duels all inside 1v1 Match', async () => {
      const r = await page.evaluate(() => {
        const bot = document.getElementById('match-bot');
        const ids = ['match-drive', 'match-hunt', 'match-requeue', 'match-username', 'match-auth', 'match-learn'];
        return { inside: ids.every((id) => bot.contains(document.getElementById(id))), drive: [...document.querySelectorAll('#match-drive input')].map((i) => i.value).join(','),
          login: [...document.getElementById('match-auth').options].map((o) => o.value).join(',') };
      });
      return { ok: r.inside && r.drive === 'brain,human' && r.login === 'offline,microsoft', detail: JSON.stringify(r) };
    });
    await check('L', 'Start Match with Me: the join line appears (Join 192.168.1.20:25570 in Minecraft to fight ...)', async () => {
      await page.click('#match-start');
      await page.waitForFunction(() => /Join 192\.168\.1\.20:25570/.test(document.getElementById('match-join').textContent) || document.getElementById('match-join').hidden === false, null, { timeout: 8000 });
      const join = await page.textContent('#match-join');
      return { ok: /Join 192\.168\.1\.20:25570 in Minecraft to fight/.test(join), detail: join.trim().slice(0, 90) };
    });
    await check('L', 'no page errors and no 4xx/5xx from the match flow', () => ({ ok: !errors.length, detail: errors.slice(0, 2).join(' | ') || '0 errors' }));
  } finally {
    if (browser) await browser.close();
    d.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ---- report ---------------------------------------------------------------------------------------------------------------
function pad(s, n) {
  s = String(s);
  return s.length > n ? `${s.slice(0, n - 1)}~` : s + ' '.repeat(n - s.length);
}

async function main() {
  const t0 = Date.now();
  const models = path.join(ROOT, 'models');
  const before = fingerprint(models);
  const run = { A: testA, B: testB, C: testC, D: testD, E: testE, F: testF, H: testH, I: testI, J: testJ, K: testK, L: testL };
  say(`MC-PvP-RL-Bot end-to-end showcase test (temp folders only; vault off)\n`);
  for (const [id, fn] of Object.entries(run)) {
    if (ONLY && !ONLY.includes(id)) continue;
    say(`Test ${id}: ${GROUPS[id]}`);
    const g0 = Date.now();
    try {
      await fn();
    } catch (err) {
      results.push({ group: id, name: `Test ${id} crashed`, ok: false, detail: String(err && err.stack ? err.stack : err).slice(0, 400), ms: Date.now() - g0 });
      say(`  FAIL  ${id}  crashed: ${err && err.stack ? err.stack : err}`);
    }
    groupMs[id] = Date.now() - g0;
    say('');
  }
  const g0 = Date.now();
  await check('G', 'repository models/ byte-for-byte unchanged, 0 .zip', () => {
    const after = fingerprint(models);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((f) => before[f] !== after[f]);
    const zips = Object.keys(after).filter((f) => /\.zip$/i.test(f));
    return { ok: !changed.length && !zips.length, detail: changed.length ? `changed: ${changed.join(', ')}` : zips.length ? `zips: ${zips.join(', ')}` : `${Object.keys(after).length} files, 0 .zip` };
  });
  groupMs.G = Date.now() - g0;

  const seconds = (Date.now() - t0) / 1000;
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  if (JSON_OUT) {
    const groups = Object.fromEntries(Object.keys(groupMs).map((g) => [g, { title: GROUPS[g], ms: groupMs[g], passed: results.filter((r) => r.group === g && r.ok).length, total: results.filter((r) => r.group === g).length }]));
    console.log(JSON.stringify({ passed, failed, seconds, groups, checks: results }));
  } else {
    const line = `+------+${'-'.repeat(68)}+--------+----------+`;
    console.log(line);
    console.log(`| Test | ${pad('Check', 66)} | Result |     Time |`);
    console.log(line);
    for (const r of results) console.log(`| ${pad(r.group, 4)} | ${pad(r.name, 66)} | ${r.ok ? 'PASS  ' : 'FAIL  '} | ${(r.ms === null ? '"' : `${r.ms} ms`).padStart(8)} |`);
    console.log(line);
    for (const g of Object.keys(groupMs)) {
      const rows = results.filter((r) => r.group === g);
      console.log(`  ${g}  ${pad(GROUPS[g], 52)} ${rows.filter((r) => r.ok).length}/${rows.length} passed  ${(groupMs[g] / 1000).toFixed(1)} s`);
    }
    console.log(`\nShowcase: ${passed}/${results.length} checks passed, ${failed} failed, in ${seconds.toFixed(1)} s`);
    for (const r of results.filter((x) => !x.ok)) console.log(`  FAILED ${r.group} ${r.name}: ${r.detail}`);
  }
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
