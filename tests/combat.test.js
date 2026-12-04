'use strict';

// Human aim model (acceleration, snap clamp, GCD) and the PvP mechanics detectors.

const assert = require('assert');
const { load } = require('../bot/config');
const { HumanAim, gcdDegrees, onGcdGrid } = require('../bot/aim');
const { Mechanics, isCrit, isEarlySwing } = require('../bot/mechanics');

const cfg = load();
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

// ---- aim ------------------------------------------------------------------------------------
assert.strictEqual(cfg.humanize_aim, true);
assert.ok(near(gcdDegrees(0.5), Math.pow(0.5 * 0.6 + 0.2, 3) * 1.2), 'GCD = f^3 * 1.2');
assert.ok(near(gcdDegrees(0.5), 0.15));
assert.ok(near(gcdDegrees(1.0), 0.6144));

const aim = new HumanAim(cfg.aim, true);
const first = aim.step(10, 0);
assert.ok(first.dyaw > 0 && first.dyaw < 10, 'acceleration eases into a turn');
assert.ok(near(first.dyaw, 5.55, 0.15 / 2 + 1e-9), `~55 % of the request on tick 1 (got ${first.dyaw})`);
const second = aim.step(10, 0);
assert.ok(second.dyaw > first.dyaw, 'and keeps speeding up');
for (let i = 0; i < 50; i++) {
  const r = aim.step(Math.random() * 60 - 30, Math.random() * 24 - 12);
  assert.ok(onGcdGrid(r.dyaw, cfg.aim.sensitivity) && onGcdGrid(r.dpitch, cfg.aim.sensitivity), 'every delta sits on the sensitivity grid');
}
const snap = new HumanAim(cfg.aim, true);
for (let i = 0; i < 10; i++) {
  const r = snap.step(500, -500);
  assert.ok(Math.abs(r.dyaw) <= cfg.aim.max_yaw_snap_deg + gcdDegrees(0.5), `yaw snap clamped (got ${r.dyaw})`);
  assert.ok(Math.abs(r.dpitch) <= cfg.aim.max_pitch_snap_deg + gcdDegrees(0.5), `pitch snap clamped (got ${r.dpitch})`);
}
// Sub-GCD tracking is not lost: the rounding remainder is carried.
const slow = new HumanAim({ ...cfg.aim, acceleration: 1 }, true);
let total = 0;
for (let i = 0; i < 100; i++) total += slow.step(0.05, 0).dyaw;
assert.ok(Math.abs(total - 5) <= 0.15, `100 x 0.05 deg ~ 5 deg (got ${total})`);
assert.deepStrictEqual(new HumanAim(cfg.aim, false).step(7.3, -1.1), { dyaw: 7.3, dpitch: -1.1 }, 'humanize_aim false = raw deltas');

// ---- mechanics ------------------------------------------------------------------------------
const ctl = (o = {}) => ({ forward: false, back: false, left: false, right: false, jump: false, sprint: false, ...o });

// W-tap: sprint hit -> release W -> sprint hit again = combo
let m = new Mechanics(cfg.mechanics);
m.onControls(0, ctl({ forward: true, sprint: true }));
assert.ok(!m.onHit(10, { sprinting: true }).w_tap_combo, 'first hit is not a combo');
m.onControls(100, ctl({ forward: false }));
m.onControls(200, ctl({ forward: true, sprint: true }));
assert.ok(m.onHit(600, { sprinting: true }).w_tap_combo, 'W-tap combo');
// S-tap works too
m = new Mechanics(cfg.mechanics);
m.onHit(0, { sprinting: true });
m.onControls(50, ctl({ forward: true, back: true }));
assert.ok(m.onHit(500, { sprinting: true }).w_tap_combo, 'S-tap combo');
// holding W the whole time is no combo
m = new Mechanics(cfg.mechanics);
m.onHit(0, { sprinting: true });
m.onControls(100, ctl({ forward: true, sprint: true }));
assert.ok(!m.onHit(600, { sprinting: true }).w_tap_combo, 'no tap, no combo');

// Sprint-crit: crit within sprint memory
m = new Mechanics(cfg.mechanics);
m.onControls(0, ctl({ forward: true, sprint: true }));
assert.ok(m.onHit(300, { crit: true }).sprint_crit);
assert.ok(!m.onHit(2000, { crit: true }).sprint_crit, 'sprint too long ago');
assert.ok(!m.onHit(2100, { crit: false }).sprint_crit, 'not a crit');

// Jump-reset: jump within 2 ticks of taking a hit
m = new Mechanics(cfg.mechanics);
m.onDamage(1000);
assert.ok(m.onControls(1050, ctl({ jump: true }), { onGround: true }).jump_reset);
assert.ok(!m.onControls(1100, ctl({ jump: true }), { onGround: true }).jump_reset, 'one reset per hit');
m.onDamage(2000);
assert.ok(!m.onControls(2300, ctl({ jump: true }), { onGround: true }).jump_reset, 'too late');

// Hit-select: hold the swing while the enemy whiffs, then punish
m = new Mechanics(cfg.mechanics);
m.onSwing(0);
m.onEnemyMiss(1000, 3);
m.onSwing(1300);
assert.ok(m.onHit(1300, {}).hit_select);
m = new Mechanics(cfg.mechanics);
m.onSwing(900); // spam-clicking right before the whiff
m.onEnemyMiss(1000, 3);
m.onSwing(1300);
assert.ok(!m.onHit(1300, {}).hit_select, 'spam clicking is not hit-selecting');

// A/D strafe switching near an enemy
m = new Mechanics(cfg.mechanics);
m.onControls(0, ctl({ left: true }), { dist: 3 });
assert.ok(m.onControls(200, ctl({ right: true }), { dist: 3 }).strafe_switch);
assert.ok(!m.onControls(250, ctl({ left: true }), { dist: 3 }).strafe_switch, 'jitter does not count');
m = new Mechanics(cfg.mechanics);
m.onControls(0, ctl({ left: true }), { dist: 10 });
assert.ok(!m.onControls(400, ctl({ right: true }), { dist: 10 }).strafe_switch, 'only near an enemy');

// 1.9+ attack cooldown discipline and sprint-crits (config/settings.json combat.*)
assert.strictEqual(cfg.combat.min_attack_cooldown, 0.88);
assert.strictEqual(cfg.combat.crit_fall_vy, -0.08);
assert.ok(isEarlySwing(0.5) && isEarlySwing(0.879), 'swinging before 88% cooldown is spam');
assert.ok(!isEarlySwing(0.88) && !isEarlySwing(1), 'a charged swing is fine');
assert.ok(isCrit({ onGround: false, vy: -0.2, fallDist: 0.4 }), 'falling and airborne = crit');
assert.ok(!isCrit({ onGround: false, vy: -0.05, fallDist: 0.4 }), 'vy must be below -0.08');
assert.ok(!isCrit({ onGround: true, vy: -0.2, fallDist: 0.4 }), 'no crit on the ground');
assert.ok(!isCrit({ onGround: false, vy: 0.3, fallDist: 0 }), 'no crit while rising');

console.log('combat.test.js passed');
