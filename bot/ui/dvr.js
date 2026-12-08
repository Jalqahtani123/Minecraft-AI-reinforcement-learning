// Slow-Motion Highlight Scrubber (served at /dvr.js, imported by app.js): pure helpers, unit-tested from Node (scripts/tests/brain-xray.test.js).
//   BookmarkDetector   5+ hit combos, falling-crit kills, low-HP clutches and deaths, from any stream of fighter telemetry records
//                      (the live frames and the frames of a recorded replay go through the very same detector)
//   LiveBuffer         the last ~90 s of live frames (the DVR the docked scrubber plays back, in Orbit and in 1st-Person Bot Eye View)
//   fightersFromReplay a recorded replay frame (bot/replays.js: [x, y, z, yaw, pitch, hp, keys, charge, blocking, out, vy, item]
//                      per fighter) as live telemetry records incl. the "What the AI sees" model computed from the geometry
// Nothing here touches the network, the observation or the weights: the dashboard only replays what it already received.

export const SPEEDS = [0.25, 0.5, 1];
export const MAX_FRAMES = 1200; // about 90 s at the 15 Hz the buffer samples at
export const MAX_SPAN_MS = 90000;
export const MIN_GAP_MS = 60; // the buffer keeps at most ~16 frames per second, whatever the broadcast rate
export const COMBO_HITS = 5; // "5+ Hit Combos"
export const COMBO_GAP_MS = 1500;
export const CLUTCH_HP = 6; // winning a fight from 3 hearts or less
export const FALL_VY = -0.1; // blocks per tick: a falling attacker (a falling crit)
export const KINDS = {
  combo: { label: 'Combo', tone: 'combo' },
  crit_kill: { label: 'Falling-crit kill', tone: 'crit' },
  clutch: { label: 'Low-HP clutch', tone: 'clutch' },
  death: { label: 'Death', tone: 'death' },
};
export const REPLAY_KEYS = ['w', 'a', 's', 'd', 'sprint', 'jump', 'lmb', 'rmb'];
const RAD2DEG = 180 / Math.PI;
const HITBOX = { w: 0.6, h: 1.8 };
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Next speed of the 0.25x / 0.5x / 1x switch (anything unknown = 1x). */
export const speedOf = (v) => (SPEEDS.includes(Number(v)) ? Number(v) : 1);

/** The cycling speed pill: 1x -> 0.5x -> 0.25x -> 1x. */
export const nextSpeed = (v) => ({ 1: 0.5, 0.5: 0.25, 0.25: 1 })[speedOf(v)];

/** m:ss of a duration in ms (never negative): 0 -> "0:00", 90000 -> "1:30". */
export function clockText(ms) {
  const s = Math.max(0, Math.round((finite(ms) ? ms : 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const PLAY_ICON = '▶'; // ▶ shown only while paused
export const PAUSE_ICON = '⏸︎'; // ⏸ (text style) whenever the view is live or playing

/**
 * The single-row scrubber's state, one model for every element so they can never disagree:
 *   pill  "LIVE" | "PAUSED -0:12" | "REPLAY -0:12" (the live buffer: time behind live) | "PAUSED 0:12" / "REPLAY 0:12" (a recording)
 *   icon  PAUSE_ICON while live or playing, PLAY_ICON only when paused
 *   time  "0:12 / 1:30" (playhead / length of what is scrubbed; live = its full length)
 * `s` = {live, playing, src ('live' or a replay id), pos, start, end} (ms on the buffer's clock).
 */
export function dvrStatus(s) {
  const start = finite(s.start) ? s.start : 0;
  const end = finite(s.end) ? Math.max(start, s.end) : start;
  const span = end - start;
  if (s.live) return { tone: 'live', pill: 'LIVE', icon: PAUSE_ICON, iconLabel: 'Pause the live view here', time: `${clockText(span)} / ${clockText(span)}` };
  const pos = clamp(finite(s.pos) ? s.pos : end, start, end);
  const at = s.src === 'live' ? `-${clockText(end - pos)}` : clockText(pos - start);
  const playing = !!s.playing;
  return {
    tone: playing ? 'replay' : 'paused',
    pill: `${playing ? 'REPLAY' : 'PAUSED'} ${at}`,
    icon: playing ? PAUSE_ICON : PLAY_ICON,
    iconLabel: playing ? 'Pause' : 'Play',
    time: `${clockText(pos - start)} / ${clockText(span)}`,
  };
}

// ---- bookmarks -----------------------------------------------------------------------------------------------------------
const nearestEnemy = (me, list) => {
  let best = null;
  let bd = Infinity;
  for (const o of list) {
    if (!o || o === me || o.team === me.team || o.eliminated) continue;
    const d = (o.x - me.x) ** 2 + (o.z - me.z) ** 2;
    if (d < bd) [best, bd] = [o, d];
  }
  return best;
};

/**
 * Feed it one fighter list per frame (`feed(t, fighters)`, t in ms); `events` is the cumulative list
 * [{id, kind, t, who, label, hits?, victim?}] sorted by time. A combo is bookmarked at its first hit once it reaches
 * COMBO_HITS hits (each within 1.5 s of the previous, never broken by a hit taken) and grows its `hits` / label afterwards.
 */
export class BookmarkDetector {
  constructor() {
    this.reset();
  }

  reset() {
    this.events = [];
    this.prev = new Map();
    this.runs = new Map(); // attacker -> {start, last, hits, ev}
    this.down = new Set(); // fighters already bookmarked as dead (until their HP is back)
    this.seq = 0;
  }

  _push(ev) {
    ev.id = ++this.seq;
    this.events.push(ev);
    return ev;
  }

  feed(t, fighters) {
    const list = (fighters || []).filter((f) => f && f.name);
    if (list.some((f) => this.prev.has(f.name) && finite(f.hp) && finite(this.prev.get(f.name).hp) && f.hp > this.prev.get(f.name).hp + 3)) {
      this.runs.clear(); // a new round: HP is back
      this.down.clear();
    }
    for (const f of list) {
      const p = this.prev.get(f.name);
      const dropped = p && finite(p.hp) && finite(f.hp) ? p.hp - f.hp : 0;
      if (dropped >= 0.5 && !this.down.has(f.name)) {
        const att = nearestEnemy(f, list);
        this.runs.delete(f.name); // a streak ends when its owner is hit
        if (att) {
          let run = this.runs.get(att.name);
          if (!run || t - run.last > COMBO_GAP_MS) {
            run = { start: t, last: t, hits: 0, ev: null };
            this.runs.set(att.name, run);
          }
          run.hits += 1;
          run.last = t;
          if (run.hits >= COMBO_HITS) {
            if (!run.ev) run.ev = this._push({ kind: 'combo', t: run.start, who: att.name });
            run.ev.hits = run.hits;
            run.ev.label = `${run.hits}-hit combo`;
          }
        }
      }
      const gone = finite(f.hp) ? f.hp <= 0 : false;
      const wasGone = !!p && ((finite(p.hp) && p.hp <= 0) || p.eliminated);
      if ((gone || f.eliminated) && !this.down.has(f.name) && p && !wasGone) {
        this.down.add(f.name);
        const att = nearestEnemy(f, list);
        this._push({ kind: 'death', t, who: f.name, label: `${f.name} down` });
        if (att && finite(att.vy) && att.vy <= FALL_VY) this._push({ kind: 'crit_kill', t, who: att.name, victim: f.name, label: 'Falling-crit kill' });
        for (const o of list) {
          if (o.team !== f.team && !o.eliminated && finite(o.hp) && o.hp > 0 && o.hp <= CLUTCH_HP) this._push({ kind: 'clutch', t, who: o.name, label: `Clutch at ${Math.round(o.hp * 10) / 10} HP` });
        }
      } else if (this.down.has(f.name) && finite(f.hp) && f.hp >= 10 && !f.eliminated) this.down.delete(f.name);
    }
    for (const f of list) this.prev.set(f.name, { hp: f.hp, eliminated: !!f.eliminated });
    return this.events;
  }
}

/** All bookmarks of a finished frame sequence [{t, fighters}] (a recorded replay): the same detector, run start to end. */
export function detectAll(frames) {
  const d = new BookmarkDetector();
  for (const fr of frames) d.feed(fr.t, fr.fighters);
  return d.events;
}

// ---- live buffer ---------------------------------------------------------------------------------------------------------
export class LiveBuffer {
  constructor({ maxFrames = MAX_FRAMES, maxSpanMs = MAX_SPAN_MS, minGapMs = MIN_GAP_MS } = {}) {
    this.maxFrames = maxFrames;
    this.maxSpanMs = maxSpanMs;
    this.minGapMs = minGapMs;
    this.frames = []; // [{t, fr}]
    this.detector = new BookmarkDetector();
  }

  clear() {
    this.frames = [];
    this.detector.reset();
  }

  get length() {
    return this.frames.length;
  }

  get events() {
    return this.detector.events;
  }

  /** Add a live frame (the detector sees every frame, the buffer keeps a sample). Returns true when the frame was stored. */
  push(t, fr) {
    this.detector.feed(t, fr.fighters);
    const last = this.frames[this.frames.length - 1];
    if (last && t - last.t < this.minGapMs) return false;
    if (last && t < last.t) this.clear(); // the clock went back: a new session
    this.frames.push({ t, fr });
    while (this.frames.length > this.maxFrames || (this.frames.length > 1 && t - this.frames[0].t > this.maxSpanMs)) this.frames.shift();
    const first = this.frames[0].t;
    const ev = this.detector.events;
    while (ev.length && ev[0].t < first - 1000) ev.shift(); // bookmarks of what has left the buffer
    return true;
  }

  /** Index of the last frame at or before time t (0 when t is before the first). */
  indexAt(t) {
    let lo = 0;
    let hi = this.frames.length - 1;
    if (hi < 0 || t <= this.frames[0].t) return 0;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.frames[mid].t <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
}

/** Playhead update: advance `pos` (ms on the buffer's clock) by dtMs of wall time at `speed`; `live` = it caught up with the end. */
export function advancePlayhead(pos, dtMs, speed, endT) {
  const next = pos + dtMs * speed;
  return next >= endT ? { pos: endT, live: true } : { pos: next, live: false };
}

/** Where a click on a bookmark jumps to: one second before the moment, never before the buffer starts. */
export const bookmarkJump = (ev, startT) => Math.max(startT, ev.t - 1000);

// ---- recorded replays as live telemetry -----------------------------------------------------------------------------------
const unpack = (bits) => Object.fromEntries(REPLAY_KEYS.map((k, i) => [k, !!((bits | 0) & (1 << i))]));
const itemKind = (name) => {
  const n = String(name || '');
  if (/(^|_)axe$/.test(n) && !/pickaxe$/.test(n)) return 'axe';
  if (/mace$/.test(n)) return 'axe';
  if (/sword$/.test(n)) return 'sword';
  return n || 'sword';
};

/** The "What the AI sees" model of fighter `me` against its nearest enemy, from geometry alone (what bot/perception.js
 *  computes from the observation: distance to the chest, yaw / pitch error, the crosshair ray on the hitbox, the gate verdict). */
export function seeFromGeometry(me, list, combat = {}) {
  const reach = finite(combat.max_swing_reach) ? combat.max_swing_reach : 3.15;
  const cone = finite(combat.swing_aim_cone_deg) ? combat.swing_aim_cone_deg : 20;
  const minCharge = finite(combat.min_attack_charge) ? combat.min_attack_charge : 0.9;
  const en = nearestEnemy(me, list);
  if (!en) return null;
  const dx = en.x - me.x;
  const dz = en.z - me.z;
  const dy = en.y + 0.9 - (me.y + 1.62);
  const dist = Math.hypot(dx, dz);
  const dist3d = Math.hypot(dx, dy, dz);
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const yawErr = wrap(Math.atan2(-dx, -dz) - (me.yaw || 0));
  const pitchErr = Math.atan2(dy, dist) - (me.pitch || 0);
  const dir = me.dir || { x: 0, y: 0, z: -1 };
  const ray = rayHits({ x: me.x, y: me.y + 1.62, z: me.z }, dir, en, Math.max(reach, 3), 0.1);
  const charge = clamp(finite(me.cooldown) ? me.cooldown : 1, 0, 1);
  const yawDeg = yawErr * RAD2DEG;
  const pitchDeg = pitchErr * RAD2DEG;
  const inReach = dist3d <= reach;
  // the gate aims at the hit capsule (feet + 0.25 to + 1.75, radius 0.38) with the distance-adaptive cone, as bot/mechanics.js
  const capErr = capsuleErrDeg(me, en, dist);
  const effCone = cone + 16 * clamp((2.2 - dist3d) / 1.6, 0, 1);
  let gate = 'ready';
  if (!inReach) gate = 'out_of_reach';
  else if (Math.max(Math.abs(capErr.yaw), Math.abs(capErr.pitch)) > effCone) gate = 'off_aim';
  else if (charge < (dist3d < 2 && ray ? Math.min(minCharge, 0.85) : minCharge)) gate = 'charging';
  const rv = { x: en.vx || 0, y: en.vy || 0, z: en.vz || 0 };
  const yaw = me.yaw || 0;
  const vf = (-rv.x * Math.sin(yaw) - rv.z * Math.cos(yaw)) * 20;
  const vr = (rv.x * Math.cos(yaw) - rv.z * Math.sin(yaw)) * 20;
  const round = (v, p = 100) => Math.round(v * p) / p;
  return {
    dist: round(dist3d), yaw_err_deg: round(yawDeg, 10), pitch_err_deg: round(pitchDeg, 10), charge: round(charge),
    t_speed: round(Math.hypot(vf, vr), 10), t_vf: round(vf, 10), t_vr: round(vr, 10), t_vy: round(rv.y * 20, 10),
    ray: ray, in_reach: inReach, reach, cone: round(effCone, 10), base_cone: cone, min_charge: minCharge, gate,
    gate_label: { ready: 'SWING READY', out_of_reach: 'HELD: OUT OF REACH', off_aim: 'HELD: OFF CONE', charging: 'HELD: CHARGING' }[gate],
    gate_on: true, reticle: !inReach ? 'red' : ray ? 'green' : 'amber', hp: me.hp, t_hp: en.hp,
  };
}

/** Yaw / pitch error (degrees) to the nearest edge of the enemy's hit capsule (0 while the crosshair is over it). */
function capsuleErrDeg(me, en, hd) {
  const R = 0.38;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const rel = wrap(Math.atan2(-(en.x - me.x), -(en.z - me.z)) - (me.yaw || 0));
  const half = hd <= R ? Math.PI : Math.asin(R / hd);
  const yaw = Math.abs(rel) <= half ? 0 : rel - Math.sign(rel) * half;
  const end = (y) => {
    const dy = y - (me.y + 1.62);
    const d = Math.hypot(hd, dy);
    return { ang: Math.atan2(dy, hd), pad: d <= R ? Math.PI / 2 : Math.asin(R / d) };
  };
  const lo = end(en.y + 0.25);
  const hi = end(en.y + 1.75);
  const p = me.pitch || 0;
  const pitch = p < lo.ang - lo.pad ? lo.ang - lo.pad - p : p > hi.ang + hi.pad ? hi.ang + hi.pad - p : 0;
  return { yaw: yaw * RAD2DEG, pitch: pitch * RAD2DEG };
}

/** Slab test: the crosshair ray against an enemy's 0.6 x 1.8 hitbox (grown by `margin`). */
function rayHits(eye, dir, feet, maxDist, margin) {
  const half = HITBOX.w / 2 + margin;
  const min = { x: feet.x - half, y: feet.y - margin, z: feet.z - half };
  const max = { x: feet.x + half, y: feet.y + HITBOX.h + margin, z: feet.z + half };
  let tmin = 0;
  let tmax = maxDist;
  for (const ax of ['x', 'y', 'z']) {
    if (Math.abs(dir[ax]) < 1e-9) {
      if (eye[ax] < min[ax] || eye[ax] > max[ax]) return false;
      continue;
    }
    let t1 = (min[ax] - eye[ax]) / dir[ax];
    let t2 = (max[ax] - eye[ax]) / dir[ax];
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  return true;
}

/**
 * One recorded replay frame (rep.frames[k]) as live telemetry fighters. `prevFrame` (the frame before) gives the velocities.
 * Fighters without a record in that frame are skipped.
 */
export function fightersFromReplay(rep, k, combat = {}) {
  const fr = rep.frames[k];
  const prev = k > 0 ? rep.frames[k - 1] : null;
  const out = [];
  (fr.f || []).forEach((v, i) => {
    if (!v) return;
    const p = prev && prev.f ? prev.f[i] : null;
    const yaw = v[3] || 0;
    const pitch = v[4] || 0;
    out.push({
      name: (rep.names || [])[i] || `Fighter_${i + 1}`, team: (rep.teams || [])[i] || 'TeamA',
      x: v[0], y: v[1], z: v[2], yaw, pitch,
      dir: { x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) },
      vx: p ? v[0] - p[0] : 0, vy: finite(v[10]) ? v[10] : p ? v[1] - p[1] : 0, vz: p ? v[2] - p[2] : 0,
      hp: finite(v[5]) ? v[5] : 20, hurt: !!(fr.tags || []).some((t) => t.kind === 'dmg' && t.i === i),
      item: itemKind(v[11]), blocking: v[8] === 1, cooldown: finite(v[7]) ? v[7] : 1, rayHit: false,
      eliminated: v[9] === 1, keys: unpack(v[6]), see: null,
    });
  });
  for (const f of out) {
    f.see = f.eliminated ? null : seeFromGeometry(f, out, combat);
    f.rayHit = !!(f.see && f.see.ray);
  }
  return out;
}

/** A whole recorded replay as DVR frames [{t, fr}] plus its bookmarks (same detector as the live buffer). */
export function replayFrames(rep, combat = {}) {
  const meta = rep.meta && rep.meta.arena ? rep.meta.arena : null;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y0 = Infinity;
  for (const fr of rep.frames) for (const v of fr.f || []) if (v) [x0, x1, z0, z1, y0] = [Math.min(x0, v[0]), Math.max(x1, v[0]), Math.min(z0, v[2]), Math.max(z1, v[2]), Math.min(y0, v[1])];
  const mid = Number.isFinite(x0) ? { x: (x0 + x1) / 2, y: y0, z: (z0 + z1) / 2 } : { x: 0, y: 0, z: 0 };
  const radius = meta && meta.width ? (meta.width - 1) / 2 : Math.max(16, Math.ceil(Math.max(x1 - x0, z1 - z0) / 2) + 4);
  const frames = rep.frames.map((_, k) => {
    return {
      t: rep.frames[k].t,
      fr: { type: 'frame', hud: false, replay: true, t: rep.frames[k].t, fighters: fightersFromReplay(rep, k, combat), flashes: [], reward_feed: null,
        center: meta && meta.center ? meta.center : mid, radius, arena_geo: null },
    };
  });
  return { frames, events: detectAll(frames.map((x) => ({ t: x.t, fighters: x.fr.fighters }))) };
}
