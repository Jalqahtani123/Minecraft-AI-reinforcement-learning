'use strict';

// Scripted practice target for Mode A. Never attacks; just stands, strafes or jumps.

const VARIANTS = ['stand', 'strafe', 'jump'];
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

  /** Controls for the next step, same shape as obs.decodeAction output. */
  next() {
    const c = {
      forward: false,
      back: false,
      left: false,
      right: false,
      jump: false,
      sprint: false,
      attack: false,
      dyaw: 0,
      dpitch: 0,
    };
    if (this.variant === 'strafe') {
      if (--this.hold <= 0) {
        this.dir = this.dir === 'left' ? 'right' : 'left';
        this.hold = randInt(5, 12);
      }
      c[this.dir] = true;
    } else if (this.variant === 'jump') {
      c.jump = true;
    }
    return c;
  }
}

module.exports = { Mannequin, VARIANTS };
