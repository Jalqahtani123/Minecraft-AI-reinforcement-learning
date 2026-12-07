'use strict';
// Screen Control runs standalone (no PaperMC) and picks targets in Singleplayer-friendly ways.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { load } = require('../../bot/config');
const { Manager } = require('../../bot/manager');
const { pickTarget, persistRequireNameplate, ScreenSession, TARGET_MODES } = require('../../bot/screen');
const { buildPlan, supervisorCommand, shouldOpenBrowser } = require('../launcher');

const ROOT = path.resolve(__dirname, '..', '..');
const launcher = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'launcher.js'), '--skip-check', '--dry-run', ...a], { encoding: 'utf8', env: { ...process.env, VEXBOT_NO_BROWSER: '1' } });

test('option 2 plans a standalone run: no PaperMC (--lazy-server); training, duel and the dashboard menu still start it', () => {
  const [, screenArgs] = supervisorCommand(buildPlan(2, {}, { server: { port: 25565 } }).request);
  assert.ok(screenArgs.includes('--lazy-server') && !screenArgs.includes('--local-server'), screenArgs.join(' '));
  assert.ok(screenArgs.includes('--mode idle --standalone'));
  for (const request of [{ mode: 'train' }, { mode: 'play' }, { mode: 'idle' }]) {
    const args = supervisorCommand(request)[1];
    assert.ok(args.includes('--local-server') && !args.includes('--lazy-server'), request.mode);
    assert.ok(!args.join(' ').includes('--standalone'));
  }
  const out = launcher('--choice', '2');
  assert.strictEqual(out.status, 0, out.stderr);
  const line = out.stdout.split('\n').find((l) => l.includes('supervisor.js'));
  assert.match(line, /--lazy-server/);
  assert.ok(!/--local-server/.test(line));
  assert.match(out.stdout, /no PaperMC server/);
});

test('the supervisor with --lazy-server never starts Java / PaperMC', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'supervisor.js'), '--lazy-server', '--', process.execPath, '-e', 'process.exit(0)'], { encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(!/starting local server|waiting for 127\.0\.0\.1/.test(r.stdout), r.stdout);
});

test('standalone Manager boots the dashboard without connecting to PaperMC; Training asks for it on demand', async () => {
  const cfg = load();
  cfg.viewer = { ...cfg.viewer, port: 0, ws_port: 0, host: '127.0.0.1' };
  const m = new Manager(cfg, { standalone: true });
  let connects = 0;
  m.referee.connect = async () => {
    connects += 1;
  };
  await m.init({ waitForServer: false });
  try {
    assert.strictEqual(connects, 0, 'no referee connection (no server on 127.0.0.1:25565 is needed)');
    assert.strictEqual(m.localServer, 'off');
    assert.strictEqual(m.serverReady, false);
    assert.strictEqual(m.viewer.frame(false).server_ready, true, 'the dashboard cards stay clickable');
    assert.strictEqual(m.viewer.frame(false).local_server, 'off');
    // not launched by the supervisor (no IPC): asking for the server fails loudly instead of hanging
    assert.throws(() => m.ensureLocalServer(), /not managed here/);
    // under a supervisor the request is sent once and the referee connects
    const sent = [];
    process.send = (msg) => sent.push(msg);
    try {
      await m.ensureLocalServer();
      await m.ensureLocalServer();
    } finally {
      delete process.send;
    }
    assert.deepStrictEqual(sent, [{ type: 'start-local-server' }]);
    assert.strictEqual(connects, 1);
    assert.strictEqual(m.localServer, 'ready');
  } finally {
    await m.viewer.stop();
  }
  // Screen Control itself without any server to watch: a clear message, nothing started
  const solo = new Manager(cfg, { standalone: true });
  solo.screenPlayer = 'Steve_1';
  await assert.rejects(() => solo._setMode('screen', undefined, 'python'), /needs a server to watch/);
});

test('browser auto-open: --no-browser, VEXBOT_NO_BROWSER=1 or viewer.open_browser=false turn it off', () => {
  assert.strictEqual(shouldOpenBrowser({}, {}, { viewer: {} }), true);
  assert.strictEqual(shouldOpenBrowser({ noBrowser: true }, {}, {}), false);
  assert.strictEqual(shouldOpenBrowser({}, { VEXBOT_NO_BROWSER: '1' }, {}), false);
  assert.strictEqual(shouldOpenBrowser({}, { VEXBOT_NO_BROWSER: '0' }, {}), true);
  assert.strictEqual(shouldOpenBrowser({}, {}, { viewer: { open_browser: false } }), false);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'), 'utf8')).viewer.open_browser, true);
});

const v = (x, y, z) => ({ x, y, z, distanceTo: (o) => Math.hypot(x - o.x, y - o.y, z - o.z) });
// mineflayer yaw 0 looks toward -z: a target at (0,0,-d) is dead ahead, (0,0,+d) is behind
const me = { position: v(0, 0, 0), yaw: 0, pitch: 0 };
const ent = (over) => ({ type: 'player', username: 'Alex', position: v(0, 0, -5), metadata: [], ...over });

test('target detection: default mode locks onto nameless players and humanoid models in front of the crosshair', () => {
  assert.deepStrictEqual(Object.keys(TARGET_MODES), ['nameplate', 'humanoid']);
  const npc = ent({ username: undefined, position: v(0, 0, -6) });
  const zombie = ent({ type: 'mob', name: 'zombie', username: undefined, position: v(0, 0, -4) });
  const cow = ent({ type: 'mob', name: 'cow', username: undefined, position: v(0, 0, -2) });
  const behind = ent({ username: 'Behind', position: v(0, 0, 3) });
  assert.strictEqual(pickTarget(me, [cow, npc]), npc, 'a player without a nameplate is a valid target, a cow is not');
  assert.strictEqual(pickTarget(me, [npc, zombie]), zombie, 'humanoid mobs count, the closer one in front wins');
  assert.strictEqual(pickTarget(me, [behind, npc]), npc, 'in front of the crosshair beats a closer one behind');
  assert.strictEqual(pickTarget(me, [behind]), behind, 'falls back to the nearest humanoid so the brain can turn toward it');
  assert.strictEqual(pickTarget(me, [ent({ position: v(0, 0, -100) })]), null, 'out of range');
  assert.strictEqual(pickTarget(me, [ent({ username: 'PvpBot_2' })], { ignore: (e) => /^PvpBot/.test(e.username) }), null, 'our own bots are ignored');
});

test('target detection: Require Nameplate ON accepts only visible named players', () => {
  const opts = { requireNameplate: true };
  const named = ent({ position: v(0, 0, -8) });
  const nameless = ent({ username: undefined, position: v(0, 0, -3) });
  const invisible = ent({ username: 'Ghost', metadata: [0x20], position: v(0, 0, -2) });
  const zombie = ent({ type: 'mob', name: 'zombie', username: undefined, position: v(0, 0, -2) });
  assert.strictEqual(pickTarget(me, [nameless, invisible, zombie, named], opts), named);
  assert.strictEqual(pickTarget(me, [nameless, invisible, zombie], opts), null);
  assert.ok(pickTarget(me, [nameless, invisible, zombie]), 'OFF still finds a target among the same entities');
});

test('Require Nameplate defaults to OFF, is saved by the dashboard toggle and read by the session', () => {
  const cfg = load();
  assert.strictEqual(cfg.screen.require_nameplate, false);
  assert.strictEqual(new ScreenSession(cfg, { run() {} }, () => false, { player: 'Steve_1' }).requireNameplate, false);
  assert.strictEqual(new ScreenSession({ ...cfg, screen: { ...cfg.screen, require_nameplate: true } }, { run() {} }, () => false, { player: 'Steve_1' }).requireNameplate, true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-np-'));
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ parallel_arenas: 7, screen: { mc_sensitivity: 0.3 } }));
  persistRequireNameplate(file, true);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { parallel_arenas: 7, screen: { mc_sensitivity: 0.3, require_nameplate: true } });
  const page = require('../../bot/ui/page');
  assert.match(page, /id="screen-nameplate"/);
  assert.match(page, /Require Nameplate/);
  assert.ok(!/id="screen-nameplate"[^>]*checked/.test(page), 'unchecked by default');
});
