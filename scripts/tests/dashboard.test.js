'use strict';
// One dashboard: viewer/ is the only frontend, bot/viewer.js serves it on :3001, and every API route app.js calls exists.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { Viewer } = require('../../bot/viewer');
const { Models } = require('../../bot/models');
const { SkillStore } = require('../../bot/skills');
const { Access } = require('../../bot/access');
const { CHOICES } = require('../launcher');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const get = (port, p, headers = {}, method = 'GET') =>
  new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port, path: p, headers, method }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    }).on('error', reject).end();
  });

async function withServer(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-ui-'));
  fs.mkdirSync(path.join(dir, 'config'));
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(ROOT, 'config', f), path.join(dir, 'config', f));
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.default.json'), path.join(dir, 'config', 'settings.json'));
  const models = new Models({}, path.join(dir, 'models'));
  fs.mkdirSync(models.dir);
  const settingsFile = path.join(dir, 'config', 'settings.json');
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile)), viewer: { enabled: true, port: 0, ws_port: 0, host: '127.0.0.1' } };
  const viewer = new Viewer(cfg, { push: () => true, arenas: [], setKit() {}, currentArena: () => null, arenaCount: () => 0, bridge: null, kit: 'sword', mode: 'idle', paused: false, play: null, screen: null, serverReady: false, speed: 1, teamSize: 1, watchIndex: 0 }, {
    models, rewardsFile: path.join(dir, 'config', 'rewards.json'), settingsFile, skills: new SkillStore({ settingsFile, models }), share: { pinHint: null, status: () => ({}), stop() {}, start: async () => {} }, access: new Access({ pin: '0000' }),
  });
  await viewer.start();
  try {
    await fn(viewer.server.address().port);
  } finally {
    await viewer.stop();
  }
}

test('exactly one frontend exists in the repo (viewer/), no stray HTML copies', () => {
  const found = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.git', 'models', 'local_server', '.venv', 'logs'].includes(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.html?$/.test(e.name)) found.push(path.relative(ROOT, full).replace(/\\/g, '/'));
    }
  };
  walk(ROOT);
  assert.deepStrictEqual(found, ['viewer/index.html']);
});

test('localhost:3001 serves the viewer/ files byte for byte, uncached, and every asset the HTML references', async () => {
  await withServer(async (port) => {
    const html = await get(port, '/');
    assert.strictEqual(html.status, 200);
    assert.strictEqual(html.body, read('viewer', 'index.html'));
    assert.match(html.headers['cache-control'], /no-store/);
    assert.strictEqual((await get(port, '/index.html')).body, html.body);
    const refs = [...html.body.matchAll(/(?:src|href)="(\/[^"#?]+)"/g)].map((m) => m[1]);
    assert.ok(refs.includes('/app.js') && refs.includes('/style.css'));
    for (const ref of refs) {
      const r = await get(port, ref);
      assert.strictEqual(r.status, 200, ref);
      assert.strictEqual(r.body, fs.readFileSync(path.join(ROOT, 'viewer', ref.replace(/^\//, '')), 'utf8'), ref);
    }
    for (const mod of [...read('viewer', 'app.js').matchAll(/from '\/([^']+)'/g)].map((m) => m[1])) assert.strictEqual((await get(port, `/${mod}`)).status, 200, mod);
    assert.strictEqual((await get(port, '/old-dashboard.html')).status, 404);
    assert.strictEqual((await get(port, '/vendor/..%2f..%2fpackage.json')).status, 404);
  });
});

test('every /api route the frontend calls is implemented by the server', async () => {
  const server = read('bot', 'viewer.js');
  const calls = new Set([...read('viewer', 'app.js').matchAll(/['"`](\/api\/[a-z/_-]+)/g)].map((m) => m[1].replace(/\/$/, '')));
  assert.ok(calls.size >= 10);
  for (const c of calls) assert.ok(server.includes(`'${c}'`), `server has no handler for ${c}`);
  await withServer(async (port) => {
    for (const p of ['/api/ping', '/api/state', '/api/rewards', '/api/settings', '/api/combat', '/api/skills', '/api/models', '/api/telemetry']) {
      const r = await get(port, p);
      assert.strictEqual(r.status, 200, p + ' ' + r.body);
      JSON.parse(r.body);
    }
    const skills = JSON.parse((await get(port, '/api/skills')).body);
    assert.ok(JSON.stringify(skills).includes('"mode"'), 'skills carry their 3-state mode');
  });
});

test('panel features are wired in the one frontend: Simple/Advanced, 1-60 arenas, skill modes, Save & Apply, Reset to Defaults', () => {
  const html = read('viewer', 'index.html');
  const js = read('viewer', 'app.js');
  assert.match(html, /Simple/);
  assert.match(html, /Advanced/);
  assert.match(html, /max="60"/);
  assert.match(js, /Train \(Editable\)/);
  assert.match(js, /Freeze \(Keep & Use\)/);
  assert.match(js, /Saved Skill Ready/);
  assert.match(js, /Reset Skill/);
  assert.match(js, /\/api\/skills\/reset/);
  assert.match(js, /\/api\/tuning\/reset/);
  assert.match(html + js, /Save & Apply|Save &amp; Apply/);
  assert.match(html + js, /Reset to Defaults/);
});

test('launcher menu is limited to start / live-server / setup / update; panel features are not duplicated there', () => {
  assert.deepStrictEqual(Object.keys(CHOICES), ['1', '2', '3', '4']);
  assert.doesNotMatch(Object.values(CHOICES).join(' '), /fight|dashboard only|opponent/i);
});

test('HTML <-> localhost:3001: only /api/ping is readable cross-origin (file:// and local pages); everything else stays same-origin', async () => {
  await withServer(async (port) => {
    const ping = await get(port, '/api/ping', { origin: 'null' });
    assert.strictEqual(ping.headers['access-control-allow-origin'], 'null');
    assert.strictEqual((await get(port, '/api/ping', { origin: 'http://localhost:5500' })).headers['access-control-allow-origin'], 'http://localhost:5500');
    assert.strictEqual((await get(port, '/api/ping', { origin: 'https://evil.example' })).headers['access-control-allow-origin'], undefined);
    assert.strictEqual((await get(port, '/api/ping', { origin: 'null', 'access-control-request-method': 'GET' }, 'OPTIONS')).status, 204);
    for (const p of ['/api/state', '/api/models', '/api/skills']) assert.strictEqual((await get(port, p, { origin: 'null' })).headers['access-control-allow-origin'], undefined, `${p} must not be cross-origin readable`);
    const post = await get(port, '/api/skills', { origin: 'http://evil.example', 'content-type': 'application/json' }, 'POST');
    assert.strictEqual(post.status, 403);
  });
});

test('dashboard has the connection badge, offline help, file:// hand-off, core skill row, save chip and styled confirm dialog', () => {
  const html = read('viewer', 'index.html');
  const js = read('viewer', 'app.js');
  for (const id of ['conn', 'conn-text', 'offline', 'file-splash', 'core-skills', 'save-chip', 'confirm-dialog']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /location\.protocol === 'file:'/);
  assert.match(html, /http:\/\/localhost:3001\/api\/ping/);
  assert.match(js, /Backend offline/);
  assert.match(js, /Connected - /);
  assert.match(js, /\/api\/ping/);
  assert.match(js, /sword_pvp.*axe_pvp.*shield_pvp/);
  assert.doesNotMatch(js, /\bconfirm\(/, 'native confirm() replaced by the styled dialog');
  assert.match(read('viewer', 'style.css'), /tabular-nums/);
});

test('one clean layout: Deploy / Brains & Skills / Control Hub live in the single right-hand drawer, nothing floats over the 3D view', () => {
  const html = read('viewer', 'index.html');
  const css = read('viewer', 'style.css');
  const js = read('viewer', 'app.js');
  assert.doesNotMatch(html, /class="floating"|id="deploy"/, 'no floating Deploy box');
  assert.doesNotMatch(css, /\.floating/);
  assert.doesNotMatch(html, /id="btn-brains"/, 'no duplicate Brains button next to Brains & Skills');
  assert.strictEqual((html.match(/Brains &amp; Skills/g) || []).length >= 1, true);
  const drawer = html.slice(html.indexOf('<aside id="drawer"'), html.indexOf('</aside>'));
  for (const pane of ['deploy', 'brains', 'tuning', 'telemetry', 'charts', 'more']) assert.match(drawer, new RegExp(`data-pane="${pane}"`), pane);
  assert.match(drawer, /id="deploy-form"/);
  assert.match(drawer, /id="brain-list"/);
  assert.doesNotMatch(html, /id="brains" class="modal"/, 'the brains manager is a drawer tab, not a modal over the arena');
  assert.match(js, /function setDrawer/);
});

test('no blank frame: resize only when the size changed and redraws in the same task', () => {
  const js = read('viewer', 'app.js');
  const fn = js.slice(js.indexOf('function resize()'), js.indexOf("window.addEventListener('resize'"));
  assert.match(fn, /return;/, 'unchanged size is a no-op (setSize would clear the canvas)');
  assert.match(fn, /renderer\.render\(scene, camera\)/);
});

test('opening viewer/index.html from disk hands over to http://localhost:3001 with a single launch button', () => {
  const html = read('viewer', 'index.html');
  assert.match(html, /location\.replace\('http:\/\/localhost:3001\/'\)/);
  assert.match(html, /id="file-open"[^>]*href="http:\/\/localhost:3001\/"/);
});
