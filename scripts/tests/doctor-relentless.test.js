'use strict';
// "?" reward help (all 35 rewards + the swing-gate sliders), Relentless Rush (rewards + the 3.65 / 52 / 0.85 gate), the
// Preflight Doctor (scripts/doctor.js), the PaperMC view-distance guard, the MSPT-aware Auto optimizer, batched referee
// resets, the idle-viewer skip (0 Hz), reused observation buffers and the no-native-dialog rule. Temp folders only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG = path.join(ROOT, 'config');
const APP = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
const PAGE = require('../../bot/ui/page');
const STYLE = require('../../bot/ui/style');
const { REWARD_META, REWARD_HELP, RELENTLESS_RUSH, DEFAULT_REWARDS } = require('../../bot/rewards');
const combat = require('../../bot/combat');
const { CANONICAL_REWARDS, CANONICAL_SETTINGS, ensureConfig, LEGACY_REWARD_DEFAULTS } = require('../../bot/defaults');
const doctor = require('../../scripts/doctor');
const server = require('../../scripts/setup_local_server');
const { ArenaOptimizer } = require('../../bot/optimizer');
const { Referee, interleave } = require('../../bot/referee');
const { Viewer } = require('../../bot/viewer');
const { Models } = require('../../bot/models');
const O = require('../../bot/obs');

const html = typeof PAGE === 'string' ? PAGE : PAGE.PAGE || PAGE.html || Object.values(PAGE).find((v) => typeof v === 'string' && v.includes('<body')) || '';
const css = typeof STYLE === 'string' ? STYLE : STYLE.STYLE || STYLE.css || Object.values(STYLE).find((v) => typeof v === 'string' && v.includes('{')) || '';
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `vexbot-${p}-`));
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

// ---- "?" help ---------------------------------------------------------------------------------------------------
test('every one of the 35 rewards has "?" help: description, recommended (with the default), too low, too high', () => {
  const keys = Object.keys(json(path.join(CONFIG, 'rewards.default.json')));
  assert.strictEqual(keys.length, 35);
  assert.deepStrictEqual(Object.keys(REWARD_HELP).sort(), [...keys].sort(), 'help for exactly the shipped reward keys');
  for (const k of keys) {
    const h = REWARD_META[k].help;
    assert.ok(h, `${k} has help in /api/rewards meta`);
    for (const f of ['description', 'recommended', 'tooLow', 'tooHigh']) assert.ok(typeof h[f] === 'string' && h[f].trim().length >= 12, `${k}.${f} is filled in`);
    assert.ok(h.recommended.startsWith(String(DEFAULT_REWARDS[k])), `${k}: Recommended names the calibrated default ${DEFAULT_REWARDS[k]}`);
    assert.notStrictEqual(h.tooLow, h.tooHigh, `${k}: two different failure modes`);
  }
  for (const k of ['combat.smart_swing_gate', 'combat.max_swing_reach', 'combat.swing_aim_cone_deg', 'combat.min_attack_charge', 'combat.min_attack_cooldown']) {
    const h = combat.SPEC[k].help;
    for (const f of ['description', 'recommended', 'tooLow', 'tooHigh']) assert.ok(h && h[f] && h[f].length >= 12, `${k}.${f}`);
  }
});

test('the dashboard renders a 22 px "?" beside every slider label: aria-label, tap / hover / focus / Escape / outside, clamped', () => {
  assert.match(APP, /b\.className = 'help-q'/);
  assert.match(APP, /setAttribute\('aria-label', `Help for \$\{title\}`\)/);
  assert.match(APP, /addHelp\(row, label, m\.help\)/, 'every range row (rewards and combat)');
  assert.match(APP, /addHelp\(row, m\.label, m\.help\)/, 'bool / enum combat rows');
  for (const ev of ["'pointerdown', stop", "'click'", "'mouseenter'", "'mouseleave'", "'focus'", "'blur'"]) assert.ok(APP.includes(ev), `the "?" handles ${ev}`);
  assert.match(APP, /e\.key === 'Escape' && closeHelp\(\)/, 'Escape closes it');
  assert.match(APP, /!e\.target\.closest\('\.help-q, #help-pop'\)\) closeHelp\(\)/, 'tapping outside closes it');
  assert.match(APP, /helpPop\.btn === b && helpPop\.pinned\) closeHelp\(\)/, 'tapping the same "?" closes it');
  assert.match(APP, /Math\.min\(Math\.max\(pad, left\), vw - w - pad\)/, 'clamped left / right');
  assert.match(APP, /side = 'above'/, 'flipped above near the bottom edge');
  assert.match(css, /\.help-q \{[^}]*width: 22px; height: 22px;/, '>= 22 px hit target');
  assert.match(css, /\.help-pop \{ position: fixed;/);
  assert.match(html, /Press the <b>\?<\/b> beside any slider/);
});

// ---- Relentless Rush --------------------------------------------------------------------------------------------
test('Relentless Rush: inside-reach rewards + the 3.65 / 52 / 0.85 gate; the shipped defaults equal it', () => {
  assert.deepStrictEqual({ ...RELENTLESS_RUSH.rewards }, {
    hit_landed: 1.6, w_tap_combo_bonus: 1.35, combo_2_bonus: 1.1, combo_3_bonus: 1.65, combo_4_bonus: 2.2, forward_pressure_bonus: 0.8,
    close_engagement_bonus: 0.06, spacing_min: 2.35, spacing_max: 2.95, missed_swing_penalty: -0.05, early_swing_penalty: -0.1, damage_taken: -0.55,
    hit_select_bonus: 0.35, passive_stall_per_s: -0.35, stall_grace_s: 1.5, facing_away_per_tick: -0.08,
  });
  assert.deepStrictEqual({ ...RELENTLESS_RUSH.combat }, { 'combat.smart_swing_gate': true, 'combat.max_swing_reach': 3.65, 'combat.swing_aim_cone_deg': 52, 'combat.min_attack_charge': 0.85 });
  for (const [k, v] of Object.entries(RELENTLESS_RUSH.rewards)) assert.strictEqual(CANONICAL_REWARDS[k], v, `default ${k}`);
  assert.ok(RELENTLESS_RUSH.rewards.spacing_max < 3.0 && RELENTLESS_RUSH.rewards.spacing_min >= 2.35, 'strictly inside the 3.0-block reach');
  const c = CANONICAL_SETTINGS.combat;
  assert.deepStrictEqual([c.smart_swing_gate, c.max_swing_reach, c.swing_aim_cone_deg, c.min_attack_charge, c.sprint_reset], [true, 3.65, 52, 0.85, 'wtap']);
  assert.match(html, /id="btn-relentless"/);
  assert.match(APP, /post\('\/api\/tuning\/relentless', \{\}\)/);
});

test('POST /api/tuning/relentless saves the rush rewards + gate in one click and keeps every other value and the kit', async () => {
  const dir = tmp('rush');
  try {
    const cfgDir = path.join(dir, 'config');
    fs.mkdirSync(cfgDir);
    for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(CONFIG, f), path.join(cfgDir, f));
    const settingsFile = path.join(cfgDir, 'settings.json');
    const rewardsFile = path.join(cfgDir, 'rewards.json');
    const s = json(path.join(CONFIG, 'settings.default.json'));
    Object.assign(s.combat, { max_swing_reach: 3.2, swing_aim_cone_deg: 30, min_attack_charge: 0.95, smart_swing_gate: false });
    s.kit.preset = 'sword';
    fs.writeFileSync(settingsFile, JSON.stringify(s));
    fs.writeFileSync(rewardsFile, JSON.stringify({ ...DEFAULT_REWARDS, hit_landed: 0.5, kill_win: 20, spacing_max: 3.3 }));
    const pushed = [];
    const manager = { push: (m) => (pushed.push(m), true), arenas: [], setKit() {} };
    const cfg = { ...json(settingsFile), viewer: { enabled: false, port: 0, ws_port: 0 } };
    const v = new Viewer(cfg, manager, { settingsFile, rewardsFile, share: { pinHint: null }, access: { pin: '0000' }, models: new Models({}, path.join(dir, 'models')) });
    const r = await v._post('/api/tuning/relentless', {}, {});
    assert.match(r.message, /Relentless Rush applied/);
    const rw = json(rewardsFile);
    for (const [k, val] of Object.entries(RELENTLESS_RUSH.rewards)) assert.strictEqual(rw[k], val, k);
    assert.strictEqual(rw.kill_win, 20, 'other rewards kept');
    const after = json(settingsFile);
    assert.deepStrictEqual([after.combat.smart_swing_gate, after.combat.max_swing_reach, after.combat.swing_aim_cone_deg, after.combat.min_attack_charge], [true, 3.65, 52, 0.85]);
    assert.strictEqual(after.kit.preset, 'sword', 'the kit is kept');
    assert.strictEqual(cfg.combat.max_swing_reach, 3.65, 'applied live');
    assert.ok(pushed.some((m) => m.type === 'settings'), 'the trainer reloads at the next rollout');
    assert.ok(v.combatState().relentless, '/api/combat lists the preset');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an untouched old rewards.json / settings.json moves to the relentless defaults; tuned values are kept', () => {
  const dir = tmp('legacy-rush');
  try {
    for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(CONFIG, f), path.join(dir, f));
    const oldRewards = { ...CANONICAL_REWARDS };
    for (const [k, olds] of Object.entries(LEGACY_REWARD_DEFAULTS)) oldRewards[k] = olds[0];
    oldRewards.hit_landed = 2.4; // tuned by hand
    fs.writeFileSync(path.join(dir, 'rewards.json'), JSON.stringify(oldRewards));
    const oldSettings = JSON.parse(JSON.stringify(CANONICAL_SETTINGS));
    Object.assign(oldSettings.combat, { max_swing_reach: 3.35, swing_aim_cone_deg: 44, min_attack_charge: 0.9 });
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(oldSettings));
    ensureConfig(dir);
    const rw = json(path.join(dir, 'rewards.json'));
    assert.strictEqual(rw.hit_landed, 2.4, 'tuned: kept');
    for (const k of Object.keys(LEGACY_REWARD_DEFAULTS).filter((x) => x !== 'hit_landed')) assert.strictEqual(rw[k], CANONICAL_REWARDS[k], `${k} migrated`);
    const c = json(path.join(dir, 'settings.json')).combat;
    assert.deepStrictEqual([c.max_swing_reach, c.swing_aim_cone_deg, c.min_attack_charge], [3.65, 44, 0.85], 'old 3.35 / 0.90 migrate, a tuned 44 degree cone stays');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Preflight Doctor ---------------------------------------------------------------------------------------------
test('doctor: creates missing folders, flags (never touches) a .zip in models/, quarantines only stale *.tmp', () => {
  const root = tmp('doctor');
  try {
    fs.mkdirSync(path.join(root, 'models', 'b1'), { recursive: true });
    fs.writeFileSync(path.join(root, 'models', 'b1', 'weights.pt'), 'w');
    fs.writeFileSync(path.join(root, 'models', 'old_brain.zip'), 'zip');
    fs.writeFileSync(path.join(root, 'models', 'b1', '.metadata.json.123.tmp'), 'half');
    fs.writeFileSync(path.join(root, 'models', 'b1', 'fresh.tmp'), 'in progress');
    const old = (Date.now() - 3600e3) / 1000;
    fs.utimesSync(path.join(root, 'models', 'b1', '.metadata.json.123.tmp'), old, old);
    const r = doctor.runDoctor({ root });
    const by = Object.fromEntries(r.checks.map((c) => [c.name, c]));
    for (const d of ['config', 'models', 'replays', path.join('replays', 'human_demos')]) assert.ok(fs.existsSync(path.join(root, d)), `${d} created`);
    assert.strictEqual(by.folders.status, 'repaired');
    assert.strictEqual(by['models hygiene'].status, 'warn');
    assert.match(by['models hygiene'].detail, /old_brain\.zip/);
    assert.ok(fs.existsSync(path.join(root, 'models', 'old_brain.zip')), 'the .zip is never moved or deleted');
    assert.ok(!fs.existsSync(path.join(root, 'models', 'b1', '.metadata.json.123.tmp')), 'the stale tmp is quarantined');
    assert.ok(fs.existsSync(path.join(root, 'models', 'b1', 'fresh.tmp')), 'a fresh tmp (a save in progress) is left alone');
    assert.ok(fs.existsSync(path.join(root, 'models', 'b1', 'weights.pt')), 'the brain is untouched');
    const q = path.join(root, 'logs', 'quarantine');
    assert.strictEqual(fs.readdirSync(q).length, 1);
    assert.ok(fs.readdirSync(path.join(q, fs.readdirSync(q)[0], 'b1')).includes('.metadata.json.123.tmp'));
    assert.ok(fs.existsSync(path.join(root, 'config', 'settings.json')) && fs.existsSync(path.join(root, 'config', 'rewards.json')), 'config self-healed');
    assert.strictEqual(r.ok, true);
    const again = doctor.runDoctor({ root });
    assert.ok(again.checks.every((c) => c.status !== 'repaired'), 'a second run has nothing left to repair');
    assert.match(doctor.formatReport(again), /\[doctor\] preflight: \d+ pass, 0 repaired/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor: migrates legacy defaults, clamps parallel_arenas to 1-60, keeps your own values; --check repairs nothing', () => {
  const root = tmp('doctor-cfg');
  try {
    const cfg = path.join(root, 'config');
    fs.mkdirSync(cfg, { recursive: true });
    for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(CONFIG, f), path.join(cfg, f));
    const s = JSON.parse(JSON.stringify(CANONICAL_SETTINGS));
    s.parallel_arenas = 99;
    s.auto_optimize.max_arenas = 0;
    s.combat.max_swing_reach = 3.35;
    s.combat.swing_aim_cone_deg = 38;
    s.humanize_aim = false; // a value tuned by hand
    s.local_server.java_args = ['-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=35', '-XX:+UnlockExperimentalVMOptions', '-XX:+DisableExplicitGC', '-XX:G1NewSizePercent=30', '-XX:G1MaxNewSizePercent=40', '-XX:G1HeapRegionSize=8M'];
    fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify(s));
    const r = { ...CANONICAL_REWARDS, missed_swing: -0.4 };
    delete r.missed_swing_penalty;
    fs.writeFileSync(path.join(cfg, 'rewards.json'), JSON.stringify(r));
    const before = fs.readFileSync(path.join(cfg, 'settings.json'), 'utf8');
    const check = doctor.runDoctor({ root, fix: false });
    assert.strictEqual(fs.readFileSync(path.join(cfg, 'settings.json'), 'utf8'), before, '--check writes nothing');
    assert.ok(check.checks.some((c) => c.name === 'config'));
    const res = doctor.runDoctor({ root });
    const conf = res.checks.find((c) => c.name === 'config');
    assert.strictEqual(conf.status, 'repaired');
    assert.match(conf.detail, /parallel_arenas 99 -> 60/);
    const after = json(path.join(cfg, 'settings.json'));
    assert.strictEqual(after.parallel_arenas, 60);
    assert.strictEqual(after.auto_optimize.max_arenas, 1);
    assert.deepStrictEqual([after.combat.max_swing_reach, after.combat.swing_aim_cone_deg], [3.65, 52], 'the old tight gate migrates');
    assert.deepStrictEqual(after.local_server.java_args, CANONICAL_SETTINGS.local_server.java_args, 'old java_args migrate');
    assert.strictEqual(after.humanize_aim, false, 'your own values are kept');
    const rw = json(path.join(cfg, 'rewards.json'));
    assert.strictEqual(rw.missed_swing_penalty, -0.4, 'a tuned missed_swing moves to the new key');
    assert.ok(!('missed_swing' in rw));
    assert.deepStrictEqual([doctor.clampArenas(0), doctor.clampArenas(61), doctor.clampArenas('x'), doctor.clampArenas(7.4)], [1, 60, 20, 7]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('view-distance guard: computed from the arena width (min 2), a low generated value is raised', () => {
  assert.deepStrictEqual([8, 15, 21, 33, 48, 63, 64].map((w) => server.viewDistanceFor(w)), [2, 2, 2, 3, 5, 6, 6]);
  assert.strictEqual(server.viewDistanceFor(undefined), 3, 'the default 33-wide arena');
  for (const w of [33, 48, 63]) assert.strictEqual(server.viewDistanceFor(w), Math.max(2, Math.ceil((w * 1.45) / 16)));
  assert.match(server.serverProperties({ server: { port: 25565 }, arenas: { width: 63 } }), /^view-distance=6$/m);
  assert.strictEqual(server.propertiesTuning({ width: 63 })['view-distance'], 6);
  assert.strictEqual(server.propertiesTuning({ width: 63 })['entity-broadcast-range-percentage'], 100, 'never below 100');
  const root = tmp('doctor-view');
  try {
    const cfg = path.join(root, 'config');
    fs.mkdirSync(cfg, { recursive: true });
    for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(CONFIG, f), path.join(cfg, f));
    const s = JSON.parse(JSON.stringify(CANONICAL_SETTINGS));
    s.arenas.width = 63;
    fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify(s));
    fs.mkdirSync(path.join(root, 'local_server'));
    fs.writeFileSync(path.join(root, 'local_server', 'server.properties'), 'motd=keep me\nview-distance=2\nsimulation-distance=2\n');
    const res = doctor.runDoctor({ root });
    const vd = res.checks.find((c) => c.name === 'view-distance');
    assert.strictEqual(vd.status, 'repaired');
    const props = fs.readFileSync(path.join(root, 'local_server', 'server.properties'), 'utf8');
    assert.match(props, /^view-distance=6$/m);
    assert.match(props, /^motd=keep me$/m, 'every other line kept');
    assert.strictEqual(doctor.runDoctor({ root }).checks.find((c) => c.name === 'view-distance').status, 'pass');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor: default_brain metadata is checked against the frozen 172 / [3,3,2,2,2,9,7,2,10] / [256,256] contract, never changed', () => {
  const good = { shape_signature: { obs_shape: [172], action_dims: [3, 3, 2, 2, 2, 9, 7, 2, 10], net_arch: { pi: [256, 256], vf: [256, 256] } } };
  assert.deepStrictEqual(doctor.contractProblems(good), []);
  assert.deepStrictEqual(doctor.contractProblems({}), [], 'no signature: nothing to compare');
  assert.strictEqual(doctor.contractProblems({ shape_signature: { obs_shape: [43], action_dims: [3, 3] } }).length, 2);
  const root = tmp('doctor-brain');
  try {
    const b = path.join(root, 'models', 'default_brain');
    fs.mkdirSync(b, { recursive: true });
    fs.writeFileSync(path.join(b, 'metadata.json'), JSON.stringify(good));
    assert.strictEqual(doctor.runDoctor({ root }).checks.find((c) => c.name === 'brain contract').status, 'pass');
    const bad = JSON.stringify({ shape_signature: { ...good.shape_signature, net_arch: { pi: [128], vf: [128] } } });
    fs.writeFileSync(path.join(b, 'metadata.json'), bad);
    const res = doctor.runDoctor({ root });
    assert.strictEqual(res.checks.find((c) => c.name === 'brain contract').status, 'fail');
    assert.strictEqual(res.ok, false);
    assert.strictEqual(fs.readFileSync(path.join(b, 'metadata.json'), 'utf8'), bad, 'the brain is never rewritten');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('npm run doctor and the launcher preflight are wired; no .zip anywhere in models/', () => {
  assert.strictEqual(json(path.join(ROOT, 'package.json')).scripts.doctor, 'node scripts/doctor.js');
  const launcher = fs.readFileSync(path.join(ROOT, 'scripts', 'launcher.js'), 'utf8');
  assert.match(launcher, /runPreflight\(opts\.dryRun\);/);
  assert.ok(launcher.indexOf('runPreflight(opts.dryRun);') < launcher.indexOf('supervisorCommand(plan.request'), 'before PaperMC / Node / Python boot');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'doctor.js'), '--check', '--json'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, VEXBOT_ROOT: tmp('doctor-cli') } });
  assert.ok(Array.isArray(JSON.parse(r.stdout).checks), r.stderr);
  const models = path.join(ROOT, 'models');
  const zips = fs.existsSync(models) ? fs.readdirSync(models).filter((f) => f.endsWith('.zip')) : [];
  assert.deepStrictEqual(zips, []);
});

// ---- MSPT-aware Auto optimizer -------------------------------------------------------------------------------------
test('Auto optimizer: scales down above 2.8 ms MSPT, one arena at a time above 2.2 ms, adds arenas only under 1.8 ms', () => {
  const o = new ArenaOptimizer({ enabled: true, min_arenas: 2, max_arenas: 60, window_s: 15 });
  assert.deepStrictEqual([o.msptBand(3.1), o.msptBand(2.5), o.msptBand(2.0), o.msptBand(1.5), o.msptBand(1.5, false), o.msptBand(null)], ['down_fast', 'down', 'hold_up', 'free', 'hold_up', 'free']);
  o.setEnabled(true, 60, 30);
  let t = 0;
  o.update(t, 60);
  const step = (mspt, healthy = true) => {
    o.record(30 * 300, 100, 100);
    t += 15000;
    o.update(t, 60, false, { mspt, tpsHealthy: healthy });
    return o.active;
  };
  assert.strictEqual(step(3.4), 28, 'over 2.8 ms: down by the step at once');
  assert.strictEqual(step(2.5), 27, '2.2-2.8 ms: smoothly, one arena');
  const held = step(2.0);
  assert.ok(held <= 27, '1.8-2.2 ms: never more arenas');
  o.dir = 1;
  const up = step(1.2);
  assert.ok(up > held, 'under 1.8 ms with healthy TPS: room to add arenas');
  o.dir = 1;
  assert.ok(step(1.2, false) <= up, 'TPS not healthy: no more arenas');
  const s = o.state(60);
  assert.strictEqual(s.mspt_target_ms, 2.2);
  assert.ok('mspt' in s && 'band' in s);
  assert.deepStrictEqual([CANONICAL_SETTINGS.auto_optimize.mspt_target_ms, CANONICAL_SETTINGS.auto_optimize.mspt_up_ms, CANONICAL_SETTINGS.auto_optimize.mspt_down_ms], [2.2, 1.8, 2.8]);
  const manager = fs.readFileSync(path.join(ROOT, 'bot', 'manager.js'), 'utf8');
  assert.match(manager, /this\.optimizer\.update\(now, this\.arenas\.length, this\.paused, \{ mspt, tpsHealthy \}\)/);
});

// ---- batched referee resets ---------------------------------------------------------------------------------------
test('arenas resetting on the same tick become one interleaved referee batch (each arena keeps its own order)', async () => {
  assert.deepStrictEqual(interleave([['a1', 'a2', 'a3'], ['b1', 'b2'], []]), ['a1', 'b1', 'a2', 'b2', 'a3']);
  const ref = new Referee({ server: { command_interval_ms: 0 } });
  const sent = [];
  ref.bot = { chat: (m) => sent.push(m) };
  ref.queue.push('/mspt');
  const a = ref.resetBatch(['fill A', 'kill A', 'tp A', 'give A x', 'give A x']);
  const b = ref.resetBatch(['fill B', 'kill B', 'mspt']);
  assert.strictEqual(a, b, 'one batch, one wait');
  await Promise.all([a, b]);
  assert.deepStrictEqual(sent, ['/mspt', '/fill A', '/fill B', '/kill A', '/kill B', '/tp A', '/give A x', '/give A x'], 'heavy commands spread, a queued duplicate dropped, repeats inside a list kept');
  const arena = fs.readFileSync(path.join(ROOT, 'bot', 'arena.js'), 'utf8');
  assert.match(arena, /await this\.referee\.resetBatch\(cmds\)/);
});

// ---- idle-viewer skip, reused obs buffers ---------------------------------------------------------------------------
test('viewer: 0 Hz with no dashboard, a light KPI frame (no fighters) while every 3D view is hidden, full frames otherwise', () => {
  let telemetryCalls = 0;
  const arena = { center: { x: 0, y: 100, z: 0 }, radius: 16, telemetry: () => (telemetryCalls++, [{ name: 'Red_01', x: 0, y: 100, z: 0 }]), isReady: () => true };
  const manager = { mode: 'selfplay', speed: 20, arenas: [arena], currentArena: () => arena, arenaCount: () => 1, push: () => true, watchIndex: 1 };
  const cfg = { ...JSON.parse(JSON.stringify(CANONICAL_SETTINGS)), viewer: { ...CANONICAL_SETTINGS.viewer, enabled: false, port: 0, ws_port: 0 } };
  const v = new Viewer(cfg, manager, { share: { pinHint: null }, access: { pin: '0000' }, models: new Models({}, tmp('viewer-models')) });
  assert.strictEqual(v.broadcast(), 'none', 'no client: nothing built');
  assert.strictEqual(telemetryCalls, 0);
  const got = [];
  const ws = { readyState: 1, view3d: false, send: (m) => got.push(JSON.parse(m)) };
  v.wss = { clients: new Set([ws]) };
  assert.strictEqual(v.broadcast(1000), 'light');
  assert.strictEqual(telemetryCalls, 0, 'the 3D payload is never built while hidden');
  assert.deepStrictEqual([got[0].view3d, got[0].fighters], [false, []]);
  assert.strictEqual(v.broadcast(1500), 'none', 'light frames at most every hidden_interval_ms');
  assert.strictEqual(v.broadcast(2100), 'light');
  ws.view3d = true;
  assert.strictEqual(v.broadcast(2200), 'full');
  assert.strictEqual(telemetryCalls, 1);
  assert.strictEqual(got[got.length - 1].fighters.length, 1);
  assert.strictEqual(v.broadcastInterval(), 200, 'watched 20x training: 5 Hz');
  manager.mode = 'match';
  assert.ok(1000 / v.broadcastInterval() >= 20, '1v1 Match: 20-60 Hz');
  assert.match(APP, /sock\.send\(JSON\.stringify\(\{ type: 'view', visible: view3dVisible\(\) \}\)\)/);
});

test('observation buffers are reused across ticks (filled in place, same values as a fresh build)', () => {
  const f = { dist: 3.3, hp: 17, yaw_err: 0.4, ray_on_hitbox: true, cooldown: 0.93 };
  const fresh = O.buildObs(f);
  const buf = new Array(O.OBS_DIM).fill(9);
  const out = O.buildObs(f, buf);
  assert.strictEqual(out, buf, 'the same array comes back');
  assert.deepStrictEqual(out, fresh);
  assert.strictEqual(O.buildObs({ dist: 1 }, out), buf);
  assert.deepStrictEqual(out, O.buildObs({ dist: 1 }), 'every field rewritten, nothing stale');
  assert.notStrictEqual(O.buildObs(f, [1, 2]), O.buildObs(f), 'a wrong-sized buffer is never used');
  assert.match(fs.readFileSync(path.join(ROOT, 'bot', 'agent.js'), 'utf8'), /this\._obsBuf = O\.buildObs\(feat, this\._obsBuf\)/);
});

test('dashboard dialogs are styled modals: no window.confirm / alert / prompt anywhere in the UI', () => {
  for (const f of ['app.js', 'errors.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'bot', 'ui', f), 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, /(^|[^\w.])(window\.)?(confirm|alert|prompt)\(/m, `${f} uses no native dialog`);
  }
  assert.match(APP, /function promptDialog\(/);
  assert.match(html, /id="confirm-input"/);
});
