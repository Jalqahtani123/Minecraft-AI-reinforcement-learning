'use strict';
// Smart Swing Gate (combat.smart_swing_gate), the hit-accuracy reward rebalance (missed_swing_penalty, combo chain, forward
// pressure, close_engagement_bonus), HIT % / HITS/MIN telemetry and the two Coach diagnostics. Temp folders only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Vec3 } = require('vec3');
const { Agent } = require('../../bot/agent');
const { Mechanics, swingGate, SWING_GATE_DEFAULTS } = require('../../bot/mechanics');
const { Coach, COACH_RECENT } = require('../../bot/coach');
const { Viewer } = require('../../bot/viewer');
const { Models } = require('../../bot/models');
const combat = require('../../bot/combat');
const { DEFAULT_REWARDS, REWARD_PRESETS } = require('../../bot/rewards');
const { migrateLegacyRewards, ensureConfig, CANONICAL_REWARDS } = require('../../bot/defaults');

const CONFIG = path.resolve(__dirname, '..', '..', 'config');
const DEF = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));

// ---- the gate itself -----------------------------------------------------------------------------------------
test('shipped gate settings (Anti-Miss Relentless Rush): on, 3.15 blocks, 0.90 charge, 20 degree cone, crit hold off, all tunable in Control Hub > Tuning', () => {
  const c = DEF.combat;
  assert.deepStrictEqual([c.smart_swing_gate, c.max_swing_reach, c.min_attack_charge, c.swing_aim_cone_deg, c.crit_timing_assist], [true, 3.15, 0.9, 20, false]);
  assert.deepStrictEqual(SWING_GATE_DEFAULTS, { max_swing_reach: 3.15, swing_aim_cone_deg: 20, min_attack_charge: 0.9 }, 'in-code fallbacks = the defaults');
  for (const k of ['combat.smart_swing_gate', 'combat.max_swing_reach', 'combat.min_attack_charge', 'combat.swing_aim_cone_deg']) {
    assert.ok(combat.SPEC[k], `${k} is a Tuning control`);
    assert.ok(combat.BEST_KEYS.includes(k), `${k} is restored by Apply Best Optimization`);
  }
  assert.throws(() => combat.validateCombat({ 'combat.max_swing_reach': 6 }), /between/);
  assert.deepStrictEqual(combat.validateCombat({ 'combat.smart_swing_gate': false }), { 'combat.smart_swing_gate': false });
});

test('swingGate: blocks the air swing at 5.0 blocks, fires at once at 2.8 blocks with 0.95 charge', () => {
  const c = DEF.combat;
  assert.deepStrictEqual(swingGate({ dist: 5.0, leadDist: 5.0, charge: 1 }, c), { allow: false, reason: 'out_of_reach' });
  assert.deepStrictEqual(swingGate({ dist: 2.8, leadDist: 2.8, charge: 0.95 }, c), { allow: true, reason: null });
  assert.strictEqual(swingGate({ dist: 12, charge: 1 }, c).reason, 'out_of_reach');
  assert.strictEqual(swingGate({ dist: 3.4, leadDist: 3.1, charge: 1 }, c).allow, true, 'a sprinting closer swings on the tick it arrives (velocity lead)');
  assert.strictEqual(swingGate({ dist: 2.8, yawErrDeg: 60, charge: 1 }, c).reason, 'off_aim');
  assert.strictEqual(swingGate({ dist: 2.8, pitchErrDeg: -60, charge: 1 }, c).reason, 'off_aim');
  assert.strictEqual(swingGate({ dist: 2.8, yawErrDeg: 15, charge: 1 }, c).allow, true, 'inside the 20 degree cone');
  assert.strictEqual(swingGate({ dist: 2.8, yawErrDeg: 30, charge: 1 }, c).reason, 'off_aim', 'Anti-Miss: 30 degrees is beside the hitbox at sword range');
  assert.strictEqual(swingGate({ dist: 2.8, charge: 0.86 }, c).reason, 'charging', 'Anti-Miss: 0.90 minimum charge (no under-charged swing after a knockback trade)');
  assert.strictEqual(swingGate({ dist: 2.8, charge: 0.9 }, c).allow, true);
  assert.strictEqual(swingGate({ dist: 3.1, leadDist: 3.1, charge: 1 }, c).allow, true, 'Anti-Miss: 3.15 swing reach (3.0 + a one-tick lead)');
  assert.strictEqual(swingGate({ dist: 3.6, leadDist: 3.6, charge: 1 }, c).reason, 'out_of_reach', 'Anti-Miss: 3.6 blocks is an air swing');
  assert.strictEqual(swingGate({ dist: 2.8, charge: 0.5 }, c).reason, 'charging');
  assert.strictEqual(swingGate({ dist: 2.8, charge: 0.5, shieldBreak: true }, c).allow, true, 'an axe breaking a raised shield may swing early');
  assert.strictEqual(swingGate({ dist: 9, charge: 0.1 }, { ...c, smart_swing_gate: false }).allow, true, 'gate off: the brain decides');
});

// ---- the gate on a fighter --------------------------------------------------------------------------------------
const fighter = (combatCfg = {}) => {
  const a = new Agent('Red_01', { ...DEF, combat: { ...DEF.combat, ...combatCfg } }, 'TeamA');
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
const enemy = (z, extra = {}) => ({ position: new Vec3(0, 100, z), velocity: new Vec3(0, 0, 0), username: 'Blue_01', ...extra }); // yaw 0 faces -Z

test('a fighter 5.0 blocks away clicks: no swing, no penalty event, the weapon keeps its full charge', () => {
  const { a, calls } = fighter();
  let charge = 1;
  a.cooldownProgress = () => charge;
  const before = a.lastAttackAt;
  a._attack(enemy(-5.0), 1000);
  assert.strictEqual(calls.swing + calls.attack, 0);
  const ev = a.drain();
  assert.strictEqual(ev.swing, false);
  assert.strictEqual(ev.early_swing, false);
  assert.strictEqual(a.lastGate, 'out_of_reach');
  assert.strictEqual(a.lastAttackAt, before, 'no air swing: the cooldown is not reset');
  // 2.8 blocks, 0.95 charge: the swing lands at once
  charge = 0.95;
  a._attack(enemy(-2.8), 1050);
  assert.strictEqual(calls.attack, 1, 'hit on the first in-reach tick');
  const hit = a.drain();
  assert.strictEqual(hit.swing, true);
  assert.strictEqual(hit.landed, true);
  assert.strictEqual(hit.early_swing, false);
  assert.strictEqual(a.lastGate, null);
});

test('continuous hitting: back-to-back charged swings land, the under-charged click in between is held (no spam)', () => {
  const { a, calls } = fighter();
  let charge = 1;
  a.cooldownProgress = () => charge;
  a._attack(enemy(-2.6), 1000);
  charge = 0.3; // right after the hit
  a._attack(enemy(-2.6), 1150);
  assert.strictEqual(a.lastGate, 'charging');
  charge = 0.92; // ~0.56 s later
  a._attack(enemy(-2.7), 1600);
  charge = 1;
  a._attack(enemy(-2.9), 2250);
  assert.strictEqual(calls.attack, 3, 'three hits, no swing wasted');
  assert.strictEqual(calls.swing, 0, 'no air swing');
});

test('off-aim clicks are held; an axe may break a raised shield below the charge; gate off restores the old behaviour', () => {
  const { a, calls } = fighter();
  a.cooldownProgress = () => 1;
  a._attack(enemy(2.8), 1000); // directly behind
  assert.strictEqual(a.lastGate, 'off_aim');
  assert.strictEqual(calls.swing + calls.attack, 0);
  const s = fighter();
  s.a.cooldownProgress = () => 0.4;
  s.a.targetBlocking = () => true;
  s.a.hasRealAxe = () => true;
  s.a._select = () => true;
  s.a._attack(enemy(-2.5), 1000);
  assert.strictEqual(s.a.lastGate, null, 'shield break with the axe is allowed early');
  assert.strictEqual(s.a.drain().swing, true);
  const off = fighter({ smart_swing_gate: false });
  off.a.cooldownProgress = () => 0.3;
  off.a._attack(enemy(-3.6), 1000);
  const ev = off.a.drain();
  assert.strictEqual(ev.swing, true, 'without the gate the brain can still air-swing');
  assert.strictEqual(ev.early_swing, true);
});

test('forward pressure after a hit counts inside 3.2 blocks or while closing the knockback gap', () => {
  const idle = { forward: false, back: false, left: false, right: false, jump: false, sprint: false };
  const m = new Mechanics();
  m.onControls(0, idle, { dist: 2.6 });
  m.onHit(10, {});
  assert.strictEqual(m.onControls(60, { ...idle, forward: true }, { dist: 3.0 }).forward_pressure, true, 'W inside 3.2 blocks');
  const far = new Mechanics();
  far.onControls(0, idle, { dist: 3.8 });
  far.onHit(10, {});
  assert.strictEqual(far.onControls(60, { ...idle, forward: true }, { dist: 3.8 }).forward_pressure, false, 'W at 3.8 without closing is not pressure');
  assert.strictEqual(far.onControls(110, { ...idle, forward: true, sprint: true }, { dist: 3.55 }).forward_pressure, true, 'closing the gap is');
});

// ---- rewards ----------------------------------------------------------------------------------------------------
test('rewards (Anti-Miss Relentless Rush): missed_swing_penalty -0.12, early -0.15, combo chain 0.85 / 1.35 / 1.85, pressure 0.80, close engagement 0.06', () => {
  const r = DEFAULT_REWARDS;
  assert.deepStrictEqual([r.missed_swing_penalty, r.early_swing_penalty], [-0.12, -0.15]);
  assert.deepStrictEqual([r.combo_2_bonus, r.combo_3_bonus, r.combo_4_bonus, r.forward_pressure_bonus, r.close_engagement_bonus], [0.85, 1.35, 1.85, 0.8, 0.06]);
  assert.ok(!('missed_swing' in r), 'the old key is gone');
  assert.deepStrictEqual(REWARD_PRESETS.best.values, DEFAULT_REWARDS, 'Apply Best Optimization writes exactly these');
  const { PRO_PRESETS, resolvePro } = require('../../bot/pro_presets');
  for (const id of Object.keys(PRO_PRESETS)) {
    const p = resolvePro(id, { rewards: DEFAULT_REWARDS, combat: combat.bestCombat(CONFIG) }).rewards;
    assert.ok(p.missed_swing_penalty <= r.missed_swing_penalty && p.missed_swing_penalty < 0, `${id}: applies the missed-swing penalty`);
    assert.strictEqual(p.close_engagement_bonus, 0.06, `${id}: close engagement`);
    for (const k of ['combo_2_bonus', 'combo_3_bonus', 'combo_4_bonus', 'forward_pressure_bonus']) assert.ok(p[k] >= r[k], `${id}: ${k} never below the new default`);
  }
});

test('a user rewards.json from before the rename is migrated: a tuned missed_swing moves, the old default becomes the new default', () => {
  const tuned = { missed_swing: -0.4, hit_landed: 2 };
  assert.strictEqual(migrateLegacyRewards(tuned), 1);
  assert.deepStrictEqual(tuned, { missed_swing_penalty: -0.4, hit_landed: 2 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-legacy-'));
  try {
    fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), path.join(dir, 'settings.default.json'));
    fs.copyFileSync(path.join(CONFIG, 'rewards.default.json'), path.join(dir, 'rewards.default.json'));
    const old = { ...CANONICAL_REWARDS, combo_2_bonus: 0.6, missed_swing: -0.05 };
    delete old.missed_swing_penalty;
    delete old.close_engagement_bonus;
    fs.writeFileSync(path.join(dir, 'rewards.json'), JSON.stringify(old));
    ensureConfig(dir);
    const now = JSON.parse(fs.readFileSync(path.join(dir, 'rewards.json'), 'utf8'));
    assert.strictEqual(now.missed_swing_penalty, -0.12, 'the old shipped default is replaced by the new one');
    assert.strictEqual(now.close_engagement_bonus, 0.06, 'new key merged in');
    assert.strictEqual(now.combo_2_bonus, 0.6, 'your own values are never overwritten');
    assert.ok(!('missed_swing' in now));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- HIT % / HITS/MIN and the Coach ----------------------------------------------------------------------------
const ARENA = [{ index: 1 }];
/** One finished round of `ticks` steps with `swings` swings, `hits` of them landed (the learner is Red). */
function round(coach, ticks, swings, hits) {
  for (let t = 0; t < ticks; t++) {
    const swing = t < swings;
    const hit = t < hits;
    coach.record(ARENA, [{ ready: true, done: t === ticks - 1, winner: 'red', red: [{ events: { swing, hit, combo: 1 } }], blue: [{ events: {} }] }]);
  }
}

test('HITS/MIN counts landed hits per minute of game time per arena (20 steps = 1 s)', () => {
  const c = new Coach();
  for (let k = 0; k < 20; k++) round(c, 600, 10, 6); // 30 s rounds: 6 hits = 12 hits / min
  const m = c.metrics();
  assert.strictEqual(m.hit_pct, 60);
  assert.strictEqual(m.hits_per_min, 12);
  assert.strictEqual(c.metrics(COACH_RECENT).engagements, 20);
});

test('Coach: HIT % < 30 over the last 20 rounds -> "Excessive Out-of-Range Swings (Low Hit %)"', () => {
  const c = new Coach();
  for (let k = 0; k < 20; k++) round(c, 200, 10, 2); // 20 % hit
  const f = c.findings({ rewards: { missed_swing_penalty: -0.05 }, combat: { smart_swing_gate: false } }).find((x) => x.id === 'low_hit_pct');
  assert.ok(f, 'flagged');
  assert.strictEqual(f.title, 'Excessive Out-of-Range Swings (Low Hit %)');
  assert.deepStrictEqual(f.fix.rewards, { missed_swing_penalty: -0.18, early_swing_penalty: -0.28 }, 'spam-clicking keeps costing more than a clean miss');
  const keeps = c.findings({ rewards: { missed_swing_penalty: -0.05, early_swing_penalty: -0.4 }, combat: { smart_swing_gate: false } }).find((x) => x.id === 'low_hit_pct');
  assert.deepStrictEqual(keeps.fix.rewards, { missed_swing_penalty: -0.18 }, 'a harsher early-swing penalty is kept');
  assert.deepStrictEqual(f.fix.settings, { combat: { smart_swing_gate: true } });
  const done = c.findings({ rewards: { missed_swing_penalty: -0.18 }, combat: { smart_swing_gate: true } }).find((x) => x.id === 'low_hit_pct');
  assert.strictEqual(done.fix, null, 'already applied: nothing more to click');
  const fresh = new Coach();
  for (let k = 0; k < 19; k++) round(fresh, 200, 10, 2);
  assert.ok(!fresh.findings({}).some((x) => x.id === 'low_hit_pct'), 'needs 20 rounds');
});

test('Coach: HITS/MIN < 18 while HIT % > 50 -> "Too Passive (Low Hits/Min)" boosting pressure and the combo chain', () => {
  const c = new Coach();
  for (let k = 0; k < 20; k++) round(c, 1200, 10, 6); // 60 % hit but only 6 hits / min
  const rw = { forward_pressure_bonus: 0.45, combo_2_bonus: 0.85, combo_3_bonus: 1.35, combo_4_bonus: 1.85 };
  const f = c.findings({ rewards: rw }).find((x) => x.id === 'too_passive');
  assert.ok(f);
  assert.strictEqual(f.title, 'Too Passive (Low Hits/Min)');
  assert.deepStrictEqual(f.fix.rewards, { forward_pressure_bonus: 0.6, combo_2_bonus: 1.05, combo_3_bonus: 1.6, combo_4_bonus: 2.15 });
  const busy = new Coach();
  for (let k = 0; k < 20; k++) round(busy, 400, 12, 8); // 67 % hit and 24 hits / min: relentless and accurate
  const out = busy.findings({ rewards: rw });
  assert.ok(!out.some((x) => x.id === 'too_passive' || x.id === 'low_hit_pct'), 'the target zone raises nothing');
});

test('POST /api/coach/fix applies the Smart Swing Gate and the missed-swing penalty in one click', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-gatefix-'));
  try {
    const settingsFile = path.join(dir, 'settings.json');
    const rewardsFile = path.join(dir, 'rewards.json');
    const s = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));
    s.combat.smart_swing_gate = false;
    fs.writeFileSync(settingsFile, JSON.stringify(s));
    fs.writeFileSync(rewardsFile, JSON.stringify({ ...DEFAULT_REWARDS, missed_swing_penalty: -0.05 }));
    fs.mkdirSync(path.join(dir, 'models'));
    const pushed = [];
    const manager = { mode: 'selfplay', arenas: [], coach: new Coach(), push: (m) => (pushed.push(m), true) };
    const cfg = { ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), viewer: { enabled: false, port: 0, ws_port: 0 } };
    const liveCombat = cfg.combat;
    const v = new Viewer(cfg, manager, { settingsFile, rewardsFile, share: { pinHint: null }, access: { pin: '0000' }, models: new Models(cfg, path.join(dir, 'models')) });
    for (let k = 0; k < 20; k++) round(manager.coach, 200, 10, 2);
    assert.ok(v.coachState().findings.some((f) => f.id === 'low_hit_pct'));
    const r = await v._post('/api/coach/fix', { id: 'low_hit_pct' }, {});
    assert.match(r.message, /config\/rewards\.json and config\/settings\.json/);
    assert.strictEqual(JSON.parse(fs.readFileSync(rewardsFile, 'utf8')).missed_swing_penalty, -0.18);
    assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).combat.smart_swing_gate, true);
    assert.strictEqual(liveCombat.smart_swing_gate, true, 'applied live to the shared combat config the fighters read');
    assert.deepStrictEqual(pushed.pop(), { type: 'settings', source: 'coach' });
    assert.strictEqual(manager.coach.metrics().engagements, 0, 're-measured from scratch');
    // the live HIT % / HITS/MIN card
    const arena = [{ index: 1 }];
    for (let t = 0; t < 1200; t++) v.recordStats(arena, [{ ready: true, red: [{ ready: true, events: { swing: t < 10, hit: t < 6 } }], blue: [] }]);
    const hit = v.hitStats();
    assert.strictEqual(hit.pct, 0.6);
    assert.strictEqual(hit.per_min, 6, '6 hits in 1200 steps = 1 game minute');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the dashboard shows Hits/min on the Hit % card and in the Coach, and the close_engagement breakdown row', () => {
  const html = require('../../bot/ui/page');
  const app = fs.readFileSync(path.join(__dirname, '..', '..', 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(app, /hits\/min/);
  assert.match(app, /chip\('Hits\/min'/);
  assert.match(html, /data-rb="close_engagement"/);
});
