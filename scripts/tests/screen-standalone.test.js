'use strict';
// Screen Control is client-side: no PaperMC, no observer bot, no server lookup; vision feeds the same observation as arenas.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { load } = require('../../bot/config');
const { Manager } = require('../../bot/manager');
const { persistRequireNameplate } = require('../../bot/config');
const O = require('../../bot/obs');
const { findPython } = require('../../bot/python');
const { buildPlan, supervisorCommand, shouldOpenBrowser } = require('../launcher');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const launcher = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'launcher.js'), '--skip-check', '--dry-run', ...a], { encoding: 'utf8', env: { ...process.env, VEXBOT_NO_BROWSER: '1' } });

test('Screen Control and the START.bat dashboard start run standalone (no PaperMC, --lazy-server); training and the duel start it', () => {
  const [, screenArgs] = supervisorCommand(buildPlan(2, {}, { server: { port: 25565 } }).request);
  assert.ok(screenArgs.includes('--lazy-server') && !screenArgs.includes('--local-server'), screenArgs.join(' '));
  assert.ok(screenArgs.includes('--mode screen --standalone'), screenArgs.join(' '));
  for (const request of [{ mode: 'train' }, { mode: 'play' }]) {
    const args = supervisorCommand(request)[1];
    assert.ok(args.includes('--local-server') && !args.includes('--lazy-server'), request.mode);
    assert.ok(!args.join(' ').includes('--standalone'));
    assert.ok(args.includes(`--mode ${request.mode === 'train' ? 'train' : 'idle'}`), 'the dashboard opens this view directly');
  }
  // START.bat / start.sh (no flags): the dashboard in its idle mode-picker state, PaperMC only when a mode needs it
  for (const [view, want] of [[undefined, '--mode idle --standalone'], ['match', '--mode match --standalone']]) {
    const args = supervisorCommand({ mode: 'idle' }, view)[1];
    assert.ok(args.includes('--lazy-server') && !args.includes('--local-server'), args.join(' '));
    assert.ok(args.includes(want), args.join(' '));
  }
  const out = launcher('--choice', '2');
  assert.strictEqual(out.status, 0, out.stderr);
  const line = out.stdout.split('\n').find((l) => l.includes('supervisor.js'));
  assert.match(line, /--lazy-server/);
  assert.ok(!/--local-server/.test(line));
  assert.ok(!/"host"|"port"|player/.test(line), 'no host / port / player in the Screen Control command');
  assert.match(out.stdout, /no PaperMC, no server, no observer bot/);
});

test('the supervisor with --lazy-server never starts Java / PaperMC', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'supervisor.js'), '--lazy-server', '--', process.execPath, '-e', 'process.exit(0)'], { encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(!/starting local server|waiting for 127\.0\.0\.1/.test(r.stdout), r.stdout);
});

test('the Node side has no observer bot: Screen Control mode starts without any server, player name or PaperMC', async () => {
  const cfg = load();
  cfg.viewer = { ...cfg.viewer, port: 0, ws_port: 0, host: '127.0.0.1' };
  const m = new Manager(cfg, { standalone: true });
  let connects = 0;
  m.referee.connect = async () => {
    connects += 1;
  };
  await m.init({ waitForServer: false });
  try {
    assert.strictEqual(connects, 0, 'no referee connection (nothing listens on 127.0.0.1:25565)');
    assert.strictEqual(m.localServer, 'off');
    assert.strictEqual(m.viewer.frame(false).server_ready, true, 'the dashboard cards stay clickable');
    await m._setMode('screen', undefined, 'python'); // used to throw "needs a server to watch" / "player not found"
    assert.strictEqual(m.mode, 'screen');
    assert.strictEqual(connects, 0, 'still no server contact in Screen Control');
    assert.throws(() => m.ensureLocalServer(), /not managed here/, 'Training would ask the supervisor for PaperMC');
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
  } finally {
    await m.viewer.stop();
  }
  for (const f of ['bot/manager.js', 'bot/viewer.js']) {
    const src = read(...f.split('/'));
    assert.ok(!/ScreenSession|PvpEyes|observer|mineflayer|not found in this world/.test(src), `${f} still mentions the server observer`);
  }
  assert.ok(!/PvpEyes|not found in this world|player .* not found/.test(read('bot', 'ui', 'errors.js')));
  assert.ok(!/PvpBot/.test(read('bot', 'ui', 'errors.js').replace(/whitelist add PvpBot[^']*|pardon PvpBot/g, '')), 'alerts say MC-RL-bot');
});

test('browser auto-open: --no-browser, VEXBOT_NO_BROWSER=1 or viewer.open_browser=false turn it off', () => {
  assert.strictEqual(shouldOpenBrowser({}, {}, { viewer: {} }), true);
  assert.strictEqual(shouldOpenBrowser({ noBrowser: true }, {}, {}), false);
  assert.strictEqual(shouldOpenBrowser({}, { VEXBOT_NO_BROWSER: '1' }, {}), false);
  assert.strictEqual(shouldOpenBrowser({}, { VEXBOT_NO_BROWSER: '0' }, {}), true);
  assert.strictEqual(shouldOpenBrowser({}, {}, { viewer: { open_browser: false } }), false);
  assert.strictEqual(JSON.parse(read('config', 'settings.default.json')).viewer.open_browser, true);
});

test('Require Nameplate defaults to OFF, is saved by the dashboard toggle and pushed live to the vision worker', () => {
  const cfg = load();
  assert.strictEqual(cfg.screen.require_nameplate, false);
  assert.strictEqual(cfg.screen.fps, 30);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-np-'));
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ parallel_arenas: 7, screen: { mc_sensitivity: 0.3 } }));
  persistRequireNameplate(file, true);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { parallel_arenas: 7, screen: { mc_sensitivity: 0.3, require_nameplate: true } });
  const page = require('../../bot/ui/page');
  assert.match(page, /id="screen-nameplate"/);
  assert.ok(!/id="screen-nameplate"[^>]*checked/.test(page), 'unchecked by default');
  assert.match(read('bot', 'viewer.js'), /type: 'screen_target', require_nameplate: value/);
  assert.match(read('rl', 'play.py'), /ev\.get\("type"\) == "screen_target"/);
});

test('the vision observation builder (Python) is identical to buildObs in bot/obs.js: same fields, same 43 numbers', () => {
  const features = {
    yaw_err: -0.31, pitch_err: 0.12, d_yaw: 0.004, d_pitch: -0.002, t_v_forward: 0.05, t_v_right: -0.03, t_vy: 0, dist: 4.25, ray_on_hitbox: true,
    hp: 20, on_ground: true, cooldown: 0.5, t_hp: 20, t_on_ground: true, enemies_near: 1, edge_dist: 1, t_edge_dist: 1, t_facing_me: 9, allies_near: 0,
  };
  const code = `import json,sys\nfrom rl.screen_vision import build_obs, OBS_FIELDS\nprint(json.dumps({"fields": OBS_FIELDS, "obs": build_obs(json.loads(sys.argv[1]))}))`;
  const r = spawnSync(findPython(), ['-c', code, JSON.stringify(features)], { cwd: ROOT, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const py = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.deepStrictEqual(py.fields, O.OBS_FIELDS);
  assert.strictEqual(py.obs.length, O.OBS_DIM);
  assert.deepStrictEqual(py.obs, O.buildObs(features));
});

test('option 2 passes the prerequisite check without Java (PaperMC is never started); training still needs it', { skip: process.platform === 'win32' }, () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-nojava-'));
  fs.symlinkSync(process.execPath, path.join(bin, path.basename(process.execPath)));
  for (const tool of ['npm', 'npx']) {
    const real = spawnSync('sh', ['-c', `readlink -f $(command -v ${tool})`], { encoding: 'utf8' }).stdout.trim();
    if (real) fs.symlinkSync(real, path.join(bin, tool));
  }
  const py = findPython();
  const pyPath = spawnSync(py, ['-c', 'import sys;print(sys.executable)'], { encoding: 'utf8' }).stdout.trim();
  fs.symlinkSync(pyPath, path.join(bin, path.basename(pyPath)));
  const run = (choice) => spawnSync(process.execPath, ['-e', `process.exit(require('./scripts/launcher').checkPrerequisites(${choice}) ? 0 : 3)`], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, PATH: bin, JAVA_HOME: '' },
  });
  const screen = run(2);
  assert.strictEqual(screen.status, 0, screen.stdout + screen.stderr);
  assert.ok(!/Java/.test(screen.stdout), 'no Java complaint for Screen Control');
  assert.strictEqual(run(1).status, 3, 'Training without Java is still reported');
});
