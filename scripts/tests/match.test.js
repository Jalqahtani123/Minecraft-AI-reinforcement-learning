'use strict';
// 1v1 Match (No Training): startup routing straight into a view (--mode train / --mode screen, no welcome prompt), the server
// target choice (Localhost Only vs Connect to Server), independent Red / Blue Team Brain selection and the two-team bot session.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { Vec3 } = require('vec3');
const { load } = require('../../bot/config');
const { Manager, MODES } = require('../../bot/manager');
const { PlaySession, TEAM_BASE } = require('../../bot/play');
const { Viewer, parseMatch, buildStartRequest, BASELINES } = require('../../bot/viewer');
const { Models } = require('../../bot/models');
const { SkillStore } = require('../../bot/skills');
const { CANONICAL_SETTINGS } = require('../../bot/defaults');
const PAGE = require('../../bot/ui/page');
const STYLE = require('../../bot/ui/style');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const APP = read('bot', 'ui', 'app.js');
const launcher = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'launcher.js'), '--skip-check', '--dry-run', '--no-browser', ...a], { encoding: 'utf8', env: { ...process.env, VEXBOT_NO_BROWSER: '1' } });

test('option 1 passes --mode train and option 2 --mode screen; the dashboard opens that view with no welcome / mode question', () => {
  const line = (out) => out.stdout.split('\n').find((l) => l.includes('supervisor.js')) || '';
  const one = launcher('--choice', '1', '--brain', 'demo', '--arenas', '2');
  assert.strictEqual(one.status, 0, one.stderr);
  assert.match(line(one), /--mode train(?! --standalone)/, line(one));
  const two = launcher('--choice', '2', '--brain', 'demo');
  assert.strictEqual(two.status, 0, two.stderr);
  assert.match(line(two), /--mode screen --standalone/, line(two));

  const index = read('bot', 'index.js');
  assert.match(index, /const LAUNCH_VIEWS = \['train', 'screen', 'match'\]/);
  assert.ok(!/arg\('launch'/.test(index), 'the old --launch flag is gone: --mode is the one switch');
  assert.match(APP, /fr\.launch === 'screen'/, 'option 2 opens Screen Control straight away');
  // the Skill Selector Modal's "Which skill do you want to edit?" is a picker inside Control Hub > Skills, not a mode question
  const noSkillPicker = (t) => t.replace(/Which skill do you want to edit\?/g, '');
  for (const text of [/Do you want/i, /welcome/i, /what would you like to do/i, /onboard/i, /mode-chooser|chooser-card|id="chooser"/]) {
    assert.ok(!text.test(noSkillPicker(PAGE)), `no welcome / mode-question card in the page: ${text}`);
    assert.ok(!text.test(noSkillPicker(APP)), `no welcome / mode-question card in app.js: ${text}`);
  }
});

test('parseMatch / buildStartRequest: Localhost Only or Connect to Server (host required, port 25565 by default), Red / Blue brains checked', () => {
  const brains = ['Useless', 'pro'];
  assert.deepStrictEqual(BASELINES, ['standing_dummy', 'random']);
  assert.deepStrictEqual(parseMatch({ target: 'local', red_brain: 'Useless', blue_brain: 'pro' }, brains),
    { target: 'local', host: '', port: 25565, team_size: 1, red_brain: 'Useless', blue_brain: 'pro' });
  assert.deepStrictEqual(parseMatch({ target: 'server', host: ' play.example.net ', red_brain: 'pro', blue_brain: 'random', team_size: '2v2' }, brains),
    { target: 'server', host: 'play.example.net', port: 25565, team_size: 2, red_brain: 'pro', blue_brain: 'random' });
  assert.strictEqual(parseMatch({ target: 'server', host: '192.168.1.20', port: '25570' }, brains).port, 25570);
  assert.deepStrictEqual(parseMatch({}, brains), { target: 'local', host: '', port: 25565, team_size: 1, red_brain: '', blue_brain: '' }, '"" = the active brain');
  assert.throws(() => parseMatch({ target: 'server' }, brains), /Server Host/);
  assert.throws(() => parseMatch({ target: 'lan' }, brains), /target must be/);
  assert.throws(() => parseMatch({ red_brain: 'ghost' }, brains), /Red Team Brain "ghost" is not in models/);
  assert.throws(() => parseMatch({ blue_brain: '../x' }, brains), /Blue Team Brain/);
  assert.throws(() => parseMatch({ target: 'server', host: 'h', port: 99999 }, brains));
  const msg = buildStartRequest({ mode: 'match', target: 'local', red_brain: 'Useless', blue_brain: 'standing_dummy', kit: 'axe' }, brains);
  assert.deepStrictEqual(msg, { type: 'mode', mode: 'match', target: 'local', host: '', port: 25565, team_size: 1, red_brain: 'Useless', blue_brain: 'standing_dummy', kit: 'axe', source: 'dashboard' });
  assert.ok(!('stage' in msg) && !('arenas' in msg), 'a match never asks for a curriculum stage (no LEARN 1/6 warm-up)');
  assert.throws(() => buildStartRequest({ mode: 'match', kit: 'bow' }, brains), /kit/);
});

function setup(manager = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-match-'));
  const cfgDir = path.join(dir, 'config');
  fs.mkdirSync(cfgDir);
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(ROOT, 'config', f), path.join(cfgDir, f));
  const settingsFile = path.join(cfgDir, 'settings.json');
  const mine = JSON.parse(fs.readFileSync(path.join(cfgDir, 'settings.default.json')));
  mine.parallel_arenas = 33; // a user value that must survive
  fs.writeFileSync(settingsFile, JSON.stringify(mine));
  const modelsDir = path.join(dir, 'models');
  for (const [name, elo] of [['Useless', 812], ['pro', 1420]]) {
    fs.mkdirSync(path.join(modelsDir, name), { recursive: true });
    fs.writeFileSync(path.join(modelsDir, name, 'weights.pt'), 'w');
    fs.writeFileSync(path.join(modelsDir, name, 'metadata.json'), JSON.stringify({ model_name: name, total_steps: 10, elo }));
  }
  const models = new Models({}, modelsDir);
  const pushed = [];
  const m = { push: (msg) => (pushed.push(msg), true), arenas: [], setKit() {}, report() {}, standalone: true, localServer: 'off', localStarts: 0, ...manager };
  m.ensureLocalServer = async () => {
    m.localStarts += 1;
  };
  const cfg = { ...mine, viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, m, { models, rewardsFile: path.join(cfgDir, 'rewards.json'), settingsFile, skills: new SkillStore({ settingsFile, models }), share: { pinHint: null }, access: { pin: '0000' } });
  return { dir, viewer, m, pushed, settingsFile, modelsDir };
}

const snapshot = (dir) => {
  const out = {};
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : (out[path.join(d, e.name)] = fs.readFileSync(path.join(d, e.name), 'utf8'))));
  walk(dir);
  return out;
};

test('/api/start match: Red / Blue brains and the server target are saved in config/settings.json; Connect to Server never boots PaperMC', async () => {
  const { dir, viewer, m, pushed, settingsFile, modelsDir } = setup();
  try {
    const before = snapshot(modelsDir);
    const post = (b) => viewer._post('/api/start', b, {});
    let r = await post({ mode: 'match', target: 'server', host: 'play.example.net', port: 25570, team_size: 2, red_brain: 'Useless', blue_brain: 'pro', kit: 'sword' });
    assert.match(r.message, /2v2 match on play\.example\.net:25570: Red Useless vs Blue pro \(no training\)/);
    assert.ok(!/Training started/.test(r.message));
    assert.strictEqual(m.localStarts, 0, 'Connect to Server: the local PaperMC is not started');
    assert.deepStrictEqual(pushed.at(-1), { type: 'mode', mode: 'match', target: 'server', host: 'play.example.net', port: 25570, team_size: 2, red_brain: 'Useless', blue_brain: 'pro', kit: 'sword', source: 'dashboard' });
    let saved = JSON.parse(fs.readFileSync(settingsFile));
    assert.deepStrictEqual(saved.match, { target: 'server', host: 'play.example.net', port: 25570, team_size: 2, red_brain: 'Useless', blue_brain: 'pro', reaction_delay_ticks: 0 }, 'the 1v1 Match native reaction delay (0 ticks) is kept');
    assert.strictEqual(saved.parallel_arenas, 33, 'the rest of your settings are kept');

    r = await post({ mode: 'match', target: 'local', red_brain: 'pro', blue_brain: 'standing_dummy' });
    assert.match(r.message, /1v1 match on localhost .*Red pro vs Blue standing_dummy/);
    assert.strictEqual(m.localStarts, 1, 'Localhost Only starts the local PaperMC on demand');
    saved = JSON.parse(fs.readFileSync(settingsFile));
    assert.deepStrictEqual(saved.match, { target: 'local', host: 'play.example.net', port: 25570, team_size: 1, red_brain: 'pro', blue_brain: 'standing_dummy', reaction_delay_ticks: 0 }, 'the server host stays saved for next time');

    await assert.rejects(post({ mode: 'match', red_brain: 'ghost' }), /not in models/);
    assert.deepStrictEqual(snapshot(modelsDir), before, 'starting a match never touches a brain on disk');
    assert.deepStrictEqual(CANONICAL_SETTINGS.match, { target: 'local', host: '', port: 25565, team_size: 1, red_brain: '', blue_brain: 'standing_dummy', reaction_delay_ticks: 0 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A PlaySession whose agents are stubbed in place (no Minecraft connection). */
function teamSession(n = 1) {
  const cfg = load();
  const s = new PlaySession(cfg, { run() {}, idle: async () => {} }, (u) => /^Pvp(Red|Blue)/.test(u), { external: true, teams: { red: n, blue: n } });
  const ents = {};
  s.agents.forEach((a, i) => (ents[a.username] = { type: 'player', username: a.username, position: new Vec3(i * 2, 64, 0), yaw: 0, pitch: 0 }));
  ents.Steve = { type: 'player', username: 'Steve', position: new Vec3(0.5, 64, 0), yaw: 0, pitch: 0 }; // a bystander, closest to everyone
  for (const a of s.agents) {
    a.alive = true;
    a.bot = { username: a.username, entities: ents };
    a.entity = () => ents[a.username];
    a.acted = [];
    a.act = (d, target) => a.acted.push(target.username);
    a.release = () => a.acted.push('released');
    a.drain = () => {};
    a.observe = () => ({ obs: new Array(43).fill(0.5) });
  }
  return s;
}

test('two-team session: Red only fights Blue (never a team-mate or a bystander), each team takes its own actions, deaths are the score', () => {
  const s = teamSession(2);
  assert.deepStrictEqual(s.teams.red.map((a) => a.username), ['PvpRed', 'PvpRed_2']);
  assert.deepStrictEqual(s.teams.blue.map((a) => a.username), ['PvpBlue', 'PvpBlue_2']);
  assert.deepStrictEqual(TEAM_BASE, { red: 'PvpRed', blue: 'PvpBlue' });
  const [red1, red2] = s.teams.red;
  assert.ok(s.isAlly(red1, 'PvpRed_2') && !s.isAlly(red1, 'PvpBlue'));
  for (const a of s.agents) {
    const t = s.findTarget(a).username;
    assert.notStrictEqual(t, 'Steve', 'a bystander is never attacked');
    assert.notStrictEqual(s.side.get(t), s.side.get(a.username), `${a.username} targets the other team`);
  }
  red2.alive = false;
  s.applyActions([[0, 0, 0, 0, 0, 3, 2, 0, 0], [0, 0, 0, 0, 0, 3, 2, 0, 0]], [[1, 0, 0, 0, 0, 3, 2, 0, 0], [1, 0, 0, 0, 0, 3, 2, 0, 0]]);
  assert.strictEqual(red1.acted.length, 1);
  assert.deepStrictEqual(red2.acted, ['released'], 'a dead bot releases its keys');
  assert.ok(s.teams.blue.every((a) => a.acted.length === 1 && s.side.get(a.acted[0]) === 'red'));
  s.score.blue = 3;
  const c = s.collect();
  assert.strictEqual(c.red.length, 2);
  assert.strictEqual(c.blue.length, 2);
  assert.deepStrictEqual(c.score, { red: 0, blue: 3 });
  assert.ok(c.ready && c.blue.every((b) => b.ready));
  assert.deepStrictEqual(Object.keys(s.blank()).sort(), ['blue', 'done', 'ready', 'reason', 'red', 'score', 'winner']);
  const teams = Object.fromEntries(s.telemetry().filter((t) => t.name.startsWith('Pvp')).map((t) => [t.name, t.team]));
  assert.deepStrictEqual(teams, { PvpRed: 'TeamA', PvpRed_2: 'TeamA', PvpBlue: 'TeamB', PvpBlue_2: 'TeamB' });
});

test('Manager: Connect to Server joins host:port with Red and Blue bots and no local PaperMC; localhost / 127.0.0.1 is a local match', async () => {
  assert.ok(MODES.includes('match'));
  const cfg = load();
  cfg.viewer = { ...cfg.viewer, port: 0, ws_port: 0, host: '127.0.0.1' };
  const m = new Manager(cfg, { standalone: true });
  assert.ok(m.isBotName('PvpRed') && m.isBotName('PvpBlue_2') && !m.isBotName('Steve'));
  m.ensureLocalServer = async () => {
    throw new Error('PaperMC must not start for Connect to Server');
  };
  const joined = [];
  const start = PlaySession.prototype.start;
  PlaySession.prototype.start = async function () {
    joined.push(`${this.cfg.server.host}:${this.cfg.server.port}`);
    this.active = true;
  };
  try {
    await m.configure({ mode: 'match', target: 'server', host: 'play.example.net', port: 25570, team_size: 2, n_arenas: 1 });
    assert.strictEqual(m.mode, 'match');
    assert.deepStrictEqual(joined, ['play.example.net:25570']);
    assert.deepStrictEqual([m.play.teams.red.length, m.play.teams.blue.length], [2, 2]);
    assert.strictEqual(m.arenaCount(), 0, 'no arenas on another server');
    const res = await m.stepAll([[[0, 0, 0, 0, 0, 3, 2, 0, 0]]], [[[0, 0, 0, 0, 0, 3, 2, 0, 0]]]);
    assert.deepStrictEqual([res.length, res[0].red.length, res[0].blue.length], [1, 2, 2], "Python drives both teams");
    await m.configure({ mode: 'match', target: 'server', host: 'play.example.net', port: 25570, team_size: 2, n_arenas: 1 });
    assert.strictEqual(joined.length, 1, 'the same match is not rejoined');
    let local = 0;
    m._setMode = async () => {
      local += 1;
    };
    for (const host of ['127.0.0.1', 'localhost']) {
      await m.configure({ mode: 'match', target: 'server', host, port: cfg.server.port, team_size: 1 });
      assert.strictEqual(m.matchTarget, null, `${host} is the local PaperMC: Localhost Only`);
    }
    await m.configure({ mode: 'match', target: 'local', host: 'play.example.net', port: 25570 });
    assert.strictEqual(m.matchTarget, null, 'Localhost Only ignores a saved host');
    assert.strictEqual(local, 3);
  } finally {
    PlaySession.prototype.start = start;
    if (m.play) m.play.agents.forEach((a) => (a.disconnect = () => {}));
    await Promise.resolve().then(() => m.viewer.stop()).catch(() => {});
  }
});

test('dashboard: the top-bar 1v1 Match opens its own panel with the two-option server target, host / port, Red and Blue Team Brain selectors and the HUD', () => {
  assert.match(PAGE, /id="go-match" data-go="match"[^>]*>1v1 Match</);
  assert.doesNotMatch(PAGE, /data-tab="match"|data-pane="match"/, 'no second 1v1 Match tab in the drawer');
  const panel = PAGE.slice(PAGE.indexOf('<section id="match-panel"'), PAGE.indexOf('</section>', PAGE.indexOf('<section id="match-panel"')));
  assert.match(panel, /class="stage-panel"[^>]*hidden/, 'a stage panel like Screen Control, closed until 1v1 Match is clicked');
  assert.match(panel, /1v1 Match <span class="tag">No Training<\/span>/);
  assert.match(panel, /name="target" value="local" checked><span><b>Localhost Only \(Test\)<\/b>/);
  assert.match(panel, /name="target" value="server"><span><b>Connect to Server<\/b>/);
  assert.match(panel, /id="match-server" class="pair" hidden>[\s\S]*Server Host \/ IP <input name="host" id="match-host"[\s\S]*Port <input name="port" id="match-port" type="number" min="1" max="65535" value="25565"/);
  assert.match(panel, /Red Team Brain<\/span>\s*<select name="red_brain" id="match-red"/);
  assert.match(panel, /Blue Team Brain<\/span>\s*<select name="blue_brain" id="match-blue"/);
  for (const id of ['match-start', 'match-stop', 'match-status', 'match-close', 'match-red-meta', 'match-blue-meta']) assert.match(panel, new RegExp(`id="${id}"`));
  for (const id of ['match-score', 'team-a-title', 'team-b-title']) assert.match(PAGE, new RegExp(`id="${id}"`));
  assert.ok(!/id="fight-dialog"[^]*id="match-red"[^]*<\/dialog>/.test(PAGE.split('id="match-panel"')[0]), 'the match brains are not the Fight Bot dialog');

  assert.match(APP, /\$\('go-match'\)\.addEventListener\('click', openMatch\)/);
  assert.match(APP, /function openMatch\(\) \{\n  setMatchView\(true\);/, 'straight to the panel, no drawer tab');
  assert.match(STYLE, /body\.match-view/);
  assert.match(APP, /function fillMatchForm\(d\)/);
  assert.match(APP, /fillMatchForm\(d\);/, 'filled whenever the brain list loads');
  assert.match(APP, /'Built-in baselines'/);
  assert.match(APP, /const server = f\.elements\.target\.value === 'server';\n  \$\('match-server'\)\.hidden = !server;/);
  assert.match(APP, /startMode\(body, 'Starting the match \(no training\)', 'match-status'\)/);
  assert.match(APP, /const isTraining = \(mode\) => !\['idle', 'play', 'match', 'screen'\]\.includes\(mode\)/, 'a match is never shown as training');
  assert.match(APP, /fr\.mode === 'match' \? 'MATCH'/);
  assert.match(APP, /RED: \$\{mt\.red\.brain\} \(Elo \$\{eloText\(mt\.red\.elo\)\}\)/);
  assert.match(APP, /BLUE: \$\{mt\.blue\.brain\} \(Elo \$\{eloText\(mt\.blue\.elo\)\}\)/);
  assert.match(STYLE, /body\.match-mode \.slider:has\(#brain-select\) \{ display: none; \}/, 'the single shared brain slider is hidden in a match');
  assert.match(STYLE, /\.pair\[hidden\] \{ display: none; \}/);
  assert.match(STYLE, /body\.match-mode #btn-save, body\.match-mode #arena-ctl/, 'no Save Brain / arena count in a match');
});
