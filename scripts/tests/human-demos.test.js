'use strict';
// Learn From My Duels (Fight Bot demonstration recorder, bot/demos.js) and the Fine-Tune on My Duels endpoint. Temp folders and
// a stubbed Python only: no real brain is touched.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HumanDemoRecorder, humanFeatures, humanAction } = require('../../bot/demos');
const { OBS_DIM } = require('../../bot/obs');
const { Viewer } = require('../../bot/viewer');

const CONFIG = path.resolve(__dirname, '..', '..', 'config');
const DEF = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));
const ENV = DEF.env;
const vec = (x, y, z) => ({ x, y, z });

/** A player entity as mineflayer sees it. */
const player = (o = {}) => ({ id: 7, username: 'Steve', position: vec(0, 64, 0), yaw: 0, pitch: 0, onGround: true, metadata: [], heldItem: { name: 'diamond_sword' }, equipment: [], ...o });
const botEntity = (o = {}) => ({ id: 1, position: vec(0, 64, -3), yaw: Math.PI, pitch: 0, onGround: true, ...o });

test('Learn From My Duels is off by default', () => {
  assert.strictEqual(DEF.demos.learn_from_duels, false);
  assert.strictEqual(DEF.demos.dir, 'replays/human_demos');
  const rec = new HumanDemoRecorder(DEF.demos, ENV);
  assert.strictEqual(rec.enabled, false);
  rec.step({ agents: [{ bot: {}, entity: () => botEntity() }], findTarget: () => player() });
  assert.deepStrictEqual(rec.state().recording, [], 'nothing recorded while off');
});

test("the human's observation has the brain's 43 fields and sees the bot straight ahead", () => {
  const obs = humanFeatures(player(), botEntity(), null, { now: 1000, botHp: 14 });
  assert.strictEqual(obs.length, OBS_DIM);
  assert.ok(Math.abs(obs[0]) < 0.01, 'yaw error ~0: Steve looks at the bot (yaw 0 faces -Z)');
  assert.strictEqual(obs[18], 0.7, 't_hp = bot HP / 20');
  assert.strictEqual(obs[8], 1, 'the crosshair is on the bot within 3 blocks');
});

test("the human's action: movement in their own frame, jump take-off, sprint, swing, aim bins, shield, weapon switch", () => {
  const a = { pos: vec(0, 64, 0), yaw: 0, pitch: 0, onGround: true, sprinting: true, using: false, held: 'diamond_sword', offhand: 'shield', swung: false };
  const b = { ...a, pos: vec(0.1, 64.42, -0.25), yaw: (12 * Math.PI) / 180, pitch: (-4 * Math.PI) / 180, swung: true, using: true, held: 'diamond_axe' };
  const act = humanAction(a, b, ENV);
  assert.strictEqual(act.length, ENV.action_dims.length);
  assert.strictEqual(act[0], 1, 'moved toward -Z = forward (W)');
  assert.strictEqual(act[1], 2, '+X while facing -Z = right (D)');
  assert.deepStrictEqual(act.slice(2, 5), [1, 1, 1], 'jump take-off, sprint, attack');
  assert.strictEqual(ENV.yaw_bins_deg[act[5]], ENV.yaw_bins_deg.reduce((p, c) => (Math.abs(c - 12) < Math.abs(p - 12) ? c : p)));
  assert.strictEqual(ENV.pitch_bins_deg[act[6]], ENV.pitch_bins_deg.reduce((p, c) => (Math.abs(c + 4) < Math.abs(p + 4) ? c : p)));
  assert.strictEqual(act[7], 1, 'shield up');
  assert.strictEqual(act[8], 2, 'switched to the axe');
  act.forEach((v, h) => assert.ok(v >= 0 && v < ENV.action_dims[h], `head ${h} in range`));
});

test('a Fight Bot duel becomes one replays/human_demos/<time>-<player>.json (atomic), only while the toggle is on', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-demos-'));
  const rec = new HumanDemoRecorder({ ...DEF.demos, min_frames: 5 }, ENV, { root });
  rec.setEnabled(true);
  const swings = [];
  const agent = { username: 'MC-RL-bot', alive: true, isBlocking: () => false, entity: () => botEntity(), bot: { health: 20, on: (ev, fn) => swings.push([ev, fn]) } };
  let z = 0;
  const human = player();
  const session = { agents: [agent], findTarget: () => human };
  for (let k = 0; k < 12; k++) {
    z -= 0.2;
    human.position = vec(0, 64, z);
    rec.step(session, 1000 + k * 50);
  }
  assert.deepStrictEqual(swings.map((s) => s[0]).sort(), ['entityHurt', 'entitySwingArm']);
  assert.strictEqual(rec.state().recording[0].frames, 11);
  human.health = 0; // the player goes down (still walking): the duel is written
  human.position = vec(0, 64, z - 0.2);
  rec.step(session, 1000 + 12 * 50);
  const dir = path.join(root, 'replays', 'human_demos');
  const files = fs.readdirSync(dir);
  assert.strictEqual(files.length, 1);
  assert.match(files[0], /^\d{8}T\d{6}-Steve\.json$/);
  const demo = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'));
  assert.strictEqual(demo.kind, 'human_demo');
  assert.strictEqual(demo.obs.length, demo.act.length);
  assert.strictEqual(demo.obs[0].length, OBS_DIM);
  assert.ok(demo.act.every((a) => a[0] === 1), 'walked forward the whole time');
  rec.setEnabled(false);
  rec.step(session, 9999);
  assert.deepStrictEqual(rec.state().recording, []);
  const match = new HumanDemoRecorder({ learn_from_duels: true }, ENV, { root });
  match.step({ teams: { red: [], blue: [] }, agents: [agent], findTarget: () => human });
  assert.deepStrictEqual(match.state().recording, [], 'a brain-vs-brain match records nothing');
  fs.rmSync(root, { recursive: true, force: true });
});

function viewerWith(manager, runPython) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-ft-'));
  const settingsFile = path.join(dir, 'settings.json');
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), settingsFile);
  const cfg = { ...DEF, viewer: { enabled: false, port: 0, ws_port: 0 } };
  const v = new Viewer(cfg, manager, { settingsFile, rewardsFile: path.join(dir, 'rewards.json'), share: { pinHint: null }, access: { pin: '0000' }, runPython });
  const names = ['default_brain', 'default_brain_pro'];
  v.models = { names: () => names, selection: () => ({ active: 'default_brain' }), list: () => ({ models: [], active: 'default_brain' }), select: () => {} };
  v.skills = { syncFromBrain() {} };
  return { v, dir, settingsFile };
}

test('/api/demos/learn saves the toggle; /api/models/finetune runs rl.demos and protects default_brain and training', async () => {
  const pushed = [];
  const manager = { mode: 'idle', arenas: [], demos: new HumanDemoRecorder(DEF.demos, ENV), push: (m) => (pushed.push(m), true) };
  const calls = [];
  const runPython = async (args) => {
    calls.push(args);
    return { code: 0, stdout: `[fine-tune] ...\n${JSON.stringify({ ok: true, brain: args[3], files: 2, samples: 900, agreement_before: 0.3, agreement_after: 0.6 })}\n`, stderr: '' };
  };
  const { v, dir, settingsFile } = viewerWith(manager, runPython);
  let r = await v._post('/api/demos/learn', { enabled: true }, {});
  assert.match(r.message, /Learn From My Duels on/);
  assert.strictEqual(manager.demos.enabled, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).demos.learn_from_duels, true);
  await assert.rejects(v._post('/api/models/finetune', { name: 'default_brain' }, {}), (e) => e.status === 409 && /Clone Brain first/.test(e.message));
  assert.strictEqual(calls.length, 0, 'default_brain is never fine-tuned without confirmation');
  r = await v._post('/api/models/finetune', { name: 'default_brain_pro' }, {});
  assert.deepStrictEqual(calls[0], ['-m', 'rl.demos', 'finetune', 'default_brain_pro', '--json']);
  assert.match(r.message, /matches your moves 60% of the time \(was 30%\)/);
  assert.deepStrictEqual(pushed.pop(), { type: 'brain', source: 'finetune' });
  r = await v._post('/api/models/finetune', { name: 'default_brain', confirm: true, polish: true }, {});
  assert.deepStrictEqual(calls[1].slice(-1), ['--confirm']);
  assert.strictEqual(pushed.pop().mode, 'train', 'the self-play polish starts Training');
  manager.mode = 'selfplay';
  await assert.rejects(v._post('/api/models/finetune', { name: 'default_brain_pro' }, {}), /Stop Training/);
  await assert.rejects(v._post('/api/models/finetune', { name: 'nope' }, {}), (e) => e.status === 404);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the dashboard has the Learn From My Duels toggle and a Fine-Tune on My Duels button', () => {
  const html = require('../../bot/ui/page');
  const app = fs.readFileSync(path.join(__dirname, '..', '..', 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(html, /id="match-bot"[\s\S]*id="match-learn"> Learn From My Duels/, 'in 1v1 Match > Server Bot');
  assert.match(html, /id="demos-info"/);
  assert.match(app, /brainButton\('Fine-Tune on My Duels'/);
  assert.match(app, /post\('\/api\/models\/finetune'/);
});
