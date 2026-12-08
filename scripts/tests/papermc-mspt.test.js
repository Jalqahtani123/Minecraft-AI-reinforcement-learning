'use strict';
// PaperMC 1.21.11 MSPT tuning: JVM flags, idempotent server.properties / bukkit.yml / spigot.yml / paper-world-defaults.yml /
// paper-global.yml patches, live MSPT parsing and pacing, the compact 60-arena grid and stale-forceload cleanup.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const server = require('../setup_local_server');
const { Pacer, MsptTracker, parseMspt } = require('../../bot/pacer');
const { arenaGeometry, arenaCenter, gridFootprint, forceloadArea, GRID_COLS, ARENA_GAP } = require('../../bot/arena_layout');
const { Referee } = require('../../bot/referee');
const { migrateLegacySettings } = require('../../bot/defaults');

const ROOT = path.resolve(__dirname, '..', '..');
const DEF = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'), 'utf8'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-mspt-'));
const read = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');

// Excerpts of the files Paper 1.21.11 generates itself (same keys, nesting and indentation).
const FILES = {
  'server.properties': '#Minecraft server properties\nentity-broadcast-range-percentage=100\nmotd=keep me\nnetwork-compression-threshold=256\npause-when-empty-seconds=60\nrate-limit=0\nspawn-protection=16\nview-distance=10\n',
  'bukkit.yml': 'settings:\n  allow-end: true\n  warn-on-overload: true\n  connection-throttle: 4000\nspawn-limits:\n  monsters: 70\n  animals: 10\n  water-animals: 5\n  water-ambient: 20\n  water-underground-creature: 5\n  axolotls: 5\n  ambient: 15\nchunk-gc:\n  period-in-ticks: 600\nticks-per:\n  animal-spawns: 400\n  monster-spawns: 1\n  water-spawns: 1\n  water-ambient-spawns: 1\n  water-underground-creature-spawns: 1\n  axolotl-spawns: 1\n  ambient-spawns: 1\n  autosave: 6000\naliases: now-in-commands.yml\n',
  'spigot.yml': 'settings:\n  bungeecord: false\n  save-user-cache-on-stop-only: false\n  moved-wrongly-threshold: 0.0625\n  moved-too-quickly-multiplier: 10.0\n  netty-threads: 4\ncommands:\n  log: true\n  tab-complete: 0\nadvancements:\n  disable-saving: false\nstats:\n  disable-saving: false\nworld-settings:\n  default:\n    nerf-spawner-mobs: false\n    entity-activation-range:\n      animals: 32\n      monsters: 32\n      raiders: 64\n      misc: 16\n      water: 16\n      villagers: 32\n      flying-monsters: 32\n      tick-inactive-villagers: true\n    entity-tracking-range:\n      players: 128\n      animals: 96\n      monsters: 96\n      misc: 96\n      display: 128\n      other: 64\n',
  'config/paper-world-defaults.yml': '_version: 31\nchunks:\n  auto-save-interval: default\n  delay-chunk-unloads-by: 10s\n  max-auto-save-chunks-per-tick: 24\ncollisions:\n  max-entity-collisions: 8\nenvironment:\n  optimize-explosions: false\nmisc:\n  redstone-implementation: VANILLA\n  update-pathfinding-on-block-update: true\n',
  'config/paper-global.yml': '_version: 31\nwatchdog:\n  early-warning-delay: 10000\n  early-warning-every: 5000\n',
};
function paperDir() {
  const dir = tmp();
  for (const [name, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
const lines = (t) => t.split('\n').filter(Boolean).length;

test('JVM: ultra-low-pause G1, AlwaysPreTouch, PerfDisableSharedMem, 15 ms pauses and 4 Netty threads on every --server-ram size', () => {
  const want = '-Xms2G -Xmx8G -XX:+UseG1GC -XX:+AlwaysPreTouch -XX:+PerfDisableSharedMem -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=15 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M -XX:G1ReservePercent=15 -XX:InitiatingHeapOccupancyPercent=20 -Dio.netty.eventLoopThreads=4';
  assert.strictEqual(server.javaArgs(DEF.local_server).args.join(' '), want);
  for (const ram of server.RAM_CHOICES) assert.strictEqual(server.javaArgs(DEF.local_server, ram).args.join(' '), want.replace('-Xmx8G', `-Xmx${ram}`));
  const custom = server.javaArgs({ java_args: ['-XX:MaxGCPauseMillis=40', '-Dfoo=1'] }).args;
  assert.ok(custom.includes('-XX:MaxGCPauseMillis=40') && !custom.includes('-XX:MaxGCPauseMillis=15'), 'a hand-set flag wins');
  assert.ok(custom.includes('-XX:+AlwaysPreTouch') && custom.includes('-Dfoo=1'));
  const supervisor = fs.readFileSync(path.join(ROOT, 'scripts', 'supervisor.js'), 'utf8');
  assert.match(supervisor, /\[\.\.\.heap\.args, '-jar', ls\.jar, '--nogui'\]/, 'java <flags> -jar paper.jar --nogui');
});

test('settings migration: the old shipped java_args / arena spacing move to the new defaults, hand-tuned values stay', () => {
  const old = {
    local_server: { java_args: ['-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=35', '-XX:+UnlockExperimentalVMOptions', '-XX:+DisableExplicitGC', '-XX:G1NewSizePercent=30', '-XX:G1MaxNewSizePercent=40', '-XX:G1HeapRegionSize=8M'], max_ram: '12G' },
    arenas: { spacing: 500, width: 41 },
  };
  assert.strictEqual(migrateLegacySettings(old), 2);
  assert.deepStrictEqual(old.local_server.java_args, DEF.local_server.java_args);
  assert.strictEqual(old.local_server.max_ram, '12G', 'the RAM choice is kept');
  assert.strictEqual(old.arenas.spacing, 0);
  assert.strictEqual(old.arenas.width, 41);
  const mine = { local_server: { java_args: ['-XX:+UseZGC'] }, arenas: { spacing: 300 } };
  assert.strictEqual(migrateLegacySettings(mine), 0);
  assert.deepStrictEqual(mine, { local_server: { java_args: ['-XX:+UseZGC'] }, arenas: { spacing: 300 } });
});

test('PaperMC files: every MSPT key patched in place (no new keys in Paper-generated files), others kept, idempotent', () => {
  const dir = paperDir();
  const before = Object.fromEntries(Object.keys(FILES).map((n) => [n, lines(read(dir, n))]));
  const changed = server.tuneServerFiles(dir, { width: 33 });
  assert.deepStrictEqual(changed.sort(), ['bukkit.yml', path.join('config', 'paper-global.yml'), path.join('config', 'paper-world-defaults.yml'), 'server.properties', 'spigot.yml'].sort());
  for (const n of ['bukkit.yml', 'spigot.yml', 'config/paper-world-defaults.yml', 'config/paper-global.yml']) {
    assert.strictEqual(lines(read(dir, n)), before[n], `${n}: only existing keys changed (zero unknown keys)`);
  }
  const props = read(dir, 'server.properties');
  for (const kv of ['network-compression-threshold=-1', 'sync-chunk-writes=false', 'entity-broadcast-range-percentage=100', 'rate-limit=0', 'pause-when-empty-seconds=-1', 'spawn-protection=0', 'allow-nether=false', 'generate-structures=false', 'view-distance=3', 'simulation-distance=2']) {
    assert.strictEqual(props.split('\n').filter((l) => l === kv).length, 1, kv);
  }
  assert.match(props, /^motd=keep me$/m);
  const bukkit = read(dir, 'bukkit.yml');
  for (const k of ['monsters', 'animals', 'water-animals', 'water-ambient', 'water-underground-creature', 'axolotls', 'ambient']) assert.match(bukkit, new RegExp(`^ {2}${k}: 0$`, 'm'));
  // 0 = never spawn: Bukkit replaces a NEGATIVE ticks-per value with the Minecraft default (spawning back on)
  for (const k of ['autosave', 'monster-spawns', 'animal-spawns', 'water-spawns', 'ambient-spawns', 'water-ambient-spawns', 'axolotl-spawns']) assert.match(bukkit, new RegExp(`^ {2}${k}: 0$`, 'm'), k);
  assert.match(bukkit, /^ {2}warn-on-overload: false$/m);
  assert.match(bukkit, /^ {2}period-in-ticks: 600$/m);
  const spigot = read(dir, 'spigot.yml');
  assert.match(spigot, /^ {2}moved-wrongly-threshold: 100\.0$/m);
  assert.match(spigot, /^ {2}moved-too-quickly-multiplier: 100\.0$/m);
  assert.match(spigot, /^ {2}save-user-cache-on-stop-only: true$/m);
  assert.match(spigot, /^commands:\n {2}log: false$/m);
  assert.match(spigot, /^ {4}nerf-spawner-mobs: true$/m);
  assert.match(spigot, /entity-activation-range:\n( {6}[a-z-]+: 1\n){7} {6}tick-inactive-villagers: false\n/);
  assert.match(spigot, /entity-tracking-range:\n {6}players: 48\n {6}animals: 16\n {6}monsters: 16\n {6}misc: 16\n {6}display: 16\n {6}other: 16\n/);
  assert.match(spigot, /^ {2}netty-threads: 4$/m);
  const world = read(dir, 'config/paper-world-defaults.yml');
  for (const kv of ['auto-save-interval: -1', 'delay-chunk-unloads-by: 0s', 'max-auto-save-chunks-per-tick: 0', 'max-entity-collisions: 1', 'optimize-explosions: true', 'update-pathfinding-on-block-update: false', 'redstone-implementation: ALTERNATE_CURRENT']) {
    assert.match(world, new RegExp(`^ {2}${kv}$`, 'm'), kv);
  }
  assert.match(read(dir, 'config/paper-global.yml'), /watchdog:\n {2}early-warning-delay: 30000\n {2}early-warning-every: 30000\n/);
  assert.deepStrictEqual(server.tuneServerFiles(dir, { width: 33 }), [], 'a second start changes nothing');
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')), 'atomic: no temp files left');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('players tracking range covers the arena diagonal; generated server.properties carries the MSPT keys', () => {
  assert.strictEqual(server.trackingRanges({ width: 33 }).players, 48);
  assert.strictEqual(server.trackingRanges({ width: 63 }).players, 90);
  assert.strictEqual(server.trackingRanges({ width: 15 }).players, 48);
  // view distance covers the whole arena: max(2, ceil(width * 1.45 / 16))
  for (const [w, v] of [[15, 2], [33, 3], [63, 6], [64, 6], [undefined, 3], [9999, 32]]) assert.strictEqual(server.viewDistanceFor(w), v, `width ${w}`);
  assert.match(server.serverProperties({ server: { port: 1 }, arenas: { width: 63 } }), /^view-distance=6$/m);
  const wide = tmp();
  fs.writeFileSync(path.join(wide, 'server.properties'), 'view-distance=3\n');
  server.tuneServerFiles(wide, { width: 63 });
  assert.match(fs.readFileSync(path.join(wide, 'server.properties'), 'utf8'), /^view-distance=6$/m, 'a wider arena raises the view distance at the next start');
  const props = server.serverProperties({ server: { port: 25565 } });
  for (const kv of ['rate-limit=0', 'pause-when-empty-seconds=-1', 'network-compression-threshold=-1', 'sync-chunk-writes=false', 'entity-broadcast-range-percentage=100']) assert.match(props, new RegExp(`^${kv}$`, 'm'));
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'server.properties'), props);
  server.tuneServerFiles(dir, {});
  assert.deepStrictEqual(server.tuneServerFiles(dir, {}), [], 'generated + tuned agree');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('real Paper 1.21.11 files (when local_server/ was set up): tuning only rewrites keys Paper already has', { skip: !fs.existsSync(path.join(ROOT, 'local_server', 'config', 'paper-world-defaults.yml')) && 'local_server/ not set up' }, () => {
  const dir = tmp();
  for (const n of ['server.properties', 'bukkit.yml', 'spigot.yml', 'config/paper-world-defaults.yml', 'config/paper-global.yml']) {
    fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'local_server', n), path.join(dir, n));
  }
  const before = Object.fromEntries(['bukkit.yml', 'spigot.yml', 'config/paper-world-defaults.yml', 'config/paper-global.yml'].map((n) => [n, lines(read(dir, n))]));
  server.tuneServerFiles(dir, DEF.arenas);
  for (const [n, count] of Object.entries(before)) assert.strictEqual(lines(read(dir, n)), count, `${n}: every key exists in Paper's own file`);
  assert.deepStrictEqual(server.tuneServerFiles(dir, DEF.arenas), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('MSPT: /mspt replies parse (one message or two, comma decimals), other chat is ignored, EMA smoothing, stale after 10 s', () => {
  assert.deepStrictEqual(parseMspt('◴ 1.6/0.9/4.2, 1.7/0.9/5.0, 1.8/0.8/12.3'), { avg: 1.6, min: 0.9, max: 4.2 });
  assert.deepStrictEqual(parseMspt('Server tick times (avg/min/max) from last 5s, 10s, 1m:\n◴ 2.4/1.1/6.0, 2.0/1.0/6.0, 1.9/0.9/9.0'), { avg: 2.4, min: 1.1, max: 6 });
  assert.deepStrictEqual(parseMspt('◴ 1,9/0,8/3,5, 2,0/0,8/3,9, 2,1/0,7/8,0'), { avg: 1.9, min: 0.8, max: 3.5 });
  assert.strictEqual(parseMspt('Server tick times (avg/min/max) from last 5s, 10s, 1m:'), null);
  const t = new MsptTracker();
  assert.strictEqual(t.onMessage('Teleported Red_01 to 1.5/2.0/3.0', 0), null, 'not after a /mspt header');
  assert.strictEqual(t.value(0), null);
  t.asked(1000);
  assert.strictEqual(t.onMessage('Server tick times (avg/min/max) from last 5s, 10s, 1m:', 1050), null);
  assert.deepStrictEqual(t.onMessage('◴ 2.0/1.0/4.0, 2.0/1.0/4.0, 2.0/1.0/4.0', 1060), { avg: 2, min: 1, max: 4 });
  assert.strictEqual(t.value(1100), 2);
  t.onMessage('Server tick times (avg/min/max) from last 5s, 10s, 1m:\n◴ 4.0/1.0/9.0, 3.0/1.0/9.0, 2.0/1.0/9.0', 3000);
  assert.strictEqual(t.value(3000), 3, 'EMA 0.5: 2 -> 3, no jump to 4');
  assert.strictEqual(t.value(13001), null, 'stale after 10 s');
});

/** One healthy 2 s lockstep window at the pacer's rate, with a live MSPT reading. */
function window(p, now, mspt) {
  for (let k = 0; k < 40; k++) p.record({ total: 60, acked: 60, ms: 1000 / p.rate, stepMs: 1000 / p.rate, cycleMs: 1000 / p.rate, cycleGameMs: 50, stepGameMs: 50 });
  return p.update(now, p.rate, mspt);
}

test('20x pacing on live MSPT: ramps to 400 TPS under 2.2 ms, holds between 2.2 and 3.5 ms, eases off smoothly above 3.5 ms', () => {
  assert.deepStrictEqual([DEF.pacer.mspt_ramp_ms, DEF.pacer.mspt_throttle_ms, DEF.pacer.mspt_poll_ms], [2.2, 3.5, 2000]);
  const p = new Pacer(DEF.pacer, () => {});
  p.setPreset(20);
  p.update(0);
  let t = 0;
  while (p.rate < 400 && t < 60000) window(p, (t += 2000), 1.9);
  assert.strictEqual(p.rate, 400, 'MSPT 1.9 ms: all the way to 400 TPS');
  assert.strictEqual(p.state().mspt, 1.9);
  assert.strictEqual(p.state().mspt_source, 'paper');
  const q = new Pacer(DEF.pacer, () => {});
  q.setPreset(20);
  q.update(0);
  t = 0;
  for (let k = 0; k < 10; k++) window(q, (t += 2000), 2.8);
  assert.strictEqual(q.rate, 200, 'MSPT 2.8 ms: holds (no climb)');
  assert.strictEqual(q.state().action, 'hold');
  const before = p.rate;
  window(p, (t += 2000), 4.4);
  assert.strictEqual(p.state().action, 'down');
  assert.ok(p.rate < before && p.rate >= before * 0.85, `smooth: 400 -> ${p.rate} (<= 15 % per window)`);
  for (let k = 0; k < 20; k++) window(p, (t += 2000), 4.4);
  assert.ok(Math.abs(p.rate - 1000 / (4.4 * 1.15)) < 15, `settles near what 4.4 ms ticks sustain (${p.rate})`);
  // no /mspt reply: estimated from a server that cannot hold its rate
  const e = new Pacer(DEF.pacer, () => {});
  e.setPreset(20);
  e.update(0);
  for (let k = 0; k < 40; k++) e.record({ total: 10, acked: 10, ms: 5, stepMs: 5, cycleMs: 5, cycleGameMs: 50, stepGameMs: 50 });
  e.update(2000, 150, null);
  assert.strictEqual(e.state().mspt_source, 'estimate');
  assert.strictEqual(e.state().mspt, Math.round((1000 / 150) * 100) / 100);
});

test('the dashboard shows MSPT in the Steps/s subtitle and Telemetry > Tick pacer', () => {
  const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
  const fn = new Function(`${app.match(/const msptText = [^\n]*\n/)[0]}${app.match(/function speedText\([\s\S]*?\n\}\n/)[0]} return speedText;`)();
  assert.strictEqual(fn(7520, 20, 20, { tps: 376, target_tps: 400, mspt: 1.94, mspt_source: 'paper' }), '18.8x real time · 20x 376/400 TPS · 1.9 ms MSPT');
  assert.strictEqual(fn(null, 1, 1, { tps: 20 }), 'preset 1x 20 TPS', 'no MSPT yet: nothing shown');
  assert.match(fn(null, 1, 'max', { tps: 120, mspt: 8.3, mspt_source: 'estimate' }), / · ~8\.3 ms MSPT$/);
  assert.match(app, /\$\{msptText\(pace\) \? ` \| \$\{msptText\(pace\)\}` : ''\}/, 'Tick pacer line');
  const manager = fs.readFileSync(path.join(ROOT, 'bot', 'manager.js'), 'utf8');
  assert.match(manager, /this\.referee\.pollMspt\(now\)/);
  assert.match(manager, /this\.pacer\.update\(now, tps, mspt\)/);
});

test('60 arenas pack into a compact 8 x 8 grid: no overlap, >= 64 blocks between floors, pitch independent of width', () => {
  const origin = DEF.arenas.origin;
  for (const width of [15, 33, 63]) {
    const geo = arenaGeometry({ ...DEF.arenas, width });
    assert.strictEqual(geo.spacing, 128, `width ${width}: the 128-block compact pitch (resizing never moves an arena)`);
    const boxes = Array.from({ length: 60 }, (_, i) => {
      const c = arenaCenter(i + 1, geo, origin);
      const [x1, z1, x2, z2] = forceloadArea(c, geo);
      return { c, x1, z1, x2, z2 };
    });
    assert.deepStrictEqual(boxes[0].c, { x: origin.x, y: origin.y, z: origin.z }, 'Arena 1 stays at the origin');
    assert.strictEqual(new Set(boxes.map((b) => `${b.c.x},${b.c.z}`)).size, 60);
    for (let a = 0; a < 60; a++) {
      for (let b = a + 1; b < 60; b++) {
        const A = boxes[a];
        const B = boxes[b];
        assert.ok(A.x2 < B.x1 || B.x2 < A.x1 || A.z2 < B.z1 || B.z2 < A.z1, `width ${width}: cleared areas ${a + 1} and ${b + 1} overlap`);
        const gap = Math.max(Math.abs(A.c.x - B.c.x), Math.abs(A.c.z - B.c.z)) - (width - 1);
        assert.ok(gap >= ARENA_GAP, `width ${width}: floors ${a + 1} / ${b + 1} only ${gap} blocks apart`);
      }
    }
    const fp = gridFootprint(60, geo, origin);
    assert.ok(fp.x2 - fp.x1 <= GRID_COLS * 128 && fp.z2 - fp.z1 <= 8 * 128, 'inside 8 x 8 cells');
  }
  const geo = arenaGeometry(DEF.arenas);
  const fp = gridFootprint(60, geo, origin);
  assert.ok(Math.max(fp.x2 - fp.x1, fp.z2 - fp.z1) < (59 * 500) / 30, `${fp.x2 - fp.x1} blocks across: 30x tighter than the old 29,500-block line`);
  assert.strictEqual(arenaGeometry({ ...DEF.arenas, spacing: 300 }).spacing, 300, 'an explicit spacing is used');
  assert.strictEqual(arenaGeometry({ ...DEF.arenas, spacing: 40 }).spacing, 128, 'too small: compact');
  assert.strictEqual(DEF.arenas.spacing, 0);
});

test('referee: stale forceloads are dropped at world setup; /mspt polling only while connected', async () => {
  const sent = [];
  const r = new Referee({ server: { command_interval_ms: 0 }, arenas: DEF.arenas });
  r.bot = { chat: (m) => sent.push(m), entity: {} };
  await r.setupWorld();
  assert.strictEqual(sent[0], '/forceload remove all');
  assert.ok(sent.includes('/save-off'));
  assert.strictEqual(r.pollMspt(5000), true);
  await r.idle();
  assert.strictEqual(sent.at(-1), '/mspt');
  r.mspt.onMessage('Server tick times (avg/min/max) from last 5s, 10s, 1m:\n◴ 1.2/0.8/3.0, 1.3/0.8/3.0, 1.4/0.8/3.0', 5100);
  assert.strictEqual(r.mspt.value(5100), 1.2);
  r.ended = true;
  assert.strictEqual(r.pollMspt(7000), false, 'not connected: nothing queued');
});
