'use strict';
// Smart Swing Gate at point-blank range ("0 swings" fix): the distance-adaptive cone (20 degrees at >= 2.2 blocks -> 36 at 0.6),
// the 3D hit capsule (feet + 0.25 to + 1.75, radius 0.38) for the aim error and ray_on_hitbox, the close-range charge grace
// (< 2.0 blocks, on target >= 2 ticks -> 0.85), parity with rl/swing_gate.py and the 1v1 Match native reaction delay (0 ticks).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { Vec3 } = require('vec3');
const { Agent } = require('../../bot/agent');
const { swingGate, effectiveCone, effectiveMinCharge, CLOSE_RANGE } = require('../../bot/mechanics');
const O = require('../../bot/obs');
const { perceptionOf } = require('../../bot/perception');
const { parseMatch } = require('../../bot/viewer');

const ROOT = path.resolve(__dirname, '..', '..');
const DEF = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.default.json'), 'utf8'));
const C = DEF.combat;
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('the cone widens linearly from 20 degrees at 2.2 blocks to 36 at 0.6 blocks; the far-range gate is unchanged', () => {
  assert.deepStrictEqual(CLOSE_RANGE, { far: 2.2, near: 0.6, extra_deg: 16, grace_dist: 2.0, grace_ticks: 2, grace_charge: 0.85 });
  assert.strictEqual(effectiveCone(20, 3.0), 20);
  assert.strictEqual(effectiveCone(20, 2.2), 20);
  assert.ok(near(effectiveCone(20, 1.4), 28));
  assert.ok(near(effectiveCone(20, 0.6), 36));
  assert.ok(near(effectiveCone(20, 0.2), 36), 'clamped below 0.6 blocks');
  assert.strictEqual(effectiveCone(20, Infinity), 20);
  assert.strictEqual(swingGate({ dist: 2.8, yawErrDeg: 30, charge: 1 }, C).reason, 'off_aim', 'sword range keeps the 20 degree cone');
  assert.strictEqual(swingGate({ dist: 1.0, yawErrDeg: 30, charge: 1 }, C).allow, true, 'a close strafe at 1 block swings (cone 32)');
  assert.strictEqual(swingGate({ dist: 1.0, yawErrDeg: 40, charge: 1 }, C).reason, 'off_aim', 'facing the wrong way is still held');
  assert.strictEqual(swingGate({ dist: 0.7, pitchErrDeg: -35, charge: 1 }, C).allow, true, 'pitch uses the same widened cone');
  assert.strictEqual(swingGate({ dist: 5, charge: 1 }, C).reason, 'out_of_reach');
});

test('close-range charge grace: < 2.0 blocks with the crosshair on the hitbox for >= 2 ticks swings at 0.85', () => {
  assert.strictEqual(effectiveMinCharge(0.9, 1.5, 2), 0.85);
  assert.strictEqual(effectiveMinCharge(0.9, 1.5, 1), 0.9);
  assert.strictEqual(effectiveMinCharge(0.9, 2.5, 9), 0.9);
  assert.strictEqual(swingGate({ dist: 1.5, charge: 0.87, onTargetTicks: 2 }, C).allow, true);
  assert.strictEqual(swingGate({ dist: 1.5, charge: 0.87, onTargetTicks: 1 }, C).reason, 'charging', 'one tick on target is not enough');
  assert.strictEqual(swingGate({ dist: 2.5, charge: 0.87, onTargetTicks: 6 }, C).reason, 'charging', 'no grace at sword range');
  assert.strictEqual(swingGate({ dist: 1.5, charge: 0.8, onTargetTicks: 6 }, C).reason, 'charging', 'never below 0.85');
});

test('the hit capsule: a level crosshair on a point-blank enemy is on aim (the chest point is 30-50 degrees below it)', () => {
  const me = { pos: { x: 0, y: 100, z: 0 }, yaw: 0, pitch: 0 };
  for (const d of [0.6, 0.8, 1.0, 1.5, 2.0, 3.0]) {
    const t = { x: 0, y: 100, z: -d };
    const aim = O.capsuleAim(me, t);
    assert.strictEqual(aim.yawErr, 0);
    assert.strictEqual(aim.pitchErr, 0, `level crosshair at ${d} blocks`);
    assert.notStrictEqual(O.rayHitsCapsule({ x: 0, y: 101.62, z: 0 }, O.lookDir(0, 0), t, 3.15), null);
  }
  assert.ok(O.geometry(me, { x: 0, y: 100, z: -0.8 }).pitchErr * O.RAD2DEG < -40, 'the chest-referenced error the old gate used');
  // signed pitch: an enemy on a 3-block ledge needs a look up, one far below a look down
  assert.ok(O.capsuleAim(me, { x: 0, y: 103, z: -2.5 }).pitchErr > 0);
  assert.ok(O.capsuleAim(me, { x: 0, y: 96, z: -2.5 }).pitchErr < 0);
  assert.ok(O.capsuleAim({ ...me, pitch: -1.2 }, { x: 0, y: 100, z: -3 }).pitchErr > 0.5, 'looking at the floor -> look up');
  // a crosshair beside the capsule misses it; yaw error is the turn to its edge, with the sign of the turn
  const side = O.capsuleAim(me, { x: -3, y: 100, z: -3 });
  assert.ok(side.yawErr > 0 && side.yawErr < Math.PI / 4);
  assert.strictEqual(O.rayHitsCapsule({ x: 0, y: 101.62, z: 0 }, O.lookDir(0, 0), { x: 2, y: 100, z: -2 }, 3.15), null);
  assert.strictEqual(O.rayHitsCapsule({ x: 0, y: 101.62, z: 0 }, O.lookDir(0, 0), { x: 0, y: 100, z: -5 }, 3.15), null, 'beyond reach');
});

const fighter = (combat = {}) => {
  const a = new Agent('Red_01', { ...DEF, combat: { ...C, ...combat } }, 'TeamA');
  a.alive = true;
  a.connected = true;
  const calls = { swing: 0, attack: 0 };
  a.bot = {
    entity: { position: new Vec3(0, 100, 0), yaw: 0, pitch: 0, velocity: new Vec3(0, 0, 0), onGround: true },
    swingArm: () => calls.swing++,
    attack: () => calls.attack++,
    getControlState: () => false,
    setControlState() {},
    clearControlStates() {},
    deactivateItem() {},
  };
  a.targetBlocking = () => false;
  return { a, calls };
};
const enemyAt = (x, z, y = 100) => ({ position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0), username: 'Blue_01' });

test('point-blank on a fighter: level crosshair at 0.8 blocks lands (was "0 swings": held as off_aim by the chest pitch)', () => {
  const { a, calls } = fighter();
  a.cooldownProgress = () => 1;
  a._attack(enemyAt(0, -0.8), 1000);
  assert.strictEqual(a.lastGate, null);
  assert.strictEqual(calls.attack, 1, 'the capsule ray hits: the attack packet is sent');
  // circle-strafe: the enemy 45 degrees to the side at 1.2 blocks -> inside the widened cone, the click swings
  const s = fighter();
  s.a.cooldownProgress = () => 1;
  s.a._attack(enemyAt(-1.2 * Math.sin(Math.PI / 4), -1.2 * Math.cos(Math.PI / 4)), 1000);
  assert.strictEqual(s.a.lastGate, null, 'swing allowed at 45 degrees / 1.2 blocks');
  // the same angle at 2.8 blocks stays held
  const f = fighter();
  f.a.cooldownProgress = () => 1;
  f.a._attack(enemyAt(-2.8 * Math.sin(Math.PI / 4), -2.8 * Math.cos(Math.PI / 4)), 1000);
  assert.strictEqual(f.a.lastGate, 'off_aim');
});

test('charge grace on a fighter follows the on-target tick counter', () => {
  const { a, calls } = fighter();
  a.cooldownProgress = () => 0.86;
  a.onTargetTicks = 1;
  a._attack(enemyAt(0, -1.5), 1000);
  assert.strictEqual(a.lastGate, 'charging');
  a.onTargetTicks = 2;
  a._attack(enemyAt(0, -1.5), 1050);
  assert.strictEqual(a.lastGate, null);
  assert.strictEqual(calls.attack, 1);
  assert.strictEqual(a._gateState(a.bot.entity, enemyAt(0, -1.5), 1.5, 1, false).onTargetTicks, 2);
});

test('Bot Eye View reports the widened cone and the graced charge at point-blank range', () => {
  const see = perceptionOf({ dist: 1.0, yaw_err: 0, pitch_err: -0.7, cooldown: 1, ray_on_hitbox: true }, C, { dist: 1.0, leadDist: 1.0, yawErrDeg: 0, pitchErrDeg: 0, charge: 1, onTargetTicks: 3 });
  assert.strictEqual(see.gate, 'ready');
  assert.strictEqual(see.base_cone, 20);
  assert.strictEqual(see.cone, 32);
  assert.strictEqual(see.min_charge, 0.85);
  const far = perceptionOf({ dist: 3.0, cooldown: 1, ray_on_hitbox: true }, C);
  assert.strictEqual(far.cone, 20);
  assert.strictEqual(far.min_charge, 0.9);
});

test('parity: rl/swing_gate.py gives the same verdicts, capsule errors and capsule rays as bot/mechanics.js / bot/obs.js', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const cases = [];
  for (let i = 0; i < 240; i++) {
    const me = { pos: { x: rnd() * 4 - 2, y: 100 + (rnd() < 0.2 ? rnd() * 3 - 1.5 : 0), z: rnd() * 4 - 2 }, yaw: rnd() * 6.2 - 3.1, pitch: rnd() * 2 - 1 };
    const t = { x: rnd() * 8 - 4, y: 100 + (rnd() < 0.3 ? rnd() * 4 - 2 : 0), z: rnd() * 8 - 4 };
    const state = { dist: rnd() * 4, leadDist: rnd() * 4.5, yawErrDeg: rnd() * 90 - 45, pitchErrDeg: rnd() * 90 - 45, charge: rnd(), onTargetTicks: Math.floor(rnd() * 4), shieldBreak: rnd() < 0.1 };
    const combat = rnd() < 0.2 ? { ...C, swing_aim_cone_deg: 10 + Math.round(rnd() * 40) } : C;
    const aim = O.capsuleAim(me, t);
    const eye = { x: me.pos.x, y: me.pos.y + O.EYE_HEIGHT, z: me.pos.z };
    const ray = O.rayHitsCapsule(eye, O.lookDir(me.yaw, me.pitch), t, 3.15);
    cases.push({ me, t, state, combat: { smart_swing_gate: combat.smart_swing_gate, max_swing_reach: combat.max_swing_reach, swing_aim_cone_deg: combat.swing_aim_cone_deg, min_attack_charge: combat.min_attack_charge }, js: { gate: swingGate(state, combat), aim, ray } });
  }
  const code = [
    'import json, sys',
    'from rl.swing_gate import swing_gate, capsule_aim, ray_hits_capsule, look_dir, EYE_HEIGHT',
    'out = []',
    'for c in json.load(sys.stdin):',
    '    me, t = c["me"], c["t"]',
    '    allow, reason = swing_gate(c["state"], c["combat"])',
    '    y, p = capsule_aim((me["pos"]["x"], me["pos"]["y"], me["pos"]["z"]), me["yaw"], me["pitch"], (t["x"], t["y"], t["z"]))',
    '    eye = (me["pos"]["x"], me["pos"]["y"] + EYE_HEIGHT, me["pos"]["z"])',
    '    ray = ray_hits_capsule(eye, look_dir(me["yaw"], me["pitch"]), (t["x"], t["y"], t["z"]), 3.15)',
    '    out.append({"allow": allow, "reason": reason, "yaw": y, "pitch": p, "ray": ray})',
    'print(json.dumps(out))',
  ].join('\n');
  const py = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', code], { cwd: ROOT, encoding: 'utf8', input: JSON.stringify(cases) });
  if (py.status !== 0 && /No module named|not found|ENOENT/.test(String(py.stderr || py.error))) return; // no Python on this PC
  assert.strictEqual(py.status, 0, py.stderr);
  const res = JSON.parse(py.stdout);
  let gated = 0;
  res.forEach((r, i) => {
    const js = cases[i].js;
    assert.deepStrictEqual({ allow: r.allow, reason: r.reason }, js.gate, `gate case ${i}`);
    assert.ok(near(r.yaw, js.aim.yawErr, 1e-9) && near(r.pitch, js.aim.pitchErr, 1e-9), `capsule aim case ${i}`);
    assert.strictEqual(r.ray === null, js.ray === null, `capsule ray case ${i}`);
    if (r.ray !== null) assert.ok(near(r.ray, js.ray, 1e-9));
    if (!js.gate.allow) gated++;
  });
  assert.ok(gated > 20 && gated < 230, 'the cases cover both verdicts');
});

test('1v1 Match reacts at native tick speed: match.reaction_delay_ticks 0 unless explicitly overridden', () => {
  assert.strictEqual(DEF.match.reaction_delay_ticks, 0);
  assert.strictEqual(DEF.reaction_delay_ticks, 1, 'training keeps its 1-tick robustness margin');
  assert.strictEqual(parseMatch({ target: 'local' }).reaction_delay_ticks, undefined, 'no override -> the saved match value / 0');
  assert.strictEqual(parseMatch({ target: 'local', reaction_delay_ticks: 2 }).reaction_delay_ticks, 2);
  assert.strictEqual(parseMatch({ target: 'local', reaction_delay_ticks: 0 }).reaction_delay_ticks, 0);
  assert.throws(() => parseMatch({ target: 'local', reaction_delay_ticks: 5 }), /0-3/);
  const src = fs.readFileSync(path.join(ROOT, 'rl', 'match.py'), 'utf8');
  assert.match(src, /delay_ticks = match_delay_ticks\(request, settings\)/);
});
