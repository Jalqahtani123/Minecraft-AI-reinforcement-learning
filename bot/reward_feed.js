'use strict';

// 2-column Live Reward & Penalty Feed: the watched arena's TEAM A (Red) and TEAM B (Blue) columns under the player cards.
// Each column keeps the latest labelled events ("-0.12 Missed Swing", "+0.04 Crosshair Lock") and a rolling count + total per
// reason. A per-tick term (crosshair lock, spacing, looking away) would flood the list, so an entry whose reason is already among
// the newest MERGE_LOOKBACK rows within MERGE_MS merges into that row (x count, summed delta) and moves it to the top.
// Pure (no timers, no I/O): bot/viewer.js feeds it from onStep() and sends snapshot() in full frames as `reward_feed`.

const MAX_ITEMS = 10; // rows per column
const MERGE_MS = 1500;
const MERGE_LOOKBACK = 4;
const COUNT_WINDOW_MS = 60000; // rolling counts: the last 60 s
const SIDES = ['red', 'blue'];

const round = (v) => Math.round(v * 1000) / 1000;

class RewardFeed {
  constructor(opts = {}) {
    this.maxItems = opts.maxItems || MAX_ITEMS;
    this.seq = 0;
    this.reset();
  }

  reset() {
    this.sides = Object.fromEntries(SIDES.map((s) => [s, { name: null, items: [], log: [] }]));
  }

  /** Adds one bot's entries ([{reason, delta}], from rewardFeedEntries) for `side` at time `now` (ms). */
  push(side, name, entries, now = Date.now()) {
    const col = this.sides[side];
    if (!col) return;
    if (name && col.name !== name) {
      // another arena / bot is being watched: its own history, not the previous one's
      col.name = name;
      col.items = [];
      col.log = [];
    }
    for (const e of entries || []) {
      const delta = Number(e.delta);
      if (!e.reason || !Number.isFinite(delta) || delta === 0) continue;
      col.log.push({ t: now, reason: e.reason, delta });
      const hit = col.items.slice(0, MERGE_LOOKBACK).find((it) => it.reason === e.reason && now - it.t <= MERGE_MS);
      if (hit) {
        hit.count += 1;
        hit.delta = round(hit.delta + delta);
        hit.t = now;
        col.items = [hit, ...col.items.filter((it) => it !== hit)];
      } else {
        this.seq += 1;
        col.items.unshift({ id: this.seq, reason: e.reason, delta: round(delta), each: round(delta), count: 1, t: now, good: delta > 0 });
      }
    }
    if (col.items.length > this.maxItems) col.items.length = this.maxItems;
    const cut = now - COUNT_WINDOW_MS;
    if (col.log.length && col.log[0].t < cut) col.log = col.log.filter((x) => x.t >= cut);
    if (col.log.length > 5000) col.log.splice(0, col.log.length - 5000);
  }

  /** {red: {name, items, counts}, blue: {...}}; counts = [{reason, n, total, good}] by |total|, the last 60 s. */
  snapshot() {
    const out = {};
    for (const side of SIDES) {
      const col = this.sides[side];
      const by = new Map();
      for (const x of col.log) {
        const c = by.get(x.reason) || { reason: x.reason, n: 0, total: 0 };
        c.n += 1;
        c.total += x.delta;
        by.set(x.reason, c);
      }
      const counts = [...by.values()].map((c) => ({ ...c, total: round(c.total), good: c.total > 0 })).sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
      out[side] = { name: col.name, items: col.items.map((it) => ({ ...it })), counts: counts.slice(0, 8) };
    }
    return out;
  }
}

module.exports = { RewardFeed, MAX_ITEMS, MERGE_MS, COUNT_WINDOW_MS };
