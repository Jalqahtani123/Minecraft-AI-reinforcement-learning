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

const BASE_TPS = 20;
const WINDOW = 6; // update_time samples kept (about 6 server seconds)

class ServerClock {
  constructor() {
    this.samples = []; // [{at (ms), age (ticks)}]
    this.announced = null; // tick rate from ticking_state
    this.frozen = false;
  }

  /** Listen to a mineflayer bot's packets (safe to call once per bot; a new bot after a reconnect attaches again). */
  attach(bot) {
    if (!bot || !bot._client) return this;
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
  }

  onTime(at, age) {
    if (!Number.isFinite(age)) return;
    const last = this.samples[this.samples.length - 1];
    if (last && (age < last.age || at <= last.at)) this.samples = []; // world age went back (new server / dimension): restart
    this.samples.push({ at, age });
    if (this.samples.length > WINDOW) this.samples.shift();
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

module.exports = { ServerClock, BASE_TPS };
