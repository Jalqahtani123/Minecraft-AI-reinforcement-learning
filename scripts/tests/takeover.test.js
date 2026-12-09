'use strict';
// Bot Takeover (bot/takeover.js): you drive one bot from the dashboard's Virtual Controller (keys, pointer-lock mouse look,
// LMB / RMB, hotbar 1-9, chat); F7 hands it to the AI brain (the normal Fight Bot step: 172-input observation + Smart Swing
// Gate) and takes it back. Record Takeover Into My Duels writes (the bot's own observation, your action) pairs in the brain's
// format. No Minecraft connection: the mineflayer bot is a stub; no file is written (the recorder keeps demos in memory).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Vec3 } = require('vec3');
const { TakeoverSession, takeoverAction } = require('../../bot/takeover');
const { HumanDemoRecorder } = require('../../bot/demos');
const { OBS_DIM } = require('../../bot/obs');
const { Viewer, buildStartRequest } = require('../../bot/viewer');

const CONFIG = path.resolve(__dirname, '..', '..', 'config');
const DEF = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));
const ENV = DEF.env;

/** A TakeoverSession whose single bot is a mineflayer stub that logs every call. */
function session(opts = {}) {
  const demos = new HumanDemoRecorder({ ...DEF.demos, min_frames: 1 }, ENV, {});
  const s = new TakeoverSession(DEF, { run() {}, idle: async () => {} }, () => false, { external: true, demos, record: !!opts.record });
  const calls = [];
  const me = { type: 'player', username: s.agent.username, id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) };
  const foe = { type: 'player', username: 'Steve', id: 7, position: new Vec3(0, 64, -2.5), yaw: Math.PI, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) };
  const control = {};
  const bot = {
    username: s.agent.username,
    entity: me,
    entities: { 1: me, 7: foe },
    health: 20,
    quickBarSlot: 0,
    controlState: control,
    inventory: { slots: [], items: () => [] },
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
  s.agent.bot = bot;
  s.agent.alive = true;
  s.agent.connected = true;
  s.active = true;
  return { s, bot, me, foe, calls, demos };
}

test('takeoverAction: what you did during a step becomes the 9 action heads in the brain format', () => {
  const yaw0 = ENV.yaw_bins_deg.indexOf(0);
  const pitch0 = ENV.pitch_bins_deg.indexOf(0);
  assert.deepStrictEqual(takeoverAction({ keys: {}, dyaw: 0, dpitch: 0 }, ENV), [0, 0, 0, 0, 0, yaw0, pitch0, 0, 0], 'idle = neutral');
  const a = takeoverAction({ keys: { forward: true, left: true, sprint: true }, jumped: true, clicked: true, dyaw: 1e3, dpitch: -1e3, rmb: true, slot: 4 }, ENV);
  assert.deepStrictEqual(a.slice(0, 5), [1, 1, 1, 1, 1]);
  assert.strictEqual(a[5], ENV.yaw_bins_deg.indexOf(Math.max(...ENV.yaw_bins_deg)), 'a huge turn left = the largest left bin');
  assert.strictEqual(a[6], ENV.pitch_bins_deg.indexOf(Math.min(...ENV.pitch_bins_deg)));
  assert.deepStrictEqual([a[7], a[8]], [1, 4]);
  assert.strictEqual(takeoverAction({ keys: { back: true, sprint: true } }, ENV)[3], 0, 'sprint only counts while moving forward');
  assert.strictEqual(takeoverAction({ keys: { forward: true, back: true } }, ENV)[0], 0, 'W + S cancel out');
});

test('you drive: keys, mouse look, hotbar 1-9, LMB on the target, RMB shield / use and chat reach the bot at once', () => {
  const { s, bot, calls } = session();
  assert.strictEqual(s.controller, 'human', 'a takeover starts with you in control');
  s.input({ keys: { forward: true, sprint: true, jump: true } });
  assert.deepStrictEqual([bot.controlState.forward, bot.controlState.sprint, bot.controlState.jump], [true, true, true]);
  s.input({ keys: { forward: false } });
  assert.strictEqual(bot.controlState.sprint, false, 'sprint only while W is held, like a keyboard');
  s.input({ look: { dyaw: 10, dpitch: -5 } });
  const look = calls.filter((c) => c[0] === 'look').pop();
  assert.ok(Math.abs(look[1] - (10 * Math.PI) / 180) < 1e-9 && Math.abs(look[2] + (5 * Math.PI) / 180) < 1e-9, '+dyaw = turn left, -dpitch = look down');
  s.input({ look: { dyaw: -10, dpitch: 5 } });
  s.input({ look: { dyaw: 1e9, dpitch: Number.NaN } });
  assert.ok(Math.abs(calls.filter((c) => c[0] === 'look').pop()[1] - Math.PI / 2) < 1e-9, 'one message turns at most 90 degrees; NaN is ignored');
  s.input({ look: { dyaw: -90 } });
  for (const n of [2, 9]) s.input({ slot: n });
  assert.strictEqual(bot.quickBarSlot, 8, 'hotbar slot 9');
  s.input({ slot: 0 });
  s.input({ slot: 10 });
  assert.strictEqual(bot.quickBarSlot, 8, 'only 1-9');
  assert.deepStrictEqual(s.input({ lmb: true }).applied, ['hit']);
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'attack'), [['attack', 'Steve']], 'the target in the crosshair is attacked');
  s.input({ rmb: true });
  s.input({ rmb: false });
  assert.ok(calls.some((c) => c[0] === 'activate') && calls.some((c) => c[0] === 'deactivate'));
  s.input({ chat: 'gg\nwp' });
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'chat'), [['chat', 'gg wp']], 'one line, never a second command');
});

test('F7: the AI brain drives through the normal Fight Bot step, your keys are ignored, F7 again releases everything', () => {
  const { s, bot, calls } = session();
  const acted = [];
  s.agent.act = (d, target) => acted.push([d.forward, target.username]);
  s.input({ keys: { forward: true } });
  assert.strictEqual(s.setController('toggle'), 'brain');
  assert.ok(calls.some((c) => c[0] === 'clear'), 'your held keys are released at the hand-over');
  assert.strictEqual(bot.controlState.forward, false);
  s.applyActions([[1, 0, 0, 0, 0, 0, 0, 0, 0]]);
  assert.deepStrictEqual(acted, [[true, 'Steve']], 'the brain action goes through Agent.act (Smart Swing Gate inside)');
  const n = calls.length;
  s.input({ keys: { back: true }, lmb: true, slot: 3 });
  assert.strictEqual(calls.length, n, 'while the brain drives your inputs do nothing');
  s.input({ chat: 'brain on' });
  assert.deepStrictEqual(calls.pop(), ['chat', 'brain on'], 'chat still works');
  s.agent.observe = () => ({ obs: new Array(OBS_DIM).fill(0.5) });
  assert.strictEqual(s.collect().red[0].ready, true, 'the brain gets observations only while it drives');
  assert.strictEqual(s.setController('toggle'), 'human');
  assert.strictEqual(s.collect().red[0].ready, false, 'you drive: Python gets nothing and resets its frame stack later');
  s.applyActions([[1, 0, 0, 0, 1, 0, 0, 0, 0]]);
  assert.strictEqual(acted.length, 1, 'a late brain action is dropped');
  assert.strictEqual(s.state().switches, 2);
});

test('Record Takeover Into My Duels: (the bot\'s own observation, your action) pairs, split when the brain takes over', () => {
  const { s, demos } = session({ record: true });
  let k = 0;
  s.agent.observe = () => ({ obs: new Array(OBS_DIM).fill((k += 1) / 100) });
  s.collect(); // the first observation has no action yet
  s.input({ keys: { forward: true }, lmb: true, slot: 2 });
  s.collect();
  s.input({ look: { dyaw: 30 } });
  s.collect();
  assert.strictEqual(s.recorded, 2);
  s.setController('brain');
  assert.strictEqual(demos.written.length, 1, 'the hand-over closes the recording');
  const demo = demos.written[0];
  assert.strictEqual(demo.kind, 'human_demo');
  assert.strictEqual(demo.source, 'takeover');
  assert.strictEqual(demo.frames, 2);
  assert.strictEqual(demo.obs[0][0], 0.01, 'the observation BEFORE the action');
  assert.deepStrictEqual(demo.act[0].slice(0, 5), [1, 0, 0, 0, 1]);
  assert.strictEqual(demo.act[0][8], 2);
  assert.strictEqual(ENV.yaw_bins_deg[demo.act[1][5]], Math.max(...ENV.yaw_bins_deg.filter((b) => b <= 30)), 'the step\'s mouse turn, snapped to a yaw bin');
  assert.ok(!demos.pushPair('x', [1, 2], [0]), 'malformed pairs are refused');
  const off = session();
  off.s.agent.observe = () => ({ obs: new Array(OBS_DIM).fill(0) });
  off.s.collect();
  off.s.collect();
  assert.strictEqual(off.s.recorded, 0, 'recording is off by default');
  assert.strictEqual(DEF.takeover.record, false);
});

test('dashboard: BOT TAKEOVER start request, /api/takeover routes (409 outside a takeover), the panel and F7', async () => {
  const req = buildStartRequest({ mode: 'takeover', server: '192.168.1.20:25570', kit: 'axe' });
  assert.deepStrictEqual(req, { type: 'mode', mode: 'play', bots: 1, kit: 'axe', host: '192.168.1.20', port: 25570, takeover: true, source: 'dashboard' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-tk-'));
  const settingsFile = path.join(dir, 'settings.json');
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), settingsFile);
  const { s } = session();
  const manager = {
    push: () => true, arenas: [], setKit() {}, mode: 'idle', play: null, takeoverRecord: false,
    takeoverState() { return this.mode === 'play' && this.play ? this.play.state() : null; },
    _t() {
      if (this.mode !== 'play' || !this.play) throw Object.assign(new Error('Start Bot Takeover first'), { status: 409 });
      return this.play;
    },
    takeoverInput(m) { return this._t().input(m); },
    takeoverControl(who) { this._t().setController(who); return this.play.state(); },
    setTakeoverRecord(on) { this.takeoverRecord = !!on; return on; },
  };
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { settingsFile, rewardsFile: path.join(dir, 'rewards.json'), share: { pinHint: null }, access: { pin: '0000' } });
  await assert.rejects(viewer._post('/api/takeover/control', { to: 'toggle' }, {}), (e) => e.status === 409);
  await assert.rejects(viewer._post('/api/takeover/control', { to: 'nope' }, {}), /to must be brain, human or toggle/);
  manager.mode = 'play';
  manager.play = s;
  const r = await viewer._post('/api/takeover/control', { to: 'toggle' }, {});
  assert.strictEqual(r.takeover.controller, 'brain');
  assert.match(r.message, /AI brain in control .* Press F7 to take back control/);
  assert.match((await viewer._post('/api/takeover/control', { to: 'human' }, {})).message, /You drive .* again/);
  assert.deepStrictEqual((await viewer._post('/api/takeover/input', { slot: 3 }, {})).applied, ['slot']);
  const rec = await viewer._post('/api/takeover/record', { enabled: true }, {});
  assert.strictEqual(rec.record, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).takeover.record, true, 'saved to config/settings.json');
  assert.strictEqual(viewer.takeoverState().controller, 'human', 'every frame carries the takeover state (frame().takeover)');
  manager.takeoverState = () => {
    throw new Error('boom');
  };
  assert.strictEqual(viewer.takeoverState(), null, 'a broken takeover never breaks a frame');
  assert.match(fs.readFileSync(path.resolve(__dirname, '..', '..', 'bot', 'viewer.js'), 'utf8'), /takeover: this\.takeoverState\(\),/);
  fs.rmSync(dir, { recursive: true, force: true });

  const page = require('../../bot/ui/page');
  const panel = page.slice(page.indexOf('<section id="takeover-panel"'), page.indexOf('</section>', page.indexOf('<section id="takeover-panel"')));
  assert.match(panel, /class="stage-panel"[^>]*hidden/, 'a stage panel in place of the 3D view, never on top of it');
  assert.match(panel, /Turn On AI Brain \[F7\]/);
  assert.match(panel, /Record Takeover Into My Duels/);
  for (let n = 1; n <= 9; n++) assert.match(panel, new RegExp(`data-slot="${n}"`));
  for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sneak', 'sprint']) assert.match(panel, new RegExp(`data-key="${k}"`));
  assert.match(panel, /id="tk-pad"/);
  assert.match(panel, /id="tk-chat"/);
  assert.match(page, /id="match-drive"[\s\S]*value="brain" checked><span>AI Brain \[F7\]<\/span>[\s\S]*value="human"><span>Drive It Yourself<\/span>/, 'started from 1v1 Match > Server Bot: no second mode switcher');
  assert.doesNotMatch(page, /id="btn-takeover"|id="fight-dialog"/, 'no Fight Bot dialog');
  const app = fs.readFileSync(path.resolve(__dirname, '..', '..', 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(app, /e\.key === 'F7'/);
  assert.match(app, /Take Back Control \[F7\]/);
  assert.match(app, /requestPointerLock/);
  assert.ok(!/ControlLeft: 'sprint'/.test(app), 'sprint is not Ctrl (Ctrl+W closes the tab)');
});
