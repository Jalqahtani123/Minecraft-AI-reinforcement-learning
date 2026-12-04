'use strict';

// RLViser-style dashboard: static frontend checks + the live HTTP/WS API on free ports.

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const { load } = require('../bot/config');
const { Viewer } = require('../bot/viewer');
const { Manager, COMMANDS } = require('../bot/manager');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ---- static frontend -------------------------------------------------------------------------
const html = read('viewer/index.html');
const app = read('viewer/app.js');
const css = read('viewer/style.css');
assert.ok(html.includes('https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js'), 'pinned Three.js build');
assert.ok(html.includes('Rewards &amp; Controls'));
for (const cmd of ['save', 'pause', 'duel']) assert.ok(html.includes(`data-cmd="${cmd}"`), cmd);
for (const arg of ['sword', 'axe', 'utility']) assert.ok(html.includes(`data-cmd="kit" data-arg="${arg}"`), arg);
for (const n of [1, 2, 3, 5]) assert.ok(html.includes(`data-cmd="team" data-arg="${n}"`), `${n}v${n}`);
for (const cam of ['follow', 'side', 'top']) assert.ok(html.includes(`data-cam="${cam}"`), cam);
assert.ok(css.includes('#090d16'));
for (const s of ['0x090d16', 'EdgesGeometry', 'LineSegments', 'GridHelper', 'OrbitControls', '0xff4757', '0x38bdf8', '0x2ed573', '0xffffff', '1.62', '/api/command', '/api/rewards', '/api/watch']) {
  assert.ok(app.includes(s), `app.js uses ${s}`);
}
assert.ok(!/getContext\(\s*['"]2d/.test(app), 'no 2D canvas drawing');
assert.ok(!/Mesh(Standard|Phong|Lambert)Material/.test(app), 'line-only scene, no shaded meshes');
const pkg = JSON.parse(read('package.json'));
assert.ok(!('prismarine-viewer' in pkg.dependencies) && !('canvas' in pkg.dependencies));
for (const f of fs.readdirSync(path.join(ROOT, 'bot'))) {
  assert.ok(!read(`bot/${f}`).includes("require('prismarine-viewer')"), `${f} does not load prismarine-viewer`);
}
const cfg = load();
assert.deepStrictEqual([cfg.viewer.port, cfg.viewer.ws_port, cfg.viewer.host], [3001, 3002, '0.0.0.0']);

// ---- live API ----------------------------------------------------------------------------------
function request(port, method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: data ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch (_) {
          /* html / css */
        }
        resolve({ status: res.statusCode, type: res.headers['content-type'], text, json });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'driftai-viewer-'));
  const rewardsFile = path.join(dir, 'rewards.json');
  const calls = [];
  const fakeManager = {
    watchIndex: 1,
    mode: 'idle',
    paused: false,
    teamSize: 2,
    kit: 'utility',
    play: null,
    arenaCount: () => 3,
    currentArena: () => null,
    handleCommand: async (cmd, arg) => {
      calls.push([cmd, arg]);
      if (cmd === 'bogus') throw new Error('unknown command "bogus"');
      return `${cmd} ok`;
    },
    watch: async (n) => {
      if (n > 3) throw new Error('arena must be 1-3');
      fakeManager.watchIndex = n;
    },
  };
  const vcfg = { ...cfg, viewer: { ...cfg.viewer, host: '127.0.0.1', port: 0, ws_port: 0, interval_ms: 50 } };
  const viewer = new Viewer(vcfg, fakeManager, { rewardsFile });
  await viewer.start();
  const { http: port, ws } = viewer.ports();
  try {
    const index = await request(port, 'GET', '/');
    assert.strictEqual(index.status, 200);
    assert.ok(index.type.startsWith('text/html') && index.text.includes('three@0.187.0'));
    assert.ok((await request(port, 'GET', '/app.js')).type.startsWith('text/javascript'));
    assert.strictEqual((await request(port, 'GET', '/../config/settings.json')).status, 404, 'no path traversal');

    const state = await request(port, 'GET', '/api/state');
    assert.strictEqual(state.json.ws_port, ws);
    assert.deepStrictEqual([state.json.team_size, state.json.arenas, state.json.kit, state.json.reach], [2, 3, 'utility', 3]);

    const rw = await request(port, 'GET', '/api/rewards');
    assert.strictEqual(rw.json.values.kill_win, 10);
    assert.strictEqual(rw.json.meta.hit_landed.default, 1);
    const saved = await request(port, 'POST', '/api/rewards', { hit_landed: 2.25 });
    assert.strictEqual(saved.status, 200);
    assert.strictEqual(JSON.parse(fs.readFileSync(rewardsFile, 'utf8')).hit_landed, 2.25, 'atomic save reached the file');
    assert.strictEqual((await request(port, 'GET', '/api/rewards')).json.values.hit_landed, 2.25);
    assert.strictEqual((await request(port, 'POST', '/api/rewards', { nope: 1 })).status, 400);
    assert.deepStrictEqual(fs.readdirSync(dir), ['rewards.json']);

    const cmd = await request(port, 'POST', '/api/command', { cmd: 'save', arg: 'best' });
    assert.deepStrictEqual([cmd.status, cmd.json.message], [200, 'save ok']);
    assert.strictEqual((await request(port, 'POST', '/api/command', { cmd: 'bogus' })).status, 400);
    assert.deepStrictEqual(calls, [['save', 'best'], ['bogus', undefined]]);
    assert.strictEqual((await request(port, 'POST', '/api/watch', { arena: 2 })).status, 200);
    assert.strictEqual(fakeManager.watchIndex, 2);
    assert.strictEqual((await request(port, 'POST', '/api/watch', { arena: 9 })).status, 400);

    const frame = await new Promise((resolve, reject) => {
      const sock = new WebSocket(`ws://127.0.0.1:${ws}`);
      sock.once('message', (m) => {
        sock.close();
        resolve(JSON.parse(m.toString()));
      });
      sock.once('error', reject);
    });
    assert.strictEqual(frame.type, 'frame');
    assert.strictEqual(frame.arena, 2);
    assert.ok(Array.isArray(frame.fighters));
  } finally {
    viewer.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---- Manager command routing (no server, no trainer connected) ------------------------------
  for (const c of ['save', 'pause', 'resume', 'duel', 'train', 'watch', 'kit', 'team', 'status', 'quit']) assert.ok(COMMANDS.includes(c), c);
  const m = new Manager(cfg, { arenas: 2, teamSize: 1 });
  assert.match(await m.handleCommand('kit', 'axe'), /Axe\+Shield/);
  assert.strictEqual(m.kit, 'axe_shield');
  assert.strictEqual(await m.handleCommand('pause'), 'paused');
  assert.strictEqual(m.paused, true);
  assert.strictEqual(await m.handleCommand('resume'), 'resumed');
  await assert.rejects(m.handleCommand('team', '11'));
  await assert.rejects(m.handleCommand('dance'), /unknown command/);
  await assert.rejects(m.handleCommand('save'), /no trainer connected/);
  const pushed = [];
  m.setBridge({ pushToControl: (msg) => pushed.push(msg) > 0 });
  assert.match(await m.handleCommand('team', '3'), /sent to the trainer/);
  assert.match(await m.handleCommand('duel'), /sent to the trainer/);
  assert.deepStrictEqual(pushed.map((p) => [p.type, p.cmd, p.arg, p.source]), [['command', 'team', '3', 'dashboard'], ['command', 'duel', null, 'dashboard']]);
  assert.ok(m.isBotName('Red_01') && m.isBotName('Blue12_3') && m.isBotName('DriftAI_2') && !m.isBotName('Steve'));

  console.log('viewer.test.js passed');
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
