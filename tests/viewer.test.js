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
// three@0.187.0 is bundled locally (no CDN): import map -> /vendor, files present, version stamped.
assert.ok(html.includes('"three": "/vendor/three.module.js"') && html.includes('"three/addons/": "/vendor/"'), 'local import map');
assert.ok(!/cdn\.jsdelivr|unpkg\.com|esm\.sh/.test(html + app), 'no CDN');
const vendor = (f) => fs.readFileSync(path.join(ROOT, 'viewer', 'vendor', f), 'utf8');
assert.ok(vendor('three.core.js').includes("const REVISION = '187';"), 'three r187 core');
assert.ok(vendor('three.module.js').includes("from './three.core.js'"), 'three.module.js imports its core');
assert.ok(vendor('OrbitControls.js').includes("from 'three'"), 'OrbitControls resolves through the import map');
assert.ok(app.includes("from 'three/addons/OrbitControls.js'"));
// welcome wizard + share + PIN + error translator markup
for (const id of ['wizard', 'card-train', 'card-fight', 'card-screen', 'fight-form', 'screen-form', 'btn-share', 'share-panel', 'btn-copy', 'pin-dialog', 'banner', 'btn-menu']) {
  assert.ok(html.includes(`id="${id}"`), id);
}
for (const text of ['Compute Hardware', 'id="hw-top"', 'id="hw-select"', 'id="hw-custom"', 'id="hw-active"',
  'Auto (Fastest Available)', 'CPU (Any PC)', 'Integrated Graphics (Intel Arc / iGPU)', 'NVIDIA GPU (CUDA)', 'Other GPU (AMD / Apple / Custom)']) {
  assert.ok(html.includes(text), text);
}
assert.ok(app.includes('/api/settings'), 'app.js uses /api/settings');
for (const text of ['1. Start Learning Cycle', '2. Fight Bot (1v1 / Team Battle)', '3. Control My Screen [F8 Stop]', 'Microsoft login',
  'GPU</label>', 'Steps/sec', 'data-key="sprint"', 'data-key="lmb"', 'data-key="rmb"', 'id="presets"', 'JOIN &amp; FIGHT', 'START SCREEN CONTROL', 'F8', 'Share Online', 'Copy Link', 'value="127.0.0.1:25565"']) {
  assert.ok(html.includes(text), text);
}
for (let n = 1; n <= 10; n++) assert.ok(html.includes(`<option value="${n}">${n}v${n}</option>`), `${n}v${n}`);
for (const [v, label] of [['sword', 'Sword'], ['axe', 'Axe+Shield'], ['utility', 'Full Utility']]) assert.ok(html.includes(`<option value="${v}">${label}</option>`), label);
for (const s of ['/api/start', '/api/stop', '/api/share/start', '/api/share/stop', '/api/auth', 'translateError', '/ws']) assert.ok(app.includes(s), `app.js uses ${s}`);
assert.ok(html.includes('Brain &amp; Rewards'));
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
function request(port, method, url, body, extra = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = { Host: `127.0.0.1:${port}`, ...(data ? { 'Content-Type': 'application/json' } : {}), ...extra };
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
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
        resolve({ status: res.statusCode, type: res.headers['content-type'], headers: res.headers, text, json });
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
  const hwDir = fs.mkdtempSync(path.join(os.tmpdir(), 'driftai-hw-'));
  const settingsFile = path.join(hwDir, 'settings.json');
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.json'), settingsFile);
  const calls = [];
  const fakeManager = {
    watchIndex: 1,
    mode: 'idle',
    paused: false,
    teamSize: 2,
    kit: 'utility',
    play: null,
    serverReady: true,
    notice: null,
    bridge: { control: {} },
    pushed: [],
    push: (msg) => {
      fakeManager.pushed.push(msg);
      return true;
    },
    setMode: async (mode) => {
      fakeManager.mode = mode;
    },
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
  const viewer = new Viewer(vcfg, fakeManager, { rewardsFile, settingsFile });
  await viewer.start();
  const { http: port, ws } = viewer.ports();
  try {
    const index = await request(port, 'GET', '/');
    assert.strictEqual(index.status, 200);
    assert.ok(index.type.startsWith('text/html') && index.text.includes('/vendor/three.module.js'));
    assert.ok((await request(port, 'GET', '/app.js')).type.startsWith('text/javascript'));
    assert.ok((await request(port, 'GET', '/errors.js')).text.includes('export function translateError'));
    const three = await request(port, 'GET', '/vendor/three.module.js');
    assert.ok(three.status === 200 && three.type.startsWith('text/javascript') && three.text.length > 500000, 'vendored three.module.js served');
    assert.strictEqual((await request(port, 'GET', '/vendor/three.core.js')).status, 200);
    assert.strictEqual((await request(port, 'GET', '/vendor/OrbitControls.js')).status, 200);
    assert.strictEqual((await request(port, 'GET', '/vendor/..%2F..%2Fconfig%2Fsettings.json')).status, 404, 'no traversal via vendor');
    assert.strictEqual((await request(port, 'GET', '/../config/settings.json')).status, 404, 'no path traversal');
    assert.deepStrictEqual((await request(port, 'GET', '/api/ping')).json, { ok: true });

    const state = await request(port, 'GET', '/api/state');
    assert.strictEqual(state.json.ws_port, ws);
    assert.deepStrictEqual(state.json.access, { role: 'host', can_control: true, this_pc: true, pin: viewer.access.pin }, 'this PC is the host');
    assert.match(viewer.access.pin, /^\d{4}$/);
    assert.deepStrictEqual(state.json.share, { state: 'off', url: null, error: null });
    assert.strictEqual(state.json.server_ready, true);

    // remote visitor through the tunnel: spectator, no PIN leak, every POST refused until the PIN is entered
    const cf = { 'Cf-Connecting-Ip': '203.0.113.9', 'Cf-Ray': 'abc', Host: 'blue-fox.trycloudflare.com' };
    const remoteState = await request(port, 'GET', '/api/state', undefined, cf);
    assert.deepStrictEqual(remoteState.json.access, { role: 'spectator', can_control: false, this_pc: false });
    for (const [url, body] of [['/api/command', { cmd: 'save' }], ['/api/start', { mode: 'train' }], ['/api/rewards', { hit_landed: 9 }], ['/api/share/start', {}]]) {
      const r = await request(port, 'POST', url, body, cf);
      assert.strictEqual(r.status, 403, `${url} is read-only for spectators`);
    }
    assert.strictEqual((await request(port, 'POST', '/api/auth', { pin: viewer.access.pin === '0000' ? '1111' : '0000' }, cf)).status, 403);
    const login = await request(port, 'POST', '/api/auth', { pin: viewer.access.pin }, cf);
    assert.strictEqual(login.status, 200);
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    assert.match(cookie, /^driftai_pin=[0-9a-f]{48}$/);
    const pinned = { ...cf, Cookie: cookie };
    assert.strictEqual((await request(port, 'GET', '/api/state', undefined, pinned)).json.access.role, 'pin');
    assert.strictEqual((await request(port, 'POST', '/api/start', { mode: 'fight', server: 'mc.example.net:25570', team: 3, kit: 'axe' }, pinned)).status, 200);
    assert.deepStrictEqual(fakeManager.pushed.pop(), { type: 'mode', mode: 'play', bots: 3, kit: 'axe', host: 'mc.example.net', port: 25570, source: 'dashboard' });
    assert.strictEqual((await request(port, 'POST', '/api/start', { mode: 'screen', player: 'Steve' }, pinned)).status, 403, 'screen control only from this PC');
    assert.strictEqual((await request(port, 'POST', '/api/share/stop', {}, pinned)).status, 403, 'only this PC toggles sharing');
    assert.strictEqual((await request(port, 'POST', '/api/start', { mode: 'train' }, { Host: 'evil.example' })).status, 403, 'DNS-rebinding Host is not local');
    assert.strictEqual((await request(port, 'POST', '/api/command', { cmd: 'save' }, { Origin: 'http://evil.example' })).status, 403, 'cross-site POST blocked');
    assert.strictEqual((await request(port, 'POST', '/api/command', { cmd: 'save' }, { 'Content-Type': 'text/plain' })).status, 403, 'form-style POST blocked');

    // welcome wizard on this PC
    assert.strictEqual((await request(port, 'POST', '/api/start', { mode: 'train' })).status, 200);
    assert.deepStrictEqual(fakeManager.pushed.pop(), { type: 'mode', mode: 'train', source: 'dashboard' });
    const scr = await request(port, 'POST', '/api/start', { mode: 'screen', player: 'Steve_99' });
    assert.strictEqual(scr.status, 200);
    assert.deepStrictEqual(fakeManager.pushed.pop(), { type: 'mode', mode: 'screen', player: 'Steve_99', host: '127.0.0.1', port: 25565, source: 'dashboard' });
    assert.strictEqual((await request(port, 'POST', '/api/start', { mode: 'fight', server: 'bad host!' })).status, 400);
    assert.strictEqual((await request(port, 'POST', '/api/stop', {})).status, 200);
    assert.deepStrictEqual(fakeManager.pushed.pop(), { type: 'mode', mode: 'idle', source: 'dashboard' });
    fakeManager.push = () => false; // no Python connected
    const noBrain = await request(port, 'POST', '/api/start', { mode: 'train' });
    assert.deepStrictEqual([noBrain.status, /START\.bat/.test(noBrain.json.error)], [409, true]);
    assert.deepStrictEqual([state.json.team_size, state.json.arenas, state.json.kit, state.json.reach], [2, 3, 'utility', 3]);

    const rw = await request(port, 'GET', '/api/rewards');
    assert.strictEqual(rw.json.values.kill_win, 10);
    assert.strictEqual(rw.json.meta.hit_landed.default, 1);
    assert.strictEqual(rw.json.meta.early_swing_penalty.label, 'Spam-clicking (swing before 88% attack cooldown)');
    assert.deepStrictEqual(Object.values(rw.json.presets).map((p) => p.label), ['Balanced Pro', 'Aggressive Combo', 'Smart Tactical']);
    const aggressive = await request(port, 'POST', '/api/rewards', rw.json.presets.aggressive_combo.values);
    assert.strictEqual(aggressive.status, 200, 'every preset value is inside its slider range');
    assert.strictEqual(JSON.parse(fs.readFileSync(rewardsFile, 'utf8')).sprint_crit_bonus, 2.0);
    const saved = await request(port, 'POST', '/api/rewards', { hit_landed: 2.25 });
    assert.strictEqual(saved.status, 200);
    assert.strictEqual(JSON.parse(fs.readFileSync(rewardsFile, 'utf8')).hit_landed, 2.25, 'atomic save reached the file');
    assert.strictEqual((await request(port, 'GET', '/api/rewards')).json.values.hit_landed, 2.25);
    assert.strictEqual((await request(port, 'POST', '/api/rewards', { nope: 1 })).status, 400);
    assert.deepStrictEqual(fs.readdirSync(dir), ['rewards.json']);

    // Compute Hardware Selector: GET/POST /api/settings -> atomic config/settings.json + live push to the trainer
    const before = fs.readFileSync(settingsFile, 'utf8');
    let hw = await request(port, 'POST', '/api/settings', { compute_device: 'xpu' });
    assert.match(hw.json.message, /Integrated Graphics.*saved - used when the AI brain starts/, 'no trainer connected: saved for later');
    fs.writeFileSync(settingsFile, before);
    fakeManager.push = (msg) => {
      fakeManager.pushed.push(msg);
      return true;
    };
    hw = await request(port, 'GET', '/api/settings');
    assert.deepStrictEqual([hw.json.compute_device, hw.json.custom_device], ['auto', '']);
    assert.deepStrictEqual(hw.json.options.map((o) => o.label), ['Auto (Fastest Available)', 'CPU (Any PC)',
      'Integrated Graphics (Intel Arc / iGPU)', 'NVIDIA GPU (CUDA)', 'Other GPU (AMD / Apple / Custom)']);
    hw = await request(port, 'POST', '/api/settings', { compute_device: 'cuda', custom_device: 'ignored' });
    assert.strictEqual(hw.status, 200);
    assert.match(hw.json.message, /NVIDIA GPU \(CUDA\).*no restart/);
    assert.deepStrictEqual(fakeManager.pushed.pop(), { type: 'device', compute_device: 'cuda', custom_device: '', source: 'dashboard' });
    const after = fs.readFileSync(settingsFile, 'utf8');
    assert.strictEqual(JSON.parse(after).compute_device, 'cuda');
    assert.strictEqual(after, before.replace('"compute_device": "auto"', '"compute_device": "cuda"'), 'only that value changed');
    hw = await request(port, 'POST', '/api/settings', { compute_device: 'other', custom_device: 'CUDA:1' });
    assert.deepStrictEqual([JSON.parse(fs.readFileSync(settingsFile, 'utf8')).custom_device, hw.json.custom_device], ['cuda:1', 'cuda:1']);
    assert.strictEqual((await request(port, 'POST', '/api/settings', { compute_device: 'other', custom_device: 'rm -rf /' })).status, 400);
    assert.strictEqual((await request(port, 'POST', '/api/settings', { compute_device: 'tpu' })).status, 400);
    assert.strictEqual((await request(port, 'POST', '/api/settings', { compute_device: 'cpu' }, cf)).status, 403, 'spectators cannot switch');
    assert.deepStrictEqual(fs.readdirSync(hwDir), ['settings.json'], 'no temp files left');
    viewer.setInfo({ gpu: 'CPU', gpu_device: 'cpu', gpu_warning: 'No NVIDIA GPU (CUDA) was found. Using the CPU instead.' });
    hw = await request(port, 'GET', '/api/settings');
    assert.deepStrictEqual([hw.json.active, hw.json.device, /CPU instead/.test(hw.json.warning)], ['CPU', 'cpu', true]);

    const cmd = await request(port, 'POST', '/api/command', { cmd: 'save', arg: 'best' });
    assert.deepStrictEqual([cmd.status, cmd.json.message], [200, 'save ok']);
    assert.strictEqual((await request(port, 'POST', '/api/command', { cmd: 'bogus' })).status, 400);
    assert.deepStrictEqual(calls, [['save', 'best'], ['bogus', undefined]]);
    assert.strictEqual((await request(port, 'POST', '/api/watch', { arena: 2 })).status, 200);
    assert.strictEqual(fakeManager.watchIndex, 2);
    assert.strictEqual((await request(port, 'POST', '/api/watch', { arena: 9 })).status, 400);

    const firstFrame = (url) =>
      new Promise((resolve, reject) => {
        const sock = new WebSocket(url);
        sock.once('message', (m) => {
          sock.close();
          resolve(JSON.parse(m.toString()));
        });
        sock.once('error', reject);
      });
    for (const url of [`ws://127.0.0.1:${ws}`, `ws://127.0.0.1:${port}/ws`]) {
      const frame = await firstFrame(url);
      assert.strictEqual(frame.type, 'frame', url);
      assert.strictEqual(frame.arena, 2);
      assert.ok(Array.isArray(frame.fighters));
      assert.strictEqual(frame.trainer, true);
    }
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
  assert.ok(m.isBotName('Red_01') && m.isBotName('Blue12_3') && m.isBotName('DriftAI_2') && m.isBotName('DriftEyes') && !m.isBotName('Steve'));
  // play / screen targets: the local server keeps the referee; any other address is an external server
  assert.ok(m.isHomeServer({ host: 'localhost', port: 25565 }) && m.isHomeServer({ host: '127.0.0.1', port: 25565 }));
  assert.ok(!m.isHomeServer({ host: '127.0.0.1', port: 55916 }) && !m.isHomeServer({ host: 'mc.example.net', port: 25565 }));
  m.target = { host: 'mc.example.net', port: 25570, auth: 'offline' };
  assert.deepStrictEqual([m._targetCfg().server.host, m._targetCfg().server.port, cfg.server.host], ['mc.example.net', 25570, '127.0.0.1']);
  m.report('connect ECONNREFUSED 1.2.3.4:25565');
  assert.strictEqual(m.notice.text, 'connect ECONNREFUSED 1.2.3.4:25565');
  await assert.rejects(m.setMode('screen', undefined, 'python'), /player name/);

  console.log('viewer.test.js passed');
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
