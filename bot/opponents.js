'use strict';

// Scripted opponents for the first curriculum stages.
//   Mannequin       practice target (stage 1-2): never attacks; stands, strafes or jumps.
//   SparPartner     LEARN 1/6 warm-up: faces and approaches the learner but never attacks.
//   ScriptedFighter imperfect fighter (stage 3) that already uses some human techniques (strafe switching, W-taps
//                   after hits, shield blocks, low-HP apples).
//   SparringNoise   anti-overfitting layer over the stage 3-6 scripted sparring bots (jump dummy, ScriptedFighter, pinned pro
//                   archetypes): randomized micro-strafes, variable sprint-reset timing, periodic hops and sudden direction
//                   reversals, so the learner cannot memorise one fixed rhythm.

const { geometry, clamp, neutralControls, RAD2DEG } = require('./obs');

const VARIANTS = ['stand', 'strafe', 'jump'];
/** Variants the arena accepts: the mannequin ones plus `spar`, the stage-1 warm-up partner (SparPartner). */
const ARENA_VARIANTS = [...VARIANTS, 'spar'];
const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

class Mannequin {
  constructor(variant = 'stand') {
    this.setVariant(variant);
  }

  setVariant(variant) {
    this.variant = VARIANTS.includes(variant) ? variant : 'stand';
    this.reset();
  }

  reset() {
    this.dir = Math.random() < 0.5 ? 'left' : 'right';
    this.hold = randInt(5, 12);
  }

  /** Controls for the next tick, same shape as obs.decodeAction output. */
  next() {
    const c = neutralControls();
    if (this.variant === 'strafe') {
      if (--this.hold <= 0) {
        this.dir = this.dir === 'left' ? 'right' : 'left';
        this.hold = randInt(8, 24);
      }
      c[this.dir] = true;
    } else if (this.variant === 'jump') {
      c.jump = true;
    }
    return c;
  }
}

class ScriptedFighter {
  constructor() {
    this.reset();
  }

  reset() {
    this.dir = Math.random() < 0.5 ? 1 : -1;
    this.hold = randInt(6, 14);
    this.tap = 0;
  }

  /** Controls for `agent` fighting `target` (an entity). */
  next(agent, target) {
    const c = neutralControls();
    const me = agent.entity();
    if (!me || !target || !target.position) return c;
    const g = geometry({ pos: me.position, yaw: me.yaw, pitch: me.pitch }, target.position);
    if (Math.random() > 0.15) {
      c.dyawDeg = clamp(g.relYaw * RAD2DEG, -30, 30);
      c.dpitchDeg = clamp(g.pitchErr * RAD2DEG, -15, 15);
    }
    if (g.dist > 3.0) {
      c.forward = true;
      c.sprint = true;
    } else if (g.dist < 2.0) {
      c.back = true;
    }
    if (this.tap > 0) {
      this.tap--; // W-tap: let go of W for a couple of ticks after a hit
      c.forward = false;
      c.sprint = false;
    }
    if (--this.hold <= 0) {
      this.dir = -this.dir;
      this.hold = randInt(6, 14);
    }
    if (g.dist < 4.5) {
      if (this.dir > 0) c.left = true;
      else c.right = true;
    }
    c.jump = g.dist < 3.5 && Math.random() < 0.12;
    c.attack = g.dist <= 3.0 && Math.abs(g.relYaw) < 0.2 && agent.cooldownProgress() > 0.92;
    if (c.attack && Math.random() < 0.6) this.tap = 2;
    c.block = !c.attack && g.dist < 3.5 && agent.hasShield() && Math.random() < 0.15;
    if ((agent.bot.health || 20) < 8 && agent.has('golden_apple') && g.dist > 4 && Math.random() < 0.3) c.item = 7;
    return c;
  }
}

/** LEARN 1/6 warm-up partner: turns to face the learner and walks up to sparring range, then stands its ground.
 *  It never swings, blocks, strafes or jumps, so Red always has a close, active target to track and hit. */
class SparPartner {
  reset() {} // stateless: nothing to forget between rounds

  next(agent, target) {
    const c = neutralControls();
    const me = agent.entity();
    if (!me || !target || !target.position) return c;
    const g = geometry({ pos: me.position, yaw: me.yaw, pitch: me.pitch }, target.position);
    c.dyawDeg = clamp(g.relYaw * RAD2DEG, -30, 30);
    c.dpitchDeg = clamp(g.pitchErr * RAD2DEG, -15, 15);
    if (g.dist > SPAR_RANGE) c.forward = true;
    return c;
  }
}
const SPAR_RANGE = 2.6;

/**
 * Anti-overfitting movement noise, laid over a scripted controller's controls for one tick (`apply` mutates and returns them).
 *   micro-strafe   a 1-3 tick A or D tap every 8-30 ticks (0.4-1.5 s)
 *   sprint reset   after a swing, W (and sprint) is released for a random 1-4 ticks (70 % of hits), not a fixed 2
 *   hop            a jump every 24-70 ticks (1.2-3.5 s)
 *   reversal       every 40-140 ticks the strafe direction flips and forward becomes a short back-step, for 3-6 ticks
 * Aim and clicks are left alone. `rng` (default Math.random) makes it repeatable in tests. Off for the Pro Gauntlet, the
 * Tournament and the fixed-seed stability benchmark (Manager sets Arena.sparringNoise per step).
 */
class SparringNoise {
  constructor(rng = Math.random) {
    this.rng = rng;
    this.reset();
  }

  int(a, b) {
    return a + Math.floor(this.rng() * (b - a + 1));
  }

  reset() {
    this.micro = 0;
    this.microDir = 'left';
    this.nextMicro = this.int(8, 30);
    this.nextHop = this.int(24, 70);
    this.reverse = 0;
    this.nextReverse = this.int(40, 140);
    this.wtap = 0;
    this.stats = { micro: 0, hop: 0, reverse: 0, wtap: 0 };
  }

  apply(c) {
    if (!c) return c;
    if (this.wtap > 0) { // variable sprint reset after the last swing
      this.wtap--;
      c.forward = false;
      c.sprint = false;
    }
    if (c.attack && this.rng() < 0.7) {
      this.wtap = this.int(1, 4);
      this.stats.wtap++;
    }
    if (this.micro <= 0 && --this.nextMicro <= 0) {
      this.micro = this.int(1, 3);
      this.microDir = this.rng() < 0.5 ? 'left' : 'right';
      this.nextMicro = this.int(8, 30);
      this.stats.micro++;
    }
    if (this.micro > 0) {
      this.micro--;
      c.left = this.microDir === 'left';
      c.right = this.microDir === 'right';
    }
    if (this.reverse <= 0 && --this.nextReverse <= 0) {
      this.reverse = this.int(3, 6);
      this.nextReverse = this.int(40, 140);
      this.stats.reverse++;
    }
    if (this.reverse > 0) {
      this.reverse--;
      const left = c.left;
      c.left = !!c.right;
      c.right = !!left;
      if (!c.left && !c.right) c[this.rng() < 0.5 ? 'left' : 'right'] = true;
      if (c.forward) {
        c.forward = false;
        c.sprint = false;
        c.back = true;
      }
    }
    if (--this.nextHop <= 0) {
      c.jump = true;
      this.nextHop = this.int(24, 70);
      this.stats.hop++;
    }
    return c;
  }
}

/** Blue controllers that get SparringNoise: the stage 3-6 scripted sparring bots (never the LEARN 1/6 partner or stage 2). */
function noisyController(mode, variant, blueCtrl) {
  if (blueCtrl) return blueCtrl.startsWith('Pro_') || blueCtrl === 'scripted' || blueCtrl === 'mannequin:jump';
  return (mode === 'scripted' && variant !== 'spar') || (mode === 'mannequin' && variant === 'jump');
}

module.exports = { Mannequin, ScriptedFighter, SparPartner, SparringNoise, noisyController, VARIANTS, ARENA_VARIANTS };
