'use strict';

// Scripted practice target for the first curriculum stages. Never attacks; stands, strafes or jumps.

const { neutralControls } = require('./obs');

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

module.exports = { Mannequin, VARIANTS };
