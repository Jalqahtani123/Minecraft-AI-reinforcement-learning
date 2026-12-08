'use strict';

// Auto Arena Optimizer (the Auto toggle next to the Arenas dropdown; settings auto_optimize).
//
// Hill-climbs the number of ACTIVE arenas every `window_s` (15 s) on
//     EQT = learner steps/s x Valid_Hit_Factor
// where learner steps/s counts the ready Red bots stepped per second and Valid_Hit_Factor is the share of swings made at
// >= 0.90 attack charge (lag and tick jitter make swings land early, which is what the cooldown discipline punishes).
// More arenas raise steps/s until the PC (CPU, the PaperMC main thread, the trainer) saturates; past that point the
// timing degrades and EQT falls, so the climber turns around. Bounds: auto_optimize.min_arenas..max_arenas
// (default 2-60, both clamped to 1-60), never more than the arenas that are connected. Picking a number in the Arenas dropdown
// (or - / +) switches the optimizer off (POST /api/arenas); Auto switches it back on.
//
// MSPT guard (auto_optimize.mspt_*): with a live PaperMC /mspt reading the climber maximises total Steps/s (active arenas x
// measured TPS) while keeping MSPT at or under mspt_target_ms (2.2 ms, 400 TPS leaves 2.5 ms per tick):
//   MSPT > mspt_down_ms (2.8)          scale down by `step` at once, whatever EQT says
//   mspt_target_ms < MSPT <= 2.8       scale down smoothly, one arena per window
//   mspt_up_ms (1.8) <= MSPT <= 2.2    hill-climb on EQT but never add arenas (the server is at its budget)
//   MSPT < 1.8 and the TPS healthy     hill-climb freely (more arenas are allowed)
// Without an MSPT reading (an external server) it is the plain EQT hill-climb.
//
// "Soft parking": the arena count Python trains on does not change (no restart, no reconnects). A parked arena ends its
// round (reason 'parked', a truncation), its fighters let go of their keys and it reports not-ready filler ticks until
// it is unparked, which starts a fresh round.

const { MAX_ARENAS } = require('./counts');

const DEFAULTS = { enabled: false, min_arenas: 2, max_arenas: MAX_ARENAS, window_s: 15, step: 2, mspt_target_ms: 2.2, mspt_up_ms: 1.8, mspt_down_ms: 2.8 };
const clampArenas = (v, fallback) => (Number.isFinite(Number(v)) ? Math.min(MAX_ARENAS, Math.max(1, Math.round(Number(v)))) : fallback);

class ArenaOptimizer {
  constructor(cfg = {}) {
    this.cfg = { ...DEFAULTS, ...cfg };
    this.cfg.max_arenas = clampArenas(this.cfg.max_arenas, DEFAULTS.max_arenas);
    this.cfg.min_arenas = Math.min(this.cfg.max_arenas, clampArenas(this.cfg.min_arenas, DEFAULTS.min_arenas));
    this.enabled = !!this.cfg.enabled;
    this.active = null; // active arena count (null = all)
    this.dir = -1; // first move: fewer arenas (the default 20 is usually past the sweet spot on a laptop)
    this.prev = null; // {active, eqt}
    this.best = null;
    this.history = [];
    this._resetWindow(null);
  }

  _resetWindow(now) {
    this.windowStart = now;
    this.botSteps = 0;
    this.swings = 0;
    this.valid = 0;
    this.pausedMs = 0;
  }

  bounds(connected) {
    const hi = Math.max(1, Math.min(this.cfg.max_arenas, connected));
    const lo = Math.max(1, Math.min(this.cfg.min_arenas, hi));
    return [lo, hi];
  }

  /** Turn on (optionally starting from `start` active arenas) or off (every arena active again). */
  setEnabled(on, connected, start = null) {
    this.enabled = !!on;
    this.prev = null;
    this.best = null;
    this.dir = -1;
    if (!this.enabled) {
      this.active = null;
      return null;
    }
    const [lo, hi] = this.bounds(connected);
    this.active = Math.min(hi, Math.max(lo, Number.isInteger(start) ? start : hi));
    this._resetWindow(null);
    return this.active;
  }

  /** One batched step: ready learner bots stepped, swings, and swings at >= 0.90 charge. */
  record(botSteps, swings, valid) {
    this.botSteps += botSteps;
    this.swings += swings;
    this.valid += valid;
  }

  eqt(seconds) {
    const sps = seconds > 0 ? this.botSteps / seconds : 0;
    const vhf = this.swings ? this.valid / this.swings : 1;
    return { sps, vhf, eqt: sps * vhf };
  }

  /** What the live MSPT allows this window: 'down_fast' | 'down' | 'hold_up' (no more arenas) | 'free' (null mspt = 'free'). */
  msptBand(mspt, tpsHealthy = true) {
    const c = this.cfg;
    if (!Number.isFinite(mspt) || mspt === null) return 'free';
    if (mspt > c.mspt_down_ms) return 'down_fast';
    if (mspt > c.mspt_target_ms) return 'down';
    if (mspt >= c.mspt_up_ms || !tpsHealthy) return 'hold_up';
    return 'free';
  }

  /**
   * Timer: at the end of each window decide the next active count. Returns the new count when it changed, else null.
   * `load` = {mspt (live PaperMC ms/tick or null), tpsHealthy (measured TPS >= 90 % of the target)}.
   */
  update(now, connected, paused = false, load = {}) {
    if (!this.enabled) return null;
    if (this.windowStart === null) this._resetWindow(now);
    if (paused) {
      this._resetWindow(now); // a paused window says nothing about throughput
      return null;
    }
    const secs = (now - this.windowStart) / 1000;
    if (secs < this.cfg.window_s) return null;
    const m = this.eqt(secs);
    this._resetWindow(now);
    const [lo, hi] = this.bounds(connected);
    const cur = Math.min(hi, Math.max(lo, this.active ?? hi));
    if (m.sps === 0) {
      this.active = cur;
      return null; // nothing stepped (reconnects, resets): no verdict
    }
    const mspt = load && Number.isFinite(load.mspt) ? load.mspt : null;
    const band = this.msptBand(mspt, !load || load.tpsHealthy !== false);
    this.history.push({ t: now, active: cur, eqt: Math.round(m.eqt * 10) / 10, sps: Math.round(m.sps * 10) / 10, vhf: Math.round(m.vhf * 1000) / 1000, mspt, band });
    if (this.history.length > 40) this.history.shift();
    if (!this.best || m.eqt > this.best.eqt) this.best = { active: cur, eqt: m.eqt };
    if (this.prev && m.eqt < this.prev.eqt * 0.98) this.dir = -this.dir; // worse than the last setting: turn around
    this.prev = { active: cur, eqt: m.eqt };
    let next;
    if (band === 'down_fast' || band === 'down') {
      this.dir = -1; // over the MSPT budget: shed arenas (fast above 2.8 ms, one at a time above 2.2 ms)
      next = cur - (band === 'down_fast' ? this.cfg.step : 1);
    } else {
      if (band === 'hold_up' && this.dir > 0) this.dir = -1; // at the MSPT budget: explore downward only
      next = cur + this.dir * this.cfg.step;
      if (next > hi || next < lo) {
        this.dir = -this.dir;
        next = cur + this.dir * this.cfg.step;
      }
      if (band === 'hold_up') next = Math.min(next, cur);
    }
    next = Math.min(hi, Math.max(lo, next));
    const changed = next !== this.active ? next : null;
    this.active = next;
    return changed;
  }

  state(connected) {
    const last = this.history[this.history.length - 1] || null;
    return {
      enabled: this.enabled,
      active: this.enabled ? this.active : connected,
      connected,
      eqt: last ? last.eqt : null,
      sps: last ? last.sps : null,
      vhf: last ? last.vhf : null,
      mspt: last ? last.mspt : null,
      band: last ? last.band : null,
      mspt_target_ms: this.cfg.mspt_target_ms,
      best: this.best ? { active: this.best.active, eqt: Math.round(this.best.eqt * 10) / 10 } : null,
      window_s: this.cfg.window_s,
    };
  }
}

module.exports = { ArenaOptimizer, OPTIMIZER_DEFAULTS: DEFAULTS };
