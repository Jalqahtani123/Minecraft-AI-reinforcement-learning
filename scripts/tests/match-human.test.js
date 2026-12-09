'use strict';
// 1v1 Match is the ONE place to fight bots: Me (Human Player) in the Red / Blue Team Brain dropdowns (only the AI team joins,
// Auto-Hunt on, Bot Takeover [F7] for the one 1v1 bot), the Server Bot block (Bot Takeover / Auto-Hunt / Auto-Re-Match /
// username / login / Learn From My Duels) inside the match panel, the auto-split of a pasted host:port, the Copy button for
// 127.0.0.1:25565 and the header without a Fight Bot button or dialog. Temp folders only; no bot joins a server.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const { Vec3 } = require('vec3');
const { load } = require('../../bot/config');
const { PlaySession } = require('../../bot/play');
const { TakeoverSession } = require('../../bot/takeover');
const { Viewer, parseMatch, buildStartRequest, matchPicks, HUMAN } = require('../../bot/viewer');
const { Models } = require('../../bot/models');
const { SkillStore } = require('../../bot/skills');
const PAGE = require('../../bot/ui/page');
const STYLE = require('../../bot/ui/style');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const APP = read('bot', 'ui', 'app.js');
const esm = (f) => import(pathToFileURL(path.join(ROOT, 'bot', 'ui', f)).href);
const BRAINS = ['Useless', 'pro'];

test('match.js: a pasted host:port is split (IPv4, names, [IPv6]:port, minecraft://), a bad port or a bare host stays', async () => {
  const M = await esm('match.js');
  assert.strictEqual(M.HUMAN, HUMAN, 'the page and the server agree on the Me (Human Player) value');
  assert.deepStrictEqual(M.splitHostPort('192.168.1.20:25565'), { host: '192.168.1.20', port: 25565 });
  assert.deepStrictEqual(M.splitHostPort('  127.0.0.1:25565 '), { host: '127.0.0.1', port: 25565 });
  assert.deepStrictEqual(M.splitHostPort('play.example.net:25570'), { host: 'play.example.net', port: 25570 });
  assert.deepStrictEqual(M.splitHostPort('[::1]:25566'), { host: '::1', port: 25566 });
  assert.deepStrictEqual(M.splitHostPort('minecraft://mc.example.org:19132/'), { host: 'mc.example.org', port: 19132 });
  assert.deepStrictEqual(M.splitHostPort('play.example.net'), { host: 'play.example.net', port: null });
  assert.deepStrictEqual(M.splitHostPort('host:99999'), { host: 'host:99999', port: null }, 'an impossible port is not split');
  assert.deepStrictEqual(M.splitHostPort('host:0'), { host: 'host:0', port: null });
  assert.deepStrictEqual(M.splitHostPort('fe80::1'), { host: 'fe80::1', port: null }, 'a bare IPv6 address is never cut');
  assert.deepStrictEqual(M.splitHostPort(''), { host: '', port: null });
  assert.strictEqual(M.LOCAL_ADDRESS, '127.0.0.1:25565');
});

test('match.js: Me (Human Player) keeps the other side an AI brain, and the plan says who joins where', async () => {
  const M = await esm('match.js');
  assert.deepStrictEqual(M.resolveSides(HUMAN, HUMAN, 'red', ''), { red: HUMAN, blue: '', switched: 'blue' }, 'never two humans');
  assert.deepStrictEqual(M.resolveSides(HUMAN, HUMAN, 'blue', 'pro'), { red: 'pro', blue: HUMAN, switched: 'red' });
  assert.deepStrictEqual(M.resolveSides('standing_dummy', HUMAN, 'blue', ''), { red: '', blue: HUMAN, switched: 'red' }, 'a baseline cannot join a server');
  assert.deepStrictEqual(M.resolveSides('pro', HUMAN, 'blue', ''), { red: 'pro', blue: HUMAN, switched: null }, 'a brain stays');
  assert.deepStrictEqual(M.resolveSides('pro', 'random', 'red', ''), { red: 'pro', blue: 'random', switched: null }, 'brain vs brain is untouched');
  assert.strictEqual(M.humanSide('pro', 'standing_dummy'), null);
  const one = M.humanPlan({ red: 'pro', blue: HUMAN, brainName: 'pro' });
  assert.deepStrictEqual(one, { human: 'blue', ai: 'red', brain: 'pro', bots: 1, takeover: true, where: '127.0.0.1:25565', join: 'Join 127.0.0.1:25565 in Minecraft to fight pro' });
  const two = M.humanPlan({ red: HUMAN, blue: '', target: 'server', host: '192.168.1.20', port: 25570, teamSize: 2, brainName: 'default_brain' });
  assert.deepStrictEqual([two.bots, two.takeover, two.join], [2, false, 'Join 192.168.1.20:25570 in Minecraft to fight default_brain']);
  assert.strictEqual(M.humanPlan({ red: 'pro', blue: 'random' }), null);
});

test('start request: Me (Human Player) sends only the AI team (Bot Takeover 1v1 with Auto-Hunt, or 2 hunting bots) to the chosen server', () => {
  assert.deepStrictEqual(parseMatch({ red_brain: 'pro', blue_brain: HUMAN }, BRAINS).blue_brain, HUMAN);
  assert.throws(() => parseMatch({ red_brain: HUMAN, blue_brain: HUMAN }, BRAINS), /only one side can be Me \(Human Player\)/);
  assert.throws(() => parseMatch({ red_brain: HUMAN, blue_brain: 'standing_dummy' }, BRAINS), /standing_dummy cannot join a server to fight you/);
  const one = buildStartRequest({ mode: 'match', target: 'local', red_brain: 'pro', blue_brain: HUMAN, kit: 'axe' }, BRAINS);
  const { match, ...req } = one;
  assert.deepStrictEqual(req, { type: 'mode', mode: 'play', bots: 1, kit: 'axe', host: '127.0.0.1', port: 25565, brain: 'pro', auto_hunt: true, source: 'dashboard',
    vs_human: { side: 'blue', brain: 'pro', target: 'local', team_size: 1 }, takeover: true, auto_requeue: false, controller: 'brain' });
  assert.deepStrictEqual([match.red_brain, match.blue_brain], ['pro', HUMAN], 'the picks travel along to be saved');
  // Drive It Yourself without Auto-Hunt: you hold the wheel until F7; a username + Microsoft login reach the one bot
  const self = buildStartRequest({ mode: 'match', target: 'server', host: '192.168.1.20', port: 25570, red_brain: HUMAN, blue_brain: '', kit: 'sword',
    controller: 'human', auto_hunt: false, auto_requeue: true, username: 'Duelist_7', auth: 'microsoft' }, BRAINS);
  assert.deepStrictEqual([self.host, self.port, self.takeover, self.controller, self.auto_hunt, self.auto_requeue, self.username, self.microsoft, self.brain],
    ['192.168.1.20', 25570, true, 'human', false, true, 'Duelist_7', true, '']);
  assert.strictEqual(buildStartRequest({ mode: 'match', red_brain: HUMAN, blue_brain: 'pro', controller: 'human', auto_hunt: true }, BRAINS).controller, 'brain', 'Auto-Hunt hands the bot to the AI brain');
  // 2v2: two AI bots that both hunt you (Bot Takeover drives ONE bot)
  const two = buildStartRequest({ mode: 'match', target: 'server', host: 'play.example.net', team_size: 2, red_brain: 'Useless', blue_brain: HUMAN, kit: 'sword' }, BRAINS);
  assert.deepStrictEqual([two.mode, two.bots, two.auto_hunt, 'takeover' in two, two.host, two.port], ['play', 2, true, false, 'play.example.net', 25565]);
  assert.throws(() => buildStartRequest({ mode: 'match', team_size: 2, red_brain: HUMAN, blue_brain: 'pro', auth: 'microsoft' }, BRAINS), /1 bot/);
  assert.throws(() => buildStartRequest({ mode: 'match', red_brain: HUMAN, blue_brain: 'pro', username: 'a b' }, BRAINS), /username/);
  assert.throws(() => buildStartRequest({ mode: 'match', red_brain: HUMAN, blue_brain: 'pro', auth: 'token' }, BRAINS), /offline or microsoft/);
  // the old Fight Bot routes keep working for scripts (no endpoint breaks)
  assert.strictEqual(buildStartRequest({ mode: 'fight', server: '127.0.0.1:25565', team: 3 }).bots, 3);
  assert.strictEqual(buildStartRequest({ mode: 'takeover', server: 'x.net' }).takeover, true);
  assert.deepStrictEqual(matchPicks({ active: 'pro', models: [{ name: 'pro' }] }, { red_brain: 'pro', blue_brain: HUMAN }), { red: 'pro', blue: HUMAN }, 'a saved Me (Human Player) pick is kept');
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-human-'));
  const cfgDir = path.join(dir, 'config');
  fs.mkdirSync(cfgDir);
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(ROOT, 'config', f), path.join(cfgDir, f));
  const settingsFile = path.join(cfgDir, 'settings.json');
  const mine = JSON.parse(fs.readFileSync(path.join(cfgDir, 'settings.default.json')));
  mine.parallel_arenas = 33;
  fs.writeFileSync(settingsFile, JSON.stringify(mine));
  const modelsDir = path.join(dir, 'models');
  for (const name of BRAINS) {
    fs.mkdirSync(path.join(modelsDir, name), { recursive: true });
    fs.writeFileSync(path.join(modelsDir, name, 'weights.pt'), 'w');
    fs.writeFileSync(path.join(modelsDir, name, 'metadata.json'), JSON.stringify({ model_name: name, total_steps: 10, elo: 1000 }));
  }
  const models = new Models({}, modelsDir);
  const pushed = [];
  const m = { push: (msg) => (pushed.push(msg), true), arenas: [], setKit() {}, report() {}, standalone: true, localServer: 'off', localStarts: 0 };
  m.ensureLocalServer = async () => {
    m.localStarts += 1;
  };
  const viewer = new Viewer({ ...mine, viewer: { enabled: false, port: 0, ws_port: 0 } }, m, { models, rewardsFile: path.join(cfgDir, 'rewards.json'), settingsFile,
    skills: new SkillStore({ settingsFile, models }), share: { pinHint: null }, access: { pin: '0000' } });
  return { dir, viewer, m, pushed, settingsFile, modelsDir, models };
}

test('/api/start with Me (Human Player): the join line, the AI brain, saved picks + Server Bot choices; a remote server never boots PaperMC', async () => {
  const { dir, viewer, m, pushed, settingsFile, models } = setup();
  try {
    const before = fs.readdirSync(path.join(dir, 'models')).sort();
    let r = await viewer._post('/api/start', { mode: 'match', target: 'local', red_brain: 'pro', blue_brain: HUMAN, kit: 'sword', auto_requeue: true, username: 'RingKing' }, {});
    assert.strictEqual(r.join, 'Join 127.0.0.1:25565 in Minecraft to fight pro');
    assert.match(r.message, /^Join 127\.0\.0\.1:25565 in Minecraft to fight pro \(Auto-Hunt is on: the bot comes for you\)/);
    assert.strictEqual(r.takeover, true);
    assert.strictEqual(m.localStarts, 1, 'Localhost Only starts the local PaperMC on demand');
    const msg = pushed.at(-1);
    assert.deepStrictEqual([msg.mode, msg.takeover, msg.brain, msg.brain_name, msg.auto_hunt, msg.controller, 'match' in msg], ['play', true, 'pro', 'pro', true, 'brain', false]);
    let saved = JSON.parse(fs.readFileSync(settingsFile));
    assert.deepStrictEqual([saved.match.red_brain, saved.match.blue_brain, saved.match.target], ['pro', HUMAN, 'local'], 'the picks are remembered');
    assert.deepStrictEqual([saved.takeover.auto_hunt, saved.takeover.auto_requeue, saved.takeover.username, saved.takeover.auth], [true, true, 'RingKing', 'offline']);
    assert.strictEqual(saved.parallel_arenas, 33, 'your other settings stay');

    r = await viewer._post('/api/start', { mode: 'match', target: 'server', host: '192.168.1.20', port: 25570, team_size: 2, red_brain: HUMAN, blue_brain: '', kit: 'axe' }, {});
    assert.strictEqual(r.join, `Join 192.168.1.20:25570 in Minecraft to fight ${models.list().active}`, '"" = the active brain, named');
    assert.match(r.message, /2 bots hunt you/);
    assert.strictEqual(m.localStarts, 1, 'Connect to Server: no local PaperMC');
    assert.deepStrictEqual([pushed.at(-1).bots, pushed.at(-1).auto_hunt, !!pushed.at(-1).takeover], [2, true, false]);

    await assert.rejects(viewer._post('/api/start', { mode: 'match', red_brain: HUMAN, blue_brain: HUMAN }, {}), /only one side/);
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'models')).sort(), before, 'nothing is written to models/');
    // the active brain is untrained: "" on the AI side is refused with the plain 409
    fs.writeFileSync(path.join(dir, 'models', '.active.json'), JSON.stringify({ active: 'fresh_one' }));
    const err = await viewer._post('/api/start', { mode: 'match', red_brain: HUMAN, blue_brain: '' }, {}).catch((e) => e);
    if (models.list().active === 'fresh_one') assert.strictEqual(err.status, 409, String(err && err.message));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A plain PlaySession (no teams) with stubbed agents standing at the origin and players at the given positions. */
function huntSession(players, n = 1) {
  const cfg = load();
  const s = new PlaySession(cfg, { run() {}, idle: async () => {} }, () => false, { external: true, bots: n, hunt: true });
  const ents = Object.fromEntries(players.map((p) => [p.username, { type: 'player', yaw: 0, pitch: 0, ...p }]));
  const calls = [];
  s.agents.forEach((a, i) => {
    const me = { type: 'player', username: a.username, position: new Vec3(i, 64, 0), yaw: 0, pitch: 0, onGround: true, isCollidedHorizontally: false };
    ents[a.username] = me;
    a.alive = true;
    a.bot = { username: a.username, entities: ents, controlState: {}, look: async (y, p) => calls.push([a.username, 'look', y, p]),
      setControlState(k, v) { this.controlState[k] = v; }, clearControlStates() { this.controlState = {}; calls.push([a.username, 'clear']); } };
    a.entity = () => me;
    a.drain = () => {};
    a.acted = 0;
    a.act = () => (a.acted += 1);
    a.observe = () => ({ obs: new Float32Array(43) });
    a.release = () => {};
  });
  return { s, calls };
}

test('Auto-Hunt for 2v2 vs you: every AI bot walks to the nearest player, the brain fights once it is close; off = plain Fight Bot', () => {
  const { s } = huntSession([{ username: 'Steve', position: new Vec3(0, 64, -30) }], 2);
  let r = s.collect();
  assert.strictEqual(r.ready, false, 'the brain waits while the bots walk');
  assert.deepStrictEqual(s.huntState().map((h) => h.phase), ['approach', 'approach']);
  for (const a of s.agents) assert.deepStrictEqual([a.bot.controlState.forward, a.bot.controlState.sprint], [true, true]);
  s.applyActions([[1, 0, 0, 0, 1, 4, 3, 0, 0], [1, 0, 0, 0, 1, 4, 3, 0, 0]]);
  assert.deepStrictEqual(s.agents.map((a) => a.acted), [0, 0], 'no brain action while walking');
  s.agents[0].bot.entities.Steve.position = new Vec3(0, 64, -3);
  r = s.collect();
  assert.deepStrictEqual(s.huntState().map((h) => h.phase), ['fight', 'fight']);
  assert.strictEqual(r.ready, true);
  s.applyActions([[1, 0, 0, 0, 1, 4, 3, 0, 0], [1, 0, 0, 0, 1, 4, 3, 0, 0]]);
  assert.deepStrictEqual(s.agents.map((a) => a.acted), [1, 1], 'the brain fights within engage_distance');
  assert.strictEqual(s.setHunt(false), false);
  assert.strictEqual(s.huntState(), null);
  // never in a brain-vs-brain team match
  const team = new PlaySession(load(), { run() {}, idle: async () => {} }, () => false, { external: true, teams: { red: 1, blue: 1 }, hunt: true });
  assert.strictEqual(team.huntAll, false);
});

test('Bot Takeover vs you: AI Brain [F7] starts with the brain driving, Drive It Yourself with you; F7 swaps', () => {
  const cfg = load();
  const brain = new TakeoverSession(cfg, { run() {}, idle: async () => {} }, () => false, { external: true, controller: 'brain' });
  assert.deepStrictEqual([brain.controller, brain.autoHunt], ['brain', !!(cfg.takeover && cfg.takeover.auto_hunt)]);
  const you = new TakeoverSession(cfg, { run() {}, idle: async () => {} }, () => false, { external: true, controller: 'human', autoHunt: false });
  assert.strictEqual(you.controller, 'human');
  you.agent.release = () => {};
  assert.strictEqual(you.setController('toggle'), 'brain', 'F7 hands it to the AI brain');
  const hunt = new TakeoverSession(cfg, { run() {}, idle: async () => {} }, () => false, { external: true, autoHunt: true, controller: 'human' });
  assert.strictEqual(hunt.controller, 'brain', 'Auto-Hunt always means the AI brain drives');
  const mgr = read('bot', 'manager.js');
  assert.match(mgr, /controller: controller === 'brain' \|\| controller === 'human' \? controller : null/);
  assert.match(mgr, /this\.playHunt = !this\.takeover && autoHunt === true/);
  assert.match(read('rl', 'play.py'), /HELLO_KEYS = \([^)]*"controller"\)/);
  assert.match(read('rl', 'play.py'), /ckpt = play_brain\(ckpts, request\)/, 'the AI side plays the brain picked in the match form');
});

test('Python: play_brain uses the AI side brain read-only, else the active one (and never a path)', () => {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const code = [
    'from rl.play import play_brain',
    'class S:',
    '    def exists(self, n): return n in ("pro", "default_brain")',
    '    def selection(self): return {"active": "default_brain"}',
    'import json',
    'print(json.dumps([play_brain(S(), {"brain": "pro"}), play_brain(S(), {"brain": ""}), play_brain(S(), {}), play_brain(S(), {"brain": "../pro"}), play_brain(S(), {"brain": "ghost"})]))',
  ].join('\n');
  const r = spawnSync(py, ['-c', code], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, MCRL_VAULT: 'off', PYTHONDONTWRITEBYTECODE: '1' } });
  if (r.error || (r.status !== 0 && /No module named/.test(r.stderr || ''))) return; // no Python deps here: rl/tests covers it
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim().split('\n').pop()), ['pro', 'default_brain', 'default_brain', 'default_brain', 'default_brain']);
});

test('page: Training | 1v1 Match | Screen Control only, no Fight Bot dialog; 1v1 Match holds Me (Human Player), Copy, host:port split and the Server Bot', () => {
  const sw = PAGE.slice(PAGE.indexOf('id="mode-go"'), PAGE.indexOf('</div>', PAGE.indexOf('id="mode-go"')));
  assert.deepStrictEqual([...sw.matchAll(/data-go="(\w+)"[^>]*>([^<]+)</g)].map((x) => x[2]), ['Training', '1v1 Match', 'Screen Control']);
  assert.doesNotMatch(PAGE, /id="go-fight"|id="fight-dialog"|id="fight-form"|id="btn-takeover"|Fight Bot \[1v1 - 10v10\]|JOIN &amp; FIGHT/);
  assert.doesNotMatch(APP, /go-fight|openFight|fight-form|fight-learn|fight-hunt|fight-requeue|btn-takeover|fight-status/);
  const panel = PAGE.slice(PAGE.indexOf('<section id="match-panel"'), PAGE.indexOf('</section>', PAGE.indexOf('<section id="match-panel"')));
  for (const side of ['red', 'blue']) {
    const sel = panel.slice(panel.indexOf(`id="match-${side}"`), panel.indexOf('</select>', panel.indexOf(`id="match-${side}"`)));
    assert.match(sel, /<optgroup label="You"><option value="human">Me \(Human Player\)<\/option><\/optgroup>/, `${side} lists Me (Human Player)`);
  }
  // kept: the two targets, host / port, team size, kit pills, Start / Stop
  for (const re of [/<b>Localhost Only \(Test\)<\/b>/, /<b>Connect to Server<\/b>/, /Server Host \/ IP <input name="host" id="match-host"/, /Port <input name="port" id="match-port"/,
    /name="team_size" value="1" checked><span>1v1/, /name="team_size" value="2"><span>2v2/, /name="kit" value="sword"/, /name="kit" value="potpvp"/, /id="match-start">Start Match</, /id="match-stop">Stop Match</]) {
    assert.match(panel, re);
  }
  assert.match(panel, /<code id="match-local-addr">127\.0\.0\.1:25565<\/code><button type="button" class="mini" id="match-copy"[^>]*>Copy<\/button>/, '1-click Copy next to the local address');
  const bot = panel.slice(panel.indexOf('id="match-bot"'), panel.indexOf('</fieldset>', panel.indexOf('id="match-bot"')));
  assert.match(bot, /value="brain" checked><span>AI Brain \[F7\]<\/span>[\s\S]*value="human"><span>Drive It Yourself<\/span>/);
  for (const id of ['match-hunt', 'match-requeue', 'match-username', 'match-auth', 'match-learn', 'match-live', 'match-takeover-open']) assert.match(bot, new RegExp(`id="${id}"`));
  assert.match(bot, /Auto-Hunt Nearest Player/);
  assert.match(bot, /Auto-Re-Match/);
  assert.match(bot, /<option value="offline">Offline \(no account\)<\/option>\s*<option value="microsoft">Microsoft<\/option>/);
  assert.match(bot, /id="match-learn"> Learn From My Duels/);
  assert.match(panel, /<p id="match-join" class="match-join" role="status" hidden>/);
  // wiring
  assert.match(APP, /from '\/match\.js'/);
  assert.match(read('bot', 'viewer.js'), /'\/match\.js': 'match\.js'/, 'served like pov.js / dvr.js');
  assert.match(APP, /\$\('match-host'\)\.addEventListener\('paste'/);
  assert.match(APP, /for \(const ev of \['change', 'blur'\]\) \$\('match-host'\)\.addEventListener\(ev, \(\) => splitMatchHost/);
  assert.match(APP, /copyAddress\(LOCAL_ADDRESS, \$\('match-copy'\)\)/);
  assert.match(APP, /document\.execCommand\('copy'\)/, 'Copy also works on a plain-http LAN page');
  assert.match(APP, /resolveSides\(f\.elements\.red_brain\.value, f\.elements\.blue_brain\.value, side, matchAiDefault\(\)\)/);
  assert.match(APP, /e\.key === 'F7' && !takeoverWanted && tk\.state && tk\.state\.active/, 'F7 works from the 1v1 Match panel too');
  assert.match(APP, /post\('\/api\/takeover\/control', \{ to \}\)/);
  assert.match(APP, /liveSwitch\('\/api\/takeover\/hunt', \$\('match-hunt'\)\)/);
  assert.match(APP, /\$\('match-takeover-open'\)\.addEventListener\('click', \(\) => setTakeoverView\(true\)\)/, 'the Radar / Eye View spectator bar stays one click away');
  assert.match(APP, /mode === 'match' \|\| mode === 'play' \? 'match'/, 'a server bot lights up 1v1 Match in the header');
  assert.match(STYLE, /\.match-join \{/);
  assert.match(STYLE, /\.drive-seg \{/);
});

test('serverAddress: trimmed host, 127.0.0.1 when empty, 25565 for an empty / invalid port, a valid port is kept', async () => {
  const { serverAddress } = await esm('match.js');
  assert.strictEqual(serverAddress('  play.example.net ', '25570'), 'play.example.net:25570');
  assert.strictEqual(serverAddress('', '25566'), '127.0.0.1:25566');
  assert.strictEqual(serverAddress('   ', ''), '127.0.0.1:25565');
  for (const bad of ['', 'abc', '0', '65536', '-5', '1.5', undefined, null]) assert.strictEqual(serverAddress('h', bad), 'h:25565');
  assert.strictEqual(serverAddress('h', 65535), 'h:65535');
});

test('page: one match-copy-server button next to the external server inputs, wired in app.js', () => {
  const html = typeof PAGE === 'function' ? PAGE() : String(PAGE.html || PAGE.page || PAGE);
  assert.strictEqual((html.match(/id="match-copy-server"/g) || []).length, 1);
  const row = (html.match(/id="match-server"[\s\S]*?<\/div>/) || [''])[0];
  assert.ok(/id="match-host"/.test(row) && /id="match-port"/.test(row) && /id="match-copy-server"/.test(row), 'the Copy button sits inside #match-server');
  assert.ok(/\$\('match-copy-server'\)\.addEventListener\('click'/.test(APP) && /serverAddress\(/.test(APP));
});
