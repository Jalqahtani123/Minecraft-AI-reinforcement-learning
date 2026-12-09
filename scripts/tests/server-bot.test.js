'use strict';
// Standalone Server Bot (Bot Takeover on any server, you do not join it): username + offline / Microsoft login, the Bot
// Spectator View (radar, nearby players, chat log, clickable server GUI slots), Auto-Hunt Nearest Player (takeover.auto_hunt)
// and the Auto-Queue & Re-Match Macro Loop (takeover.auto_requeue). The mineflayer bot is a stub; nothing joins a server.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const { TakeoverSession } = require('../../bot/takeover');
const { nearestPlayer, approachControls, radarEntries, windowSnapshot, normalizeMacro, RequeueLoop, lookAngles } = require('../../bot/hunter');
const { Viewer, buildStartRequest } = require('../../bot/viewer');
const html = require('../../bot/ui/page');

const ROOT = path.resolve(__dirname, '..', '..');
const DEF = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'), 'utf8'));

test('settings: the standalone server bot defaults are off and in both default copies', () => {
  const t = DEF.takeover;
  assert.deepStrictEqual([t.auth, t.username, t.auto_hunt, t.auto_requeue, t.hunt_radius, t.engage_distance, t.reconnect_delay_s], ['offline', '', false, false, 64, 6, 10]);
  const { CANONICAL_SETTINGS } = require('../../bot/defaults');
  assert.deepStrictEqual(CANONICAL_SETTINGS.takeover, t);
});

test('hunter: nearest player, look angles (mineflayer yaw), approach jumps at a wall, radar in the bot frame', () => {
  const me = new Vec3(0, 64, 0);
  const players = [{ username: 'Far', position: new Vec3(0, 64, -50) }, { username: 'Near', position: new Vec3(10, 64, 0) }, { username: 'PvpBot', position: new Vec3(1, 64, 0) }];
  assert.strictEqual(nearestPlayer(me, players, { skip: (n) => n === 'PvpBot' }).entity.username, 'Near');
  assert.strictEqual(nearestPlayer(me, players, { radius: 5, skip: (n) => n === 'PvpBot' }), null);
  assert.ok(Math.abs(lookAngles({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -5 }).yaw) < 1e-9, 'north (-Z) = yaw 0');
  assert.ok(Math.abs(lookAngles({ x: 0, y: 0, z: 0 }, { x: -5, y: 0, z: 0 }).yaw - Math.PI / 2) < 1e-9, 'west = +90 deg (left turn)');
  const c = approachControls({ me, target: new Vec3(0, 64, -20), collided: true, onGround: true });
  assert.deepStrictEqual([c.forward, c.sprint, c.jump], [true, true, true]);
  assert.strictEqual(approachControls({ me, target: new Vec3(0, 64, -2), collided: false }).sprint, false);
  // facing north (yaw 0): a player to the east is on the right; facing west (yaw +90 deg) the same player is behind
  const [r] = radarEntries(me, 0, [{ username: 'East', position: new Vec3(10, 64, 0) }]);
  assert.deepStrictEqual([r.right, r.ahead], [10, -0]);
  const [b] = radarEntries(me, Math.PI / 2, [{ username: 'East', position: new Vec3(10, 64, 0) }]);
  assert.ok(Math.abs(b.ahead + 10) < 1e-6 && Math.abs(b.right) < 1e-6, JSON.stringify(b));
  assert.deepStrictEqual(radarEntries(me, 0, [{ username: 'Out', position: new Vec3(100, 64, 0) }]), []);
});

test('hunter: server GUI snapshot (container slots only) and macro validation', () => {
  const win = { id: 3, title: '{"text":"§6Queue"}', type: 'minecraft:generic_9x1', inventoryStart: 9, slots: [{ name: 'diamond_sword', displayName: 'Ranked Sword', count: 1 }, null, ...Array(30).fill(null)] };
  const w = windowSnapshot(win);
  assert.deepStrictEqual([w.id, w.size, w.slots.length, w.slots[0].name, w.slots[1].name], [3, 9, 9, 'Ranked Sword', null]);
  assert.strictEqual(windowSnapshot(null), null);
  assert.deepStrictEqual(normalizeMacro([], '/queue sword'), [{ type: 'chat', text: '/queue sword' }]);
  assert.deepStrictEqual(normalizeMacro([{ type: 'hotbar', slot: 1 }, { type: 'use' }, { type: 'wait', s: 99 }, { type: 'click', slot: 13 }]),
    [{ type: 'hotbar', slot: 1 }, { type: 'use' }, { type: 'wait', s: 30 }, { type: 'click', slot: 13, button: 0 }]);
  assert.throws(() => normalizeMacro([{ type: 'hotbar', slot: 10 }]), /1-9/);
  assert.throws(() => normalizeMacro([{ type: 'shell' }]), /type must be/);
  assert.throws(() => normalizeMacro(Array(13).fill('/q')), /at most 12/);
});

test('RequeueLoop: a death runs the macro after the delay, a kick reconnects with backoff, off does nothing', () => {
  const loop = new RequeueLoop({ enabled: true, macro: [{ type: 'chat', text: '/leave' }, { type: 'hotbar', slot: 1 }, { type: 'use' }, { type: 'click', slot: 13 }], delay_s: 2, step_gap_s: 0.5, reconnect_delay_s: 10 });
  const io = { log: [], chat: (t) => io.log.push(['chat', t]), hotbar: (n) => io.log.push(['hotbar', n]), use: () => io.log.push(['use']), click: (n, b) => io.log.push(['click', n, b]), reconnect: () => io.log.push(['reconnect']) };
  assert.ok(loop.onEvent('death', 0));
  assert.strictEqual(loop.onEvent('death', 100), false, 'already re-queuing');
  assert.deepStrictEqual(loop.tick(1999, io), []);
  loop.tick(2000, io);
  loop.tick(3600, io);
  assert.deepStrictEqual(io.log, [['chat', '/leave'], ['hotbar', 1], ['use'], ['click', 13, 0]]);
  loop.onEvent('end', 10000);
  loop.tick(19999, io);
  assert.strictEqual(io.log.filter((x) => x[0] === 'reconnect').length, 0);
  loop.tick(20000, io);
  assert.strictEqual(io.log.filter((x) => x[0] === 'reconnect').length, 1);
  loop.onEvent('end', 30000);
  assert.strictEqual(loop.state().reconnecting, true);
  assert.strictEqual(loop.reconnectAt, 30000 + 20000, 'the second reconnect waits twice as long');
  loop.setEnabled(false);
  assert.deepStrictEqual(loop.tick(1e9, io).length, 0);
  assert.strictEqual(loop.onEvent('death', 0), false);
});

/** A TakeoverSession with a stub mineflayer bot (an EventEmitter) standing at the origin; players at the given positions. */
function stubSession(players, opts = {}) {
  const s = new TakeoverSession(DEF, { run() {}, idle: async () => {} }, () => false, { external: true, ...opts });
  const calls = [];
  const me = { type: 'player', username: s.agent.username, id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false, velocity: new Vec3(0, 0, 0) };
  const bot = new EventEmitter();
  Object.assign(bot, {
    username: s.agent.username, entity: me, health: 20, quickBarSlot: 0, controlState: {}, inventory: { slots: [], items: () => [] },
    entities: { 1: me, ...Object.fromEntries(players.map((p, i) => [10 + i, { type: 'player', id: 10 + i, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0), ...p }])) },
    setControlState: (k, v) => { bot.controlState[k] = v; calls.push(['control', k, v]); },
    clearControlStates: () => { bot.controlState = {}; calls.push(['clear']); },
    look: async (y, p) => calls.push(['look', y, p]),
    setQuickBarSlot: (n) => calls.push(['slot', n]),
    activateItem: () => calls.push(['activate']),
    deactivateItem: () => {},
    chat: (t) => calls.push(['chat', t]),
    clickWindow: async (slot, button, mode) => calls.push(['clickWindow', slot, button, mode]),
    closeWindow: () => calls.push(['closeWindow']),
    swingArm: () => {},
    getControlState: (k) => !!bot.controlState[k],
    currentWindow: null,
  });
  s.agent.bot = bot;
  s.agent.alive = true;
  s.agent.connected = true;
  s.active = true;
  s._hook();
  return { s, bot, me, calls };
}

test('Auto-Hunt: the brain drives; a far player is approached (brain actions ignored), a near one is fought', () => {
  const { s, bot, calls } = stubSession([{ username: 'Steve', position: new Vec3(0, 64, -30) }], { autoHunt: true });
  assert.strictEqual(s.controller, 'brain', 'Auto-Hunt hands the bot to the brain');
  const r = s.collect();
  assert.strictEqual(r.ready, false, 'the brain waits while the bot walks');
  assert.strictEqual(s.hunt.phase, 'approach');
  assert.deepStrictEqual([bot.controlState.forward, bot.controlState.sprint], [true, true]);
  assert.ok(Math.abs(calls.find((c) => c[0] === 'look')[1]) < 1e-9, 'it faces the target (north)');
  bot.entities[10].position = new Vec3(0, 64, -4);
  s.collect();
  assert.strictEqual(s.hunt.phase, 'fight');
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'clear').length >= 1, true, 'the walk keys are released before the brain fights');
  // F7: you take the wheel, Auto-Hunt switches off
  s.setController('human');
  assert.deepStrictEqual([s.controller, s.autoHunt], ['human', false]);
  const st = s.state();
  assert.deepStrictEqual([st.hunt.on, st.radar[0].name], [false, 'Steve']);
});

test('Auto-Hunt with nobody around keeps searching (no walking, no brain step)', () => {
  const { s, bot } = stubSession([], { autoHunt: true });
  assert.strictEqual(s.collect().ready, false);
  assert.strictEqual(s.hunt.phase, 'searching');
  assert.notStrictEqual(bot.controlState.forward, true);
});

test('spectator view: chat in / out is logged, GUI slots are clickable in both modes, the window snapshot is in state()', () => {
  const { s, bot, calls } = stubSession([{ username: 'Alex', position: new Vec3(3, 64, 0) }]);
  bot.emit('messagestr', '§aAlex joined the queue', 'system');
  bot.emit('messagestr', 'ignored action bar', 'game_info');
  s.input({ chat: 'gg' });
  assert.deepStrictEqual(s.state().chat.map((c) => [c.text, c.dir]), [['Alex joined the queue', 'in'], ['gg', 'out']]);
  bot.currentWindow = { id: 2, title: 'Duels', inventoryStart: 9, slots: [{ name: 'iron_sword', displayName: 'Sword Duel', count: 1 }, ...Array(44).fill(null)] };
  s.setController('brain');
  s.input({ click: { slot: 0 } });
  s.input({ click: { slot: 999 } });
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'clickWindow'), [['clickWindow', 0, 0, 0]]);
  assert.strictEqual(s.state().window.slots[0].name, 'Sword Duel');
  s.input({ close_window: true });
  assert.ok(calls.some((c) => c[0] === 'closeWindow'));
});

test('Auto-Queue: a death runs the re-queue macro through the bot; a kick schedules a reconnect; Stop never reconnects', async () => {
  const cfg = { ...DEF, takeover: { ...DEF.takeover, requeue_command: '/queue sword', requeue_delay_s: 0 } };
  const s = new TakeoverSession(cfg, { run() {}, idle: async () => {} }, () => false, { external: true, autoRequeue: true });
  const bot = new EventEmitter();
  const said = [];
  Object.assign(bot, { username: s.agent.username, chat: (t) => said.push(t), clearControlStates() {}, deactivateItem() {}, entity: null, entities: {} });
  s.agent.bot = bot;
  s.active = true;
  s._hook();
  bot.emit('death');
  s._tickLoop();
  assert.deepStrictEqual(said, ['/queue sword']);
  let reconnects = 0;
  s._reconnect = async () => { reconnects += 1; };
  bot.emit('end');
  assert.strictEqual(s.requeue.state().reconnecting, true);
  s.requeue.reconnectAt = 0;
  s._tickLoop();
  assert.strictEqual(reconnects, 1);
  s.agent.disconnect = () => {};
  await s.stop();
  assert.strictEqual(s.requeue.enabled, false, 'Stop switches the loop off');
});

test('Fight Bot > Bot Takeover start request: username, offline / Microsoft login, Auto-Hunt and Auto-Queue', () => {
  const r = buildStartRequest({ mode: 'takeover', server: 'pvp.example.net:25566', kit: 'sword', auth: 'microsoft', username: 'Clutch_Bot', auto_hunt: true, auto_requeue: 'on' });
  assert.deepStrictEqual([r.host, r.port, r.microsoft, r.username, r.auto_hunt, r.auto_requeue, r.takeover], ['pvp.example.net', 25566, true, 'Clutch_Bot', true, true, true]);
  assert.strictEqual(buildStartRequest({ mode: 'takeover', server: 'x.net', auth: 'offline' }).microsoft, undefined);
  assert.throws(() => buildStartRequest({ mode: 'takeover', server: 'x.net', username: 'no spaces!' }), /3-16 letters/);
  assert.throws(() => buildStartRequest({ mode: 'takeover', server: 'x.net', auth: 'token' }), /offline or microsoft/);
  const py = fs.readFileSync(path.join(ROOT, 'rl', 'play.py'), 'utf8');
  assert.match(py, /HELLO_KEYS = \([^)]*"username", "auto_hunt", "auto_requeue", "controller"\)/, 'Python passes them back in the hello');
});

test('POST /api/takeover/hunt and /requeue save the switch and apply it live', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-srvbot-'));
  const settingsFile = path.join(dir, 'settings.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.default.json'), settingsFile);
  const rewardsFile = path.join(dir, 'rewards.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'rewards.default.json'), rewardsFile);
  const live = [];
  const manager = { push: () => true, arenas: [], setKit() {}, takeoverHunt: (on) => (live.push(['hunt', on]), on), takeoverRequeue: (on) => (live.push(['requeue', on]), on), takeoverState: () => null };
  const viewer = new Viewer({ ...DEF, viewer: { enabled: false, port: 0, ws_port: 0 } }, manager, { settingsFile, rewardsFile, share: { pinHint: null }, access: { pin: '0000' } });
  let r = await viewer._post('/api/takeover/hunt', { enabled: true }, {});
  assert.match(r.message, /Auto-Hunt on/);
  r = await viewer._post('/api/takeover/requeue', { enabled: true }, {});
  assert.match(r.message, /Auto-Queue & Re-Match on/);
  const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8')).takeover;
  assert.deepStrictEqual([saved.auto_hunt, saved.auto_requeue], [true, true]);
  assert.deepStrictEqual(live, [['hunt', true], ['requeue', true]]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('dashboard: 1v1 Match > Server Bot has username / login / the two switches; the takeover panel has the Bot Spectator View', () => {
  const fight = html.slice(html.indexOf('id="match-bot"'), html.indexOf('</fieldset>', html.indexOf('id="match-bot"')));
  for (const name of ['username', 'auth', 'auto_hunt', 'auto_requeue', 'controller']) assert.match(fight, new RegExp(`name="${name}"`));
  assert.match(fight, /<option value="offline">[\s\S]*<option value="microsoft">/);
  const panel = html.slice(html.indexOf('id="takeover-panel"'), html.indexOf('</section>', html.indexOf('id="takeover-panel"')));
  for (const id of ['tk-spec', 'tk-radar', 'tk-players', 'tk-chatlog', 'tk-gui', 'tk-hunt', 'tk-requeue']) assert.match(panel, new RegExp(`id="${id}"`));
  const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(app, /\$\('tk-players'\)\.innerHTML = [\s\S]*esc\(p\.name\)/, 'player names reach innerHTML only through esc()');
  assert.match(app, /<li class="\$\{c\.dir\}">\$\{esc\(c\.text\)\}/, 'chat lines are escaped');
});
