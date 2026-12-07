'use strict';

// Screen Control: the trained policy plays through YOUR Minecraft window.
// Node cannot see your screen, so an invisible helper bot ("PvpEyes", spectator mode on the local
// server) joins the same world, follows your player and reports what PvpBot needs: your position,
// look direction, health, the nearest opponent and its movement. Python turns the policy's
// actions into real keyboard / mouse input for the focused Minecraft window (F8 = emergency stop).

const { Agent } = require('./agent');
const { blankEvents } = require('./arena');
const O = require('./obs');
const log = require('./log');

const FOLLOW_MS = 3000;
const FOLLOW_DIST = 24;
const HEALTH_META = 9; // LivingEntity health (1.21.x entity metadata index)
const HAND_META = 8; // LivingEntity hand state: bit 0x01 = using an item (shield up, eating, drawing)

const named = (item, part) => !!(item && item.name && item.name.includes(part));

/** Features of `self` (a tracked player entity) against `target`, from entity data only. */
function screenFeatures(self, target, prev, now, cfg) {
  const c = cfg.combat;
  const eye = { x: self.position.x, y: self.position.y + O.EYE_HEIGHT, z: self.position.z };
  const chest = { x: target.position.x, y: target.position.y + O.CHEST_HEIGHT, z: target.position.z };
  const geo = O.geometry({ pos: self.position, yaw: self.yaw, pitch: self.pitch }, target.position);
  const br = O.bearing(eye, chest);
  let tvel = { x: 0, y: 0, z: 0 };
  let svel = { x: 0, y: 0, z: 0 };
  let dYaw = 0;
  let dPitch = 0;
  if (prev) {
    const dt = Math.max((now - prev.at) / 50, 0.5);
    tvel = { x: (target.position.x - prev.t.x) / dt, y: (target.position.y - prev.t.y) / dt, z: (target.position.z - prev.t.z) / dt };
    svel = { x: (self.position.x - prev.s.x) / dt, y: (self.position.y - prev.s.y) / dt, z: (self.position.z - prev.s.z) / dt };
    dYaw = O.wrapPi(br.yaw - prev.yaw) / dt;
    dPitch = (br.pitch - prev.pitch) / dt;
  }
  const tv = O.localVelocity(tvel, self.yaw);
  const ray = O.rayHitsAabb(eye, O.lookDir(self.yaw, self.pitch), target.position, c.reach, c.hitbox_margin);
  const back = O.bearing(target.position, self.position);
  const meta = (e, i) => (e.metadata ? e.metadata[i] : undefined);
  const hp = (e) => {
    const v = meta(e, HEALTH_META);
    return typeof v === 'number' && v > 0 ? v : 20;
  };
  const using = (e) => (Number(meta(e, HAND_META)) & 1) === 1;
  const offhand = (e) => (e.equipment ? e.equipment[1] : null);
  const feat = {
    yaw_err: geo.relYaw,
    pitch_err: geo.pitchErr,
    d_yaw: dYaw,
    d_pitch: dPitch,
    t_v_forward: tv.forward,
    t_v_right: tv.right,
    t_vy: tvel.y,
    dist: geo.dist3d,
    ray_on_hitbox: ray !== null,
    hp: hp(self),
    self_vy: svel.y,
    on_ground: self.onGround !== false,
    cooldown: 1, // Python knows when it last clicked and fills this in
    self_speed: Math.hypot(svel.x, svel.z),
    sprinting: false,
    hurt_recent: 0,
    fall_dist: 0,
    self_in_web: false,
    t_hp: hp(target),
    t_on_ground: target.onGround !== false,
    t_hurt_recent: 0,
    t_blocking: using(target) && named(offhand(target), 'shield'),
    t_shield_cd: 0,
    t_in_web: false,
    t_facing_me: typeof target.yaw === 'number' ? Math.cos(O.wrapPi(back.yaw - target.yaw)) : 0,
    t_missed_recent: 0,
    weapon_axe: named(self.heldItem, '_axe'),
    blocking: using(self) && named(offhand(self), 'shield'),
    shield_cd: 0,
    has_shield: named(offhand(self), 'shield'),
    // Screen control only uses the sword / axe hotbar keys: every utility is reported as not ready.
    busy: false,
    allies_near: 0,
    enemies_near: 1,
    edge_dist: 1,
    t_edge_dist: 1,
  };
  return { feat, obs: O.buildObs(feat), track: { at: now, s: self.position.clone(), t: target.position.clone(), yaw: br.yaw, pitch: br.pitch } };
}

// Target detection. Nameplates cannot be read from entity data, so "has a nameplate" means a real, visible player
// (type 'player', has a username, not invisible). With Require Nameplate OFF (the default) any humanoid model counts as
// well - players without a nameplate, NPC / mannequin-style players and humanoid mobs - which is what Singleplayer
// and custom-skin setups need. Candidates in front of the crosshair win over ones behind the player.
const HUMANOID = new Set(['zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray', 'wither_skeleton', 'bogged', 'villager', 'wandering_trader', 'pillager', 'vindicator', 'evoker', 'illusioner', 'piglin', 'piglin_brute', 'zombified_piglin', 'mannequin', 'player_npc']);
const TARGET_MODES = Object.freeze({ nameplate: 'players with a visible nameplate only', humanoid: 'any player or humanoid model (default)' });
const TARGET_RANGE = 40;
const FRONT_CONE_DEG = 70;
const INVISIBLE_BIT = 0x20;

const isInvisible = (e) => !!(e.metadata && typeof e.metadata[0] === 'number' && (e.metadata[0] & INVISIBLE_BIT));
const hasNameplate = (e) => e.type === 'player' && !!e.username && !isInvisible(e);
const isHumanoid = (e) => e.type === 'player' || HUMANOID.has(String(e.name || '').toLowerCase());

/** Best target for `self` among `entities`. Pure: `ignore(entity)` filters bots / the referee. */
function pickTarget(self, entities, { requireNameplate = false, range = TARGET_RANGE, coneDeg = FRONT_CONE_DEG, ignore = () => false } = {}) {
  let best = null;
  let bestScore = Infinity;
  for (const e of entities) {
    if (!e || e === self || !e.position || ignore(e)) continue;
    if (requireNameplate ? !hasNameplate(e) : !isHumanoid(e)) continue;
    const g = O.geometry({ pos: self.position, yaw: self.yaw, pitch: self.pitch }, e.position);
    if (g.dist3d > range) continue;
    // in front of the crosshair first (angle off the look direction), then the nearest one
    const score = (g.angleDeg <= coneDeg ? 0 : 1000) + g.angleDeg * 0.5 + g.dist3d;
    if (score < bestScore) {
      best = e;
      bestScore = score;
    }
  }
  return best;
}

/** Saves screen.require_nameplate in config/settings.json (atomic; other keys untouched). */
function persistRequireNameplate(file, value) {
  const fs = require('fs');
  const path = require('path');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.screen = { ...(data.screen || {}), require_nameplate: !!value };
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

class ScreenSession {
  constructor(cfg, referee, isBotName, opts = {}) {
    this.cfg = cfg;
    this.referee = referee;
    this.isBotName = isBotName;
    this.player = opts.player;
    this.external = !!opts.external;
    this.onProblem = opts.onProblem || (() => {});
    this.requireNameplate = opts.requireNameplate !== undefined ? !!opts.requireNameplate : !!(cfg.screen && cfg.screen.require_nameplate); // default OFF
    this.observer = new Agent(opts.observerName || 'PvpEyes', cfg, null);
    this.observer.on('problem', (text) => this.onProblem(text));
    this.prev = null;
    this.timer = null;
    this.active = false;
    this.warned = 0;
  }

  async start() {
    if (this.active) return;
    await this.observer.connect();
    const name = this.observer.username;
    if (!this.external) {
      this.referee.run(`gamemode spectator ${name}`);
      this.referee.run(`tp ${name} ${this.player}`);
      this.timer = setInterval(() => this._follow(), FOLLOW_MS);
    }
    this.active = true;
    log.info(`screen control: ${name} is watching ${this.player} (inputs go to the focused Minecraft window)`);
  }

  _follow() {
    const me = this.observer.entity();
    const p = this.playerEntity();
    if (!me || !p || me.position.distanceTo(p.position) > FOLLOW_DIST) this.referee.run(`tp ${this.observer.username} ${this.player}`);
  }

  async stop() {
    this.active = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.observer.disconnect();
  }

  release() {}

  _players() {
    const bot = this.observer.bot;
    if (!bot) return [];
    return Object.values(bot.entities).filter((e) => e.type === 'player' && e.username && e.username !== bot.username);
  }

  playerEntity() {
    return this._players().find((e) => e.username.toLowerCase() === String(this.player).toLowerCase()) || null;
  }

  _candidates() {
    const bot = this.observer.bot;
    return bot ? Object.values(bot.entities).filter((e) => e.username !== bot.username) : [];
  }

  findTarget(self) {
    return pickTarget(self, this._candidates(), {
      requireNameplate: this.requireNameplate,
      ignore: (e) => e.username === this.cfg.server.referee_name || (e.username && this.isBotName(e.username)),
    });
  }

  blank() {
    return { ready: false, done: false, reason: null, winner: null, red: [{ obs: O.zeroObs(O.OBS_DIM), events: blankEvents(), ready: false, done: false }], blue: [] };
  }

  collect() {
    const self = this.active ? this.playerEntity() : null;
    if (!self) {
      if (this.active && Date.now() - this.warned > 15000) {
        this.warned = Date.now();
        this.onProblem(`screen control: player "${this.player}" not found in this world (is your Minecraft name spelled right and are you on the same server?)`);
      }
      this.prev = null;
      return this.blank();
    }
    const target = this.findTarget(self);
    if (!target) {
      this.prev = null;
      return this.blank();
    }
    const now = Date.now();
    const prev = this.prev && this.prev.id === target.id ? this.prev : null;
    const { obs, track } = screenFeatures(self, target, prev, now, this.cfg);
    this.prev = { id: target.id, ...track };
    return { ready: true, done: false, reason: null, winner: null, red: [{ obs, events: blankEvents(), ready: true, done: false }], blue: [] };
  }

  telemetry() {
    const self = this.playerEntity();
    const out = [];
    const add = (e, team) =>
      out.push({
        name: e.username,
        team,
        x: e.position.x,
        y: e.position.y,
        z: e.position.z,
        yaw: e.yaw,
        pitch: e.pitch,
        dir: O.lookDir(e.yaw || 0, e.pitch || 0),
        vx: 0,
        vy: 0,
        vz: 0,
        hp: null,
        hurt: false,
        item: null,
        blocking: false,
        rayHit: false,
        eliminated: false,
      });
    if (self) {
      add(self, 'TeamA');
      const t = this.findTarget(self);
      if (t) add(t, 'TeamB');
    }
    return out;
  }
}

module.exports = { ScreenSession, screenFeatures, pickTarget, persistRequireNameplate, TARGET_MODES };
