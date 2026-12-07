'use strict';

// Cooldown Sync Guard: the server's own tick clock, so attack charge (vanilla getAttackStrengthScale) is measured in SERVER
// ticks instead of assuming 20 ticks per wall-clock second. When the local PaperMC runs faster (/tick rate, the adaptive pacer)
// or lags, a wall-clock 12.5-tick sword cooldown would be wrong: the bot would swing early (spam penalty) or wait too long.
//
// Sources, best first:
//   1. the `ticking_state` packet (1.20.3+, sent on join and on every /tick rate change): the exact target tick rate;
//   2. `update_time` packets (every 20 server ticks): the world age advanced per wall-clock second, i.e. the tick rate the
//      server really achieves (a lagging server reports fewer ticks than its target);
//   3. a fixed 20 TPS until either has been seen.
// The measured rate wins over the announced one when the server is clearly behind (it cannot keep its target).
// Pure apart from attach(): every rule is unit-tested with fake samples.
//
// Lockstep Accelerated Step-Clock Scaling (the 20x speed preset, pacer.lockstep):
//   GameClock        one game-time clock (ms of SERVER time) per server (host:port), shared by every bot on it. It advances
//                    at (server TPS / 20) x wall time, the rate read from the bots' ServerClocks, so cooldowns, shield
//                    disables, stalemates, combo windows and the observation's timers all count server ticks: 12.5 sword
//                    ticks stay 12.5 ticks at 1x, 5x or 20x (no cooldown drift, no early-swing spam).
//   lockstepPhysics  a drop-in for mineflayer's internal physics plugin (its own unmodified source, loaded with a game-time
//                    performance.now() and a shared driver instead of its fixed 50 ms setInterval): the bots simulate one
//                    physics tick (movement, knockback, jumps) per SERVER tick, i.e. 400 a second at 20x instead of 20.
//   PhysicsDriver    one timer for every bot, period 1000 / TPS ms (2-50 ms); a late timer (Windows' 15.6 ms default
//                    resolution, a GC pause) is caught up by up to 4 x multiplier ticks per call, as mineflayer does at 1x.
// The step loop (bot/manager.js) waits one step of game time (episode.step_ms / multiplier of wall time) the same way.

const fs = require('fs');
const Module = require('module');
const path = require('path');
const vm = require('vm');
const { performance } = require('perf_hooks');

const BASE_TPS = 20;
const WINDOW = 6; // update_time samples kept (about 6 server seconds)
const TICK_MS = 50; // one game tick in game-time ms

class ServerClock {
  constructor() {
    this.samples = []; // [{at (ms), age (ticks)}]
    this.announced = null; // tick rate from ticking_state
    this.frozen = false;
    this.seenAt = 0; // wall ms of the last rate information (GameClock picks the freshest source)
    this.listeners = new Set();
  }

  /** Listen to a mineflayer bot's packets (safe to call once per bot; a new bot after a reconnect attaches again). */
  attach(bot) {
    if (!bot || !bot._client) return this;
    this.ended = false;
    bot.once('end', () => {
      this.ended = true;
      this.listeners.forEach((fn) => fn('end'));
    });
    bot._client.on('ticking_state', (p) => this.onTickingState(p && p.tickRate, p && p.isFrozen));
    bot._client.on('update_time', (p) => {
      try {
        const age = Array.isArray(p.age) ? Number((BigInt(p.age[0]) << 32n) | BigInt(p.age[1] >>> 0)) : Number(p.age);
        this.onTime(Date.now(), age);
      } catch (_) {
        /* unknown packet layout: the announced / default rate is used */
      }
    });
    return this;
  }

  onTickingState(rate, frozen = false) {
    const r = Number(rate);
    if (Number.isFinite(r) && r > 0) this.announced = r;
    this.frozen = !!frozen;
    this.seenAt = Date.now();
    this.listeners.forEach((fn) => fn('rate'));
  }

  onTime(at, age) {
    if (!Number.isFinite(age)) return;
    const last = this.samples[this.samples.length - 1];
    if (last && (age < last.age || at <= last.at)) this.samples = []; // world age went back (new server / dimension): restart
    this.samples.push({ at, age });
    if (this.samples.length > WINDOW) this.samples.shift();
    this.seenAt = at;
    this.listeners.forEach((fn) => fn('time'));
  }

  /** Server ticks per wall-clock second right now. */
  tps(now = Date.now()) {
    if (this.frozen) return 0;
    const s = this.samples;
    let measured = null;
    if (s.length >= 2 && now - s[s.length - 1].at < 3000) {
      const a = s[0];
      const b = s[s.length - 1];
      measured = ((b.age - a.age) * 1000) / (b.at - a.at);
    }
    if (this.announced) {
      if (measured !== null && measured < this.announced * 0.8) return Math.max(1, measured); // lagging behind its target
      return this.announced;
    }
    return measured !== null ? Math.min(1000, Math.max(1, measured)) : BASE_TPS;
  }

  /** Server ticks elapsed since the wall-clock time `since` (ms). */
  ticksSince(since, now = Date.now()) {
    return (Math.max(0, now - since) * this.tps(now)) / 1000;
  }
}

/** Game time (ms of server time) for every bot on one server; see the header. `wall` is injectable for tests. */
class GameClock {
  constructor(key = 'local', { wall = () => performance.now(), start = Date.now(), refreshMs = 10 } = {}) {
    this.key = key;
    this.wall = wall;
    this.lastWall = wall();
    this.game = start;
    this.sources = new Set();
    this.fixedTps = null; // tests / a forced rate
    this.rate = 1; // multiplier in force since lastWall
    this.refreshMs = refreshMs;
    this.refreshedAt = -Infinity;
    this._onSource = (what) => {
      this.refreshedAt = -Infinity; // a new ticking_state: re-read the rate on the next now()
      if (what === 'end') this._prune();
    };
  }

  static for(key) {
    if (!GameClock.registry.has(key)) GameClock.registry.set(key, new GameClock(key));
    return GameClock.registry.get(key);
  }

  /** A bot's ServerClock on this server: its ticking_state / update_time packets set the rate. */
  addSource(serverClock) {
    if (!serverClock || this.sources.has(serverClock)) return this;
    this.sources.add(serverClock);
    serverClock.listeners.add(this._onSource);
    this.refreshedAt = -Infinity;
    return this;
  }

  _prune() {
    for (const s of this.sources) {
      if (s.ended) {
        this.sources.delete(s);
        s.listeners.delete(this._onSource);
      }
    }
  }

  /** Server ticks per wall second: the freshest source's ServerClock.tps(), 20 without one. */
  tps() {
    if (this.fixedTps) return this.fixedTps;
    let best = null;
    for (const s of this.sources) if (!s.ended && (best === null || s.seenAt > best.seenAt)) best = s;
    return best ? best.tps() : BASE_TPS;
  }

  multiplier() {
    this.now();
    return this.rate;
  }

  /** Current game time (ms). Monotonic; the rate in force since the previous call is integrated, then re-read. */
  now() {
    const w = this.wall();
    const dt = w - this.lastWall;
    if (dt > 0) {
      this.game += dt * this.rate;
      this.lastWall = w;
    }
    if (w - this.refreshedAt >= this.refreshMs) {
      this.refreshedAt = w;
      this.rate = Math.max(0, this.tps()) / BASE_TPS;
    }
    return this.game;
  }

  /** Wall ms that `gameMs` of game time takes at the current rate (a frozen server: the game span itself). */
  wallFor(gameMs) {
    const m = this.multiplier();
    return m > 0 ? gameMs / m : gameMs;
  }
}
GameClock.registry = new Map();

/** One timer for every lockstep bot: each call moves every bot's physics time on (bounded catch-up) and runs its doPhysics. */
class PhysicsDriver {
  constructor({ minPeriodMs = 2, maxPeriodMs = 50, catchup = 4 } = {}) {
    this.entries = new Set();
    this.minPeriodMs = minPeriodMs;
    this.maxPeriodMs = maxPeriodMs;
    this.catchup = catchup;
    this.timer = null;
    this.calls = 0;
  }

  add(entry) {
    this.entries.add(entry);
    if (!this.timer) this._schedule();
    return entry;
  }

  remove(entry) {
    this.entries.delete(entry);
    if (!this.entries.size && this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  period() {
    let m = 1;
    for (const e of this.entries) m = Math.max(m, e.clock.multiplier());
    return Math.min(this.maxPeriodMs, Math.max(this.minPeriodMs, 1000 / (BASE_TPS * m)));
  }

  /** Advance every entry once (the timer calls this; tests call it directly). */
  run() {
    this.calls += 1;
    for (const e of this.entries) {
      const target = e.clock.now();
      const cap = Math.max(this.catchup, Math.ceil(this.catchup * e.clock.multiplier())) * TICK_MS;
      e.t = Math.min(target, e.t + cap);
      try {
        e.fn();
      } catch (err) {
        e.errors = (e.errors || 0) + 1; // one broken bot never stops the others' physics
      }
    }
  }

  _schedule() {
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run();
      if (this.entries.size) this._schedule();
    }, this.period());
    if (this.timer.unref) this.timer.unref();
  }
}
const DRIVER = new PhysicsDriver();

// mineflayer's own physics plugin, compiled once and evaluated per bot with a game-time clock (see the header).
let physicsScript = null;
let physicsFile = null;
const PHYSICS_MARKERS = ["require('perf_hooks')", 'performance.now()', 'setInterval(doPhysics, PHYSICS_INTERVAL_MS)', 'clearInterval(doPhysicsTimer)', 'maxCatchupTicks'];

/** Compiles node_modules/mineflayer/lib/plugins/physics.js once; null when its layout is not the one this file expects. */
function physicsSource() {
  if (physicsScript !== null) return physicsScript || null;
  try {
    physicsFile = require.resolve('mineflayer/lib/plugins/physics.js');
    const src = fs.readFileSync(physicsFile, 'utf8');
    if (!PHYSICS_MARKERS.every((m) => src.includes(m))) throw new Error('unexpected mineflayer physics layout');
    const wrapped = `(function (exports, require, module, __filename, __dirname, setInterval, clearInterval) {${src}\n})`;
    physicsScript = new vm.Script(wrapped, { filename: physicsFile });
  } catch (_) {
    physicsScript = false;
  }
  return physicsScript || null;
}

/**
 * mineflayer `plugins.physics` replacement: the internal plugin's code, stepped on `clockFor(bot)` (a GameClock) by the shared
 * driver. Falls back to the internal 20 Hz plugin when this mineflayer's physics.js does not have the expected layout
 * (lockstepPhysics.available() is false then, and bot/agent.js keeps the default plugin).
 */
function lockstepPhysics(clockFor, driver = DRIVER) {
  return function physics(bot, options) {
    const script = physicsSource();
    const clock = clockFor(bot);
    const entry = { clock, t: null, fn: null };
    const perf = { now: () => (entry.t === null ? (entry.t = clock.now()) : entry.t) };
    const realRequire = Module.createRequire(physicsFile);
    const req = (id) => (id === 'perf_hooks' ? { ...require('perf_hooks'), performance: perf } : realRequire(id));
    const fakeSetInterval = (fn) => {
      entry.fn = fn;
      entry.t = clock.now();
      driver.add(entry);
      return entry;
    };
    const fakeClearInterval = (h) => {
      if (h === entry) driver.remove(entry);
    };
    const mod = { exports: {} };
    script.runInThisContext()(mod.exports, req, mod, physicsFile, path.dirname(physicsFile), fakeSetInterval, fakeClearInterval);
    // the catch-up bound is the driver's (4 x multiplier ticks per call); the plugin's own cap must not bind first
    mod.exports(bot, { ...options, maxCatchupTicks: 1e6 });
    bot.once('end', () => driver.remove(entry));
  };
}
lockstepPhysics.available = () => !!physicsSource();

const WALL_CLOCK = Object.freeze({ now: () => Date.now(), multiplier: () => 1, wallFor: (ms) => ms, tps: () => BASE_TPS });

/** Lockstep on for these settings (pacer.lockstep, default true) and this mineflayer's physics can be stepped. */
const lockstepOn = (cfg) => !(cfg && cfg.pacer && cfg.pacer.lockstep === false) && lockstepPhysics.available();

/** 'host:port' of cfg.server: the key of its shared GameClock. */
function serverKey(cfg) {
  const { host, port } = (cfg && cfg.server) || {};
  return `${host || '127.0.0.1'}:${port || 25565}`;
}

/** The game clock the timers of bots on cfg.server use (the wall clock with lockstep or combat.cooldown_sync off). */
function gameClockFor(cfg) {
  if (!lockstepOn(cfg) || (cfg && cfg.combat && cfg.combat.cooldown_sync === false)) return WALL_CLOCK;
  return GameClock.for(serverKey(cfg));
}

/** The clock the batched step loop paces itself on: the server's (lockstep with the bots' physics) or the wall clock. */
function stepClockFor(cfg) {
  return lockstepOn(cfg) ? GameClock.for(serverKey(cfg)) : WALL_CLOCK;
}

/**
 * Resolves at `deadline` (performance.now() ms) with sub-millisecond accuracy: a timer for the bulk, then setImmediate turns
 * (which still let socket I/O through) for the last ~1.5 ms. Lockstep steps at 20x are only 2.5 ms long.
 */
function sleepUntil(deadline, clock = () => performance.now()) {
  return new Promise((resolve) => {
    const tick = () => {
      const left = deadline - clock();
      if (left <= 0) return resolve();
      if (left > 1.5) setTimeout(tick, left - 1);
      else setImmediate(tick);
    };
    tick();
  });
}

module.exports = { ServerClock, GameClock, gameClockFor, stepClockFor, serverKey, sleepUntil, lockstepOn, WALL_CLOCK, PhysicsDriver, lockstepPhysics, PHYSICS_DRIVER: DRIVER, BASE_TPS, TICK_MS };
