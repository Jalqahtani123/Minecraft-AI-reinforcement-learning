'use strict';

// Stage 3 opponent: a simple, slightly imperfect scripted sword fighter.

const { geometry, clamp } = require('./obs');

const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

const neutral = () => ({
  forward: false,
  back: false,
  left: false,
  right: false,
  jump: false,
  sprint: false,
  attack: false,
  dyaw: 0,
  dpitch: 0,
  block: false,
  item: 0,
});

class ScriptedFighter {
  constructor() {
    this.reset();
  }

  reset() {
    this.dir = Math.random() < 0.5 ? 1 : -1;
    this.hold = randInt(6, 14);
  }

  /** Controls (same shape as obs.decodeAction) for `agent` fighting `target`. */
  next(agent, target) {
    const c = neutral();
    const me = agent.entity();
    if (!me || !target || !target.position) return c;
    const g = geometry({ pos: me.position, yaw: me.yaw, pitch: me.pitch }, target.position);
    if (Math.random() > 0.12) {
      c.dyaw = clamp(g.relYaw, -0.5, 0.5);
      c.dpitch = clamp(g.pitchErr, -0.3, 0.3);
    }
    if (g.dist > 3.0) {
      c.forward = true;
      c.sprint = g.dist > 4.5;
    } else if (g.dist < 2.0) {
      c.back = true;
    }
    if (--this.hold <= 0) {
      this.dir = -this.dir;
      this.hold = randInt(6, 14);
    }
    if (g.dist < 4.5) {
      if (this.dir > 0) c.left = true;
      else c.right = true;
    }
    c.jump = g.dist < 3.5 && Math.random() < 0.15;
    c.attack = g.dist <= 2.9 && Math.abs(g.relYaw) < 0.25 && agent.cooldownProgress() > 0.95;
    return c;
  }
}

module.exports = { ScriptedFighter, neutral };
