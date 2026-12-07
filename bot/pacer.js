'use strict';

// Training flow control (Section 3). Pure logic; bot/manager.js wires it to the referee, the arenas and a 250 ms timer.
//
//   Pacer          Adaptive Step-Ack pacing of the local PaperMC tick rate. Every batched step reports how many live arenas
//                  answered ("acked") and how long the step took; every 2 s window the "Max" speed preset raises the server
//                  tick rate additively (+20 TPS after two healthy windows) and cuts it multiplicatively (x0.7) as soon as
//                  acks drop under pacer.target_ack_pct (99 %), the step overruns by more than pacer.max_lag_ms or the server
//                  cannot keep its announced rate. Clamped to pacer.min_tps..max_tps (20-200 TPS = 50-5 ms server ticks).
//                  The 1x / 5x presets are fixed rates (20 / 100 TPS). Mineflayer moves the bots with a fixed 20 Hz client
//                  physics loop, so a faster server never makes more env steps per second: arenas are the throughput lever.
//   StepGapGuard   The trainer stops sending step_all while PPO updates its weights (seconds). Past gap_ms (250) every
//                  fighter lets go of its keys and the round clocks (stalemate watchdog) do not count the gap.
//   arenaVerdict   Per-arena 3 s watchdog: reconnect a fighter that has been down too long, unstick a reset that hangs.

const DEFAULTS = { adaptive: true, min_tps: 20, max_tps: 200, target_ack_pct: 99, max_lag_ms: 60, arena_stall_s: 3, window_ms: 2000, gap_ms: 250 };
const FIXED = { 1: 20, 5: 100 };

class Pacer {
  constructor(cfg = {}, setRate = () => {}) {
    this.cfg = { ...DEFAULTS, ...cfg };
    this.setRate = setRate;
    this.mode = 'fixed';
    this.rate = 20;
    this.good = 0;
    this.windowStart = null;
    this.reset();
    this.last = { ack_pct: null, ack_ms: null, lag_ms: null, server_tps: null, action: 'hold' };
  }

  reset() {
    this.steps = 0;
    this.total = 0;
    this.acked = 0;
    this.msSum = 0;
    this.lagSum = 0;
  }

  /** Speed preset: 1 or 5 (fixed 20 / 100 TPS) or 'max' (adaptive, starts low and climbs while every arena keeps up). */
  setPreset(preset) {
    if (preset === 'max') {
      this.mode = this.cfg.adaptive === false ? 'fixed' : 'adaptive';
      this._apply(this.mode === 'adaptive' ? Math.max(this.cfg.min_tps, 40) : this.cfg.max_tps);
    } else {
      if (!FIXED[preset]) throw new Error('speed must be 1, 5 or max');
      this.mode = 'fixed';
      this._apply(FIXED[preset]);
    }
    this.good = 0;
    this.reset();
    this.windowStart = null;
    return this.rate;
  }

  _apply(rate) {
    const r = Math.round(Math.min(this.cfg.max_tps, Math.max(this.cfg.min_tps, rate)));
    if (r === this.rate && this.applied) return;
    this.rate = r;
    this.applied = true;
    this.setRate(r);
  }

  /** One batched step: `total` live arenas (not parked / resetting), `acked` of them answered, `ms` wall time, `stepMs` nominal. */
  record({ total, acked, ms, stepMs }) {
    this.steps += 1;
    this.total += total;
    this.acked += acked;
    this.msSum += ms;
    this.lagSum += Math.max(0, ms - stepMs);
  }

  /** Close the window if it is due; returns the new rate when it changed, else null. `serverTps` = measured (or null). */
  update(now, serverTps = null) {
    if (this.windowStart === null) this.windowStart = now;
    if (now - this.windowStart < this.cfg.window_ms) return null;
    this.windowStart = now;
    if (!this.steps) {
      this.last = { ...this.last, action: 'idle' };
      return null;
    }
    const ackPct = this.total ? (100 * this.acked) / this.total : 100;
    const lag = this.lagSum / this.steps;
    const ms = this.msSum / this.steps;
    this.reset();
    const c = this.cfg;
    const keepsUp = serverTps === null || serverTps >= 0.9 * this.rate;
    const behind = serverTps !== null && serverTps < 0.8 * this.rate;
    const bad = ackPct < c.target_ack_pct - 2 || lag > 2 * c.max_lag_ms || behind;
    const healthy = ackPct >= c.target_ack_pct && lag <= c.max_lag_ms && keepsUp;
    let action = 'hold';
    let changed = null;
    if (this.mode === 'adaptive') {
      if (bad) {
        this.good = 0;
        const before = this.rate;
        this._apply(Math.max(c.min_tps, this.rate * 0.7));
        if (this.rate !== before) changed = this.rate;
        action = 'down';
      } else if (healthy && ++this.good >= 2) {
        this.good = 0;
        const before = this.rate;
        this._apply(this.rate + 20);
        if (this.rate !== before) changed = this.rate;
        action = changed ? 'up' : 'max';
      } else if (!healthy) this.good = 0;
    }
    this.last = { ack_pct: Math.round(ackPct * 10) / 10, ack_ms: Math.round(ms), lag_ms: Math.round(lag), server_tps: serverTps === null ? null : Math.round(serverTps * 10) / 10, action };
    return changed;
  }

  state() {
    return { mode: this.mode, tps: this.rate, ...this.last };
  }
}

/** Releases every input while the trainer is between steps (PPO update, Python busy) and reports the gap length on resume. */
class StepGapGuard {
  constructor(gapMs = DEFAULTS.gap_ms) {
    this.gapMs = gapMs;
    this.lastStepAt = null;
    this.released = false;
  }

  /** A step_all arrived: returns how long the fighters were frozen (ms, 0 if no gap) so the round clocks can skip it. */
  onStep(now) {
    const gap = this.released && this.lastStepAt !== null ? now - this.lastStepAt : 0;
    this.lastStepAt = now;
    this.released = false;
    return gap;
  }

  /** Timer tick: true exactly once when a gap starts (the caller releases every fighter's keys). */
  check(now) {
    if (this.released || this.lastStepAt === null || now - this.lastStepAt <= this.gapMs) return false;
    this.released = true;
    return true;
  }

  stop() {
    this.lastStepAt = null;
    this.released = false;
  }
}

/**
 * The 3 s arena watchdog. `a` = {started, parked, resetting, resetSince, agents: [{up, reconnecting, downSince}]}.
 * Returns {reconnect: [agent indexes], unstick: bool}.
 */
function arenaVerdict(a, now, stallS = DEFAULTS.arena_stall_s) {
  const out = { reconnect: [], unstick: false };
  if (!a.started || a.parked) return out;
  const limit = stallS * 1000;
  a.agents.forEach((g, k) => {
    if (!g.up && !g.reconnecting && g.downSince !== null && now - g.downSince > limit) out.reconnect.push(k);
  });
  if (a.resetting && a.resetSince !== null && now - a.resetSince > 5 * limit) out.unstick = true; // a reset never takes 15 s
  return out;
}

module.exports = { Pacer, StepGapGuard, arenaVerdict, PACER_DEFAULTS: DEFAULTS, FIXED_TPS: FIXED };
