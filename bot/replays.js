'use strict';
// Replay Studio recorder: the last `replay.keep` (15) duels of 1v1 Match and Fight Bot, kept in memory only (nothing is
// written to disk, nothing reaches training). One duel = one round on the local arena, or, on another server, the time
// until a fighter goes down. Each frame (one bot step, 20 per second, at most `replay.max_frames`) holds every fighter's
// position, look direction, HP, attack charge, shield and the W A S D SPRINT JUMP LMB RMB keys, plus tags: damage (from HP
// drops, so it works on any server) and, on the local arena, the reward flashes of that step.
//   GET /api/replays        list (newest first)        GET /api/replays/<id>   one replay with every frame

const KEYS = ['w', 'a', 's', 'd', 'sprint', 'jump', 'lmb', 'rmb'];
const DEFAULTS = { keep: 15, max_frames: 2400, min_frames: 40 };
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

/** {w, a, ...} -> bit mask in KEYS order (and back). */
const packKeys = (k) => KEYS.reduce((bits, key, i) => (k && k[key] ? bits | (1 << i) : bits), 0);
const unpackKeys = (bits) => Object.fromEntries(KEYS.map((key, i) => [key, !!(bits & (1 << i))]));

class ReplayRecorder {
  constructor(cfg = {}) {
    this.cfg = { ...DEFAULTS, ...cfg };
    this.replays = []; // finished, oldest first
    this.cur = null;
    this.seq = 0;
  }

  /**
   * One step of a duel. kind: 'match' | 'fight'; fighters: telemetry() of the arena / play session;
   * tags: [{name, label, delta}] reward flashes of this step (local arena only) or null.
   */
  step(kind, fighters, tags = null, meta = {}) {
    const list = (fighters || []).filter((f) => f && f.name);
    if (this.cur && this.cur.kind !== kind) this.finish('stopped');
    if (!this.cur) {
      if (list.length < 2) return; // nobody to fight yet
      this.cur = { kind, meta, started: Date.now(), names: [], teams: [], frames: [], last: new Map(), dmg: {} };
    }
    const c = this.cur;
    const now = Date.now();
    const frame = { t: now - c.started, f: [], tags: [] };
    for (const f of list) {
      let i = c.names.indexOf(f.name);
      if (i < 0) {
        i = c.names.push(f.name) - 1;
        c.teams.push(f.team || 'TeamA');
      }
      const hp = f.hp === null || f.hp === undefined ? null : r2(f.hp);
      frame.f[i] = [r2(f.x), r2(f.y), r2(f.z), r2(f.yaw), r2(f.pitch), hp, packKeys(f.keys), r2(f.cooldown ?? 1), f.blocking ? 1 : 0, f.eliminated ? 1 : 0];
      const before = c.last.get(f.name);
      if (hp !== null && before !== undefined && before !== null && hp < before - 0.01) {
        const d = r2(before - hp);
        frame.tags.push({ i, kind: 'dmg', label: `-${d}`, delta: -d });
        c.dmg[f.name] = r2((c.dmg[f.name] || 0) + d);
      }
      if (hp !== null) c.last.set(f.name, hp);
    }
    for (const t of tags || []) {
      const i = c.names.indexOf(t.name);
      if (i >= 0) frame.tags.push({ i, kind: 'reward', label: String(t.label), delta: r2(t.delta) });
    }
    c.frames.push(frame);
    if (c.frames.length >= this.cfg.max_frames) this.finish('time');
    else if (kind === 'fight' || meta.server) {
      // another server: a duel ends when someone goes down (HP 0); they respawn into the next one
      const down = list.find((f) => f.hp !== null && f.hp !== undefined && f.hp <= 0);
      if (down) this.finish('down', down.team === 'TeamA' ? 'blue' : 'red');
    }
  }

  /** Close the current duel (round over, mode change, someone down). Short scraps (< 2 s) are dropped. */
  finish(reason = 'end', winner = null) {
    const c = this.cur;
    this.cur = null;
    if (!c || c.frames.length < this.cfg.min_frames) return null;
    const id = `${new Date(c.started).toISOString().replace(/[-:]/g, '').slice(0, 15)}-${++this.seq}`;
    const last = c.frames[c.frames.length - 1];
    const rep = {
      id,
      kind: c.kind,
      label: c.kind === 'match' ? '1v1 Match' : 'Fight Bot',
      started_at: new Date(c.started).toISOString(),
      duration_s: Math.round(last.t / 100) / 10,
      reason,
      winner,
      names: c.names,
      teams: c.teams,
      damage: c.dmg,
      meta: c.meta || {},
      keys: KEYS,
      fields: ['x', 'y', 'z', 'yaw', 'pitch', 'hp', 'keys', 'charge', 'blocking', 'out'],
      frames: c.frames,
    };
    this.replays.push(rep);
    if (this.replays.length > this.cfg.keep) this.replays.splice(0, this.replays.length - this.cfg.keep);
    return rep;
  }

  list() {
    return this.replays
      .map((r) => ({ id: r.id, kind: r.kind, label: r.label, started_at: r.started_at, duration_s: r.duration_s, frames: r.frames.length,
        names: r.names, teams: r.teams, winner: r.winner, reason: r.reason, damage: r.damage, meta: r.meta }))
      .reverse();
  }

  get(id) {
    return this.replays.find((r) => r.id === String(id)) || null;
  }

  recording() {
    return this.cur ? { kind: this.cur.kind, frames: this.cur.frames.length, names: this.cur.names } : null;
  }
}

module.exports = { ReplayRecorder, packKeys, unpackKeys, REPLAY_KEYS: KEYS, REPLAY_DEFAULTS: DEFAULTS };
