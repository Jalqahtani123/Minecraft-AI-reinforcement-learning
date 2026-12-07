'use strict';

// Detects the human PvP techniques the reward system pays for. Pure (time is passed in),
// so every rule is unit-tested offline.
//   W-tap / S-tap   sprint hit -> release W (or tap S) within tap_window -> next sprint hit
//                   within combo_window = sprint-reset combo
//   Sprint-crit     crit hit (falling, off the ground) within sprint_memory of sprinting
//   Jump-reset      jump on the ground within jump_reset window after taking damage
//   Hit-select      no swing for bait_ms before the enemy whiffs, then a hit within counter_ms
//   Strafe switch   A <-> D direction change near an enemy after holding a side >= min_hold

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
  }

  /** Per tick, with the decoded controls. Returns {jump_reset, strafe_switch}. */
  onControls(now, d, ctx = {}) {
    const c = this.c;
    const ev = { jump_reset: false, strafe_switch: false };
    if (d.sprint && d.forward) this.lastSprintAt = now;
    if (this.lastHitSprinting && !this.tapped && now - this.lastHitAt <= c.tap_window_ms && (!d.forward || d.back)) {
      this.tapped = true; // W released or S tapped right after a sprint hit
    }
    if (this.jumpResetOpen && d.jump && ctx.onGround) {
      if (now - this.lastDamageAt <= c.jump_reset_ms) ev.jump_reset = true;
      this.jumpResetOpen = false;
    } else if (this.jumpResetOpen && now - this.lastDamageAt > c.jump_reset_ms) {
      this.jumpResetOpen = false;
    }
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

  /** A melee hit landed. ctx: {sprinting, crit}. Returns {w_tap_combo, sprint_crit, hit_select}. */
  onHit(now, ctx = {}) {
    const c = this.c;
    const ev = {
      w_tap_combo: !!(this.tapped && ctx.sprinting && now - this.lastHitAt <= c.combo_window_ms),
      sprint_crit: !!(ctx.crit && now - this.lastSprintAt <= c.sprint_memory_ms),
      hit_select:
        now - this.lastEnemyMissAt <= c.counter_ms && this.prevSwingAt <= this.lastEnemyMissAt - c.bait_ms,
    };
    if (ev.hit_select) this.lastEnemyMissAt = -Infinity; // one counter per bait
    this.lastHitAt = now;
    this.lastHitSprinting = !!ctx.sprinting;
    this.tapped = false;
    return ev;
  }

  onDamage(now) {
    this.lastDamageAt = now;
    this.jumpResetOpen = true;
  }

  /** The nearest enemy swung and missed while `dist` blocks away. */
  onEnemyMiss(now, dist) {
    if (dist <= 4.5) this.lastEnemyMissAt = now;
  }
}

/**
 * Vanilla critical hit: falling (vy below crit_fall_vy, default -0.08 blocks/tick), off the ground,
 * with some fall distance. Vanilla also needs sprint off at the moment of the hit (agent.js handles it).
 */
function isCrit(state, critFallVy = -0.08) {
  return !state.onGround && state.vy < critFallVy && state.fallDist > 0;
}

/** Default of combat.min_attack_cooldown: vanilla 1.9+ crits, sprint knockback and sweeps need an attack charge above 0.9. */
const MIN_SWING_CHARGE = 0.9;

/** 1.9+ cooldown discipline: a swing before the weapon is >= min_attack_cooldown (0.90) charged is spam. */
function isEarlySwing(cooldownProgress, minCooldown = MIN_SWING_CHARGE) {
  return cooldownProgress < minCooldown;
}

module.exports = { Mechanics, isCrit, isEarlySwing, MIN_SWING_CHARGE };
