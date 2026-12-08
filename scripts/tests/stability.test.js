'use strict';
// Anti-forgetting & stage blending, Node side: Blue controllers in every arena mode (pinned pro sparring, the previous curriculum
// stage while a promotion is blended in, seeded archetypes for the fixed-seed benchmark), the Coach's Stability Rollback finding,
// Models.stability() and the Telemetry > Training Stability table.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Arena, isBlueController, makeBlueController } = require('../../bot/arena');
const { Coach, stabilityRollback } = require('../../bot/coach');
const { Models } = require('../../bot/models');
const { CANONICAL_SETTINGS } = require('../../bot/defaults');

const ROOT = path.resolve(__dirname, '..', '..');

function scene(dist) {
  const me = { position: { x: 0, y: 64, z: 0 }, yaw: 0, pitch: 0, onGround: true, velocity: { y: 0 } };
  const target = { username: 'Red_01', id: 7, position: { x: 0, y: 64, z: -dist } };
  const agent = {
    bot: { health: 20 },
    lastHurtAt: -Infinity,
    entity: () => me,
    cooldownProgress: () => 1,
    targetCharge: () => 1,
    targetMissedRecently: () => 0,
    targetBlocking: () => false,
    targetShieldCd: () => 0,
    targetHp: () => 20,
    has: (k) => k === 'sword',
    hasShield: () => false,
  };
  return { agent, target };
}

test('Blue controllers: the pro archetypes and every curriculum stage opponent, in any arena mode', () => {
  for (const id of ['Pro_WTap_Rusher', 'spar', 'scripted', 'mannequin:stand', 'mannequin:strafe', 'mannequin:jump']) assert.ok(isBlueController(id), id);
  for (const id of ['', null, 'mannequin', 'mannequin:fly', 'Pro_Nope', 'selfplay', 42]) assert.ok(!isBlueController(id), String(id));
  for (const id of ['spar', 'scripted', 'mannequin:jump', 'Pro_Crit_JumpReset']) {
    const c = makeBlueController(id, 5);
    assert.strictEqual(typeof c.next, 'function');
    assert.strictEqual(typeof c.reset, 'function', `${id} can be reset between rounds`);
  }
  assert.ok(makeBlueController('mannequin:jump').next().jump, 'the jump dummy jumps');
});

test('setBlueController: seeded archetypes repeat exactly (fixed-seed benchmark), a new mode drops the controller', async () => {
  const fake = { blue: [{}, {}], blueCtrl: null, archCtrls: [] };
  const run = (seed) => {
    Arena.prototype.setBlueController.call(fake, null);
    Arena.prototype.setBlueController.call(fake, 'Pro_Strafe_Mixup', seed);
    const s = scene(2.9);
    return Array.from({ length: 60 }, (_, k) => JSON.stringify(fake.archCtrls[1].next(s.agent, s.target, k * 50)));
  };
  assert.deepStrictEqual(run(1234), run(1234));
  Arena.prototype.setBlueController.call(fake, 'mannequin:strafe');
  assert.strictEqual(fake.blueCtrl, 'mannequin:strafe');
  assert.strictEqual(fake.archCtrls.length, 2, 'one controller per Blue bot');
  const arena = Object.create(Arena.prototype);
  Object.assign(arena, { blue: [{}], blueCtrl: 'scripted', archCtrls: [makeBlueController('scripted')], mannequins: [], reset: async () => {} });
  await Arena.prototype.setMode.call(arena, 'selfplay', 'stand');
  assert.strictEqual(arena.blueCtrl, null, 'a stale controller never outlives a mode change');
});

test('applyActions: a Blue controller wins over the arena mode (pinned pros in a mannequin stage, blending in self-play)', () => {
  const acted = [];
  const bot = (name) => ({ username: name, eliminated: false, act: (c) => acted.push([name, c]) });
  const arena = Object.create(Arena.prototype);
  Object.assign(arena, {
    red: [bot('Red_01')], blue: [bot('Blue_01')], mode: 'mannequin', variant: 'strafe', redCtrl: null,
    mannequins: [{ next: () => ({ tag: 'mannequin' }) }], scripted: [], spar: [],
    blueCtrl: 'scripted', archCtrls: [{ next: () => ({ tag: 'controller' }), reset() {} }],
    cfg: { env: CANONICAL_SETTINGS.env }, isReady: () => true, now: () => 0, nearestEnemy: () => null,
  });
  arena.applyActions([[0, 0, 0, 0, 0, 4, 3, 0, 0]], null);
  assert.strictEqual(acted.find(([n]) => n === 'Blue_01')[1].tag, 'controller');
  arena.blueCtrl = null;
  arena.applyActions([[0, 0, 0, 0, 0, 4, 3, 0, 0]], null);
  assert.strictEqual(acted.filter(([n]) => n === 'Blue_01').pop()[1].tag, 'mannequin', 'no controller: the stage opponent');
});

test('Coach: Stability Rollback finding until a later benchmark passes; two in a row offer more pinned pro sparring', () => {
  const coach = new Coach();
  const bench = (verdict) => ({ verdict, win_pct: 40, composite: 0.4, reasons: verdict === 'rollback' ? ['win % 60 -> 40'] : [] });
  const stab = (list) => ({ state: { lr_scale: 0.75 }, rollbacks: [{ reasons: ['win % 60 -> 40'], restored_steps: 125000, lr_scale: 0.75 }], benchmarks: list });
  assert.strictEqual(stabilityRollback(stab([bench('promote')])), null);
  assert.strictEqual(stabilityRollback(null), null);
  const one = stabilityRollback(stab([bench('promote'), bench('rollback')]), CANONICAL_SETTINGS.stability);
  assert.strictEqual(one.id, 'stability_rollback');
  assert.match(one.detail, /win % 60 -> 40/);
  assert.match(one.detail, /125k steps/);
  assert.strictEqual(one.fix, null);
  const two = stabilityRollback(stab([bench('rollback'), bench('rollback')]), CANONICAL_SETTINGS.stability);
  assert.strictEqual(two.severity, 'high');
  assert.deepStrictEqual(two.fix.settings, { stability: { archetype_share: 0.35 } });
  const ids = coach.findings({ stability: stab([bench('rollback')]), stability_cfg: CANONICAL_SETTINGS.stability }).map((f) => f.id);
  assert.ok(ids.includes('stability_rollback'));
});

test('Models.stability() reads metadata.json stability / rollback_history / benchmark_history', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-stab-'));
  fs.mkdirSync(path.join(dir, 'pro'));
  fs.writeFileSync(path.join(dir, 'pro', 'weights.pt'), 'w');
  const meta = { model_name: 'pro', stability: { lr_scale: 0.75, rollbacks: 1 }, rollback_history: [{ steps: 250000 }], benchmark_history: [{ verdict: 'rollback' }, 'junk'] };
  fs.writeFileSync(path.join(dir, 'pro', 'metadata.json'), JSON.stringify(meta));
  const models = new Models({}, dir);
  const st = models.stability('pro');
  assert.strictEqual(st.state.lr_scale, 0.75);
  assert.strictEqual(st.rollbacks.length, 1);
  assert.deepStrictEqual(st.benchmarks, [{ verdict: 'rollback' }], 'non-objects are dropped');
  assert.throws(() => models.stability('nope'), /does not exist/);
});

test('shipped stability / PPO settings and the Telemetry > Training Stability table', () => {
  const s = CANONICAL_SETTINGS;
  assert.strictEqual(s.training.target_kl, 0.03);
  assert.deepStrictEqual([s.training.learning_rate, s.training.lr_end, s.training.min_lr], [0.0003, 0.00008, 0.00005]);
  assert.strictEqual(s.rl.min_ent_coef, 0.008);
  assert.strictEqual(s.stability.lr_backoff, 0.75);
  assert.ok(s.stability.archetype_share >= 0.25);
  assert.strictEqual(s.stability.blend_share, 0.2);
  const page = require('../../bot/ui/page.js');
  const html = typeof page === 'string' ? page : page.PAGE || page.html || Object.values(page).find((v) => typeof v === 'string');
  assert.match(html, /id="stability-table"/);
  for (const row of ['lr', 'ppo', 'last_good', 'benchmark', 'rollbacks', 'sparring']) assert.match(html, new RegExp(`data-st="${row}"`));
  const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(app, /updateStability\(i\)/);
});
