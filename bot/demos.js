'use strict';
// Learn From My Duels: the Fight Bot demonstration recorder (off by default: `demos.learn_from_duels`, the toggle in the
// Fight Bot dialog, POST /api/demos/learn). While it is on and the bot fights a human in Fight Bot, every bot step records the
// HUMAN's side of the duel as an (observation, action) pair in exactly the brain's format:
//   observation: the same 43 fields as bot/obs.js buildObs(), seen from the human (aim error to the bot, the bot's velocity in
//                the human's frame, the human's own speed / sprint / ground / shield / weapon, the bot's HP, ...); fields the
//                client cannot see about another player (exact cooldown, inventory) are left at their neutral value;
//   action:      the 9 MultiDiscrete heads [W/S, A/D, jump, sprint, attack, yaw bin, pitch bin, shield, item], read from what
//                the human did until the next step (movement in their own frame, sprint flag, a jump take-off, the arm swing
//                packet, the yaw / pitch change snapped to env.yaw_bins_deg / pitch_bins_deg, shield up, weapon switch).
// Each duel (until someone goes down, the mode changes, or `demos.max_frames`) becomes one file
// replays/human_demos/<time>-<player>.json (temp file + fsync + rename; outside models/). Nothing here touches a brain:
// `python -m rl.demos finetune <brain>` (Brains & Skills > Fine-Tune on My Duels) reads them.

const path = require('path');
const O = require('./obs');
const { writeAtomic } = require('./replays');

const DEFAULTS = { learn_from_duels: false, dir: 'replays/human_demos', max_frames: 2400, min_frames: 40 };
const DEG = 180 / Math.PI;

const nearestBin = (bins, v) => bins.reduce((best, b, i) => (Math.abs(b - v) < Math.abs(bins[best] - v) ? i : best), 0);
const decay = (at, now, ms) => (at === undefined || at === null ? 0 : Math.max(0, 1 - (now - at) / ms));
const heldName = (e) => (e && e.heldItem && e.heldItem.name) || '';

/** Mineflayer entity metadata: index 0 bit 0x08 = sprinting; index 8 (living hand state) bit 0x01 = using an item. */
function flags(e) {
  const m = (e && e.metadata) || [];
  const base = Number(m[0]) || 0;
  const hand = Number(m[8]) || 0;
  return { sprinting: !!(base & 0x08), using: !!(hand & 0x01) };
}

/** The human's observation (43 floats) toward the bot `me` (a mineflayer entity) at `now`. Pure: unit-tested. */
function humanFeatures(h, bot, prev, ctx = {}) {
  const now = ctx.now || Date.now();
  const eye = { x: h.position.x, y: h.position.y + O.EYE_HEIGHT, z: h.position.z };
  const chest = { x: bot.position.x, y: bot.position.y + O.CHEST_HEIGHT, z: bot.position.z };
  const geo = O.geometry({ pos: h.position, yaw: h.yaw, pitch: h.pitch }, bot.position);
  const br = O.bearing(eye, chest);
  const dt = prev ? Math.max((now - prev.at) / 50, 0.5) : 1;
  const tvel = prev ? { x: (bot.position.x - prev.bot.x) / dt, y: (bot.position.y - prev.bot.y) / dt, z: (bot.position.z - prev.bot.z) / dt } : { x: 0, y: 0, z: 0 };
  const vel = prev ? { x: (h.position.x - prev.pos.x) / dt, y: (h.position.y - prev.pos.y) / dt, z: (h.position.z - prev.pos.z) / dt } : { x: 0, y: 0, z: 0 };
  const tv = O.localVelocity(tvel, h.yaw);
  const ray = O.rayHitsAabb(eye, O.lookDir(h.yaw, h.pitch), bot.position, ctx.reach ?? 3, ctx.margin ?? 0.1);
  const back = O.bearing(bot.position, h.position);
  const held = heldName(h);
  const f = flags(h);
  const center = ctx.center;
  const radius = ctx.radius;
  return O.buildObs({
    yaw_err: geo.relYaw,
    pitch_err: geo.pitchErr,
    d_yaw: prev ? O.wrapPi(br.yaw - prev.br.yaw) / dt : 0,
    d_pitch: prev ? (br.pitch - prev.br.pitch) / dt : 0,
    t_v_forward: tv.forward,
    t_v_right: tv.right,
    t_vy: tvel.y,
    dist: geo.dist3d,
    ray_on_hitbox: ray !== null,
    hp: Number.isFinite(h.health) ? h.health : 20,
    self_vy: vel.y,
    on_ground: !!h.onGround,
    cooldown: ctx.cooldown ?? 1,
    self_speed: Math.hypot(vel.x, vel.z),
    sprinting: f.sprinting,
    hurt_recent: decay(ctx.hurtAt, now, 500),
    fall_dist: 0,
    t_hp: ctx.botHp ?? 20,
    t_on_ground: !!bot.onGround,
    t_hurt_recent: decay(ctx.botHurtAt, now, 500),
    t_blocking: !!ctx.botBlocking,
    t_facing_me: typeof bot.yaw === 'number' ? Math.cos(O.wrapPi(back.yaw - bot.yaw)) : 0,
    weapon_axe: /axe$/.test(held) && !/pickaxe$/.test(held),
    blocking: f.using && /shield/.test(heldName(h) + ((h.equipment && h.equipment[1] && h.equipment[1].name) || '')),
    has_shield: /shield/.test(((h.equipment && h.equipment[1] && h.equipment[1].name) || '') + held),
    edge_dist: center && radius ? O.edgeDistance(h.position, center, radius) : 1,
    t_edge_dist: center && radius ? O.edgeDistance(bot.position, center, radius) : 1,
  });
}

/** The human's action between two snapshots (a, b: {pos, yaw, pitch, onGround, vy, sprinting, using, held, swung}). */
function humanAction(a, b, env) {
  const vel = { x: b.pos.x - a.pos.x, y: b.pos.y - a.pos.y, z: b.pos.z - a.pos.z };
  const lv = O.localVelocity(vel, a.yaw);
  const th = 0.03; // blocks per tick
  const act = new Array(9).fill(0);
  act[0] = lv.forward > th ? 1 : lv.forward < -th ? 2 : 0;
  act[1] = lv.right < -th ? 1 : lv.right > th ? 2 : 0;
  act[2] = a.onGround && vel.y > 0.05 ? 1 : 0;
  act[3] = b.sprinting || a.sprinting ? 1 : 0;
  act[4] = b.swung ? 1 : 0;
  act[5] = nearestBin(env.yaw_bins_deg, O.wrapPi(b.yaw - a.yaw) * DEG);
  act[6] = nearestBin(env.pitch_bins_deg, (b.pitch - a.pitch) * DEG);
  act[7] = b.using && /shield/.test(b.offhand + b.held) ? 1 : 0;
  const switched = b.held !== a.held;
  act[8] = switched && /sword/.test(b.held) ? 1 : switched && /axe$/.test(b.held) && !/pickaxe$/.test(b.held) ? 2 : 0;
  return act;
}

class HumanDemoRecorder {
  /** cfg: the `demos` settings + env (action bins); opts.root: repository root (null = do not write, e.g. under node --test). */
  constructor(cfg = {}, env = {}, opts = {}) {
    this.cfg = { ...DEFAULTS, ...(cfg || {}) };
    this.env = env;
    this.enabled = !!this.cfg.learn_from_duels;
    this.dir = opts.dir || (opts.root ? path.resolve(opts.root, String(this.cfg.dir || DEFAULTS.dir)) : null);
    this.sessions = new Map(); // human name -> {bot, started, obs: [], act: [], last}
    this.hooked = new WeakSet();
    this.swings = new Map(); // entity id -> time of the last arm swing
    this.hurt = new Map(); // entity id -> time of the last hurt animation
    this.written = [];
    this.reach = opts.reach ?? 3;
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (!this.enabled) this.finishAll('off');
    return this.enabled;
  }

  _hook(bot) {
    if (!bot || this.hooked.has(bot)) return;
    this.hooked.add(bot);
    bot.on('entitySwingArm', (e) => e && this.swings.set(e.id, Date.now()));
    bot.on('entityHurt', (e) => e && this.hurt.set(e.id, Date.now()));
  }

  /** One Fight Bot step: `session` is the PlaySession (vs humans only; a brain-vs-brain match records nothing). */
  step(session, now = Date.now()) {
    if (!this.enabled || !session || session.teams) return;
    for (const agent of session.agents || []) {
      const bot = agent.bot;
      const me = agent.entity && agent.entity();
      if (!bot || !me) continue;
      this._hook(bot);
      const human = session.findTarget(agent);
      if (!human || !human.position || !human.username) continue;
      this.record(human, me, now, { botHp: bot.health, botBlocking: agent.isBlocking && agent.isBlocking(), botName: agent.username });
      if (!agent.alive || (bot.health !== undefined && bot.health <= 0)) this.finish(human.username, 'bot down');
    }
  }

  /** Records one step of `human` (a mineflayer player entity) fighting the bot entity `me`. */
  record(human, me, now, extra = {}) {
    const name = human.username;
    let s = this.sessions.get(name);
    if (!s) {
      s = { bot: extra.botName || null, started: now, obs: [], act: [], last: null };
      this.sessions.set(name, s);
    }
    const snap = {
      at: now,
      pos: { x: human.position.x, y: human.position.y, z: human.position.z },
      bot: { x: me.position.x, y: me.position.y, z: me.position.z },
      yaw: human.yaw,
      pitch: human.pitch,
      onGround: !!human.onGround,
      held: heldName(human),
      offhand: (human.equipment && human.equipment[1] && human.equipment[1].name) || '',
      ...flags(human),
      swung: (this.swings.get(human.id) || -Infinity) > (s.last ? s.last.at : now - 50),
      br: O.bearing({ x: human.position.x, y: human.position.y + O.EYE_HEIGHT, z: human.position.z }, { x: me.position.x, y: me.position.y + O.CHEST_HEIGHT, z: me.position.z }),
    };
    if (s.last) s.act.push(humanAction(s.last, snap, this.env)); // the action of the previous observation
    const obs = humanFeatures(human, me, s.last, { now, reach: this.reach, hurtAt: this.hurt.get(human.id), botHurtAt: this.hurt.get(me.id), botHp: extra.botHp, botBlocking: extra.botBlocking });
    s.obs.push(obs);
    s.last = snap;
    if (Number.isFinite(human.health) && human.health <= 0) this.finish(name, 'player down');
    else if (s.obs.length >= this.cfg.max_frames) this.finish(name, 'time');
  }

  /** A pair recorded elsewhere - Bot Takeover: the bot's OWN observation and the action of the person driving it - in the same
   *  file format (written by finish(), split at demos.max_frames). Independent of the Learn From My Duels switch. */
  pushPair(name, obs, act, extra = {}) {
    if (!Array.isArray(obs) || obs.length !== O.OBS_DIM || !Array.isArray(act) || act.length !== 9) return false;
    let s = this.sessions.get(name);
    if (!s) {
      s = { bot: extra.botName || null, started: extra.now || Date.now(), obs: [], act: [], last: null, source: extra.source || null };
      this.sessions.set(name, s);
    }
    s.obs.push(obs.slice()); // a copy: the caller's buffer may be refilled on the next tick
    s.act.push(act);
    if (s.act.length >= this.cfg.max_frames) this.finish(name, 'time');
    return true;
  }

  /** Writes one duel: the last observation has no action yet and is dropped. Returns the file or null. */
  finish(name, reason = 'end') {
    const s = this.sessions.get(name);
    this.sessions.delete(name);
    if (!s) return null;
    const n = s.act.length;
    if (n < this.cfg.min_frames) return null;
    const stamp = new Date(s.started).toISOString().replace(/[-:]/g, '').slice(0, 15);
    const safe = String(name).replace(/[^A-Za-z0-9_]/g, '_').slice(0, 16) || 'player';
    const demo = {
      version: 1,
      kind: 'human_demo',
      ...(s.source ? { source: s.source } : {}),
      player: name,
      bot: s.bot,
      started_at: new Date(s.started).toISOString(),
      reason,
      obs_dim: O.OBS_DIM,
      action_dims: this.env.action_dims || null,
      frames: n,
      obs: s.obs.slice(0, n),
      act: s.act,
    };
    if (!this.dir) {
      this.written.push(demo);
      return demo;
    }
    let file = path.join(this.dir, `${stamp}-${safe}.json`);
    for (let k = 2; require('fs').existsSync(file); k++) file = path.join(this.dir, `${stamp}-${safe}-${k}.json`);
    try {
      writeAtomic(file, JSON.stringify(demo));
      this.written.push(file);
      return file;
    } catch (_) {
      return null;
    }
  }

  finishAll(reason = 'stopped') {
    for (const name of [...this.sessions.keys()]) this.finish(name, reason);
  }

  state() {
    return { enabled: this.enabled, recording: [...this.sessions.entries()].map(([player, s]) => ({ player, frames: s.act.length })), saved: this.written.length };
  }
}

module.exports = { HumanDemoRecorder, humanFeatures, humanAction, DEMO_DEFAULTS: DEFAULTS };
