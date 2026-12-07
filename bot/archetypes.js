'use strict';

// The 8 scripted "pro" archetypes of the LEARN 6/6 Pro League (and the 50-Match Pro Gauntlet).
// Each one is a hand-written 1.21.11 PvP style the learner must beat, played by a Blue arena bot in place of the
// neural opponent. A controller returns the same controls object as obs.decodeAction, so it goes through the very
// same Agent.act pipeline (humanised aim, sprint-reset engine, crit assist, reach test, cooldown) as a network.
//
//   Pro_WTap_Rusher         sprints in, swings fully charged, W-taps after every hit to keep sprint knockback.
//   Pro_HitSelect_Baiter    hovers at 3.05 blocks with micro-feints, only swings after a whiff / on the enemy's cooldown
//                           or when the enemy steps into its range.
//   Pro_Crit_JumpReset      jumps in for falling crits (vy < -0.08) and jump-resets the knockback it takes.
//   Pro_Strafe_Mixup        A/D switches every 350-900 ms at 2.8-3.0 blocks, hard to track.
//   Pro_Shield_Axe_Breaker  blocks while its sword recharges; axe-swaps to stun a raised shield, then back to the sword.
//   Pro_Aggro_Punisher      cuts off anyone holding S with a diagonal sprint (forward + strafe toward where they run).
//   Pro_Utility_Duelist     pearls in from far, wind charges at mid range, eats a golden apple out of range (kit items only).
//   Pro_Adaptive_Hybrid     baits when ahead on health, rushes when behind.
//
// Pure logic on top of an Agent-like object (entity(), cooldownProgress(), ...), so it is unit-tested without a server.

const { geometry, clamp, neutralControls, localVelocity, RAD2DEG } = require('./obs');

const REACH = 3.0;
const AIMED_RAD = 0.2; // ~11 degrees: close enough for the eye ray to hit at melee range

const ARCHETYPES = [
  { id: 'Pro_WTap_Rusher', label: 'W-Tap Rusher', about: 'Sprints in, full-charge hits, W-taps after every hit to keep knockback.' },
  { id: 'Pro_HitSelect_Baiter', label: 'Hit-Select Baiter', about: 'Hovers at 3.05 blocks with micro-feints; punishes whiffs and cooldowns.' },
  { id: 'Pro_Crit_JumpReset', label: 'Crit & Jump-Reset', about: 'Falling crits from jumps; jump-resets the knockback it takes.' },
  { id: 'Pro_Strafe_Mixup', label: 'Strafe Mix-up', about: 'A/D switches every 350-900 ms at 2.8-3.0 blocks.' },
  { id: 'Pro_Shield_Axe_Breaker', label: 'Shield & Axe Breaker', about: 'Blocks between swings; axe-swaps to stun shields, back to the sword.' },
  { id: 'Pro_Aggro_Punisher', label: 'Aggro Punisher', about: 'Cuts off retreating (S-holding) players diagonally.' },
  { id: 'Pro_Utility_Duelist', label: 'Utility Duelist', about: 'Pearls, wind charges and golden apples when the kit has them.' },
  { id: 'Pro_Adaptive_Hybrid', label: 'Adaptive Hybrid', about: 'Baiter when ahead on health, rusher when behind.' },
];
const ARCHETYPE_IDS = ARCHETYPES.map((a) => a.id);

/** Small seedable PRNG (mulberry32) so a gauntlet can be replayed; defaults to Math.random. */
function makeRng(seed) {
  if (seed === undefined || seed === null) return Math.random;
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const call = (fn, fallback) => {
  try {
    const v = fn();
    return v === undefined || v === null || Number.isNaN(v) ? fallback : v;
  } catch (_) {
    return fallback;
  }
};

class Archetype {
  constructor(id, opts = {}) {
    this.id = id;
    this.rng = opts.rng || makeRng(opts.seed);
    this.reset();
  }

  rand(a, b) {
    return a + this.rng() * (b - a);
  }

  reset() {
    this.prevTarget = null;
    this.prevDist = null;
    this.tap = 0; // W-tap ticks left
    this.back = 0; // S-tap ticks left
    this.strafeDir = this.rng() < 0.5 ? 'left' : 'right';
    this.strafeUntil = 0;
    this.feint = 0;
    this.nextFeintAt = 0;
    this.retreatTicks = 0;
    this.lastItemAt = -Infinity;
    this.wasHurtAt = -Infinity;
    this.sub = null;
  }

  /** What the controller knows this tick (only what is also visible about a human opponent, plus own state). */
  sense(agent, target, now) {
    const me = agent.entity();
    if (!me || !target || !target.position) return null;
    const g = geometry({ pos: me.position, yaw: me.yaw, pitch: me.pitch }, target.position);
    const tp = target.position;
    const tv = this.prevTarget ? { x: tp.x - this.prevTarget.x, z: tp.z - this.prevTarget.z } : { x: 0, z: 0 };
    this.prevTarget = { x: tp.x, z: tp.z };
    const closing = this.prevDist === null ? 0 : this.prevDist - g.dist;
    this.prevDist = g.dist;
    // the target's own motion seen from here: forward > 0 = moving away from us, right > 0 = sliding to our right
    const lv = localVelocity(tv, me.yaw);
    const retreating = lv.forward > 0.03 && closing < -0.02;
    this.retreatTicks = retreating ? this.retreatTicks + 1 : 0;
    const hurtAt = call(() => agent.lastHurtAt, -Infinity);
    return {
      me,
      g,
      lv,
      closing,
      now,
      hp: call(() => agent.bot.health, 20),
      thp: call(() => agent.targetHp(target), 20),
      charge: call(() => agent.cooldownProgress(), 1),
      tcharge: call(() => agent.targetCharge(target, now), 1),
      whiffed: call(() => agent.targetMissedRecently(target, now), 0) > 0,
      tBlocking: !!call(() => agent.targetBlocking(target), false),
      tShieldCd: call(() => agent.targetShieldCd(target), 0),
      onGround: !!me.onGround,
      vy: me.velocity ? me.velocity.y : 0,
      hurt: now - hurtAt < 120,
      aimed: Math.abs(g.relYaw) < AIMED_RAD && Math.abs(g.pitchErr) < 0.6,
      has: (k) => !!call(() => agent.has(k), false),
      shield: !!call(() => agent.hasShield(), false),
    };
  }

  /** Track the chest with a small velocity lead (positive dyaw turns left in mineflayer). */
  aim(c, s) {
    const lead = -Math.atan2(s.lv.right * 2, Math.max(s.g.dist, 1)) * RAD2DEG;
    c.dyawDeg = clamp(s.g.relYaw * RAD2DEG + lead, -30, 30);
    c.dpitchDeg = clamp(s.g.pitchErr * RAD2DEG, -15, 15);
  }

  strafe(c, s, minMs, maxMs) {
    if (s.now >= this.strafeUntil) {
      this.strafeDir = this.strafeDir === 'left' ? 'right' : 'left';
      this.strafeUntil = s.now + this.rand(minMs, maxMs);
    }
    c[this.strafeDir] = true;
  }

  swing(c, s, minCharge = 0.95, reach = REACH) {
    if (s.g.dist3d <= reach + 0.1 && s.aimed && s.charge >= minCharge) {
      c.attack = true;
      return true;
    }
    return false;
  }

  /** The shared W-tap rush: sprint in, full-charge swing, let go of W for 1-2 ticks after it. */
  rush(c, s) {
    if (s.g.dist > 2.4) {
      c.forward = true;
      c.sprint = true;
    }
    if (s.g.dist < 4) this.strafe(c, s, 500, 1000);
    if (this.swing(c, s, 0.95)) this.tap = 1 + (this.rng() < 0.5 ? 1 : 0);
    if (this.tap > 0 && !c.attack) {
      this.tap--;
      c.forward = false;
      c.sprint = false;
    }
  }

  /** The shared hit-select bait: hold 2.9-3.2 blocks, feint, swing only on an opening. */
  bait(c, s) {
    const d = s.g.dist;
    if (d > 4.5) {
      c.forward = true;
      c.sprint = true;
    } else if (d > 3.2) c.forward = true;
    else if (d < 2.9) c.back = true;
    else if (s.now >= this.nextFeintAt) {
      this.feint = 1 + Math.floor(this.rng() * 2); // a 1-2 tick step in or out
      this.feintDir = this.rng() < 0.5 ? 'forward' : 'back';
      this.nextFeintAt = s.now + this.rand(300, 600);
    }
    if (this.feint > 0) {
      this.feint--;
      c.forward = this.feintDir === 'forward';
      c.back = this.feintDir === 'back';
    }
    if (d < 4) this.strafe(c, s, 400, 900);
    const opening = s.whiffed || s.tcharge < 0.6 || s.closing > 0.05;
    if (opening && this.swing(c, s, 0.95, 3.05)) this.back = 2;
    if (this.back > 0 && !c.attack) {
      this.back--;
      c.back = true;
      c.forward = false;
    }
  }

  next(agent, target, now = Date.now()) {
    const c = neutralControls();
    const s = this.sense(agent, target, now);
    if (!s) return c;
    this.aim(c, s);
    this.decide(c, s);
    if (c.forward) c.back = false;
    if (c.left && c.right) c.right = false;
    return c;
  }

  decide(c, s) {
    this.rush(c, s);
  }

  /** Small read-out for the dashboard (the sub-style of the hybrid). */
  describe() {
    return this.sub ? `${this.id} (${this.sub})` : this.id;
  }
}

class WTapRusher extends Archetype {}

class HitSelectBaiter extends Archetype {
  decide(c, s) {
    this.bait(c, s);
  }
}

class CritJumpReset extends Archetype {
  decide(c, s) {
    const d = s.g.dist;
    if (d > 2.6) {
      c.forward = true;
      c.sprint = d > 3.4;
    }
    // jump-reset: jump the tick knockback lands, while still on the ground
    if (s.hurt && s.onGround && s.now - this.wasHurtAt > 400) {
      c.jump = true;
      this.wasHurtAt = s.now;
    } else if (s.onGround && d <= 3.4 && d > 1.5 && s.charge >= 0.9) c.jump = true; // crit setup
    // swing only on the way down (the agent's crit assist also waits for the fall)
    if (!s.onGround && s.vy < -0.08) this.swing(c, s, 0.9);
    else if (s.onGround && s.charge >= 1 && d <= 2.2) this.swing(c, s, 1); // too close to jump in: take the plain hit
    if (d < 3.5) this.strafe(c, s, 600, 1200);
  }
}

class StrafeMixup extends Archetype {
  decide(c, s) {
    const d = s.g.dist;
    if (d > 4) {
      c.forward = true;
      c.sprint = true;
    } else if (d > 3.0) c.forward = true;
    else if (d < 2.6) c.back = true;
    this.strafe(c, s, 350, 900);
    this.swing(c, s, 0.92);
  }
}

class ShieldAxeBreaker extends Archetype {
  decide(c, s) {
    const d = s.g.dist;
    const axe = s.has('axe');
    if (s.tBlocking && axe) {
      c.item = 2; // axe out: any hit on a raised shield stuns it
      c.forward = d > 2.6;
      this.swing(c, s, 0.5);
      this.axed = true;
      return;
    }
    if (this.axed && (s.tShieldCd > 0 || !s.tBlocking)) {
      c.item = 1; // back to the sword for the damage
      this.axed = false;
    }
    if (d > 3.0) {
      c.forward = true;
      c.sprint = d > 4;
    }
    if (d < 4) this.strafe(c, s, 500, 1100);
    if (!this.swing(c, s, 0.95)) c.block = s.shield && d < 3.6 && s.charge < 0.8; // shield up while recharging
  }
}

class AggroPunisher extends Archetype {
  decide(c, s) {
    if (this.retreatTicks >= 2) {
      // they hold S: sprint diagonally toward where they are sliding to cut the angle off
      c.forward = true;
      c.sprint = true;
      if (s.lv.right > 0.02) c.right = true;
      else if (s.lv.right < -0.02) c.left = true;
      else this.strafe(c, s, 300, 600);
      c.jump = s.g.dist > 4 && s.onGround; // sprint-jump to close a long gap
      this.swing(c, s, 0.9);
      return;
    }
    this.rush(c, s);
  }
}

class UtilityDuelist extends Archetype {
  decide(c, s) {
    const d = s.g.dist;
    const ready = s.now - this.lastItemAt > 2500;
    if (ready && d > 10 && s.has('ender_pearl')) {
      c.item = 5;
      c.dpitchDeg = clamp(s.g.pitchErr * RAD2DEG + 12, -15, 15); // lob it a little
      this.lastItemAt = s.now;
      return;
    }
    if (ready && s.hp < 10 && d > 6 && s.has('golden_apple')) {
      c.item = 7;
      c.back = true;
      this.lastItemAt = s.now;
      return;
    }
    if (ready && d > 4 && d < 8 && s.has('wind_charge') && this.rng() < 0.15) {
      c.item = 4;
      this.lastItemAt = s.now;
    }
    this.rush(c, s);
  }
}

class AdaptiveHybrid extends Archetype {
  decide(c, s) {
    if (s.hp > s.thp + 2) {
      this.sub = 'baiter';
      this.bait(c, s);
    } else {
      this.sub = 'rusher';
      this.rush(c, s);
    }
  }
}

const CLASSES = {
  Pro_WTap_Rusher: WTapRusher,
  Pro_HitSelect_Baiter: HitSelectBaiter,
  Pro_Crit_JumpReset: CritJumpReset,
  Pro_Strafe_Mixup: StrafeMixup,
  Pro_Shield_Axe_Breaker: ShieldAxeBreaker,
  Pro_Aggro_Punisher: AggroPunisher,
  Pro_Utility_Duelist: UtilityDuelist,
  Pro_Adaptive_Hybrid: AdaptiveHybrid,
};

const isArchetype = (id) => Object.prototype.hasOwnProperty.call(CLASSES, id);

/** A fresh controller for one Blue bot; `opts.seed` makes its random choices repeatable. */
function createArchetype(id, opts = {}) {
  if (!isArchetype(id)) throw new Error(`unknown archetype "${id}" (${ARCHETYPE_IDS.join(', ')})`);
  return new CLASSES[id](id, opts);
}

module.exports = { ARCHETYPES, ARCHETYPE_IDS, createArchetype, isArchetype, makeRng };
