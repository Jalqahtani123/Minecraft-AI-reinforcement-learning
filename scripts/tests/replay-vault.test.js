'use strict';
// Persistent Replay Vault (replays/, the newest 25 duels across restarts, atomic writes) and the automatic highlight tags
// (Combo Streak, Falling-Crit Finish, Shield-Break Stun); the zero-compression / no-stats PaperMC tuning and the adaptive
// viewer broadcast rate (5 Hz while training at 20x / Max, 30 Hz in duels). Temporary folders only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ReplayRecorder, highlights, REPLAY_FIELDS } = require('../../bot/replays');
const { Viewer } = require('../../bot/viewer');

const CONFIG = path.resolve(__dirname, '..', '..', 'config');
const DEF = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-replays-'));

const f = (name, team, x, hp, o = {}) => ({ name, team, x, y: 64, z: 0, yaw: 0, pitch: 0, hp, keys: {}, cooldown: 1, blocking: false, eliminated: false, vy: 0, item: 'diamond_sword', ...o });

/** A recorder whose clock we drive: frames 50 ms apart. */
function clocked(rec) {
  let now = 1_700_000_000_000;
  const real = Date.now;
  return {
    step(...a) {
      Date.now = () => now;
      try {
        rec.step(...a);
      } finally {
        Date.now = real;
      }
      now += 50;
    },
    finish(...a) {
      Date.now = () => now;
      try {
        return rec.finish(...a);
      } finally {
        Date.now = real;
      }
    },
  };
}

test('replays are written to replays/<id>.json atomically, survive a restart and only the newest 25 are kept', async () => {
  const root = tmp();
  const rec = new ReplayRecorder({ ...DEF.replay, min_frames: 2 }, { root });
  assert.strictEqual(DEF.replay.keep, 25);
  assert.strictEqual(rec.dir, path.join(root, 'replays'));
  for (let k = 0; k < 30; k++) {
    for (let n = 0; n < 3; n++) rec.step('match', [f('A', 'TeamA', n, 20), f('B', 'TeamB', 3, 20 - n)]);
    rec.finish('win', 'red');
  }
  await rec.flush();
  const files = fs.readdirSync(path.join(root, 'replays'));
  assert.strictEqual(files.filter((x) => x.endsWith('.json')).length, 25, 'the vault keeps the newest 25');
  assert.ok(!files.some((x) => x.endsWith('.tmp')), 'atomic: no temp file left');
  fs.mkdirSync(path.join(root, 'replays', 'human_demos'));
  fs.writeFileSync(path.join(root, 'replays', 'human_demos', 'keep.json'), '{}');
  fs.writeFileSync(path.join(root, 'replays', 'notes.json'), '{}');
  const newest = rec.list()[0];
  const again = new ReplayRecorder({ ...DEF.replay, min_frames: 2 }, { root });
  assert.strictEqual(again.list().length, 25, 'a restarted dashboard sees them');
  assert.strictEqual(again.list()[0].id, newest.id);
  assert.strictEqual(again.get(newest.id).frames.length, 3, 'frames are read from disk on demand');
  for (let n = 0; n < 3; n++) again.step('fight', [f('Bot', 'TeamA', n, 20), f('Steve', 'TeamB', 3, null)]);
  again.finish('stopped');
  await again.flush();
  assert.strictEqual(fs.readdirSync(path.join(root, 'replays')).filter((x) => /^\d{8}T\d{6}-/.test(x)).length, 25);
  assert.ok(fs.existsSync(path.join(root, 'replays', 'human_demos', 'keep.json')), 'human demos are never pruned');
  assert.ok(fs.existsSync(path.join(root, 'replays', 'notes.json')), 'only files this recorder wrote are pruned');
  assert.ok(!path.relative(root, rec.dir).startsWith('models'), 'never inside models/');
  fs.rmSync(root, { recursive: true, force: true });
});

test('without a root (node --test, persist off) replays stay in memory', () => {
  const rec = new ReplayRecorder({ min_frames: 1 });
  assert.strictEqual(rec.dir, null);
  const off = new ReplayRecorder({ persist: false }, { root: tmp() });
  assert.strictEqual(off.dir, null);
  assert.deepStrictEqual(REPLAY_FIELDS.slice(-2), ['vy', 'item'], 'new fields are appended, older frames still play');
});

test('Combo Streak: 4+ hits in a row by one fighter, each within 1.5 s, not broken by a hit taken', () => {
  const rec = new ReplayRecorder({ min_frames: 1 });
  const c = clocked(rec);
  let a = 20;
  let b = 20;
  const hitB = () => (b -= 1);
  // 4 hits on B 600 ms apart (12 frames), then A gets hit, then 2 more hits: one 4-hit combo
  for (let k = 0; k < 80; k++) {
    if ([1, 13, 25, 37, 70, 74].includes(k)) hitB();
    if (k === 50) a -= 2;
    c.step('match', [f('A', 'TeamA', 0, a), f('B', 'TeamB', 2.5, b)]);
  }
  const rep = c.finish('time');
  const combos = rep.highlights.filter((h) => h.kind === 'combo');
  assert.strictEqual(combos.length, 1);
  assert.strictEqual(combos[0].who, 'A');
  assert.strictEqual(combos[0].label, '4-hit combo');
  assert.strictEqual(combos[0].k, 1, "starts at the first hit");
  assert.strictEqual(combos[0].end_k, 37);
  // gaps over 1.5 s break the streak
  const slow = new ReplayRecorder({ min_frames: 1 });
  const s = clocked(slow);
  b = 20;
  for (let k = 0; k < 160; k++) {
    if (k % 40 === 1) b -= 1;
    s.step('match', [f('A', 'TeamA', 0, 20), f('B', 'TeamB', 2.5, b)]);
  }
  assert.deepStrictEqual(s.finish('time').highlights, []);
});

test('Falling-Crit Finish: the last blow lands while the attacker falls; a grounded finish is not tagged', () => {
  const run = (vy, y) => {
    const rec = new ReplayRecorder({ min_frames: 1 });
    const c = clocked(rec);
    for (let k = 0; k < 10; k++) c.step('match', [f('A', 'TeamA', 0, 20, { y: k === 9 ? y : 64, vy: k === 9 ? vy : 0 }), f('B', 'TeamB', 2, k === 9 ? 0 : 4)]);
    return c.finish('kill', 'red').highlights;
  };
  const hl = run(-0.4, 64.9);
  assert.strictEqual(hl.length, 1);
  assert.deepStrictEqual([hl[0].kind, hl[0].who, hl[0].k], ['crit_finish', 'A', 9]);
  assert.deepStrictEqual(run(0, 64), []);
});

test('Shield-Break Stun: shield drops after an axe swing, sword damage follows within 1.5 s', () => {
  const rec = new ReplayRecorder({ min_frames: 1 });
  const c = clocked(rec);
  for (let k = 0; k < 40; k++) {
    const item = k < 12 ? 'diamond_axe' : 'diamond_sword';
    const swing = k === 9 ? { lmb: true } : {};
    c.step('match', [f('A', 'TeamA', 0, 20, { item, keys: swing }), f('B', 'TeamB', 2.5, k < 20 ? 20 : 13, { blocking: k < 10, item: 'shield' })]);
  }
  const hl = c.finish('time').highlights;
  const s = hl.find((h) => h.kind === 'shield_break');
  assert.ok(s, JSON.stringify(hl));
  assert.deepStrictEqual([s.who, s.k, s.end_k], ['A', 10, 20]);
  // no follow-up damage: no highlight
  const quiet = new ReplayRecorder({ min_frames: 1 });
  const q = clocked(quiet);
  for (let k = 0; k < 40; k++) q.step('match', [f('A', 'TeamA', 0, 20, { item: 'diamond_axe', keys: k === 9 ? { lmb: true } : {} }), f('B', 'TeamB', 2.5, 20, { blocking: k < 10 })]);
  assert.deepStrictEqual(q.finish('time').highlights, []);
  assert.deepStrictEqual(highlights({ frames: [] }), []);
});

test('the Replay Studio shows highlight markers on the scrub bar and jumps there at 0.25x', () => {
  const html = require('../../bot/ui/page');
  const app = fs.readFileSync(path.join(__dirname, '..', '..', 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(html, /id="rp-scrub"[^>]*><div id="rp-marks"/);
  assert.match(html, /id="rp-hl"/);
  assert.match(app, /function drawHighlights\(rep\)/);
  assert.match(app, /rp\.speed = 0\.25;/);
  assert.match(html, /the last 25 1v1 Match and server bot duels/);
});

test('viewer broadcast: 5 Hz while training at 20x / Max, 30 Hz in 1v1 Match / Fight Bot, 20 Hz otherwise', () => {
  const manager = { mode: 'selfplay', speed: 20, arenas: [] };
  const v = new Viewer({ ...DEF, viewer: { ...DEF.viewer, enabled: false } }, manager, { share: { pinHint: null }, access: { pin: '0000' } });
  assert.strictEqual(v.broadcastInterval(), 200);
  manager.speed = 'max';
  assert.strictEqual(v.broadcastInterval(), 200);
  manager.speed = 5;
  assert.strictEqual(v.broadcastInterval(), 50);
  manager.speed = 1;
  assert.strictEqual(v.broadcastInterval(), 50);
  for (const mode of ['match', 'play']) {
    Object.assign(manager, { mode, speed: 20 });
    assert.strictEqual(v.broadcastInterval(), 33, `${mode} at full rate`);
  }
  Object.assign(manager, { mode: 'idle', speed: 'max' });
  assert.strictEqual(v.broadcastInterval(), 50);
  assert.deepStrictEqual([DEF.viewer.interval_ms, DEF.viewer.duel_interval_ms, DEF.viewer.turbo_interval_ms], [50, 33, 200]);
});

test('PaperMC: no packet compression over loopback, no stats / advancement saving', () => {
  const server = require('../../scripts/setup_local_server');
  const props = server.serverProperties({ server: { port: 25565 } });
  assert.match(props, /^network-compression-threshold=-1$/m);
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'server.properties'), 'network-compression-threshold=256\nmotd=x\n');
  fs.writeFileSync(path.join(dir, 'spigot.yml'), 'advancements:\n  disable-saving: false\n  disabled:\n  - minecraft:story/disabled\nstats:\n  disable-saving: false\n  forced-stats: {}\n');
  server.tuneServerFiles(dir);
  assert.match(fs.readFileSync(path.join(dir, 'server.properties'), 'utf8'), /network-compression-threshold=-1\nmotd=x/);
  const spigot = fs.readFileSync(path.join(dir, 'spigot.yml'), 'utf8');
  assert.match(spigot, /advancements:\n {2}disable-saving: true\n {2}disabled:\n {2}- minecraft:story\/disabled/);
  assert.match(spigot, /stats:\n {2}disable-saving: true\n {2}forced-stats: \{\}/);
  assert.deepStrictEqual(server.tuneServerFiles(dir), [], 'idempotent');
  const { WORLD_RULES } = require('../../bot/referee');
  assert.ok(WORLD_RULES.some((r) => /max_entity_cramming 0/.test(Array.isArray(r) ? r.join(' ') : String(r))), 'entity cramming off');
  fs.rmSync(dir, { recursive: true, force: true });
});
