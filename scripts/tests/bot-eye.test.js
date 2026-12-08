'use strict';
// Bot Eye View: the clickable first-person POV of the arena fighters (Red_01 / Blue_01, Split PiP), the "What the AI Sees" HUD
// (reticle colour, feature strip, Smart Swing Gate verdict) and the Standalone Server Bot's 1st-Person Bot Eye View.
// Pure helpers (bot/ui/pov.js, bot/perception.js, bot/eyeview.js) + the page / server wiring. The browser half is showcase Test H.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { Vec3 } = require('vec3');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const { perceptionOf, reticleOf, GATE_LABELS } = require('../../bot/perception');
const { scanWorld, classifyBlock, liveSee, eyeState, hotbarOf, heldKind, MAX_BLOCKS } = require('../../bot/eyeview');
const pov = () => import(pathToFileURL(path.join(ROOT, 'bot', 'ui', 'pov.js')).href);

const base = { dist: 2.4, yaw_err: 0.02, pitch_err: 0, cooldown: 1, ray_on_hitbox: true, t_v_forward: 0.05, t_v_right: 0, t_vy: 0 };

test('perception: green on hitbox in reach, amber in reach off the hitbox, red out of reach', () => {
  assert.strictEqual(perceptionOf(base, {}).reticle, 'green');
  assert.strictEqual(perceptionOf({ ...base, ray_on_hitbox: false }, {}).reticle, 'amber');
  assert.strictEqual(perceptionOf({ ...base, dist: 3.4 }, {}).reticle, 'red');
  assert.strictEqual(perceptionOf({ ...base, dist: 3.4, ray_on_hitbox: true }, {}).reticle, 'red', 'out of the 3.15 reach is always red');
  assert.strictEqual(reticleOf(3.15, 3.15, true), 'green');
  assert.strictEqual(reticleOf(NaN, 3.15, true), 'red');
});

test('perception: the four Smart Swing Gate verdicts and their labels', () => {
  assert.strictEqual(perceptionOf(base, {}).gate, 'ready');
  assert.strictEqual(perceptionOf({ ...base, dist: 4 }, {}).gate, 'out_of_reach');
  assert.strictEqual(perceptionOf({ ...base, yaw_err: 0.6 }, {}).gate, 'off_aim');
  assert.strictEqual(perceptionOf({ ...base, cooldown: 0.5 }, {}).gate, 'charging');
  assert.deepStrictEqual(Object.values(GATE_LABELS), ['SWING READY', 'HELD: OUT OF REACH', 'HELD: OFF CONE', 'HELD: CHARGING']);
  const p = perceptionOf({ ...base, yaw_err: 0.1745, pitch_err: -0.0872, t_v_forward: 0.1, cooldown: 0.75 }, { max_swing_reach: 3.15, swing_aim_cone_deg: 20 });
  assert.strictEqual(p.yaw_err_deg, 10);
  assert.strictEqual(p.pitch_err_deg, -5);
  assert.strictEqual(p.charge, 0.75);
  assert.strictEqual(p.t_speed, 2, '0.1 blocks per tick = 2 blocks per second');
  assert.strictEqual(p.reach, 3.15);
  assert.strictEqual(p.cone, 20);
  assert.strictEqual(perceptionOf(null, {}), null);
  assert.strictEqual(perceptionOf(base, { smart_swing_gate: false }).gate_on, false, 'the verdict is still shown with the gate off');
});

test('pov.js: eye camera = eye height 1.62 and the exact yaw / pitch the network acts on', async () => {
  const P = await pov();
  assert.strictEqual(P.EYE_HEIGHT, 1.62);
  const c = P.eyeCamera({ x: 10, y: 64, z: -4, yaw: 1.2, pitch: -0.3 }, { x: 8, y: 60, z: 0 });
  assert.deepStrictEqual([c.x, c.y, c.z, c.yaw, c.pitch], [2, 5.62, -4, 1.2, -0.3]);
  assert.strictEqual(P.eyeCamera({ x: 0, y: 0, z: 0, yaw: 0, pitch: 9 }).pitch, 1.55, 'looking straight up never flips the camera');
  assert.strictEqual(P.POV_FOV, 80);
});

test('pov.js: switching the eyes between Red_01 and Blue_01 (fighter boxes + eye buttons)', async () => {
  const P = await pov();
  const list = [{ name: 'Blue_02', team: 'TeamB' }, { name: 'Red_01', team: 'TeamA' }, { name: 'Blue_01', team: 'TeamB' }, { name: 'Red_02', team: 'TeamA' }];
  assert.strictEqual(P.pickEye(list, 'red'), 'Red_01');
  assert.strictEqual(P.pickEye(list, 'blue'), 'Blue_01');
  assert.strictEqual(P.pickEye([], 'blue'), null);
  assert.strictEqual(P.resolveEye(list, 'Blue_02', 'red').name, 'Blue_02');
  assert.strictEqual(P.resolveEye(list, 'Gone', 'blue').name, 'Blue_01', 'a vanished eye falls back to its side');
  assert.strictEqual(P.resolveEye([], 'x'), null);
  assert.strictEqual(P.eyeLabel(null, 'blue'), 'Blue');
  assert.deepStrictEqual(['orbit', 'pov', 'pip'].map(P.povMode), ['orbit', 'pov', 'pip']);
  assert.strictEqual(P.povMode('nonsense'), 'orbit');
});

test('pov.js: smooth shortest-way angle, damage vignette, hit detection', async () => {
  const P = await pov();
  const a = P.lerpAngle(3.0, -3.0, 0.5); // 3.0 -> -3.0 crosses +-PI: the short way is +0.28 rad, not -6
  assert.ok(a > 3.0 && Math.abs(a - 3.14) < 0.2, `lerpAngle ${a}`);
  assert.strictEqual(P.vignetteStep(0, 0.016, true), 1);
  assert.ok(P.vignetteStep(1, 0.1, false) < 1 && P.vignetteStep(1, 0.1, false) > 0.7);
  assert.strictEqual(P.vignetteStep(0.1, 1, false), 0, 'fades out completely');
  assert.strictEqual(P.tookDamage({ hp: 20 }, { hp: 16 }), true);
  assert.strictEqual(P.tookDamage({ hp: 16 }, { hp: 20 }), false, 'healing is not a hit');
  assert.strictEqual(P.tookDamage({ hp: 20, hurt: false }, { hp: 20, hurt: true }), true);
  assert.strictEqual(P.tookDamage(null, { hp: 1 }), false);
});

test('pov.js: held-weapon viewmodel swings, dips while the attack cooldown recharges, axe swings heavier', async () => {
  const P = await pov();
  const rest = P.viewmodelPose(1, 1, 'sword', 0);
  const mid = P.viewmodelPose(0.5, 1, 'sword', 0);
  assert.ok(mid.rx < rest.rx - 1, 'the sword arcs forward mid-swing');
  assert.ok(P.viewmodelPose(1, 0.2, 'sword', 0).y < rest.y, 'lower while charging');
  assert.ok(P.viewmodelPose(1, 1, 'sword', 0).dip === 0 && P.viewmodelPose(1, 0, 'sword', 0).dip > 0.1);
  assert.ok(P.viewmodelPose(0.5, 1, 'axe', 0).rx < mid.rx, 'axe');
  assert.strictEqual(P.viewmodelPose(1, undefined, 'sword', 0).dip, 0, 'a missing charge counts as fully charged');
});

test('pov.js: aim-cone circle and reach ring geometry', async () => {
  const P = await pov();
  const r = P.coneRadiusPx(20, 90, 800); // tan(20 deg) / tan(45 deg) * 400
  assert.ok(Math.abs(r - Math.tan((20 * Math.PI) / 180) * 400) < 0.01, `${r}`);
  assert.ok(P.coneRadiusPx(20, 80, 800) > r, 'a narrower field of view magnifies the cone');
  assert.strictEqual(P.reachFraction(2, 3.15), 1);
  assert.ok(Math.abs(P.reachFraction(6.3, 3.15) - 0.5) < 1e-9);
  assert.strictEqual(P.reachFraction(NaN, 3.15), 1);
  assert.strictEqual(P.reachFraction(1000, 3.15), 0.05);
});

test('pov.js: the live feature strip (Distance, Yaw Err, Pitch Err, Charge %, Enemy Velocity) + gate decision', async () => {
  const P = await pov();
  const see = perceptionOf({ ...base, dist: 5, yaw_err: 0.5, pitch_err: -0.1, cooldown: 0.5, t_v_forward: 0.15 }, {});
  const s = P.featureStrip(see);
  assert.deepStrictEqual(s.chips.map((c) => c.key), ['dist', 'yaw', 'pitch', 'charge', 'vel']);
  assert.deepStrictEqual(s.chips.map((c) => c.label), ['Distance', 'Yaw Err', 'Pitch Err', 'Charge', 'Enemy Vel']);
  assert.strictEqual(s.chips[0].text, '5.00 b');
  assert.match(s.chips[1].text, /^\+28\.6°$/);
  assert.match(s.chips[2].text, /^-5\.7°$/);
  assert.strictEqual(s.chips[3].text, '50%');
  assert.strictEqual(s.chips[4].text, '3.0 b/s');
  assert.deepStrictEqual([s.gate.text, s.gate.tone, s.reticle], ['HELD: OUT OF REACH', 'bad', 'red']);
  assert.deepStrictEqual([P.featureStrip(perceptionOf(base, {})).gate.text, P.featureStrip(perceptionOf(base, {})).reticle], ['SWING READY', 'green']);
  assert.strictEqual(P.featureStrip(perceptionOf({ ...base, yaw_err: 0.6 }, {})).gate.text, 'HELD: OFF CONE');
  assert.strictEqual(P.featureStrip(perceptionOf({ ...base, yaw_err: 0.6 }, {})).gate.tone, 'warn');
  assert.strictEqual(P.featureStrip(perceptionOf({ ...base, cooldown: 0.5 }, {})).gate.text, 'HELD: CHARGING');
  assert.strictEqual(P.featureStrip(null).gate.text, 'Waiting for match...', 'no fighters: no number is made up');
  assert.strictEqual(P.featureStrip(null).chips.length, 0);
  assert.match(P.featureStrip(perceptionOf(base, { smart_swing_gate: false })).gate.text, /\(gate off\)$/);
});

// ---- the page ----------------------------------------------------------------------------------------------------------------
test('page: Camera Orbit | 1st-Person POV | Split PiP switch, eye buttons, clickable fighter boxes, HUD overlay', () => {
  const page = read('bot', 'ui', 'page.js');
  for (const m of ['orbit', 'pov', 'pip']) assert.match(page, new RegExp(`data-pov-mode="${m}"`), m);
  assert.match(page, /Camera:/);
  assert.match(page, /1st-Person POV/);
  assert.match(page, /Split PiP/);
  for (const side of ['red', 'blue']) assert.match(page, new RegExp(`data-pov-eye="${side}"`));
  assert.match(page, /class="team a" data-eye="red"/);
  assert.match(page, /class="team b" data-eye="blue"/);
  for (const id of ['pov-frame', 'pov-view', 'pov-hud', 'pov-vignette', 'pov-strip', 'pov-gate', 'povh-cone', 'povh-reach', 'povh-charge', 'povh-cross']) assert.match(page, new RegExp(`id="${id}"`), id);
  const css = read('bot', 'ui', 'style.js');
  assert.match(css, /#pov-frame\.pip/);
  assert.match(css, /#pov-frame\[data-reticle="green"\]/);
  assert.match(css, /#pov-frame\[data-reticle="amber"\]/);
  assert.match(css, /#pov-frame\[data-reticle="red"\]/);
  assert.match(css, /@media \(max-width: 768px\)[\s\S]*#pov-frame\.pip/, 'the PiP has a phone layout');
});

test('app.js: eye camera, viewmodel, vignette, PiP scissor pass and fighter-box clicks are wired', () => {
  const app = read('bot', 'ui', 'app.js');
  assert.match(app, /from '\/pov\.js'/);
  assert.match(app, /povCam = new THREE\.PerspectiveCamera\(POV_FOV/);
  assert.match(app, /povCam\.rotation\.order = 'YXZ'/);
  assert.match(app, /EYE_HEIGHT/);
  assert.match(app, /viewmodelPose\(/);
  assert.match(app, /vignetteStep\(/);
  assert.match(app, /renderer\.setScissorTest\(true\)/, 'Split PiP renders the eye view into a scissored inset');
  assert.match(app, /\$\('teams'\)\.addEventListener\('click'/, 'clicking a fighter box locks the camera');
  assert.match(app, /data-pov-eye/);
  assert.match(app, /v\.rig, v\.ray, v\.arrow\]\.map/, 'the eye fighter never sees its own body');
  assert.match(read('bot', 'viewer.js'), /'\/pov\.js': 'pov\.js'/, 'served next to app.js');
  assert.ok(fs.existsSync(path.join(ROOT, 'bot', 'ui', 'pov.js')));
});

// ---- Standalone Server Bot eye view --------------------------------------------------------------------------------------------
const world = (over = {}) => (x, y, z) => {
  const key = `${x},${y},${z}`;
  if (over[key] !== undefined) return over[key];
  if (y <= 63) return { name: 'stone', boundingBox: 'block' };
  return { name: 'air', boundingBox: 'empty' };
};

test('eyeview.classifyBlock: solid, hazard, water, nothing', () => {
  assert.strictEqual(classifyBlock({ name: 'stone', boundingBox: 'block' }), 0);
  assert.strictEqual(classifyBlock({ name: 'lava', boundingBox: 'empty' }), 1);
  assert.strictEqual(classifyBlock({ name: 'cactus', boundingBox: 'block' }), 1);
  assert.strictEqual(classifyBlock({ name: 'water', boundingBox: 'empty' }), 2);
  assert.strictEqual(classifyBlock({ name: 'air', boundingBox: 'empty' }), null);
  assert.strictEqual(classifyBlock({ name: 'short_grass', boundingBox: 'empty' }), null);
  assert.strictEqual(classifyBlock(null), null);
});

test('eyeview.scanWorld: only surface blocks, nearest first, hazards kept, capped, seq follows the world and the origin', () => {
  const flat = scanWorld(world(), { x: 0.5, y: 64, z: 0.5 });
  assert.deepStrictEqual(flat.origin, { x: 0, y: 64, z: 0 });
  assert.strictEqual(flat.blocks.length, flat.n * 4);
  // a flat floor: just the top layer (y = -1 relative), 19 x 19, no buried stone
  assert.strictEqual(flat.n, 19 * 19);
  for (let i = 0; i < flat.blocks.length; i += 4) assert.strictEqual(flat.blocks[i + 1], -1);
  assert.strictEqual(flat.blocks[0] ** 2 + flat.blocks[2] ** 2 <= flat.blocks[flat.blocks.length - 4] ** 2 + flat.blocks[flat.blocks.length - 2] ** 2, true, 'sorted nearest first');
  const lava = scanWorld(world({ '2,63,1': { name: 'lava', boundingBox: 'empty' }, '3,64,3': { name: 'stone', boundingBox: 'block' } }), { x: 0.5, y: 64, z: 0.5 });
  const kinds = new Set();
  for (let i = 0; i < lava.blocks.length; i += 4) kinds.add(lava.blocks[i + 3]);
  assert.ok(kinds.has(1) && kinds.has(0), 'solid + hazard');
  assert.notStrictEqual(lava.seq, flat.seq, 'a changed block changes the seq');
  assert.strictEqual(scanWorld(world(), { x: 0.5, y: 64, z: 0.5 }).seq, flat.seq, 'same world, same seq');
  assert.notStrictEqual(scanWorld(world(), { x: 1.5, y: 64, z: 0.5 }).seq, flat.seq, 'stepping to the next block changes the seq even on a flat floor');
  const capped = scanWorld(world(), { x: 0, y: 64, z: 0 }, { max: 50 });
  assert.strictEqual(capped.n, 50);
  assert.strictEqual(capped.truncated, true);
  assert.ok(MAX_BLOCKS >= 1000);
  assert.strictEqual(scanWorld(() => null, { x: 0, y: 64, z: 0 }).n, 0, 'unloaded chunks draw nothing');
  assert.strictEqual(scanWorld(() => { throw new Error('boom'); }, { x: 0, y: 64, z: 0 }).n, 0, 'a failing lookup never throws');
});

const me = { position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, velocity: new Vec3(0, 0, 0) };
const foe = (z) => ({ username: 'Steve', position: new Vec3(0, 64, z), yaw: Math.PI, velocity: new Vec3(0, 0, 0.05) });

test('eyeview.liveSee: the same reticle model computed from live geometry (a human driving, Auto-Hunt walking)', () => {
  const near = liveSee({ me, target: foe(-2.5), charge: 1, combat: {} });
  assert.strictEqual(near.reticle, 'green');
  assert.strictEqual(near.gate, 'ready');
  const far = liveSee({ me, target: foe(-7), charge: 1, combat: {} });
  assert.strictEqual(far.reticle, 'red');
  assert.strictEqual(far.gate, 'out_of_reach');
  const off = liveSee({ me: { ...me, yaw: 1.2 }, target: foe(-2.5), charge: 1, combat: {} });
  assert.strictEqual(off.reticle, 'amber');
  assert.strictEqual(off.gate, 'off_aim');
  assert.strictEqual(liveSee({ me, target: foe(-2.5), charge: 0.3, combat: {} }).gate, 'charging');
  assert.strictEqual(liveSee({ me, target: null }), null);
});

test('eyeview.eyeState: pose at eye height 1.62, opponent hitbox + health, other players, hotbar + held item', () => {
  const sword = { name: 'diamond_sword', displayName: 'Diamond Sword', count: 1 };
  const bot = { health: 18, quickBarSlot: 1, heldItem: sword, inventory: { slots: Object.assign(new Array(46).fill(null), { 36: { name: 'diamond_axe', count: 1 }, 37: sword, 40: { name: 'golden_apple', displayName: 'Golden Apple', count: 4 } }) } };
  const other = { username: 'Alex', position: new Vec3(5, 64, 5) };
  const e = eyeState({ me, bot, target: foe(-2.5), others: [other, foe(-2.5)], combat: {}, charge: 1, targetHp: 12.34, seq: 77 });
  assert.strictEqual(e.eye_height, 1.62);
  assert.deepStrictEqual([e.x, e.y, e.z, e.yaw, e.pitch, e.hp, e.seq], [0, 64, 0, 0, 0, 18, 77]);
  assert.deepStrictEqual([e.target.name, e.target.hp, e.target.dist, e.target.w, e.target.h], ['Steve', 12.3, 2.5, 0.6, 1.8]);
  assert.strictEqual(e.others.length, 1, 'the target is not listed twice');
  assert.strictEqual(e.others[0].name, 'Alex');
  assert.strictEqual(e.held, 'diamond_sword');
  assert.strictEqual(e.held_kind, 'sword');
  assert.strictEqual(e.hotbar.length, 9);
  assert.deepStrictEqual(e.hotbar.filter((h) => h.active).map((h) => h.slot), [2]);
  assert.strictEqual(e.hotbar[4].name, 'Golden Apple');
  assert.strictEqual(e.reach, 3.15);
  assert.strictEqual(e.see.reticle, 'green');
  const fromAgent = { reticle: 'amber', reach: 3.15, cone: 20, gate: 'off_aim' };
  assert.strictEqual(eyeState({ me, bot, target: foe(-2.5), agentSee: fromAgent }).see, fromAgent, 'the AI\'s real last observation wins while it drives');
  assert.strictEqual(eyeState({ me: null, bot }), null);
  assert.strictEqual(eyeState({ me, bot }).target, null);
  assert.deepStrictEqual(['diamond_axe', 'iron_sword', 'bow', 'shield', 'golden_apple', ''].map(heldKind), ['axe', 'sword', 'bow', 'shield', 'item', 'hand']);
  assert.strictEqual(hotbarOf(null).length, 9);
});

test('TakeoverSession.state().eye + worldSnapshot: the live server bot over a mineflayer stub', () => {
  const { TakeoverSession } = require('../../bot/takeover');
  const DEF = JSON.parse(read('config', 'settings.default.json'));
  const s = new TakeoverSession(DEF, { run() {}, idle: async () => {} }, () => false, { external: true, record: false });
  const mine = { type: 'player', username: s.agent.username, id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) };
  const steve = { type: 'player', username: 'Steve', id: 7, position: new Vec3(0, 64, -2.5), yaw: Math.PI, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0), metadata: { 9: 12 } };
  const bot = { username: s.agent.username, entity: mine, entities: { 1: mine, 7: steve }, health: 20, food: 20, quickBarSlot: 0, controlState: {},
    inventory: { slots: [], items: () => [] }, heldItem: null, blockAt: (p) => world()(p.x, p.y, p.z), setControlState() {}, clearControlStates() {} };
  Object.assign(s.agent, { bot, alive: true, connected: true });
  s.active = true;
  const st = s.state();
  assert.ok(st.eye, 'state().eye');
  assert.strictEqual(st.eye.target.name, 'Steve');
  assert.strictEqual(st.eye.target.hp, 12);
  assert.strictEqual(st.eye.see.reticle, 'green');
  assert.strictEqual(st.eye.eye_height, 1.62);
  const w = s.worldSnapshot();
  assert.ok(w.n > 100 && w.blocks.length === w.n * 4);
  assert.deepStrictEqual(s.worldSnapshot(w.seq), { seq: w.seq, unchanged: true });
  assert.strictEqual(s.worldSnapshot(null).seq, w.seq);
  steve.position.z = -7;
  assert.strictEqual(s.state().eye.see.reticle, 'red');
  assert.strictEqual(s.state().radar.length, 1, 'the radar still works next to the eye view');
});

test('page + server: Radar | 1st-Person Bot Eye View | Both, /api/takeover/world, Manager.takeoverWorld', () => {
  const page = read('bot', 'ui', 'page.js');
  for (const v of ['radar', 'eye', 'both']) assert.match(page, new RegExp(`data-tk-view="${v}"`), v);
  assert.match(page, /1st-Person Bot Eye View/);
  for (const id of ['tk-eye-card', 'tk-eye', 'tk-eye-hud', 'tk-eye-tag', 'tk-eye-chips', 'tk-eye-gate', 'tk-eye-state', 'tk-eye-hotbar', 'tk-radar-card']) assert.match(page, new RegExp(`id="${id}"`), id);
  const app = read('bot', 'ui', 'app.js');
  assert.match(app, /\/api\/takeover\/world\?seq=/);
  assert.match(app, /new THREE\.WebGLRenderer\(\{ antialias: false \}\)/, 'its own light renderer');
  assert.match(app, /pvprl\.tkview/);
  assert.match(read('bot', 'viewer.js'), /p === '\/api\/takeover\/world'/);
  assert.match(read('bot', 'manager.js'), /takeoverWorld\(since = null\)/);
  assert.match(read('bot', 'takeover.js'), /eye: me \? this\._eye\(agent, me, target\) : null/);
  assert.match(read('bot', 'agent.js'), /see: this\.perception\(\)/);
});

test('the frozen network contract and the repository stay untouched by the eye views', () => {
  const obs = require('../../bot/obs');
  assert.strictEqual(obs.OBS_DIM, 43);
  assert.strictEqual(obs.OBS_DIM * 4, 172);
  const files = fs.readdirSync(path.join(ROOT, 'models'), { recursive: true }).filter((f) => /\.zip$/i.test(String(f)));
  assert.deepStrictEqual(files, [], 'no .zip in models/');
  for (const f of ['bot/ui/pov.js', 'bot/perception.js', 'bot/eyeview.js', 'bot/ui/app.js']) assert.doesNotMatch(read(...f.split('/')), /[A-Za-z]:\\\\/, `${f}: no drive-letter paths`);
  assert.deepStrictEqual(fs.readdirSync(path.join(ROOT, 'skills')).sort(), ['_template', 'axe_pvp', 'shield_pvp', 'sword_pvp']);
});
