'use strict';
// Replay Studio recorder: the last `replay.keep` (25) duels of 1v1 Match and Fight Bot. Nothing reaches training.
// One duel = one round on the local arena, or, on another server, the time until a fighter goes down. Each frame (one bot
// step, 20 per second, at most `replay.max_frames`) holds every fighter's position, look direction, HP, attack charge,
// shield, the W A S D SPRINT JUMP LMB RMB keys, vertical speed and held item, plus tags: damage (from HP drops, so it works
// on any server) and, on the local arena, the reward flashes of that step.
//
// Persistent vault: every finished duel is written to `replays/<id>.json` at the repository root (git-ignored, never inside
// models/; temp file + fsync + rename, off the step path) and the folder keeps the newest `replay.keep` files, so replays
// survive dashboard restarts. Only `replays/*.json` written by this recorder is ever pruned (`replays/human_demos/` is the
// Fight Bot demonstration recorder's and is never touched here). `replay.persist: false` keeps them in memory only.
//
// Highlights (`highlights()`, tagged when a duel finishes): Combo Streak (4+ hits in a row by one fighter, each within 1.5 s
// of the previous, without being hit back), Falling-Crit Finish (the final blow landed while falling), Shield-Break Stun (a
// raised shield drops right after an axe swing, then sword damage within 1.5 s). The dashboard draws them on the scrub bar.
//   GET /api/replays        list (newest first)        GET /api/replays/<id>   one replay with every frame and highlight

const fs = require('fs');
const path = require('path');

const KEYS = ['w', 'a', 's', 'd', 'sprint', 'jump', 'lmb', 'rmb'];
const FIELDS = ['x', 'y', 'z', 'yaw', 'pitch', 'hp', 'keys', 'charge', 'blocking', 'out', 'vy', 'item'];
const DEFAULTS = { keep: 25, max_frames: 2400, min_frames: 40, persist: true, dir: 'replays' };
const COMBO_MIN_HITS = 4;
const COMBO_GAP_MS = 1500;
const STUN_WINDOW_MS = 1500;
const ID_RE = /^[0-9TZ]{15}-[0-9a-z]+$/;
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

/** {w, a, ...} -> bit mask in KEYS order (and back). */
const packKeys = (k) => KEYS.reduce((bits, key, i) => (k && k[key] ? bits | (1 << i) : bits), 0);
const unpackKeys = (bits) => Object.fromEntries(KEYS.map((key, i) => [key, !!(bits & (1 << i))]));
const LMB = 1 << KEYS.indexOf('lmb');
const isAxe = (item) => typeof item === 'string' && /axe$/.test(item) && !/pickaxe$/.test(item);
const isSword = (item) => typeof item === 'string' && /sword/.test(item);

/** Atomic write: temp file, fsync, rename. */
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

/**
 * Who hit whom: [{k, t, attacker, victim, dmg, hpAfter}] from the HP-drop tags. The attacker is the nearest fighter of the
 * other team in that frame (the only one in 1v1).
 */
function hitsOf(rep) {
  const out = [];
  const teams = rep.teams || [];
  rep.frames.forEach((fr, k) => {
    for (const tag of fr.tags || []) {
      if (tag.kind !== 'dmg') continue;
      const v = fr.f[tag.i];
      if (!v) continue;
      let best = null;
      let bestD = Infinity;
      fr.f.forEach((a, j) => {
        if (!a || j === tag.i || teams[j] === teams[tag.i]) return;
        const d = (a[0] - v[0]) ** 2 + (a[2] - v[2]) ** 2;
        if (d < bestD) [best, bestD] = [j, d];
      });
      if (best !== null) out.push({ k, t: fr.t, attacker: best, victim: tag.i, dmg: -tag.delta, hpAfter: v[5] });
    }
  });
  return out;
}

/** The highlight markers of one finished replay: [{k, t, kind, label, who}] sorted by time. */
function highlights(rep) {
  const frames = rep.frames || [];
  if (!frames.length) return [];
  const names = rep.names || [];
  const out = [];
  const hits = hitsOf(rep);

  // Combo Streak: 4+ hits by one attacker, each within 1.5 s of the previous, with no hit taken in between.
  const run = new Map(); // attacker -> [hits]
  const flush = (who) => {
    const list = run.get(who) || [];
    if (list.length >= COMBO_MIN_HITS) {
      out.push({ k: list[0].k, t: list[0].t, end_k: list[list.length - 1].k, kind: 'combo', who: names[who], label: `${list.length}-hit combo` });
    }
    run.set(who, []);
  };
  for (const h of hits) {
    const list = run.get(h.attacker) || [];
    if (list.length && h.t - list[list.length - 1].t > COMBO_GAP_MS) flush(h.attacker);
    (run.get(h.attacker) || run.set(h.attacker, []).get(h.attacker)).push(h);
    if ((run.get(h.victim) || []).length) flush(h.victim); // the streak ends when its owner is hit
  }
  for (const who of [...run.keys()]) flush(who);

  // Falling-Crit Finish: the blow that took a fighter to 0 HP (or out) landed while the attacker was falling.
  const ground = new Map();
  frames.forEach((fr) => fr.f.forEach((v, j) => v && ground.set(j, Math.min(ground.has(j) ? ground.get(j) : Infinity, v[1]))));
  const falling = (k, j) => {
    const v = frames[k].f[j];
    if (!v) return false;
    const vy = v[10];
    const prev = k > 0 ? frames[k - 1].f[j] : null;
    const descending = Number.isFinite(vy) ? vy < -0.08 : !!(prev && v[1] < prev[1] - 0.01);
    return descending && v[1] > (ground.get(j) ?? v[1]) + 0.1;
  };
  for (const h of hits) {
    const next = frames[Math.min(frames.length - 1, h.k + 1)].f[h.victim];
    const finished = (h.hpAfter !== null && h.hpAfter <= 0) || (next && next[9] === 1);
    const lastBlow = !hits.some((o) => o.victim === h.victim && o.k > h.k);
    if (!finished && !(lastBlow && rep.winner && h.k >= frames.length - 3)) continue;
    const critTag = (frames[h.k].tags || []).some((t) => t.kind === 'reward' && t.i === h.attacker && /crit/i.test(t.label));
    if (critTag || falling(h.k, h.attacker) || (h.k > 0 && falling(h.k - 1, h.attacker))) {
      out.push({ k: h.k, t: h.t, kind: 'crit_finish', who: names[h.attacker], label: 'Falling-crit finish' });
    }
  }

  // Shield-Break Stun: a raised shield drops right after the attacker swung an axe; sword damage follows within 1.5 s.
  for (let k = 1; k < frames.length; k++) {
    frames[k].f.forEach((v, j) => {
      const before = frames[k - 1].f[j];
      if (!v || !before || before[8] !== 1 || v[8] !== 0) return;
      const t = frames[k].t;
      const attacker = frames[k].f.findIndex((a, i) => {
        if (!a || i === j || (rep.teams || [])[i] === (rep.teams || [])[j]) return false;
        const p = frames[k - 1].f[i];
        return isAxe(a[11]) && ((a[6] & LMB) || (p && p[6] & LMB));
      });
      if (attacker < 0) return;
      const follow = hits.find((h) => h.victim === j && h.attacker === attacker && h.t > t && h.t - t <= STUN_WINDOW_MS && isSword(frames[h.k].f[attacker][11]));
      if (follow) out.push({ k, t, end_k: follow.k, kind: 'shield_break', who: names[attacker], label: 'Shield-break stun' });
    });
  }
  return out.sort((a, b) => a.k - b.k);
}

class ReplayRecorder {
  /** cfg: the `replay` settings; opts.root: the repository root (the vault is <root>/<replay.dir>, default replays/). */
  constructor(cfg = {}, opts = {}) {
    this.cfg = { ...DEFAULTS, ...cfg };
    this.dir = opts.dir || (opts.root && this.cfg.persist !== false ? path.resolve(opts.root, String(this.cfg.dir || 'replays')) : null);
    this.replays = []; // index entries (no frames), oldest first; the newest few keep their frames in memory
    this.full = new Map(); // id -> full replay (not yet written, or recently opened)
    this.cur = null;
    this.seq = 0;
    this.pending = Promise.resolve();
    this.onFinish = null;
    if (this.dir) this._load();
  }

  _load() {
    let files = [];
    try {
      files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json') && ID_RE.test(f.slice(0, -5)));
    } catch {
      return; // no vault yet
    }
    for (const f of files.sort()) {
      try {
        const rep = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8'));
        if (rep && rep.id === f.slice(0, -5) && Array.isArray(rep.frames)) this.replays.push(this._entry(rep));
      } catch {
        /* a damaged file is skipped and left alone */
      }
    }
    this.replays.sort((a, b) => (a.started_at < b.started_at ? -1 : a.started_at > b.started_at ? 1 : 0));
    this.seq = this.replays.length;
  }

  _entry(r) {
    return { id: r.id, kind: r.kind, label: r.label, started_at: r.started_at, duration_s: r.duration_s, frames: r.frames.length,
      names: r.names, teams: r.teams, winner: r.winner, reason: r.reason, damage: r.damage, meta: r.meta, highlights: r.highlights || [] };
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
      frame.f[i] = [r2(f.x), r2(f.y), r2(f.z), r2(f.yaw), r2(f.pitch), hp, packKeys(f.keys), r2(f.cooldown ?? 1), f.blocking ? 1 : 0,
        f.eliminated ? 1 : 0, r2(f.vy), f.item || null];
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
    const stamp = new Date(c.started).toISOString().replace(/[-:]/g, '').slice(0, 15);
    let id = `${stamp}-${(++this.seq).toString(36)}`;
    while (this.replays.some((r) => r.id === id)) id = `${stamp}-${(++this.seq).toString(36)}`;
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
      fields: FIELDS,
      frames: c.frames,
    };
    rep.highlights = highlights(rep);
    this.replays.push(this._entry(rep));
    this.full.set(id, rep);
    const dropped = this.replays.length > this.cfg.keep ? this.replays.splice(0, this.replays.length - this.cfg.keep) : [];
    for (const d of dropped) this.full.delete(d.id);
    this._trimMemory();
    if (this.dir) this._persist(rep, dropped);
    if (this.onFinish) {
      try {
        this.onFinish(rep);
      } catch {
        /* a listener never breaks recording */
      }
    }
    return rep;
  }

  /** Write the replay and prune the oldest files, after the current step (setImmediate), never on the step path. */
  _persist(rep, dropped) {
    this.pending = this.pending.then(() => new Promise((resolve) => setImmediate(() => {
      try {
        writeAtomic(path.join(this.dir, `${rep.id}.json`), JSON.stringify(rep));
        const keepIds = new Set(this.replays.map((r) => r.id));
        for (const d of dropped) fs.rmSync(path.join(this.dir, `${d.id}.json`), { force: true });
        // files from another session beyond the newest `keep` (only this recorder's own *.json names)
        for (const f of fs.readdirSync(this.dir)) {
          if (f.endsWith('.json') && ID_RE.test(f.slice(0, -5)) && !keepIds.has(f.slice(0, -5))) fs.rmSync(path.join(this.dir, f), { force: true });
        }
      } catch (e) {
        rep.persist_error = e.message;
      }
      resolve();
    })));
    return this.pending;
  }

  _trimMemory() {
    const ids = this.replays.slice(-3).map((r) => r.id); // the newest 3 stay in memory, the rest are read from disk on demand
    for (const id of [...this.full.keys()]) if (!ids.includes(id) && this.dir) this.full.delete(id);
  }

  /** Resolves once every replay finished so far is on disk. */
  flush() {
    return this.pending;
  }

  list() {
    return this.replays.map((r) => ({ ...r })).reverse();
  }

  get(id) {
    id = String(id);
    if (!this.replays.some((r) => r.id === id)) return null;
    if (this.full.has(id)) return this.full.get(id);
    if (!this.dir || !ID_RE.test(id)) return null;
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, `${id}.json`), 'utf8'));
    } catch {
      return null;
    }
  }

  recording() {
    return this.cur ? { kind: this.cur.kind, frames: this.cur.frames.length, names: this.cur.names } : null;
  }
}

module.exports = { ReplayRecorder, highlights, hitsOf, packKeys, unpackKeys, writeAtomic, REPLAY_KEYS: KEYS, REPLAY_FIELDS: FIELDS, REPLAY_DEFAULTS: DEFAULTS };
