'use strict';

// Host PIN / spectator access, the Share Online tunnel (fake cloudflared), wizard input parsing,
// the Plain-English Error Translator, kick-reason text and the screen-control observer features.

const assert = require('assert');
const { EventEmitter } = require('events');
const path = require('path');
const { pathToFileURL } = require('url');
const { Vec3 } = require('vec3');
const { Access, isPrivateIp, isLocalHostHeader, parseCookies } = require('../bot/access');
const { Share, parseTunnelUrl, findCloudflared, WINGET_ARGS } = require('../bot/share');
const { parseServer, buildStartRequest } = require('../bot/viewer');
const { reasonText } = require('../bot/agent');
const { screenFeatures } = require('../bot/screen');
const { OBS_FIELDS } = require('../bot/obs');
const { load } = require('../bot/config');

const req = (ip, headers = {}) => ({ socket: { remoteAddress: ip }, headers: { host: 'localhost:3001', ...headers } });

async function main() {
  // ---- access ------------------------------------------------------------------------------------
  for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '192.168.1.20', '10.0.0.5', '172.20.1.1', 'fe80::1']) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '203.0.113.9', '']) assert.ok(!isPrivateIp(ip), ip);
  for (const h of ['localhost', 'localhost:3001', '127.0.0.1:3001', '192.168.1.20:3001', '[::1]:3001']) assert.ok(isLocalHostHeader(h), h);
  for (const h of ['evil.example', 'x.trycloudflare.com', 'localhost.evil.com']) assert.ok(!isLocalHostHeader(h), h);
  assert.deepStrictEqual(parseCookies('a=1; driftai_pin=abc%20d'), { a: '1', driftai_pin: 'abc d' });

  let now = 1e9;
  const acc = new Access({ pin: '4821', now: () => now });
  assert.strictEqual(acc.role(req('127.0.0.1')), 'host');
  assert.strictEqual(acc.role(req('192.168.1.7', { host: '192.168.1.2:3001' })), 'host', 'phone on the same Wi-Fi keeps full control');
  const visitor = req('127.0.0.1', { host: 'red-cat.trycloudflare.com', 'cf-connecting-ip': '198.51.100.4', 'cf-ray': '1' });
  assert.strictEqual(acc.role(visitor), 'spectator', 'tunnel traffic arrives on loopback but is remote');
  assert.strictEqual(acc.role(req('127.0.0.1', { host: 'attacker.example' })), 'spectator', 'DNS rebinding');
  assert.strictEqual(acc.role(req('203.0.113.9')), 'spectator');
  assert.ok(!acc.canControl(visitor));
  // wrong PINs: 5 per visitor then a 1-minute lock (even for the right PIN)
  for (let i = 0; i < 5; i++) assert.strictEqual(acc.login(visitor, '0000').ok, false);
  assert.match(acc.login(visitor, '4821').error, /Too many/);
  now += 61 * 1000;
  const ok = acc.login(visitor, '4821');
  assert.ok(ok.ok && /^[0-9a-f]{48}$/.test(ok.token));
  const withCookie = { ...visitor, headers: { ...visitor.headers, cookie: `driftai_pin=${ok.token}` } };
  assert.strictEqual(acc.role(withCookie), 'pin');
  assert.ok(acc.canControl(withCookie));
  assert.strictEqual(acc.role({ ...visitor, headers: { ...visitor.headers, cookie: 'driftai_pin=forged' } }), 'spectator');
  assert.match(acc.cookieFor('t', true), /HttpOnly; SameSite=Strict; Secure$/);
  // global freeze after 30 wrong guesses from many visitors
  for (let i = 0; i < 30; i++) acc.login(req('127.0.0.1', { host: 'x.trycloudflare.com', 'cf-connecting-ip': `198.51.100.${i}` }), '9999');
  assert.match(acc.login(req('127.0.0.1', { host: 'x.trycloudflare.com', 'cf-connecting-ip': '198.51.100.200' }), '4821').error, /paused/);
  now += 16 * 60 * 1000;
  assert.ok(acc.login(req('127.0.0.1', { host: 'x.trycloudflare.com', 'cf-connecting-ip': '198.51.100.201' }), '4821').ok);
  assert.match(new Access().pin, /^\d{4}$/);
  // CSRF guard
  assert.ok(Access.sameOrigin({ headers: { 'content-type': 'application/json', host: 'localhost:3001', origin: 'http://localhost:3001' } }));
  assert.ok(Access.sameOrigin({ headers: { 'content-type': 'application/json; charset=utf-8', host: 'localhost:3001' } }));
  assert.ok(!Access.sameOrigin({ headers: { 'content-type': 'application/json', host: 'localhost:3001', origin: 'https://evil.example' } }));
  assert.ok(!Access.sameOrigin({ headers: { 'content-type': 'text/plain', host: 'localhost:3001' } }));

  // ---- Share Online (fake cloudflared / winget) ----------------------------------------------------
  assert.strictEqual(parseTunnelUrl('INF |  https://quiet-river-blue-moon.trycloudflare.com  |'), 'https://quiet-river-blue-moon.trycloudflare.com');
  assert.strictEqual(parseTunnelUrl('https://api.trycloudflare.com/tunnel failed'), 'https://api.trycloudflare.com');
  assert.strictEqual(parseTunnelUrl('no url here'), null);
  const env = { PATH: 'C:\\Windows;C:\\Tools', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', ProgramFiles: 'C:\\Program Files' };
  const want = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Cloudflare.cloudflared_Microsoft.Winget.Source_8wekyb3d8bbwe\\cloudflared.exe';
  const found = findCloudflared(env, 'win32', (p) => p === want, () => ['Other.Pkg', 'Cloudflare.cloudflared_Microsoft.Winget.Source_8wekyb3d8bbwe']);
  assert.strictEqual(found, want, 'finds a fresh winget install that is not on PATH yet');
  assert.strictEqual(findCloudflared(env, 'win32', (p) => p === 'C:\\Tools\\cloudflared.exe', () => []), 'C:\\Tools\\cloudflared.exe');
  assert.strictEqual(findCloudflared({ PATH: '/usr/bin' }, 'linux', () => false, () => []), null);
  assert.deepStrictEqual(WINGET_ARGS.slice(0, 4), ['install', '--id', 'Cloudflare.cloudflared', '-e']);

  const spawned = [];
  const fakeProc = () => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter();
    p.stderr = new EventEmitter();
    p.exitCode = null;
    p.kill = () => {
      p.exitCode = 0;
      p.emit('exit', 0);
    };
    return p;
  };
  let installed = false;
  const share = new Share({
    port: 3001,
    platform: 'win32',
    find: () => (installed ? 'C:\\cf\\cloudflared.exe' : null),
    spawn: (cmd, args) => {
      const p = fakeProc();
      spawned.push([cmd, args, p]);
      if (cmd === 'winget') {
        setTimeout(() => {
          installed = true;
          p.emit('exit', 0);
        }, 5);
      } else {
        setTimeout(() => p.stderr.emit('data', Buffer.from('INF Your quick Tunnel has been created! Visit it at:\nINF https://mint-otter.trycloudflare.com\n')), 5);
      }
      return p;
    },
  });
  const pending = share.start();
  assert.strictEqual(share.status().state, 'installing', 'cloudflared missing -> winget install first');
  const st = await pending;
  assert.deepStrictEqual(st, { state: 'online', url: 'https://mint-otter.trycloudflare.com', error: null });
  assert.deepStrictEqual(spawned.map(([c, a]) => [c, a[0]]), [['winget', 'install'], ['C:\\cf\\cloudflared.exe', 'tunnel']]);
  assert.deepStrictEqual(spawned[1][1], ['tunnel', '--no-autoupdate', '--url', 'http://localhost:3001']);
  assert.deepStrictEqual(await share.start(), share.status(), 'second start is a no-op while online');
  assert.strictEqual(spawned.length, 2);
  assert.deepStrictEqual(share.stop(), { state: 'off', url: null, error: null });
  assert.strictEqual(spawned[1][2].exitCode, 0, 'tunnel process killed on stop');

  const missing = new Share({ platform: 'linux', find: () => null, spawn: () => assert.fail('nothing to spawn') });
  const err = await missing.start();
  assert.strictEqual(err.state, 'error');
  assert.match(err.error, /cloudflared is not installed/);
  const silent = new Share({ platform: 'linux', find: () => '/bin/cloudflared', spawn: () => fakeProc(), timeoutMs: 20 });
  assert.match((await silent.start()).error, /did not report a public link/);

  // ---- wizard input --------------------------------------------------------------------------------
  assert.deepStrictEqual(parseServer(''), { host: '127.0.0.1', port: 25565 });
  assert.deepStrictEqual(parseServer('play.example.net'), { host: 'play.example.net', port: 25565 });
  assert.deepStrictEqual(parseServer(' 192.168.1.20:55916 '), { host: '192.168.1.20', port: 55916 });
  for (const bad of ['host:0', 'host:70000', 'host:abc', 'a b', 'x;rm', '[::1]:25565']) assert.throws(() => parseServer(bad), bad);
  assert.deepStrictEqual(buildStartRequest({ mode: 'train', arenas: 4 }), { type: 'mode', mode: 'train', source: 'dashboard', arenas: 4 });
  assert.strictEqual(buildStartRequest({ mode: 'fight', team: '10v10', kit: 'utility' }).bots, 10);
  assert.throws(() => buildStartRequest({ mode: 'fight', team: 11 }), /1-10|team/i);
  assert.throws(() => buildStartRequest({ mode: 'fight', kit: 'mace' }), /kit/);
  assert.throws(() => buildStartRequest({ mode: 'screen', player: 'a' }), /player name/);
  assert.throws(() => buildStartRequest({ mode: 'screen', player: 'Steve; op me' }), /player name/);
  assert.throws(() => buildStartRequest({ mode: 'dance' }), /train, fight or screen/);
  const msa = buildStartRequest({ mode: 'fight', server: '127.0.0.1:51234', team: 1, kit: 'sword', microsoft: true });
  assert.strictEqual(msa.microsoft, true);
  assert.strictEqual(msa.port, 51234);
  assert.strictEqual(buildStartRequest({ mode: 'fight', team: 1 }).microsoft, undefined, 'offline unless ticked');
  assert.throws(() => buildStartRequest({ mode: 'fight', team: 2, microsoft: true }), /1 bot/);

  // ---- Plain-English Error Translator --------------------------------------------------------------
  const { translateError } = await import(pathToFileURL(path.join(__dirname, '..', 'viewer', 'errors.js')).href);
  const cases = [
    ['DriftAI was kicked: Failed to verify username!', /Microsoft accounts/],
    ['DriftAI: Invalid session (Try restarting your game)', /Microsoft accounts/],
    ['connect ECONNREFUSED 192.168.1.20:25565', /Nothing is answering/],
    ['getaddrinfo ENOTFOUND mc.exmaple.net', /doesn't exist/],
    ['DriftAI: join timed out', /didn't answer in time/],
    ['DriftAI was kicked: The server is full!', /server is full/],
    ['You are not white-listed on this server!', /whitelist/],
    ['Outdated client! Please use 1.20.4', /version mismatch/i],
    ['You logged in from another location / already connected', /already online/],
    ['DriftAI was kicked: Flying is not enabled on this server', /anti-cheat/],
    ['The AI brain is not running yet. Start it with START.bat and keep that window open.', /isn't running/],
    ['Screen control works on Windows only (this is linux).', /needs Windows/],
    ['Spectator mode: you can watch, but only the host...', /spectator/],
    ['cloudflared did not report a public link within 60 s', /public link/],
  ];
  for (const [raw, title] of cases) {
    const t = translateError(raw);
    assert.match(t.title, title, raw);
    assert.ok(t.help.length > 20 && t.raw === raw.trim());
  }
  assert.deepStrictEqual(translateError('weird thing'), { title: 'Something went wrong', help: 'weird thing', raw: 'weird thing' });

  // ---- kick reasons ----------------------------------------------------------------------------------
  assert.strictEqual(reasonText('{"text":"","extra":[{"text":"The server is "},{"text":"full!"}]}'), 'The server is full!');
  assert.strictEqual(reasonText({ translate: 'multiplayer.disconnect.server_full' }), 'multiplayer.disconnect.server_full');
  assert.strictEqual(reasonText({ type: 'compound', value: { text: { type: 'string', value: 'Banned' } } }), 'Banned');
  assert.strictEqual(reasonText('plain words'), 'plain words');

  // ---- screen-control observer features ----------------------------------------------------------
  const cfg = load();
  const me = { position: new Vec3(0, 100, 0), yaw: 0, pitch: 0, onGround: true, metadata: { 9: 14 }, equipment: [null, { name: 'shield' }], heldItem: { name: 'iron_axe' } };
  const foe = { position: new Vec3(0, 100, -2.5), yaw: Math.PI, pitch: 0, onGround: true, metadata: { 8: 1, 9: 8 }, equipment: [null, { name: 'shield' }] };
  const first = screenFeatures(me, foe, null, 1000, cfg);
  assert.strictEqual(first.obs.length, OBS_FIELDS.length);
  const f = first.feat;
  assert.ok(Math.abs(f.yaw_err) < 1e-9 && f.ray_on_hitbox, 'looking straight at a target 2.5 blocks ahead (-Z)');
  assert.deepStrictEqual([f.hp, f.t_hp, f.t_blocking, f.has_shield, f.weapon_axe, f.blocking], [14, 8, true, true, true, false]);
  assert.ok(f.t_facing_me > 0.99);
  const moved = { ...foe, position: new Vec3(1, 100, -2.5) };
  const second = screenFeatures(me, moved, { id: 1, ...first.track }, 1050, cfg);
  assert.ok(second.feat.t_v_right > 0.9, 'target strafing to my right');
  assert.ok(second.feat.d_yaw < 0, 'line of sight swings right (mineflayer yaw decreases)');

  console.log('access_share.test.js passed');
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);

// ---- Compute Hardware Selector validation (bot/hardware.js) ----------------------------------------
{
  const { validateHardware, CUSTOM_DEVICE_RE, COMPUTE_IDS } = require('../bot/hardware');
  assert.deepStrictEqual(COMPUTE_IDS, ['auto', 'cpu', 'xpu', 'cuda', 'other']);
  assert.deepStrictEqual(validateHardware({ compute_device: 'XPU', custom_device: 'cuda:1' }), { compute_device: 'xpu', custom_device: '' });
  assert.deepStrictEqual(validateHardware({ compute_device: 'other', custom_device: ' MPS ' }), { compute_device: 'other', custom_device: 'mps' });
  assert.deepStrictEqual(validateHardware({ compute_device: 'other' }), { compute_device: 'other', custom_device: '' });
  for (const ok of ['cpu', 'cuda:1', 'xpu:0', 'mps', 'privateuseone:0', 'dml']) assert.ok(CUSTOM_DEVICE_RE.test(ok), ok);
  assert.throws(() => validateHardware({ compute_device: 'other', custom_device: 'cuda:1; rm -rf /' }), /not a device name/);
  assert.throws(() => validateHardware({ compute_device: 'gpu' }), /auto, cpu, xpu, cuda, other/);
  assert.throws(() => validateHardware({}), /compute_device/);
  // the Python resolver uses the same custom-device rule
  const py = require('fs').readFileSync(path.join(__dirname, '..', 'rl', 'device.py'), 'utf8');
  assert.ok(py.includes(`re.compile(r"${CUSTOM_DEVICE_RE.source}")`), 'rl/device.py CUSTOM_RE matches bot/hardware.js');
  console.log('hardware validation ok');
}
