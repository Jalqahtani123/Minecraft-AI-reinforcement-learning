'use strict';

// Detects the human PvP techniques the reward system pays for. Pure (time is passed in),
// so every rule is unit-tested offline.
//   W-tap / S-tap   sprint hit -> release W (or tap S) within tap_window -> next sprint hit
//                   within combo_window = sprint-reset combo
//   Sprint-crit     crit hit (falling, off the ground) within sprint_memory of sprinting
//   Jump-reset      jump on the ground within jump_reset window after taking damage
//   Hit-select      no swing for bait_ms before the enemy whiffs, then a hit within counter_ms
//   Strafe switch   A <-> D direction change near an enemy after holding a side >= min_hold
//   Combo chain     hits landed within combo_chain_ms (1.25 s) of each other without taking damage: 2nd, 3rd, 4th+ hit
//   Forward press.  after landing a hit: W again (no S held for retreat_ticks) within pressure_window_ms, inside
//                   pressure_blocks (3.2) or closing the gap = pressure,
//                   S held for retreat_ticks instead = retreat (analytics for the Combat Coach)
//   Empty jump      a jump from the ground that is neither a jump-reset nor followed by a falling crit within
//                   crit_jump_window_ms (0.65 s) while engaged (<= engage_blocks), or any jump out of range that is not a
//                   sprint-jump that closes the gap

const DEFAULTS = {
  tap_window_ms: 300,
  combo_window_ms: 1200,
  sprint_memory_ms: 600,
  jump_reset_ms: 100, // 2 ticks
  bait_ms: 250,
  counter_ms: 600,
  strafe_min_hold_ms: 150,
  strafe_reward_cooldown_ms: 500,
  strafe_near_blocks: 4.5,
  combo_chain_ms: 1250,
  pressure_window_ms: 600,
  pressure_blocks: 3.2,
  retreat_ticks: 3,
  crit_jump_window_ms: 650,
  engage_blocks: 4.5,
};

class Mechanics {
  constructor(cfg = {}) {
    this.c = { ...DEFAULTS, ...cfg };
    this.reset();
  }

  reset() {
    this.lastHitAt = -Infinity;
    this.lastHitSprinting = false;
    this.tapped = false;
    this.lastSprintAt = -Infinity;
    this.lastDamageAt = -Infinity;
    this.jumpResetOpen = false;
    this.lastSwingAt = -Infinity;
    this.prevSwingAt = -Infinity;
    this.lastEnemyMissAt = -Infinity;
    this.strafeDir = 0;
    this.strafeSince = 0;
    this.lastStrafeRewardAt = -Infinity;
    this.combo = 0; // hits in the current chain
    this.pressure = null; // {at, back} open after a landed hit
    this.jumpEval = null; // {at}: an engaged jump waiting for its falling crit
    this.prevDist = Infinity;
    this.lastJumpAt = -Infinity;
  }

  /** Per tick, with the decoded controls. ctx: {onGround, dist, latencyMs}.
   *  Returns {jump_reset, strafe_switch, forward_pressure, retreat, empty_jump}. */
  onControls(now, d, ctx = {}) {
    const c = this.c;
    const ev = { jump_reset: false, strafe_switch: false, forward_pressure: false, retreat: false, empty_jump: false };
    const dist = ctx.dist ?? Infinity;
    // the policy reacts through its simulated ping (reaction_delay_ticks): the jump-reset window grows by that latency
    const resetMs = c.jump_reset_ms + Math.max(0, ctx.latencyMs || 0);
    if (d.sprint && d.forward) this.lastSprintAt = now;
    if (this.lastHitSprinting && !this.tapped && now - this.lastHitAt <= c.tap_window_ms && (!d.forward || d.back)) {
      this.tapped = true; // W released or S tapped right after a sprint hit
    }
    if (this.jumpResetOpen && d.jump && ctx.onGround) {
      if (now - this.lastDamageAt <= resetMs) ev.jump_reset = true;
      this.jumpResetOpen = false;
    } else if (this.jumpResetOpen && now - this.lastDamageAt > resetMs) {
      this.jumpResetOpen = false;
    }
    // forward pressure vs retreat after our own hit (once per hit)
    const p = this.pressure;
    if (p) {
      if (now - p.at > c.pressure_window_ms) this.pressure = null;
      else if (d.back && !d.forward) {
        p.back += 1;
        if (p.back >= c.retreat_ticks) {
          ev.retreat = true;
          this.pressure = null;
        }
      } else if (d.forward && !d.back && now > p.at && (!Number.isFinite(dist) || dist <= c.pressure_blocks || this.prevDist - dist >= 0.04)) {
        ev.forward_pressure = true; // W again after the hit, inside 3.2 blocks or closing the knockback gap
        this.pressure = null;
      }
    }
    // empty jumps: every jump from the ground must be a jump-reset, a crit set-up in range, or a sprint-jump closing the gap
    const closing = Number.isFinite(dist) && Number.isFinite(this.prevDist) && this.prevDist - dist >= 0.04;
    if (this.jumpEval && now - this.jumpEval.at > c.crit_jump_window_ms) {
      ev.empty_jump = true; // jumped in range but no falling crit followed
      this.jumpEval = null;
    }
    if (d.jump && ctx.onGround && now - this.lastJumpAt >= 200) {
      this.lastJumpAt = now;
      if (!ev.jump_reset) {
        if (dist <= c.engage_blocks) this.jumpEval = { at: now };
        else if (!(d.sprint && d.forward && closing)) ev.empty_jump = true;
      }
    }
    this.prevDist = dist;
    const dir = d.left ? -1 : d.right ? 1 : 0;
    if (dir !== this.strafeDir) {
      const near = (ctx.dist ?? Infinity) <= c.strafe_near_blocks;
      if (
        dir !== 0 &&
        this.strafeDir !== 0 &&
        near &&
        now - this.strafeSince >= c.strafe_min_hold_ms &&
        now - this.lastStrafeRewardAt >= c.strafe_reward_cooldown_ms
      ) {
        ev.strafe_switch = true;
        this.lastStrafeRewardAt = now;
      }
      this.strafeDir = dir;
      this.strafeSince = now;
    }
    return ev;
  }

  onSwing(now) {
    this.prevSwingAt = this.lastSwingAt;
    this.lastSwingAt = now;
  }

  /** A melee hit landed. ctx: {sprinting, crit}. Returns {w_tap_combo, sprint_crit, hit_select, combo}. */
  onHit(now, ctx = {}) {
    const c = this.c;
    this.combo = now - this.lastHitAt <= c.combo_chain_ms && this.lastHitAt > this.lastDamageAt ? this.combo + 1 : 1;
    const ev = {
      w_tap_combo: !!(this.tapped && ctx.sprinting && now - this.lastHitAt <= c.combo_window_ms),
      sprint_crit: !!(ctx.crit && now - this.lastSprintAt <= c.sprint_memory_ms),
      hit_select:
        now - this.lastEnemyMissAt <= c.counter_ms && this.prevSwingAt <= this.lastEnemyMissAt - c.bait_ms,
      combo: this.combo,
    };
    if (ev.hit_select) this.lastEnemyMissAt = -Infinity; // one counter per bait
    if (ctx.crit) this.jumpEval = null; // the jump paid off
    this.pressure = { at: now, back: 0 };
    this.lastHitAt = now;
    this.lastHitSprinting = !!ctx.sprinting;
    this.tapped = false;
    return ev;
  }

  onDamage(now) {
    this.lastDamageAt = now;
    this.jumpResetOpen = true;
    this.combo = 0; // taking a hit breaks the chain
  }

  /** The nearest enemy swung and missed while `dist` blocks away. */
  onEnemyMiss(now, dist) {
    if (dist <= 4.5) this.lastEnemyMissAt = now;
  }
}

/**
 * Vanilla critical hit: falling (vy strictly below crit_fall_vy, default -0.08 blocks/tick: never while rising), off the
 * ground, out of water, with some fall distance and an attack charge of at least `minCharge` (0.90). Vanilla also needs
 * sprint off at the moment of the hit (agent.js handles it). `state.charge` / `state.inWater` default to a full, dry swing.
 */
function isCrit(state, critFallVy = -0.08, minCharge = 0.9) {
  const charge = state.charge === undefined ? 1 : state.charge;
  return !state.onGround && !state.inWater && state.vy < critFallVy && state.fallDist > 0 && charge >= minCharge;
}

/** Crit timing assist: the brain asked to swing while airborne but still rising (or at the apex): hold the swing until falling. */
function shouldHoldForCrit(state, critFallVy = -0.08, minCharge = 0.9) {
  const charge = state.charge === undefined ? 1 : state.charge;
  return !state.onGround && !state.inWater && state.vy >= critFallVy && charge >= minCharge;
}

/** Default of combat.min_attack_cooldown: vanilla 1.9+ crits, sprint knockback and sweeps need an attack charge above 0.9. */
const MIN_SWING_CHARGE = 0.9;

/** 1.9+ cooldown discipline: a swing before the weapon is >= min_attack_cooldown (0.90) charged is spam. */
function isEarlySwing(cooldownProgress, minCooldown = MIN_SWING_CHARGE) {
  return cooldownProgress < minCooldown;
}

/**
 * Smart Swing Gate (combat.smart_swing_gate, default on): a melee click only becomes a swing when it can land, so the weapon
 * keeps its full charge for the tick the enemy steps into reach instead of being reset by an air swing 5-12 blocks away.
 *   out_of_reach  the enemy is farther than combat.max_swing_reach (3.15 blocks), measured now and one tick ahead (both
 *                 players' velocity: a sprinting closer is allowed to swing on the tick it arrives)
 *   off_aim       the crosshair is more than the effective cone off the enemy's hitbox capsule, sideways or up / down. The cone
 *                 is combat.swing_aim_cone_deg (20) at >= 2.2 blocks and widens linearly to cone + 16 (36) at 0.6 blocks
 *                 (`effectiveCone`): two brains circle-strafing at point-blank range cross 20 degrees in a single tick.
 *   charging      the attack charge is below combat.min_attack_charge (0.90), unless the swing breaks a raised shield with an axe,
 *                 or (close-range charge grace) the enemy is closer than 2.0 blocks and the crosshair has been on its hitbox
 *                 for >= 2 consecutive ticks: then 0.85 is enough, so point-blank trades never freeze in a charge-hold loop.
 * Inside reach, on aim and charged, every click swings at once: a full-charge sword hit every ~0.625 s, chained with the
 * W-tap sprint reset. state: {dist, leadDist, yawErrDeg, pitchErrDeg, charge, shieldBreak, onTargetTicks}. Pure: unit-tested,
 * mirrored by rl/swing_gate.py (a parity test keeps them equal).
 */
const SWING_GATE_DEFAULTS = { max_swing_reach: 3.15, swing_aim_cone_deg: 20, min_attack_charge: 0.9 }; // Anti-Miss Relentless Rush (config/settings.default.json)
const CLOSE_RANGE = { far: 2.2, near: 0.6, extra_deg: 16, grace_dist: 2.0, grace_ticks: 2, grace_charge: 0.85 };

/** The aim cone (degrees) the gate allows at `dist` blocks: `cone` at >= 2.2 blocks, + up to 16 degrees as it closes to 0.6. */
function effectiveCone(cone, dist) {
  const d = Number(dist);
  if (!Number.isFinite(d) || d >= CLOSE_RANGE.far) return cone;
  const t = Math.min(1, Math.max(0, (CLOSE_RANGE.far - d) / (CLOSE_RANGE.far - CLOSE_RANGE.near)));
  return cone + CLOSE_RANGE.extra_deg * t;
}

/** The minimum charge at this distance: combat.min_attack_charge, or 0.85 under the close-range charge grace. */
function effectiveMinCharge(minCharge, dist, onTargetTicks) {
  const graced = Number(dist) < CLOSE_RANGE.grace_dist && Number(onTargetTicks) >= CLOSE_RANGE.grace_ticks;
  return graced ? Math.min(minCharge, CLOSE_RANGE.grace_charge) : minCharge;
}

function swingGate(state, combat = {}) {
  if (!combat || combat.smart_swing_gate === false) return { allow: true, reason: null };
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
  const reach = num(combat.max_swing_reach, SWING_GATE_DEFAULTS.max_swing_reach);
  const cone = num(combat.swing_aim_cone_deg, SWING_GATE_DEFAULTS.swing_aim_cone_deg);
  const minCharge = num(combat.min_attack_charge, SWING_GATE_DEFAULTS.min_attack_charge);
  const dist = Math.min(num(state.dist, Infinity), num(state.leadDist, Infinity));
  if (!(dist <= reach)) return { allow: false, reason: 'out_of_reach' };
  const now = num(state.dist, dist); // the cone and the grace follow the distance of this tick
  const off = Math.max(Math.abs(num(state.yawErrDeg, 0)), Math.abs(num(state.pitchErrDeg, 0)));
  if (off > effectiveCone(cone, now)) return { allow: false, reason: 'off_aim' };
  const charge = num(state.charge, 1);
  if (charge < effectiveMinCharge(minCharge, now, num(state.onTargetTicks, 0)) && !state.shieldBreak) return { allow: false, reason: 'charging' };
  return { allow: true, reason: null };
}

// Simulated ping (combat.simulated_ping_ms, 0-120 ms): the agent's controls reach the server this many whole ticks late
// (50 ms per tick, rounded), on top of the observation-side reaction_delay_ticks. 0 = off (the Best Optimization default).
const PING_LIMITS = { min: 0, max: 120 };
function pingDelayTicks(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.round(Math.min(PING_LIMITS.max, v) / 50);
}

module.exports = { Mechanics, isCrit, shouldHoldForCrit, isEarlySwing, swingGate, effectiveCone, effectiveMinCharge, CLOSE_RANGE, SWING_GATE_DEFAULTS, MIN_SWING_CHARGE, pingDelayTicks, PING_LIMITS };
