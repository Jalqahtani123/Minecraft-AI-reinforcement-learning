'use strict';
// One dashboard: bot/viewer.js serves the whole UI (bot/ui/) on :3001 from memory, there is no viewer/ folder or .html file, and every API route app.js calls exists.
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
const PAGE = require('../../bot/ui/page');
const STYLE = require('../../bot/ui/style');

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
    await fn(viewer.server.address().port, viewer);
  } finally {
    await viewer.stop();
  }
}

test('no standalone frontend files: no viewer/ folder, no .html or .css file anywhere in the repo', () => {
  const found = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.git', 'models', 'local_server', '.venv', 'logs'].includes(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(html?|css)$/.test(e.name)) found.push(path.relative(ROOT, full).replace(/\\/g, '/'));
    }
  };
  walk(ROOT);
  assert.deepStrictEqual(found, []);
  assert.ok(!fs.existsSync(path.join(ROOT, 'viewer')), 'viewer/ must not exist');
});

test('localhost:3001 serves the in-memory page and stylesheet plus bot/ui/ assets, uncached, for every asset the HTML references', async () => {
  await withServer(async (port) => {
    const html = await get(port, '/');
    assert.strictEqual(html.status, 200);
    assert.strictEqual(html.body, PAGE);
    assert.match(html.headers['cache-control'], /no-store/);
    assert.strictEqual((await get(port, '/index.html')).body, html.body);
    const refs = [...html.body.matchAll(/(?:src|href)="(\/[^"#?]+)"/g)].map((m) => m[1]);
    assert.ok(refs.includes('/app.js') && refs.includes('/style.css'));
    for (const ref of refs) {
      const r = await get(port, ref);
      assert.strictEqual(r.status, 200, ref);
      const expected = ref === '/style.css' ? STYLE : fs.readFileSync(path.join(ROOT, 'bot', 'ui', ref.replace(/^\//, '')), 'utf8');
      assert.strictEqual(r.body, expected, ref);
    }
    for (const mod of [...read('bot', 'ui', 'app.js').matchAll(/from '\/([^']+)'/g)].map((m) => m[1])) assert.strictEqual((await get(port, `/${mod}`)).status, 200, mod);
    assert.strictEqual((await get(port, '/old-dashboard.html')).status, 404);
    assert.strictEqual((await get(port, '/viewer/index.html')).status, 404);
    assert.strictEqual((await get(port, '/vendor/..%2f..%2fpackage.json')).status, 404);
  });
});

test('every /api route the frontend calls is implemented by the server', async () => {
  const server = read('bot', 'viewer.js');
  const calls = new Set([...read('bot', 'ui', 'app.js').matchAll(/['"`](\/api\/[a-z/_.-]+)/g)].map((m) => m[1].replace(/\/$/, '')));
  assert.ok(calls.size >= 10);
  for (const c of calls) assert.ok(server.includes(`'${c}'`), `server has no handler for ${c}`);
  await withServer(async (port) => {
    for (const p of ['/api/ping', '/api/state', '/api/rewards', '/api/settings', '/api/combat', '/api/skills', '/api/models', '/api/brains', '/api/telemetry',
      '/api/gauntlet', '/api/coach', '/api/replays', '/api/history']) {
      const r = await get(port, p);
      assert.strictEqual(r.status, 200, p + ' ' + r.body);
      JSON.parse(r.body);
    }
    const models = JSON.parse((await get(port, '/api/models')).body);
    assert.deepStrictEqual(Object.keys(JSON.parse((await get(port, '/api/brains')).body)), Object.keys(models), '/api/brains is a read-only alias of /api/models');
    assert.strictEqual((await get(port, '/api/replays/nope')).status, 404);
    const skills = JSON.parse((await get(port, '/api/skills')).body);
    assert.ok(JSON.stringify(skills).includes('"mode"'), 'skills carry their 3-state mode');
  });
});

test('panel features are wired in the one frontend: Simple/Advanced, 1-60 arenas, skill modes, Save & Apply, Best Optimization', () => {
  const html = PAGE;
  const js = read('bot', 'ui', 'app.js');
  assert.match(html, /Simple/);
  assert.match(html, /Advanced/);
  assert.match(html, /<select id="arena-select"[^>]*>(?:<option value="\d+"[^>]*>\d+<\/option>){60}<\/select>/, 'Arenas dropdown 1-60');
  assert.match(js, /Train \(Editable\)/);
  assert.match(js, /Freeze \(Keep & Use\)/);
  assert.match(js, /Saved Skill Ready/);
  assert.match(js, /Reset Skill/);
  assert.match(js, /\/api\/skills\/reset/);
  assert.match(js, /\/api\/tuning\/best/);
  assert.match(html + js, /Save & Apply|Save &amp; Apply/);
  assert.match(html, /Best Optimization/);
  assert.match(html, /Apply Best Optimization/);
});

test('launcher menu is limited to training / screen control / update & repair; panel features are not duplicated there', () => {
  assert.deepStrictEqual(Object.keys(CHOICES), ['1', '2', '3']);
  assert.doesNotMatch(Object.values(CHOICES).join(' '), /fight|dashboard only|opponent/i);
});

test('same-origin only: no route (ping included) is readable cross-origin, and cross-origin POSTs are refused', async () => {
  await withServer(async (port) => {
    for (const p of ['/api/ping', '/api/state', '/api/models', '/api/skills']) {
      for (const origin of ['null', 'http://localhost:5500', 'https://evil.example']) assert.strictEqual((await get(port, p, { origin })).headers['access-control-allow-origin'], undefined, `${p} from ${origin}`);
    }
    const post = await get(port, '/api/skills', { origin: 'http://evil.example', 'content-type': 'application/json' }, 'POST');
    assert.strictEqual(post.status, 403);
  });
});

test('dashboard has the connection badge, offline help, core skill row, save chip and styled confirm dialog', () => {
  const html = PAGE;
  const js = read('bot', 'ui', 'app.js');
  for (const id of ['conn', 'conn-text', 'offline', 'core-skills', 'save-chip', 'confirm-dialog']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.doesNotMatch(html, /file:|file-splash/, 'no file:// hand-off: the page only exists inside the server');
  assert.match(js, /Backend offline/);
  assert.match(js, /Connected · \$\{connScope\(location\.hostname\)\}/, 'a compact Connected · Local / LAN badge, host:port in the tooltip');
  assert.match(js, /\/api\/ping/);
  assert.match(js, /sword_pvp.*axe_pvp.*shield_pvp/);
  assert.doesNotMatch(js, /\bconfirm\(/, 'native confirm() replaced by the styled dialog');
  assert.match(STYLE, /tabular-nums/);
});

test('one clean layout: Brains, Skills and the Advanced tabs live in the single right-hand drawer (Control Hub), nothing floats over the 3D view', () => {
  const html = PAGE;
  const css = STYLE;
  const js = read('bot', 'ui', 'app.js');
  assert.doesNotMatch(html, /class="floating"|id="deploy"/, 'no floating Deploy box');
  assert.doesNotMatch(css, /\.floating/);
  assert.doesNotMatch(html, /id="btn-brains"/, 'no duplicate Brains button next to the Brains tab');
  assert.match(html, /data-tab="brains"[^>]*>Brains<\/button>\s*<button role="tab" data-tab="skills">Skills</, 'Brains and Skills are drawer tabs');
  const drawer = html.slice(html.indexOf('<aside id="drawer"'), html.indexOf('</aside>'));
  for (const pane of ['brains', 'skills', 'coach', 'tuning', 'telemetry', 'charts', 'more']) assert.match(drawer, new RegExp(`data-pane="${pane}"`), pane);
  assert.doesNotMatch(html, /data-pane="deploy"|id="deploy-form"|data-tab="deploy"/, 'no Deploy tab: 1v1 Match sends the bot to a server');
  assert.match(drawer, /id="brain-list"/);
  assert.doesNotMatch(html, /id="brains" class="modal"/, 'the brains manager is a drawer tab, not a modal over the arena');
  assert.match(js, /function setDrawer/);
});

test('no blank frame: resize only when the size changed and redraws in the same task', () => {
  const js = read('bot', 'ui', 'app.js');
  const fn = js.slice(js.indexOf('function resize()'), js.indexOf("window.addEventListener('resize'"));
  assert.match(fn, /return;/, 'unchanged size is a no-op (setSize would clear the canvas)');
  assert.match(fn, /renderer\.render\(scene, camera\)/);
});

test('first paint is dark even before style.css loads', () => {
  assert.match(PAGE, /<style>[\s\S]*background: #090d16/);
  assert.match(PAGE, /<title>MC-RL-bot - PvP RL Dashboard<\/title>/);
});

test('Screen Control panel: keybind map endpoint, one Start button, no host / port fields, F8 start / stop wording', async () => {
  assert.match(PAGE, /id="screen-binds"/);
  assert.match(PAGE, /Start Screen Control/);
  const form = PAGE.slice(PAGE.indexOf('id="screen-panel"'), PAGE.indexOf('id="screen-status"'));
  assert.ok(!/name="server"|\b(host|port|server ip)\b/i.test(form), 'the Screen Control panel asks for no host or port');
  assert.match(form, /F8/);
  assert.match(form, /id="btn-screen-stop"/);
  for (const id of ['screen-state', 'screen-vision', 'screen-debug', 'screen-binds', 'screen-nameplate']) assert.match(form, new RegExp(`id="${id}"`), `the panel shows #${id}`);
  const { buildStartRequest } = require('../../bot/viewer');
  assert.deepStrictEqual(buildStartRequest({ mode: 'screen' }), { type: 'mode', mode: 'screen', source: 'dashboard' });
  assert.ok(!('player' in buildStartRequest({ mode: 'screen', player: 'Steve_1' })), 'no player lookup: the opponent is found on screen');
  assert.ok(!/name="player"|Minecraft name/.test(form), 'no player-name field in the panel');
  await withServer(async (port) => {
    const r = await get(port, '/api/screen/keybinds');
    assert.strictEqual(r.status, 200);
    const b = JSON.parse(r.body);
    assert.ok(Array.isArray(b.keys) && b.keys.length === 18, 'forward, back, left, right, jump, sprint, sneak, attack, use + hotbar 1-9');
    assert.ok(b.keys.some((k) => k.action === 'forward' && k.display), 'every action shows its bound key');
    assert.strictEqual(typeof b.found, 'boolean');
  });
});

test('Screen Control panel has a Test Move button wired to /api/screen/test and shows brain / focus warnings', () => {
  assert.match(PAGE, /id="btn-screen-test"[^>]*>Test Move</);
  const app = read('bot', 'ui', 'app.js');
  assert.match(app, /btn-screen-test'\)\.addEventListener/);
  assert.match(app, /\/api\/screen\/test/);
  assert.match(app, /screen_warning/);
  assert.match(read('bot', 'viewer.js'), /case '\/api\/screen\/test'/);
  assert.match(read('rl', 'screen_control.py'), /Brain has 0 training steps — pick Training on the dashboard first so it learns to aim and fight/);
});

test('/api/screen/debug.jpg serves the latest vision preview (404 before any frame, JPEG after, junk ignored) and the panel shows it', async () => {
  await withServer(async (port, viewer) => {
    const url = `http://127.0.0.1:${port}/api/screen/debug.jpg`;
    assert.strictEqual((await fetch(url)).status, 404, 'no preview before Screen Control runs');
    viewer.setScreenDebug(Buffer.from('not a jpeg').toString('base64'));
    assert.strictEqual((await fetch(url)).status, 404, 'non-JPEG data is ignored');
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('preview'), Buffer.from([0xff, 0xd9])]);
    viewer.setScreenDebug(jpg.toString('base64'));
    const res = await fetch(url);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('content-type'), 'image/jpeg');
    assert.strictEqual(res.headers.get('cache-control'), 'no-store');
    assert.deepStrictEqual(Buffer.from(await res.arrayBuffer()), jpg);
  });
  await withServer(async (port, viewer) => {
    // Python encodes JPEG previews only while someone polls: each poll (at most once a second) says so
    const pushed = [];
    viewer.manager.mode = 'screen';
    viewer.manager.push = (m) => (pushed.push(m), true);
    const url = `http://127.0.0.1:${port}/api/screen/debug.jpg`;
    await fetch(url);
    await fetch(url);
    assert.deepStrictEqual(pushed, [{ type: 'screen_debug_wanted', source: 'dashboard' }], 'throttled to once a second');
    viewer._debugWantedAt -= 1500;
    await fetch(url);
    assert.strictEqual(pushed.length, 2);
    viewer.manager.mode = 'idle';
    viewer._debugWantedAt = 0;
    await fetch(url);
    assert.strictEqual(pushed.length, 2, 'nothing is pushed outside Screen Control');
  });
  const page = require('../../bot/ui/page');
  assert.match(page, /id="screen-debug"/);
  assert.match(read('bot', 'ui', 'app.js'), /\/api\/screen\/debug\.jpg/);
  assert.match(read('bot', 'bridge.js'), /case 'screen_debug'/);
  assert.match(read('rl', 'play.py'), /"type": "screen_debug"/);
});

const postRaw = (port, p, body) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body);
  });

test('audit regressions: non-object bodies, null / boolean / fractional numbers and Windows device names are rejected with a clear 400', async () => {
  await withServer(async (port) => {
    for (const body of ['null', '[]', '5', '"x"']) {
      const r = await postRaw(port, '/api/models/create', body);
      assert.strictEqual(r.status, 400, body);
      assert.match(r.body, /body must be a JSON object/, `${body}: no "Cannot read properties of null"`);
    }
    for (const n of [2.5, '2.5', true, null, '', [] , {}]) {
      const r = await postRaw(port, '/api/arenas', JSON.stringify({ n }));
      assert.strictEqual(r.status, 400, `arena count ${JSON.stringify(n)}`);
    }
    assert.strictEqual((await postRaw(port, '/api/arenas', JSON.stringify({ n: '20' }))).status, 200, 'a numeric string is still fine');
    for (const v of [null, true, '', [], {}]) {
      const r = await postRaw(port, '/api/tuning', JSON.stringify({ rewards: { hit_landed: v } }));
      assert.strictEqual(r.status, 400, `hit_landed ${JSON.stringify(v)} used to become 0 / 1`);
      assert.match(r.body, /must be a number/);
    }
    assert.strictEqual((await postRaw(port, '/api/tuning', JSON.stringify({ rewards: { hit_landed: '1.5' } }))).status, 200);
    for (const name of ['CON', 'nul', 'com1', 'LPT9.txt', 'aux.log', 'brain.', '..']) {
      const r = await postRaw(port, '/api/models/create', JSON.stringify({ name }));
      assert.strictEqual(r.status, 400, `${name} cannot be a folder on Windows`);
      assert.match(r.body, /not a valid brain name/);
    }
  });
  const { validName } = require('../../bot/models');
  for (const ok of ['console', 'my_bot', 'a.b', 'com10', 'cat-2']) assert.ok(validName(ok), ok);
});

test('audit regression: the telemetry websockets accept only tiny inbound messages (they are send-only)', async () => {
  const WebSocket = require('ws');
  await withServer(async (port, viewer) => {
    for (const url of [`ws://127.0.0.1:${viewer.ports().ws}`, `ws://127.0.0.1:${port}/ws`]) {
      const closed = await new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        const timer = setTimeout(() => reject(new Error(`${url}: not closed`)), 5000);
        ws.on('message', () => ws.send('x'.repeat(5000)));
        ws.on('close', (code) => {
          clearTimeout(timer);
          resolve(code);
        });
        ws.on('error', () => {});
      });
      assert.strictEqual(closed, 1009, `${url} must close with "message too big"`);
    }
  });
});

test('no startup mode chooser: option 1 opens in Training, option 2 straight into the Screen Control panel, a compact switch changes mode', () => {
  const app = read('bot', 'ui', 'app.js');
  assert.ok(!/id="chooser"|What do you want to do\?|class="card"/.test(PAGE), 'the blocking "what do you want to do" prompt is gone');
  assert.ok(!/\$\('chooser'\)|showChooser|openCard/.test(app));
  const sw = PAGE.slice(PAGE.indexOf('id="mode-go"'), PAGE.indexOf('</div>', PAGE.indexOf('id="mode-go"')));
  for (const go of ['train', 'match', 'screen']) assert.match(sw, new RegExp(`data-go="${go}"`), `switch button ${go}`);
  assert.doesNotMatch(sw, /data-go="fight"|Fight Bot/, 'no Fight Bot button: fighting a bot lives in 1v1 Match');
  // the Screen Control panel lives in the stage (it replaces the 3D view) and not in a modal; there is no Fight Bot dialog
  const panelAt = PAGE.indexOf('id="screen-panel"');
  assert.ok(panelAt > PAGE.indexOf('id="stage-area"') && panelAt < PAGE.indexOf('id="hud-left"'));
  assert.doesNotMatch(PAGE, /id="fight-dialog"/);
  const view = app.slice(app.indexOf('function updateView(fr)'), app.indexOf("document.querySelectorAll('[data-close]')"));
  assert.ok(view.length > 100 && !/\.hidden = false|openFight\(/.test(view), 'updateView never opens a dialog by itself');
  assert.doesNotMatch(app, /go-fight|openFight|fight-form/);
  assert.match(view, /fr\.launch === 'screen'/);
  assert.match(app, /\$\('go-match'\)\.addEventListener\('click', openMatch\)/);
  assert.match(read('bot', 'viewer.js'), /launch: m\.launch \|\| 'idle'/);
  assert.match(read('bot', 'index.js'), /LAUNCH_VIEWS\.includes\(requested\)/);
  assert.match(require('../../bot/ui/style'), /body\.screen-view #scene/);
});
