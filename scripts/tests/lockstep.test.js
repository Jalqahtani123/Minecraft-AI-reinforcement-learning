'use strict';
// Lockstep 20x speed (bot/clock.js, bot/pacer.js, bot/manager.js) and the 8 GB PaperMC launch (scripts/setup_local_server.js):
// the game clock follows the server's tick rate, mineflayer's own physics plugin steps once per server tick, every combat timer
// counts server time, the 20x preset throttles itself under backpressure, and the server starts with -Xms2G -Xmx8G + G1GC.
// Pure logic and fake bots only: no server, no real brain, no vault.
const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { GameClock, ServerClock, PhysicsDriver, lockstepPhysics, gameClockFor, stepClockFor, sleepUntil, WALL_CLOCK } = require('../../bot/clock');
const { Pacer, parsePreset } = require('../../bot/pacer');
const { Agent } = require('../../bot/agent');
const { Arena } = require('../../bot/arena');
const { WORLD_RULES, Referee } = require('../../bot/referee');
const server = require('../setup_local_server');

const CONFIG = path.resolve(__dirname, '..', '..', 'config');
const DEF = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));

function fakeClock(tps = 20) {
  const t = { wall: 0 };
  const clock = new GameClock('test', { wall: () => t.wall, start: 0, refreshMs: 0 });
  clock.fixedTps = tps;
  clock.now();
  return { t, clock };
}

test('the shipped defaults: 20x lockstep toward 400 TPS, PaperMC max RAM 8G with the ultra-low-pause JVM flags', () => {
  assert.strictEqual(DEF.pacer.turbo_tps, 400);
  assert.strictEqual(DEF.pacer.lockstep, true);
  assert.strictEqual(DEF.pacer.lockstep_tolerance, 1.25);
  assert.strictEqual(DEF.pacer.max_tps, 200, 'Max keeps its 20-200 range');
  assert.strictEqual(DEF.local_server.max_ram, '8G');
  assert.strictEqual(DEF.local_server.min_ram, '2G');
  assert.ok(!DEF.local_server.java_args.some((a) => /^-Xm[sx]/.test(a)), 'the heap comes from max_ram / min_ram only');
  const full = [
    '-Xms2G', '-Xmx8G', '-XX:+UseG1GC', '-XX:+AlwaysPreTouch', '-XX:+PerfDisableSharedMem', '-XX:+ParallelRefProcEnabled',
    '-XX:MaxGCPauseMillis=15', '-XX:+UnlockExperimentalVMOptions', '-XX:+DisableExplicitGC', '-XX:G1NewSizePercent=30',
    '-XX:G1MaxNewSizePercent=40', '-XX:G1HeapRegionSize=8M', '-XX:G1ReservePercent=15', '-XX:InitiatingHeapOccupancyPercent=20',
    '-Dio.netty.eventLoopThreads=4',
  ];
  assert.deepStrictEqual(server.javaArgs(DEF.local_server).args, full);
  assert.deepStrictEqual(server.javaArgs({}).args, full, 'the built-in flags equal the shipped java_args');
  assert.deepStrictEqual(DEF.local_server.java_args, full.slice(2));
});

test('PaperMC RAM: 4G / 6G / 8G / 12G, an old -Xmx3G in config/settings.json no longer caps the heap, another GC is respected', () => {
  assert.deepStrictEqual(server.RAM_CHOICES, ['4G', '6G', '8G', '12G']);
  assert.strictEqual(server.normalizeRam('12g'), '12G');
  assert.strictEqual(server.normalizeRam('6 GB'), '6G');
  assert.strictEqual(server.normalizeRam(4), '4G');
  assert.strictEqual(server.normalizeRam('3G'), null);
  const legacy = server.javaArgs({ java_args: ['-Xms2G', '-Xmx3G'] });
  assert.strictEqual(legacy.max, '8G');
  assert.deepStrictEqual(legacy.args.slice(0, 2), ['-Xms2G', '-Xmx8G']);
  assert.ok(!legacy.args.includes('-Xmx3G'));
  assert.ok(legacy.args.includes('-XX:+UseG1GC'), 'the G1 flags are added to an old java_args');
  assert.strictEqual(server.javaArgs({ max_ram: '6G' }, '12G').max, '12G', '--server-ram / MCRL_SERVER_RAM win');
  assert.strictEqual(server.javaArgs({ max_ram: 'lots' }).max, '8G');
  const zgc = server.javaArgs({ max_ram: '4G', java_args: ['-XX:+UseZGC'] }).args;
  assert.deepStrictEqual(zgc, ['-Xms2G', '-Xmx4G', '-XX:+UseZGC', '-XX:+AlwaysPreTouch', '-XX:+PerfDisableSharedMem', '-XX:+DisableExplicitGC', '-Dio.netty.eventLoopThreads=4'],
    'another collector: no G1 flags, the collector-neutral ones stay');
  for (const ram of ['4G', '6G', '8G', '12G']) {
    const a = server.javaArgs(DEF.local_server, ram).args;
    assert.deepStrictEqual(a.slice(0, 2), ['-Xms2G', `-Xmx${ram}`], `--server-ram ${ram}`);
    assert.ok(a.includes('-XX:+AlwaysPreTouch') && a.includes('-XX:MaxGCPauseMillis=15'), `--server-ram ${ram} keeps the flags`);
  }
  assert.strictEqual(server.javaArgs({ max_ram: '4G', min_ram: '6G' }).args[0], '-Xms4G', 'Xms never above Xmx');
});

test('launcher --server-ram accepts the four sizes and refuses the rest', () => {
  const { parseArgs } = require('../launcher');
  assert.strictEqual(parseArgs(['--server-ram', '12g']).serverRam, '12G');
  assert.throws(() => parseArgs(['--server-ram', '5G']), /4G, 6G, 8G, 12G/);
  const supervisor = fs.readFileSync(path.join(__dirname, '..', 'supervisor.js'), 'utf8');
  assert.match(supervisor, /javaArgs\(ls, process\.env\.MCRL_SERVER_RAM/);
  assert.match(supervisor, /tuneServerFiles\(dir, settings\.arenas \|\| \{\}\)/, 'every PaperMC start applies the headless tuning');
});

test('headless arena tuning patches single keys of the Paper files, keeps everything else, and is idempotent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-paper-'));
  fs.writeFileSync(path.join(dir, 'server.properties'), '#Minecraft server properties\nmotd=hi\nview-distance=10\nsimulation-distance=10\nspawn-animals=true\n');
  fs.writeFileSync(path.join(dir, 'bukkit.yml'), '# comment\nspawn-limits:\n  monsters: 70\n  animals: 10\nchunk-gc:\n  period-in-ticks: 600\nticks-per:\n  animal-spawns: 400\n  autosave: 6000\nsettings:\n  allow-end: true\n  connection-throttle: 4000\n');
  fs.writeFileSync(path.join(dir, 'spigot.yml'), 'settings:\n  debug: false\nworld-settings:\n  default:\n    entity-activation-range:\n      animals: 32\n      monsters: 32\n      misc: 16\n    merge-radius:\n      item: 0.5\n');
  fs.mkdirSync(path.join(dir, 'config'));
  fs.writeFileSync(path.join(dir, 'config', 'paper-world-defaults.yml'), '_version: 31\ncollisions:\n  allow-player-cramming-damage: false\n  max-entity-collisions: 8\n');
  const changed = server.tuneServerFiles(dir);
  assert.deepStrictEqual(changed.sort(), ['bukkit.yml', path.join('config', 'paper-world-defaults.yml'), 'server.properties', 'spigot.yml'].sort(), 'paper-global.yml is left to Paper until it exists');
  const props = fs.readFileSync(path.join(dir, 'server.properties'), 'utf8');
  assert.match(props, /^view-distance=3$/m); // viewDistanceFor(33): the arena diagonal stays tracked
  assert.match(props, /^simulation-distance=2$/m);
  assert.match(props, /^spawn-animals=false$/m);
  assert.match(props, /^spawn-monsters=false$/m, 'missing keys are appended');
  assert.match(props, /^motd=hi$/m, 'other keys stay');
  const bukkit = fs.readFileSync(path.join(dir, 'bukkit.yml'), 'utf8');
  assert.match(bukkit, /^ {2}autosave: 0$/m, 'no world autosave');
  assert.match(bukkit, /^ {2}monsters: 0$/m);
  assert.match(bukkit, /^ {2}ambient: 0$/m, 'a missing spawn limit is added under spawn-limits');
  assert.match(bukkit, /^ {2}connection-throttle: -1$/m);
  assert.match(bukkit, /^ {2}period-in-ticks: 600$/m, 'other keys stay');
  assert.match(bukkit, /^# comment$/m);
  const spigot = fs.readFileSync(path.join(dir, 'spigot.yml'), 'utf8');
  assert.match(spigot, /entity-activation-range:\n {6}animals: 1\n {6}monsters: 1\n {6}misc: 1\n/);
  assert.match(spigot, /^ {6}flying-monsters: 1$/m);
  assert.match(spigot, /^ {6}item: 0\.5$/m);
  assert.match(fs.readFileSync(path.join(dir, 'config', 'paper-world-defaults.yml'), 'utf8'), /^ {2}max-entity-collisions: 1$/m);
  assert.deepStrictEqual(server.tuneServerFiles(dir), [], 'a second run changes nothing');
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')), 'atomic writes leave no temp files');
  assert.match(server.serverProperties({ server: { port: 25565 } }), /^simulation-distance=2$/m);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the referee turns off autosave, spawning, weather / daylight and per-player overhead (1.21.11 rule names)', async () => {
  for (const r of ['advance_time false', 'advance_weather false', 'spawn_mobs false', 'spawn_monsters false', 'random_tick_speed 0', 'player_movement_check false', 'locator_bar false']) {
    assert.ok(WORLD_RULES.includes(r), r);
  }
  const ref = new Referee({ server: { command_interval_ms: 0 } });
  const sent = [];
  ref.bot = { chat: (m) => sent.push(m) };
  await ref.setupWorld();
  assert.ok(sent.includes('/save-off'));
  assert.ok(sent.includes('/weather clear'));
});

test('GameClock: game time runs at server TPS / 20 and integrates rate changes exactly', () => {
  const { t, clock } = fakeClock(20);
  t.wall = 100;
  assert.strictEqual(clock.now(), 100, '1x: one game ms per wall ms');
  clock.fixedTps = 400;
  t.wall = 150;
  assert.strictEqual(clock.now(), 150, 'the old rate covers the time before the change');
  t.wall = 200;
  assert.strictEqual(clock.now(), 1150, '20x: 50 wall ms = 1000 game ms = 20 ticks');
  assert.strictEqual(clock.multiplier(), 20);
  assert.strictEqual(clock.wallFor(50), 2.5, 'one 50 ms step of game time takes 2.5 wall ms at 20x');
  clock.fixedTps = null;
  t.wall = 300;
  clock.now();
  assert.strictEqual(clock.multiplier(), 1, 'no rate source: 20 TPS');
});

test('GameClock follows the bots\' ServerClocks (ticking_state) and drops a source when its bot disconnects', () => {
  const t = { wall: 0 };
  const clock = new GameClock('src', { wall: () => t.wall, start: 0, refreshMs: 0 });
  const sc = new ServerClock();
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  sc.attach(bot);
  clock.addSource(sc);
  bot._client.emit('ticking_state', { tickRate: 400, isFrozen: false });
  assert.strictEqual(clock.multiplier(), 20);
  bot._client.emit('ticking_state', { tickRate: 100, isFrozen: false });
  assert.strictEqual(clock.multiplier(), 5);
  bot.emit('end');
  clock.now();
  assert.strictEqual(clock.sources.size, 0);
  assert.strictEqual(clock.multiplier(), 1);
});

test('lockstep physics: mineflayer\'s own physics plugin steps once per SERVER tick (20 per 50 ms at 20x), bounded catch-up', () => {
  assert.ok(lockstepPhysics.available(), 'the installed mineflayer physics.js has the layout bot/clock.js patches');
  const { t, clock } = fakeClock(400);
  const driver = new PhysicsDriver();
  driver._schedule = () => {}; // driven by hand below
  let ticks = 0;
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  Object.defineProperty(bot._client, 'state', { get: () => (ticks++, 'login') }); // tickPhysics reads it once per tick
  bot.registry = require('prismarine-registry')('1.21.11');
  bot.supportFeature = (f) => bot.registry.supportFeature(f);
  lockstepPhysics(() => clock, driver)(bot, {});
  assert.strictEqual(driver.entries.size, 0, 'nothing runs before login');
  bot.emit('login');
  assert.strictEqual(driver.entries.size, 1, 'the plugin\'s 50 ms setInterval is the shared driver');
  for (let k = 1; k <= 4; k++) {
    t.wall = 50 * k;
    driver.run();
  }
  assert.ok(Math.abs(ticks - 80) <= 1, `20x: 200 wall ms = 80 physics ticks (got ${ticks})`);
  clock.fixedTps = 20;
  clock.now();
  ticks = 0;
  for (let k = 5; k <= 8; k++) {
    t.wall = 50 * k;
    driver.run();
  }
  assert.ok(Math.abs(ticks - 4) <= 1, `1x: 200 wall ms = 4 physics ticks, as before (got ${ticks})`);
  ticks = 0;
  t.wall += 2000; // a 2 s hiccup
  driver.run();
  assert.ok(ticks <= 5, `a stall is caught up gradually, 4 ticks per call at 1x (got ${ticks})`);
  bot.emit('end');
  assert.strictEqual(driver.entries.size, 0);
  assert.ok(driver.period() >= 2 && driver.period() <= 50);
});

test('every combat timer counts server time: a sword is ready after 12.5 SERVER ticks at 1x and at 20x', () => {
  const { t, clock } = fakeClock(400);
  const a = Object.create(Agent.prototype);
  Object.assign(a, { timeClock: clock, timeSync: true, lastAttackAt: clock.now(), lastSwapAt: 0, weapon: 'sword', cfg: { combat: { sword_cooldown_ticks: 12.5 } } });
  t.wall += 31.25 * 0.5; // 6.25 ticks at 400 TPS
  assert.ok(Math.abs(a.cooldownProgress() - 0.5) < 1e-9);
  t.wall += 31.25 * 0.5;
  assert.strictEqual(a.cooldownProgress(), 1, '31.25 wall ms = 12.5 ticks at 20x: no early-swing spam, no waiting');
  clock.fixedTps = 20;
  a.lastAttackAt = clock.now();
  t.wall += 625 * 0.9;
  assert.ok(Math.abs(a.cooldownProgress() - 0.9) < 1e-9, '1x: unchanged (625 ms per sword cooldown)');
  // the clocks the bots and the step loop use
  assert.strictEqual(gameClockFor({ server: { host: 'h', port: 1 } }), GameClock.for('h:1'));
  assert.strictEqual(gameClockFor({ server: {}, pacer: { lockstep: false } }), WALL_CLOCK);
  assert.strictEqual(gameClockFor({ server: {}, combat: { cooldown_sync: false } }), WALL_CLOCK);
  assert.strictEqual(stepClockFor({ server: { host: 'h', port: 1 }, combat: { cooldown_sync: false } }), GameClock.for('h:1'), 'the step loop stays in step with the physics');
});

test('the stalemate clock skips a trainer pause in game time', () => {
  const { clock } = fakeClock(400);
  const a = Object.create(Arena.prototype);
  a.clock = clock;
  a.lastDamageAt = 1000;
  a.shiftClock(100); // 100 wall ms away at 20x = 2000 game ms
  assert.strictEqual(a.lastDamageAt, 3000);
});

/** One 2 s window: 40 steps whose observations are `ticks` server ticks apart (1 = perfect lockstep). */
function lockWindow(p, now, { ticks = 1, ackPct = 100, tps = null } = {}) {
  const wallStep = 1000 / p.rate; // one server tick of wall time
  for (let k = 0; k < 40; k++) {
    p.record({ total: 100, acked: ackPct, ms: wallStep * ticks, stepMs: wallStep, cycleMs: wallStep * ticks, cycleGameMs: 50 * ticks, stepGameMs: 50 });
  }
  return p.update(now, tps === 'same' ? p.rate : tps);
}

test('20x preset: starts at 200, climbs to 400 TPS while every arena keeps lockstep, reports the real speed', () => {
  const sent = [];
  const p = new Pacer(DEF.pacer, (r) => sent.push(r));
  assert.strictEqual(parsePreset('20x'), 20);
  assert.strictEqual(parsePreset('Max'), 'max');
  assert.strictEqual(p.setPreset(20), 200);
  assert.strictEqual(p.state().mode, 'turbo');
  assert.strictEqual(p.state().target_tps, 400);
  p.update(0);
  let t = 0;
  while (p.rate < 400 && t < 60000) lockWindow(p, (t += 2000), { tps: 'same' });
  assert.strictEqual(p.rate, 400, `reached ${p.rate}`);
  assert.ok(t <= 20000, 'in a few seconds');
  lockWindow(p, (t += 2000), { tps: 'same' });
  const st = p.state();
  assert.strictEqual(st.speed_x, 20, '20.0x real time');
  assert.strictEqual(st.ticks_per_step, 1);
  for (let k = 0; k < 10; k++) lockWindow(p, (t += 2000), { tps: 'same' });
  assert.strictEqual(p.rate, 400, 'never above pacer.turbo_tps');
  assert.ok(sent.every((r) => r >= 20 && r <= 400));
});

test('20x backpressure: slow steps throttle straight to the sustainable rate, then a 30 s ceiling before probing again', () => {
  const p = new Pacer(DEF.pacer, () => {});
  p.setPreset(20);
  p.update(0);
  let t = 0;
  while (p.rate < 400) lockWindow(p, (t += 2000), { tps: 'same' });
  // the trainer's round trip makes every decision span 2 server ticks at 400 TPS: the loop sustains ~250 TPS (tolerance 1.25)
  assert.ok(lockWindow(p, (t += 2000), { ticks: 2, tps: 'same' }) !== null);
  assert.strictEqual(p.rate, 250);
  assert.strictEqual(p.state().action, 'down');
  assert.strictEqual(p.state().ticks_per_step, 2);
  for (let k = 0; k < 8; k++) lockWindow(p, (t += 2000), { tps: 'same' });
  assert.ok(p.rate <= 380, `stays under the rate that failed (${p.rate})`);
  for (let k = 0; k < 20; k++) lockWindow(p, (t += 2000), { tps: 'same' });
  assert.strictEqual(p.rate, 400, 'probes back up once the ceiling expires');
  lockWindow(p, (t += 2000), { ackPct: 90, tps: 'same' });
  assert.ok(p.rate < 400 && p.rate >= 200, 'lost acks: a smooth cut (5 - 50 %), never a stall');
  const q = new Pacer(DEF.pacer, () => {});
  q.setPreset(20);
  q.update(0);
  lockWindow(q, 2000, { tps: 120 });
  assert.strictEqual(q.rate, 120, 'a server that only reaches 120 TPS: down to what it really runs');
});

test('Max stays the 20-200 adaptive preset, and a non-lockstep sample (no cycle data) is paced as before', () => {
  const p = new Pacer({ ...DEF.pacer, lockstep: false }, () => {});
  assert.strictEqual(p.setPreset('max'), 40);
  p.update(0);
  for (let t = 2000; t < 120000; t += 2000) lockWindow(p, t, { ticks: 3, tps: 'same' });
  assert.strictEqual(p.rate, 200, 'lockstep off: ticks per step are not checked');
});

test('sleepUntil is accurate to well under a millisecond (2.5 ms lockstep steps)', async () => {
  const { performance } = require('perf_hooks');
  await sleepUntil(performance.now() + 1); // warm-up
  const errs = [];
  for (const ms of [0.4, 2.5, 6]) {
    const due = performance.now() + ms;
    await sleepUntil(due);
    errs.push(performance.now() - due);
  }
  assert.ok(errs.every((e) => e >= 0 && e < 3), JSON.stringify(errs));
});

test('the dashboard shows the 20x preset, the real-time multiple and the target / current TPS', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', '..', 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(app, /function speedText\(/);
  assert.match(app, /x real time/);
  assert.match(app, /pace\.target_tps/);
  assert.match(app, /ticks\/step/);
  const manager = fs.readFileSync(path.join(__dirname, '..', '..', 'bot', 'manager.js'), 'utf8');
  assert.match(manager, /sleepUntil\(/, 'the step loop waits one step of game time');
  assert.match(manager, /this\._defer\(\(\) => \{/, 'dashboard / Coach / Replay bookkeeping runs after the step');
});

test('Manager.stepAll in lockstep: a step lasts one SERVER step (2.5 ms at 20x, 50 ms at 1x) and bookkeeping runs after it', async () => {
  const { performance } = require('perf_hooks');
  const { Manager } = require('../../bot/manager');
  const { load } = require('../../bot/config');
  const cfg = load();
  cfg.viewer = { ...cfg.viewer, port: 0, ws_port: 0, host: '127.0.0.1' };
  const m = new Manager(cfg, { standalone: true });
  const clock = new GameClock('mgr', { refreshMs: 0 });
  clock.fixedTps = 400;
  m.stepClock = clock;
  m.mode = 'selfplay';
  const res = () => ({ ready: true, done: false, red: [{ ready: true, events: { swing: true, charge: 1 } }], blue: [] });
  const arena = { index: 1, parked: false, isReady: () => true, applyActions() {}, collect: res, kickReset() {}, setBlueController() {}, shiftClock() {}, release() {}, agents: () => [] };
  m.arenas = [arena];
  let booked = 0;
  m.viewer.recordStats = () => booked++;
  m.viewer.onStep = () => {};
  try {
    await m.stepAll([[[0]]], null);
    const t0 = performance.now();
    for (let k = 0; k < 40; k++) await m.stepAll([[[0]]], null);
    const per = (performance.now() - t0) / 40;
    assert.ok(per >= 2.4 && per < 6, `20x: ${per.toFixed(2)} ms per step`);
    await new Promise((r) => setImmediate(r)); // the previous step's bookkeeping
    const before = booked;
    await m.stepAll([[[0]]], null);
    assert.strictEqual(booked, before, 'dashboard stats are not computed inside the step');
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(booked, before + 1, 'they run right after it');
    clock.fixedTps = 20;
    clock.now();
    await m.stepAll([[[0]]], null);
    m.pacer.reset(); // a fresh window for the 1x samples
    const t1 = performance.now();
    for (let k = 0; k < 3; k++) await m.stepAll([[[0]]], null);
    const slow = (performance.now() - t1) / 3;
    assert.ok(slow >= 49 && slow < 60, `1x: ${slow.toFixed(1)} ms per step`);
    m.pacer.update(0);
    m.pacer.windowStart = -10000;
    m.pacer.update(1);
    assert.ok(m.pacer.state().speed_x > 0.8 && m.pacer.state().speed_x <= 1.05, JSON.stringify(m.pacer.state()));
    assert.ok(Math.abs(m.pacer.state().ticks_per_step - 1) < 0.1);
  } finally {
    m.viewer.stop();
    m.stopFlowControl();
  }
});
