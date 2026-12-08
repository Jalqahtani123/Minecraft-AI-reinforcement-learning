'use strict';
// Viewer frame rate follows what the dashboards show (bot/viewer.js broadcastPlan): 0 Hz with no dashboard connected (no frame
// is built), HUD-only frames at 4 Hz while every dashboard has its 3D view hidden (a stage panel, a background tab) or nothing
// runs, 5 Hz full frames while training at 20x / Max, 30 Hz duels and 50 Hz Bot Takeover (always 20-60 Hz). Fake sockets:
// no server is started.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Viewer } = require('../../bot/viewer');

const ROOT = path.resolve(__dirname, '..', '..');
const DEF = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'), 'utf8'));

function setup(manager = {}) {
  const m = { mode: 'idle', speed: 1, arenas: [], arenaCount: () => 1, currentArena: () => null, watchIndex: 0, ...manager };
  const v = new Viewer({ ...DEF, viewer: { ...DEF.viewer, enabled: false } }, m, { share: { pinHint: null }, access: { pin: '0000' } });
  let built = 0;
  const frame = v.frame.bind(v);
  v.frame = (...a) => {
    built += 1;
    return frame(...a);
  };
  const sockets = [];
  v.wss = { clients: new Set() };
  const connect = () => {
    const ws = { readyState: 1, view3d: true, sent: [], send(msg) { this.sent.push(JSON.parse(msg)); } };
    v.wss.clients.add(ws);
    sockets.push(ws);
    return ws;
  };
  return { v, m, connect, built: () => built };
}

test('no dashboard connected: 0 Hz, no frame is built at all', () => {
  const { v, built } = setup({ mode: 'selfplay', speed: 20 });
  v.flashes = [{ x: 1 }];
  for (let i = 0; i < 5; i++) assert.deepStrictEqual(v.broadcast(), { kind: 'none', interval: 250, hz: 0 });
  assert.strictEqual(built(), 0, 'frame() is never called');
  assert.deepStrictEqual(v.flashes, [], 'flashes do not pile up');
  assert.strictEqual(v.broadcastStats.skipped, 5);
});

test('full rates: 5 Hz training at 20x / Max, 20 Hz at 1x / 5x, 30 Hz duels, 50 Hz Bot Takeover, all live rates 20-60 Hz', () => {
  const { v, m, connect } = setup({ mode: 'selfplay', speed: 'max' });
  const ws = connect();
  assert.deepStrictEqual(v.broadcastPlan(), { kind: 'full', interval: 200, hz: 5 });
  m.speed = 20;
  assert.strictEqual(v.broadcastPlan().hz, 5);
  m.speed = 5;
  assert.strictEqual(v.broadcastPlan().hz, 20);
  for (const mode of ['match', 'play', 'gauntlet', 'tournament']) {
    m.mode = mode;
    assert.deepStrictEqual(v.broadcastPlan(), { kind: 'full', interval: 33, hz: 30 }, mode);
  }
  Object.assign(m, { mode: 'play', takeover: true });
  assert.deepStrictEqual(v.broadcastPlan(), { kind: 'full', interval: 20, hz: 50 }, 'Bot Takeover');
  v.v = { ...v.v, takeover_interval_ms: 5, duel_interval_ms: 500 };
  assert.strictEqual(v.broadcastPlan().hz, 60, 'never above 60 Hz');
  m.takeover = false;
  assert.strictEqual(v.broadcastPlan().hz, 20, 'never below 20 Hz in a duel');
  v.broadcast();
  assert.strictEqual(ws.sent.at(-1).hud, false);
  assert.strictEqual(ws.sent.at(-1).view_hz, 20);
  assert.deepStrictEqual([DEF.viewer.takeover_interval_ms, DEF.viewer.hud_interval_ms], [20, 250]);
});

test('hidden 3D view on every dashboard (or idle): HUD-only frames at 4 Hz without fighters; one visible dashboard = full', () => {
  const telemetry = () => [{ name: 'PvpRed1', x: 0, y: 64, z: 0 }];
  let asked = 0;
  const arena = { telemetry: () => (asked++, telemetry()), center: { x: 0, y: 64, z: 0 }, isReady: () => true, radius: 16 };
  const { v, m, connect } = setup({ mode: 'selfplay', speed: 1, currentArena: () => arena, arenas: [arena] });
  const a = connect();
  const b = connect();
  v._clientMessage(a, Buffer.from('{"view":"hidden"}'));
  assert.strictEqual(v.broadcastPlan().kind, 'full', 'b still shows the arena');
  v._clientMessage(b, '{"view":"hidden"}');
  v.flashes = [{ x: 1 }];
  asked = 0;
  assert.deepStrictEqual(v.broadcast(), { kind: 'hud', interval: 250, hz: 4 });
  const hud = a.sent.at(-1);
  assert.strictEqual(hud.hud, true);
  assert.deepStrictEqual([hud.fighters, hud.flashes], [[], []]);
  assert.strictEqual(asked, 0, 'the arena telemetry is not even collected');
  assert.ok(hud.info && hud.mode === 'selfplay' && 'takeover' in hud, 'the HUD (mode, KPIs, takeover state) keeps updating');
  assert.deepStrictEqual(v.flashes, [], 'consumed');
  v._clientMessage(a, 'not json');
  v._clientMessage(a, '{"view":"sideways"}');
  assert.strictEqual(a.view3d, false, 'anything else is ignored');
  const before = a.sent.length;
  v._clientMessage(a, '{"view":"3d"}');
  assert.strictEqual(a.sent.length, before + 1, 'back to the arena: one full frame at once');
  assert.strictEqual(a.sent.at(-1).hud, false);
  assert.strictEqual(v.broadcastPlan().kind, 'full');
  m.mode = 'idle';
  assert.deepStrictEqual(v.broadcastPlan(), { kind: 'hud', interval: 250, hz: 4 }, 'idle: nothing runs, 4 Hz HUD');
  Object.assign(m, { mode: 'play', takeover: true });
  for (const ws of [a, b]) ws.view3d = false;
  assert.deepStrictEqual(v.broadcastPlan(), { kind: 'hud', interval: 20, hz: 50 }, 'the Bot Takeover panel shows live state');
});

test('the page reports its 3D view, skips HUD-only frames in the scene and pauses WebGL while hidden', () => {
  const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(app, /const STAGE_VIEWS = \['screen-view', 'match-view', 'takeover-view', 'guide-view'\];/);
  assert.match(app, /document\.addEventListener\('visibilitychange', \(\) => reportView\(\)\);/);
  assert.match(app, /if \(fr\.hud\) \{\s*updateHud\(fr\);[^}]*return;\s*\}/);
  assert.match(app, /if \(!view3dShown\(\)\) return; \/\/ a stage panel replaces the arena: no WebGL work/);
  assert.match(app, /liveWs = ws;\s*reportView\(true\);/);
  const viewer = fs.readFileSync(path.join(ROOT, 'bot', 'viewer.js'), 'utf8');
  assert.match(viewer, /maxPayload: 1024/, 'the inbound view message stays tiny');
});
