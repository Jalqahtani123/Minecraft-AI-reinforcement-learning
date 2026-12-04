'use strict';

// Curriculum stage 3 opponent: an imperfect scripted fighter that already uses some human
// techniques (strafe switching, W-taps after hits, shield blocks, low-HP apples).

const { geometry, clamp, neutralControls, RAD2DEG } = require('./obs');

const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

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

module.exports = { ScriptedFighter };
