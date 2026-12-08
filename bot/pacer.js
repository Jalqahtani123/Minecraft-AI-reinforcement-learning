'use strict';

// Training flow control (Section 3). Pure logic; bot/manager.js wires it to the referee, the arenas and a 250 ms timer.
//
//   Pacer          Step-Ack pacing of the local PaperMC tick rate. Every batched step reports how many live arenas answered
//                  ("acked"), how long it took and, in lockstep (pacer.lockstep, bot/clock.js), how much SERVER time passed
//                  between two observations. Presets:
//                    1x / 5x   fixed 20 / 100 TPS;
//                    Max       adaptive 20 - pacer.max_tps (200): +20 TPS after two healthy 2 s windows, x0.7 on trouble;
//                    20x       lockstep turbo toward pacer.turbo_tps (400 TPS = 2.5 ms ticks): starts at half, climbs +40
//                              per two healthy windows, and on backpressure (acks under target_ack_pct, a server that cannot
//                              keep its rate, steps that take longer than lockstep_tolerance (1.25) server ticks) throttles
//                              straight to the rate the step loop really sustains, then stays 20 TPS under that ceiling for
//                              30 s before probing again: the highest zero-drop rate, without flooding or stalling arenas.
//                  In lockstep the bots' physics and every combat timer follow the server clock, so a faster server is
//                  real extra env steps per second; state().speed_x is the measured multiple of real time.
//                  Live MSPT (PaperMC ms per tick, MsptTracker, polled with /mspt by the referee every pacer.mspt_poll_ms)
//                  gates 20x: it climbs only while MSPT < mspt_ramp_ms (2.2 ms; 400 TPS leaves 2.5 ms per tick), holds
//                  between the two thresholds and, above mspt_throttle_ms (3.5 ms) while 1.15 x MSPT no longer fits the tick
//                  budget (1000 / TPS), throttles smoothly (<= 15 % per window) toward 1000 / (1.15 x MSPT), the rate those
//                  ticks sustain, so lockstep keeps one decision per server tick.
//   MsptTracker    Parses Paper's /mspt reply ("Server tick times (avg/min/max) from last 5s, 10s, 1m:" then
//                  "a/b/c, a/b/c, a/b/c"; comma decimals too), smooths the 5 s average (EMA), goes stale after 10 s; with
//                  no reply the pacer falls back to 1000 / measured TPS while the server cannot hold its rate.
//   StepGapGuard   The trainer stops sending step_all while PPO updates its weights (seconds). Past gap_ms (250) every
//                  fighter lets go of its keys and the round clocks (stalemate watchdog) do not count the gap.
//   arenaVerdict   Per-arena 3 s watchdog: reconnect a fighter that has been down too long, unstick a reset that hangs.

const DEFAULTS = {
  adaptive: true,
  min_tps: 20,
  max_tps: 200,
  turbo_tps: 400,
  lockstep: true,
  lockstep_tolerance: 1.25,
  target_ack_pct: 99,
  max_lag_ms: 60,
  arena_stall_s: 3,
  window_ms: 2000,
  gap_ms: 250,
  mspt_ramp_ms: 2.2,
  mspt_throttle_ms: 3.5,
  mspt_poll_ms: 2000,
};
const FIXED = { 1: 20, 5: 100 };
const PRESETS = [1, 5, 20, 'max'];
const CEILING_WINDOWS = 15; // 30 s under a rate that just failed before probing it again
const r1 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);

/** 'max' | 20 | '20' | '20x' | 5 | 1 -> a preset, else null. */
function parsePreset(preset) {
  if (preset === 'max' || preset === 'Max') return 'max';
  const n = parseInt(String(preset).replace(/x$/i, ''), 10);
  return PRESETS.includes(n) ? n : null;
}

class Pacer {
  constructor(cfg = {}, setRate = () => {}) {
    this.cfg = { ...DEFAULTS, ...cfg };
    this.setRate = setRate;
    this.mode = 'fixed';
    this.preset = 1;
    this.rate = 20;
    this.target = 20;
    this.good = 0;
    this.ceiling = null; // {tps, windows}: a rate that just failed (turbo)
    this.windowStart = null;
    this.reset();
    this.last = { ack_pct: null, ack_ms: null, lag_ms: null, server_tps: null, action: 'hold', speed_x: null, ticks_per_step: null, mspt: null, mspt_source: null };
  }

  reset() {
    this.steps = 0;
    this.total = 0;
    this.acked = 0;
    this.msSum = 0;
    this.lagSum = 0;
    this.cycles = 0;
    this.cycleSum = 0;
    this.cycleGameSum = 0;
    this.stepGameMs = 50;
  }

  /** Speed preset: 1 or 5 (fixed 20 / 100 TPS), 'max' (adaptive 20-200) or 20 (lockstep turbo toward 400 TPS). */
  setPreset(preset) {
    const p = parsePreset(preset);
    if (p === null) throw new Error('speed must be 1, 5, 20 or max');
    const c = this.cfg;
    this.preset = p;
    this.ceiling = null;
    if (p === 'max') {
      this.mode = c.adaptive === false ? 'fixed' : 'adaptive';
      this.target = c.max_tps;
      this._apply(this.mode === 'adaptive' ? Math.max(c.min_tps, 40) : c.max_tps);
    } else if (p === 20) {
      this.mode = c.adaptive === false ? 'fixed' : 'turbo';
      this.target = c.turbo_tps;
      this._apply(this.mode === 'turbo' ? Math.max(c.min_tps, Math.round(c.turbo_tps / 2)) : c.turbo_tps);
    } else {
      this.mode = 'fixed';
      this.target = FIXED[p];
      this._apply(FIXED[p]);
    }
    this.good = 0;
    this.reset();
    this.windowStart = null;
    return this.rate;
  }

  _ceilingTps() {
    return this.mode === 'turbo' || (this.mode === 'fixed' && this.preset === 20) ? Math.max(this.cfg.max_tps, this.cfg.turbo_tps) : this.cfg.max_tps;
  }

  _apply(rate) {
    const r = Math.round(Math.min(this._ceilingTps(), Math.max(this.cfg.min_tps, rate)));
    if (r === this.rate && this.applied) return;
    this.rate = r;
    this.applied = true;
    this.setRate(r);
  }

  /**
   * One batched step: `total` live arenas (not parked / resetting), `acked` of them answered, `ms` wall time of the step,
   * `stepMs` its nominal wall time. Lockstep adds `cycleMs` (wall ms between two observations), `cycleGameMs` (server ms in
   * that time) and `stepGameMs` (one step of server time, episode.step_ms).
   */
  record({ total, acked, ms, stepMs, cycleMs = null, cycleGameMs = null, stepGameMs = null }) {
    this.steps += 1;
    this.total += total;
    this.acked += acked;
    this.msSum += ms;
    this.lagSum += Math.max(0, ms - stepMs);
    if (cycleMs !== null && cycleMs > 0 && cycleMs < 1000 && cycleGameMs !== null) {
      this.cycles += 1;
      this.cycleSum += cycleMs;
      this.cycleGameSum += cycleGameMs;
      if (stepGameMs) this.stepGameMs = stepGameMs;
    }
  }

  /**
   * Close the window if it is due; returns the new rate when it changed, else null. `serverTps` = measured (or null),
   * `mspt` = live PaperMC ms per tick (MsptTracker.value(), or null when unknown).
   */
  update(now, serverTps = null, mspt = null) {
    if (this.windowStart === null) this.windowStart = now;
    if (now - this.windowStart < this.cfg.window_ms) return null;
    this.windowStart = now;
    if (!this.steps) {
      this.last = { ...this.last, action: 'idle' };
      return null;
    }
    const c = this.cfg;
    const ackPct = this.total ? (100 * this.acked) / this.total : 100;
    const lag = this.lagSum / this.steps;
    const ms = this.msSum / this.steps;
    const cycle = this.cycles ? this.cycleSum / this.cycles : null;
    const ticksPerStep = this.cycles ? this.cycleGameSum / this.cycles / this.stepGameMs : null; // 1 = perfect lockstep
    const speedX = cycle ? this.stepGameMs / cycle : null; // env steps per second / 20: the multiple of real time
    this.reset();
    const lockstep = c.lockstep !== false && ticksPerStep !== null;
    const tol = c.lockstep_tolerance || 1.25;
    const keepsUp = serverTps === null || serverTps >= 0.9 * this.rate;
    const behind = serverTps !== null && serverTps < 0.8 * this.rate;
    const loopBehind = lockstep && ticksPerStep > tol * 1.3; // the step loop cannot keep one decision per server tick
    const bad = ackPct < c.target_ack_pct - 2 || lag > 2 * c.max_lag_ms || behind || loopBehind;
    const healthy = ackPct >= c.target_ack_pct && lag <= c.max_lag_ms && keepsUp && (!lockstep || ticksPerStep <= tol);
    // live MSPT; fallback: a server that cannot hold its rate spends the whole interval on each tick (1000 / measured TPS)
    let msptNow = Number.isFinite(mspt) && mspt >= 0 ? mspt : null;
    let msptSource = msptNow === null ? null : 'paper';
    if (msptNow === null && serverTps && serverTps < 0.95 * this.rate) {
      msptNow = 1000 / serverTps;
      msptSource = 'estimate';
    }
    // MSPT is the work per tick and barely changes with the rate: throttle only while it does not fit the tick budget
    // (1000 / TPS) with 15 % headroom, so the rate settles where the server sustains it instead of falling forever
    const hot = msptNow !== null && msptNow > (c.mspt_throttle_ms || 3.5) && msptNow * 1.15 > 1000 / this.rate;
    const canRamp = msptNow === null || msptNow < (c.mspt_ramp_ms || 2.2);
    let action = 'hold';
    let changed = null;
    const move = (rate) => {
      const before = this.rate;
      this._apply(rate);
      if (this.rate !== before) changed = this.rate;
    };
    if (this.ceiling && --this.ceiling.windows <= 0) this.ceiling = null;
    if (this.mode === 'adaptive') {
      if (bad) {
        this.good = 0;
        move(Math.max(c.min_tps, this.rate * 0.7));
        action = 'down';
      } else if (healthy && ++this.good >= 2) {
        this.good = 0;
        move(this.rate + 20);
        action = changed ? 'up' : 'max';
      } else if (!healthy) this.good = 0;
    } else if (this.mode === 'turbo') {
      if (bad) {
        this.good = 0;
        // straight to what the step loop / server sustains (tolerance included): a 5 % to 50 % cut per window
        let sustain = lockstep && ticksPerStep > 0 ? (this.rate * tol) / ticksPerStep : this.rate * 0.85;
        if (behind) sustain = Math.min(sustain, serverTps);
        this.ceiling = { tps: this.rate, windows: CEILING_WINDOWS };
        move(Math.max(c.min_tps, this.rate * 0.5, Math.min(sustain, this.rate * 0.95)));
        action = 'down';
      } else if (hot) {
        // ticks take longer than lockstep can absorb: ease off (at most 15 % per window) toward what the tick time sustains
        this.good = 0;
        move(Math.max(c.min_tps, this.rate * 0.85, Math.min(this.rate * 0.95, 1000 / (msptNow * 1.15))));
        action = 'down';
      } else if (healthy && !canRamp) {
        this.good = 0; // MSPT between the two thresholds: hold this rate
        action = 'hold';
      } else if (healthy && ++this.good >= 2) {
        this.good = 0;
        const cap = this.ceiling ? this.ceiling.tps - 20 : this.target;
        move(Math.min(this.target, cap, this.rate + 40));
        action = changed ? 'up' : this.rate >= this.target ? 'max' : 'hold';
      } else if (!healthy) this.good = 0;
    }
    this.last = {
      ack_pct: r1(ackPct),
      ack_ms: Math.round(ms),
      lag_ms: Math.round(lag),
      server_tps: serverTps === null ? null : r1(serverTps),
      action,
      speed_x: r1(speedX),
      ticks_per_step: ticksPerStep === null ? null : Math.round(ticksPerStep * 100) / 100,
      mspt: msptNow === null ? null : Math.round(msptNow * 100) / 100,
      mspt_source: msptSource,
    };
    return changed;
  }

  /** The latest MSPT between two windows (the dashboard shows it at once, the pacer acts on it at the window's end). */
  setMspt(mspt, source = 'paper') {
    if (!Number.isFinite(mspt)) return;
    this.last = { ...this.last, mspt: Math.round(mspt * 100) / 100, mspt_source: source };
  }

  state() {
    return { mode: this.mode, preset: this.preset, tps: this.rate, target_tps: this.target, lockstep: this.cfg.lockstep !== false, ...this.last };
  }
}

// ---- live PaperMC MSPT ----------------------------------------------------------------------------------------------
const MSPT_HEADER = /server tick times/i;
const MSPT_TRIPLE = /(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)/;
const num = (s) => Number(String(s).replace(',', '.'));

/** The 5 s window of a /mspt reply: {avg, min, max} in ms, or null when `text` holds no avg/min/max triple. */
function parseMspt(text) {
  const s = String(text || '');
  const body = MSPT_HEADER.test(s) ? s.slice(s.search(/:\s*/) + 1) : s; // "(avg/min/max)" in the header is words, not numbers
  const m = MSPT_TRIPLE.exec(body);
  if (!m) return null;
  const [avg, min, max] = [num(m[1]), num(m[2]), num(m[3])];
  return [avg, min, max].every((v) => Number.isFinite(v) && v >= 0 && v < 100000) ? { avg, min, max } : null;
}

/** Live ms per tick from /mspt replies (system chat to the referee): EMA-smoothed 5 s average, stale after `staleMs`. */
class MsptTracker {
  constructor({ alpha = 0.5, staleMs = 10000, replyMs = 5000 } = {}) {
    Object.assign(this, { alpha, staleMs, replyMs });
    this.ms = null;
    this.raw = null;
    this.at = null;
    this.askedAt = null;
    this.headerAt = null;
  }

  asked(now) {
    this.askedAt = now;
  }

  /** One system chat line. Returns the parsed 5 s window when it was a /mspt reply, else null. */
  onMessage(text, now = Date.now()) {
    const s = String(text || '');
    const header = MSPT_HEADER.test(s);
    if (header) this.headerAt = now;
    // a reply is the header line (numbers in the same message or the next one); bare numbers only right after a header
    const expecting = header || (this.headerAt !== null && now - this.headerAt <= this.replyMs);
    if (!expecting) return null;
    const r = parseMspt(s);
    if (!r) return null;
    this.headerAt = null;
    this.raw = r;
    this.ms = this.ms === null || this.at === null || now - this.at > this.staleMs ? r.avg : this.alpha * r.avg + (1 - this.alpha) * this.ms;
    this.at = now;
    return r;
  }

  /** Smoothed ms per tick, or null (never measured / older than staleMs). */
  value(now = Date.now()) {
    return this.ms !== null && this.at !== null && now - this.at <= this.staleMs ? Math.round(this.ms * 100) / 100 : null;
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

module.exports = { Pacer, StepGapGuard, arenaVerdict, parsePreset, MsptTracker, parseMspt, PACER_DEFAULTS: DEFAULTS, FIXED_TPS: FIXED, SPEED_PRESETS: PRESETS };
