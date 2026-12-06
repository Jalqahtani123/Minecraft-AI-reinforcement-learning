'use strict';

// Human-like mouse model for every bot (`humanize_aim` in config/settings.json).
//  1. Mouse acceleration: the turn speed eases toward the policy's requested delta instead of
//     jumping there, and any single-tick snap is clamped.
//  2. Sensitivity GCD: vanilla turns the camera by multiples of  f^3 * 1.2  degrees per mouse
//     count, f = sensitivity * 0.6 + 0.2. Deltas are quantised to that grid (the rounding
//     remainder is carried over so slow tracking is not lost) - rotation-pattern anti-cheats
//     look exactly for deltas that are not on this grid.

function gcdDegrees(sensitivity) {
  const f = sensitivity * 0.6 + 0.2;
  return f * f * f * 1.2;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

class HumanAim {
  constructor(cfg = {}, enabled = true) {
    this.configure(cfg, enabled);
    this.reset();
  }

  /** (Re)read the tuning values; also used by the dashboard's live combat tuning (no reset of the carried rotation). */
  configure(cfg = {}, enabled = true) {
    this.enabled = enabled;
    this.sens = cfg.sensitivity ?? 0.5;
    this.accel = cfg.acceleration ?? 0.55;
    this.maxYaw = cfg.max_yaw_snap_deg ?? 35;
    this.maxPitch = cfg.max_pitch_snap_deg ?? 25;
    this.gcd = gcdDegrees(this.sens);
  }

  reset() {
    this.vYaw = 0;
    this.vPitch = 0;
    this.restYaw = 0;
    this.restPitch = 0;
  }

  _quantise(value, restKey) {
    const total = value + this[restKey];
    const q = Math.round(total / this.gcd) * this.gcd;
    this[restKey] = total - q;
    return q;
  }

  /** Requested per-tick deltas in degrees -> the deltas actually applied (degrees). */
  step(dyawDeg, dpitchDeg) {
    if (!this.enabled) return { dyaw: dyawDeg, dpitch: dpitchDeg };
    this.vYaw += this.accel * (dyawDeg - this.vYaw);
    this.vPitch += this.accel * (dpitchDeg - this.vPitch);
    this.vYaw = clamp(this.vYaw, -this.maxYaw, this.maxYaw);
    this.vPitch = clamp(this.vPitch, -this.maxPitch, this.maxPitch);
    return { dyaw: this._quantise(this.vYaw, 'restYaw'), dpitch: this._quantise(this.vPitch, 'restPitch') };
  }
}

/** True when `deltaDeg` is (within float error) a whole number of sensitivity steps. */
function onGcdGrid(deltaDeg, sensitivity, eps = 1e-6) {
  const g = gcdDegrees(sensitivity);
  const n = deltaDeg / g;
  return Math.abs(n - Math.round(n)) < eps * Math.max(1, Math.abs(n));
}

module.exports = { HumanAim, gcdDegrees, onGcdGrid };
