'use strict';

const { Agent } = require('./agent');
const { Mannequin, ScriptedFighter, SparPartner, SparringNoise, noisyController } = require('./opponents');
const { createArchetype, isArchetype } = require('./archetypes');

/** Blue controllers that can play in any arena mode: a pro archetype id (bot/archetypes.js) or a curriculum stage's own
 *  opponent - 'spar' (LEARN 1/6 partner), 'scripted' (ScriptedFighter), 'mannequin:stand|strafe|jump'. Used by the Pro
 *  League / Gauntlet / Tournament and by training's pinned pro sparring arenas and curriculum stage blending (rl/stability.py). */
function isBlueController(id) {
  if (typeof id !== 'string' || !id) return false;
  if (isArchetype(id)) return true;
  if (id === 'spar' || id === 'scripted') return true;
  const m = /^mannequin:(stand|strafe|jump)$/.exec(id);
  return !!m;
}

/** A fresh controller for one Blue bot: `{ next(agent, target, now), reset() }`; `seed` makes an archetype repeatable. */
function makeBlueController(id, seed) {
  if (isArchetype(id)) return createArchetype(id, Number.isFinite(seed) ? { seed } : {});
  if (id === 'spar') return new SparPartner();
  if (id === 'scripted') return new ScriptedFighter();
  return new Mannequin(id.split(':')[1]);
}
const { kitCommands } = require('./kit');
const { decodeAction, zeroObs, OBS_DIM } = require('./obs');
const { gameClockFor } = require('./clock');
const { arenaGeometry, arenaCenter } = require('./arena_layout');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad2 = (n) => String(n).padStart(2, '0');
const rnd = (a, b) => a + Math.random() * (b - a);
const f2 = (v) => v.toFixed(2);
const NEAR_BLOCKS = 8;
const MAX_RETREAT_REWARDS = 4; // outnumbered-retreat bonuses per bot per round

const blankEvents = () => ({
  swing: false,
  hit: false,
  crit: false,
  sprint_crit: false,
  falling_crit: false, // a crit that is not a sprint crit (jump, fall, wind charge launch)
  combo: 0, // this hit is the n-th of a chain (within 1.25 s, no damage taken in between); 0 = no hit
  forward_pressure: false, // W again right after landing a hit
  retreat: false, // S held right after landing a hit (not paid; Combat Coach)
  empty_jump: false,
  sprint_hit: false, // the hit carried sprint knockback
  charge: null, // attack charge of this tick's swing (cooldown accuracy)
  w_tap_combo: false,
  jump_reset: false,
  hit_select: false,
  strafe_switch: false,
  miss: false,
  miss_reason: null, // air swing: out_of_reach | off_aim (Combat Coach root cause)
  held: null, // click held by the Smart Swing Gate: out_of_reach | off_aim | charging
  rising_swing: false, // swung while the jump was still rising (no crit)
  immune_hit: false, // the ray hit an enemy still in its hurtTime immunity (no damage, no shield)
  early_swing: false,
  shield_block: false,
  shield_disable: false,
  wind_play: false,
  pearl_play: false,
  cobweb_trap: false,
  bow_hit: false,
  smart_heal: false,
  wasted_heal: false,
  outnumbered_retreat: false,
  damage_taken: 0,
  death: false,
  ring_out: false,
  win: false,
  loss: false,
  dist: 0,
  angle_deg: 180,
  ray_on_hitbox: false,
});

/** Usernames for one side of an arena (<= 16 chars, e.g. Red_01 or Red01_3). */
function teamNames(prefix, index, size) {
  if (size === 1) return [`${prefix}_${pad2(index)}`];
  return Array.from({ length: size }, (_, k) => `${prefix}${pad2(index)}_${k + 1}`);
}

/** One isolated Team A (Red) vs Team B (Blue) arena on the compact arena grid (>= 64 empty blocks to its neighbours). */
class Arena {
  constructor(index, cfg, referee, teamSize = 1, hooks = {}) {
    this.index = index; // 1-based
    this.cfg = cfg;
    this.referee = referee;
    this.teamSize = teamSize;
    this.hooks = hooks;
    this.name = `Arena${pad2(index)}`;
    const a = cfg.arenas;
    this.geo = arenaGeometry(a); // width / height / layout (bot/arena_layout.js)
    this.center = arenaCenter(index, this.geo, a.origin); // compact 8-column grid (bot/arena_layout.js)
    this.radius = this.geo.radius;
    this.red = teamNames('Red', index, teamSize).map((n) => new Agent(n, cfg, 'TeamA'));
    this.blue = teamNames('Blue', index, teamSize).map((n) => new Agent(n, cfg, 'TeamB'));
    this.mannequins = this.blue.map(() => new Mannequin('stand'));
    this.scripted = this.blue.map(() => new ScriptedFighter());
    this.spar = this.blue.map(() => new SparPartner());
    this.noise = this.blue.map(() => new SparringNoise()); // anti-overfitting movement noise (stage 3-6 scripted sparring)
    this.sparringNoise = false; // set by the Manager every step: training only (never the gauntlet / benchmark / tournament)
    this.parked = false; // Auto Arena Optimizer: connected but idle (no steps, no resets) until unparked
    this.parkNotice = false;
    this.resetSince = null;
    this.blueCtrl = null; // a Node-side Blue controller (isBlueController) in place of the arena mode's own opponent
    this.archCtrls = [];
    this.mode = 'selfplay'; // mannequin | scripted | selfplay
    this.variant = 'stand';
    this.kit = cfg.kit.preset;
    this.steps = 0;
    this.started = false;
    this.resetting = false;
    this.needsReset = true;
    this.lastDamageAt = this.now();
    this.prevNearest = new Map();
    this.lastRetreat = new Map();
    this.retreatCount = new Map();
    this.lastObs = new Map();

    for (const agent of this.agents()) agent.on('end', () => this._scheduleReconnect(agent, 3000));
    this.red[0].on('connected', () => this.hooks.onConnected && this.hooks.onConnected(this));
  }

  agents() {
    return [...this.red, ...this.blue];
  }

  enemiesOf(agent) {
    return agent.team === 'TeamA' ? this.blue : this.red;
  }

  alliesOf(agent) {
    return (agent.team === 'TeamA' ? this.red : this.blue).filter((a) => a !== agent);
  }

  _scheduleReconnect(agent, delay) {
    if (!agent.wantConnected) return;
    setTimeout(async () => {
      if (!agent.wantConnected || agent.connected || agent.reconnecting) return;
      agent.reconnecting = true;
      try {
        await agent.connect();
        this.referee.run(`team join ${agent.team} ${agent.username}`);
        this.needsReset = true;
        log.info(`${agent.username} reconnected`);
      } catch (err) {
        log.warn(`${agent.username} reconnect failed: ${err.message}`);
        this._scheduleReconnect(agent, 5000);
      } finally {
        agent.reconnecting = false;
      }
    }, delay);
  }

  async _connectWithRetry(agent) {
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        await agent.connect();
        return;
      } catch (err) {
        log.warn(`${agent.username} join attempt ${attempt} failed: ${err.message}`);
        agent.disconnect();
        await sleep(3000 * attempt);
      }
    }
    throw new Error(`${agent.username} could not join the server`);
  }

  async start(delayMs) {
    await sleep(delayMs);
    for (const agent of this.agents()) {
      await this._connectWithRetry(agent);
      await sleep(this.cfg.server.join_stagger_ms);
    }
    this.started = true;
  }

  stop() {
    this.started = false;
    this.agents().forEach((a) => a.disconnect());
  }

  /** Put every fighter on its scoreboard team (friendly fire is off on both teams). */
  async initialize() {
    this.referee.run(`team join TeamA ${this.red.map((a) => a.username).join(' ')}`);
    this.referee.run(`team join TeamB ${this.blue.map((a) => a.username).join(' ')}`);
    await this.referee.idle();
  }

  release() {
    this.agents().forEach((a) => a.release());
  }

  async setMode(mode, variant) {
    this.mode = mode;
    this.variant = variant;
    this.setBlueController(null); // a new mode starts with its own opponent; the trainer sends the sparring plan again
    this.mannequins.forEach((m) => m.setVariant(variant));
    this.needsReset = true;
    await this.reset();
  }

  setKit(preset) {
    this.kit = preset;
    this.needsReset = true; // applied at the next episode
  }

  allUp() {
    return this.agents().every((a) => a.isUp());
  }

  isReady() {
    return this.started && !this.resetting && !this.needsReset && this.allUp();
  }

  wantsReset() {
    return this.started && this.needsReset && !this.resetting && this.allUp();
  }

  /** Clear webs/projectiles, revive, teleport both teams to fresh spawns, heal and re-kit. */
  async reset() {
    if (this.resetting) return;
    this.resetting = true;
    this.resetSince = Date.now();
    try {
      this.release();
      await Promise.all(this.agents().map((a) => a.waitAlive(3000)));
      const { x, y, z } = this.center;
      const r = this.radius;
      const at = `execute positioned ${x} ${y} ${z} run`;
      const sel = '@a[distance=..60,team=!]';
      const cmds = []; // sent as one batch with every other arena resetting on this tick (Referee.resetBatch)
      const run = (c) => cmds.push(c);
      run(`fill ${x - r} ${y} ${z - r} ${x + r} ${y + 4} ${z + r} minecraft:air replace minecraft:cobweb`);
      run(`${at} kill @e[distance=..60,type=!player]`);
      run(`${at} gamemode survival ${sel}`);
      const d = this.cfg.arenas.spawn_distance + rnd(-1, 1);
      const spread = (k, n) => (k - (n - 1) / 2) * 2.0 + rnd(-0.5, 0.5);
      // /tp yaw: 0 = +Z (south). Team A starts north looking south, Team B the reverse.
      this.red.forEach((a, k) => run(`tp ${a.username} ${f2(x + spread(k, this.teamSize))} ${y} ${f2(z - d)} ${f2(rnd(-30, 30))} 0`));
      this.blue.forEach((a, k) => run(`tp ${a.username} ${f2(x + spread(k, this.teamSize))} ${y} ${f2(z + d)} ${f2(180 + rnd(-30, 30))} 0`));
      run(`${at} effect clear ${sel}`);
      run(`${at} effect give ${sel} minecraft:instant_health 1 10 true`);
      run(`${at} effect give ${sel} minecraft:saturation 1 20 true`);
      const buff = Math.random() < 0.5 ? 'strength' : 'swiftness';
      kitCommands(sel, this.kit, buff).forEach((c) => run(`${at} ${c}`));
      if (this.referee.resetBatch) await this.referee.resetBatch(cmds);
      else {
        cmds.forEach((c) => this.referee.run(c));
        await this.referee.idle();
      }
      await sleep(this.cfg.episode.settle_ms);
      for (const a of this.agents()) {
        a.resetEpisode();
        a.prepare();
      }
      this.mannequins.forEach((m) => m.reset());
      this.scripted.forEach((s) => s.reset());
      this.noise.forEach((s) => s.reset());
      this.archCtrls.forEach((s) => s.reset && s.reset());
      this.prevNearest.clear();
      this.lastRetreat.clear();
      this.retreatCount.clear();
      this.lastObs.clear();
      this.steps = 0;
      this.lastDamageAt = this.now();
      this.needsReset = false;
    } catch (err) {
      log.warn(`${this.name} reset failed: ${err.message}`);
    } finally {
      this.resetting = false;
      this.resetSince = null;
    }
  }

  /** Auto Arena Optimizer: park (the running round ends as 'parked', keys released) or bring back (a fresh round). */
  setParked(value) {
    value = !!value;
    if (value === this.parked) return;
    this.parked = value;
    if (value) {
      this.parkNotice = this.isReady() || this.needsReset;
      this.release();
    } else {
      this.needsReset = true;
    }
  }

  /** What a parked arena reports: once a truncated round end (reason 'parked'), then not-ready filler ticks. */
  parkedResult() {
    if (!this.parkNotice) return this._notReady();
    this.parkNotice = false;
    this.needsReset = true;
    const bot = (a) => ({ obs: this.lastObs.get(a.username) || zeroObs(OBS_DIM), events: blankEvents(), ready: true, done: true });
    return { ready: true, done: true, reason: 'parked', winner: null, red: this.red.map(bot), blue: this.blue.map(bot) };
  }

  /** Game time (ms of server time, lockstep) for the round clocks: the stalemate counts server seconds at 1x, 5x and 20x. */
  now() {
    if (!this.clock) this.clock = gameClockFor(this.cfg);
    return this.clock.now();
  }

  /** The trainer was away (PPO update) for `ms` of wall time: the stalemate clock skips that time (in game time). */
  shiftClock(ms) {
    if (!(ms > 0)) return;
    if (!this.clock) this.clock = gameClockFor(this.cfg);
    this.lastDamageAt += ms * this.clock.multiplier();
  }

  /** Start an async reset if one is due; never blocks the batched step. */
  kickReset() {
    if (!this.parked && this.wantsReset()) this.reset().catch(() => {});
  }

  /** Training pause: every fighter lets go of its keys and swings nothing until resumed. */
  setPaused(value) {
    this.agents().forEach((a) => a.setPaused(value));
    if (!value) this.pauseClock();
  }

  pauseClock() {
    this.lastDamageAt = this.now(); // the stalemate watchdog does not count paused time
  }

  nearestEnemy(agent) {
    const me = agent.entity();
    if (!me) return null;
    let best = null;
    let bestD = Infinity;
    for (const e of this.enemiesOf(agent)) {
      const ent = e.entity();
      if (e.eliminated || !ent) continue;
      const d = me.position.distanceTo(ent.position);
      if (d < bestD) {
        best = ent;
        bestD = d;
      }
    }
    return best;
  }

  _nearCount(agent, list) {
    const me = agent.entity();
    if (!me) return 0;
    return list.filter((o) => !o.eliminated && o.entity() && o.entity().position.distanceTo(me.position) <= NEAR_BLOCKS).length;
  }

  /** Blue's controller in any mode: an archetype id, 'spar', 'scripted', 'mannequin:<variant>' (isBlueController) or null for
   *  the arena mode's own opponent (the network in self-play). `seed` (hello `seed`, the stability benchmark) makes the
   *  archetypes' random choices repeatable: bot k of this arena gets seed + k. */
  setBlueController(id, seed = null) {
    const want = isBlueController(id) ? id : null;
    if (want === this.blueCtrl) return;
    this.blueCtrl = want;
    this.archCtrls = want ? this.blue.map((_, k) => makeBlueController(want, Number.isFinite(seed) ? seed + k : undefined)) : [];
  }

  /** Red's controller (Tournament Bracket: two scripted pro archetypes can meet): an archetype id or null for the network. */
  setRedController(id) {
    const want = id && isArchetype(id) ? id : null;
    if (want === (this.redCtrl || null)) return;
    this.redCtrl = want;
    this.redArch = want ? this.red.map(() => createArchetype(want)) : [];
  }

  applyActions(redActs, blueActs) {
    if (!this.isReady()) return;
    const now = this.now();
    const env = this.cfg.env;
    this.red.forEach((a, k) => {
      if (a.eliminated) return;
      const target = this.nearestEnemy(a);
      const controls = this.redCtrl && this.redArch && this.redArch[k] ? this.redArch[k].next(a, target, now) : decodeAction(redActs && redActs[k], env);
      a.act(controls, target);
    });
    this.blue.forEach((a, k) => {
      if (a.eliminated) return;
      const target = this.nearestEnemy(a);
      let controls;
      if (this.blueCtrl && this.archCtrls[k]) controls = this.archCtrls[k].next(a, target, now); // pinned sparring / blending / league
      else if (this.mode === 'mannequin') controls = this.mannequins[k].next();
      else if (this.mode === 'scripted') controls = (this.variant === 'spar' ? this.spar[k] : this.scripted[k]).next(a, target);
      else controls = decodeAction(blueActs && blueActs[k], env);
      if (this.sparringNoise && this.noise[k] && noisyController(this.mode, this.variant, this.blueCtrl)) controls = this.noise[k].apply(controls);
      a.act(controls, target);
    });
  }

  _eliminate(agent) {
    agent.eliminated = true;
    agent.release();
    const { x, y, z } = this.center;
    // after the instant respawn: watch the rest of the round from above as a spectator
    setTimeout(() => {
      this.referee.run(`gamemode spectator ${agent.username}`);
      this.referee.run(`tp ${agent.username} ${x} ${y + 12} ${z}`);
    }, 300);
  }

  /** New width / height / layout (Control Hub > Tuning > Arena): the centre stays, the referee rebuilds the blocks. */
  applyGeometry(geo) {
    this.geo = geo;
    this.radius = geo.radius;
  }

  _observe(agent) {
    const target = this.nearestEnemy(agent);
    const ctx = {
      allies: this._nearCount(agent, this.alliesOf(agent)),
      enemies: this._nearCount(agent, this.enemiesOf(agent)),
      center: this.center,
      radius: this.radius,
    };
    const o = target ? agent.observe(target, ctx) : null;
    if (o) this.lastObs.set(agent.username, o.obs);
    return { o, ctx };
  }

  _notReady() {
    const bot = () => ({ obs: zeroObs(OBS_DIM), events: blankEvents(), ready: false, done: false });
    return { ready: false, done: false, reason: null, winner: null, red: this.red.map(bot), blue: this.blue.map(bot) };
  }

  /** Observations for a freshly reset arena (no events). */
  freshResult() {
    if (!this.isReady()) return this._notReady();
    const side = (list) =>
      list.map((a) => {
        const { o } = this._observe(a);
        return { obs: o ? o.obs : zeroObs(OBS_DIM), events: blankEvents(), ready: true, done: false };
      });
    return { ready: true, done: false, reason: null, winner: null, red: side(this.red), blue: side(this.blue) };
  }

  /** Resolve one tick for every fighter: observations, combat events, eliminations, done. */
  collect() {
    if (!this.isReady()) return this._notReady();
    const now = this.now();
    const c = this.cfg;
    this.steps++;
    const all = this.agents();
    const pending = new Map(all.map((a) => [a.username, a.drain()]));
    const live = all.filter((a) => !a.eliminated);

    // who was meleed this tick (for shield blocks and bow attribution)
    const meleedBy = new Map();
    for (const a of live) {
      const e = pending.get(a.username);
      if (e.landed && e.hitName) {
        if (!meleedBy.has(e.hitName)) meleedBy.set(e.hitName, []);
        meleedBy.get(e.hitName).push({ attacker: a, e });
      }
      if (e.swing && !e.landed) {
        for (const enemy of this.enemiesOf(a)) {
          const me = a.entity();
          const en = enemy.entity();
          if (me && en) enemy.mech.onEnemyMiss(now, me.position.distanceTo(en.position));
        }
      }
    }

    const out = new Map();
    for (const a of all) {
      const ev = blankEvents();
      const e = pending.get(a.username);
      const wasOut = a.eliminated;
      if (!wasOut) {
        const victim = e.hitName ? pending.get(e.hitName) : null;
        const hit = e.landed && !!victim && victim.damage > 0;
        ev.swing = e.swing;
        ev.hit = hit;
        ev.crit = hit && e.crit;
        ev.sprint_crit = hit && e.mech.sprint_crit;
        ev.falling_crit = hit && e.crit && !e.mech.sprint_crit;
        ev.combo = hit ? Math.max(1, e.mech.combo || 1) : 0;
        ev.forward_pressure = !!e.forward_pressure;
        ev.retreat = !!e.retreat;
        ev.empty_jump = !!e.empty_jump;
        ev.sprint_hit = hit && !!e.sprint_hit;
        ev.charge = e.swing ? Math.round(e.charge * 1000) / 1000 : null;
        ev.w_tap_combo = hit && e.mech.w_tap_combo;
        ev.hit_select = hit && e.mech.hit_select;
        ev.miss = e.swing && !e.landed; // air swing
        ev.miss_reason = ev.miss ? e.miss_reason || 'off_aim' : null;
        ev.held = e.held || null;
        ev.rising_swing = e.swing && !!e.rising_swing && !e.crit;
        ev.immune_hit = e.landed && !!victim && !(victim.damage > 0) && !(e.targetBlocking && e.weapon !== 'axe');
        ev.early_swing = e.swing && !!e.early_swing; // swung below the Min swing charge (0.90)
        ev.jump_reset = e.jump_reset;
        ev.strafe_switch = e.strafe_switch;
        ev.shield_disable = e.shield_disable;
        ev.shield_block = (meleedBy.get(a.username) || []).some((m) => m.e.targetBlocking && m.e.weapon !== 'axe') && e.damage === 0;
        ev.wind_play = e.wind_play;
        ev.pearl_play = e.pearl_play;
        ev.cobweb_trap = e.web_trap;
        ev.smart_heal = !!(e.heal && e.heal.smart);
        ev.wasted_heal = !!(e.heal && e.heal.wasted);
        ev.damage_taken = Math.round(e.damage * 100) / 100;
        if (e.damage > 0) this.lastDamageAt = now;
        // ranged damage with no melee hit on this victim -> credit a recent enemy arrow
        if (e.damage > 0 && !meleedBy.has(a.username)) {
          for (const shooter of this.enemiesOf(a)) {
            const s = shooter.lastShot;
            if (s && !s.credited && now - s.at <= 2500) {
              s.credited = true;
              if (s.dist > c.combat.bow_min_range) out.set(`bow:${shooter.username}`, true);
              break;
            }
          }
        }
        const me = a.entity();
        if (e.died) {
          ev.death = true;
          this._eliminate(a);
        } else if (me && me.position.y < this.center.y - c.arenas.ring_out_drop) {
          ev.ring_out = true;
          this._eliminate(a);
        }
      }
      out.set(a.username, { ev, wasOut });
    }

    // bow credit, team result
    for (const a of all) if (out.get(`bow:${a.username}`)) out.get(a.username).ev.bow_hit = true;
    const redAlive = this.red.some((a) => !a.eliminated);
    const blueAlive = this.blue.some((a) => !a.eliminated);
    const decided = !redAlive || !blueAlive;
    const winner = decided ? (redAlive ? 'red' : blueAlive ? 'blue' : null) : null;
    const timeout = !decided && this.steps >= c.episode.max_steps;
    const stalemate = !decided && !timeout && now - this.lastDamageAt > c.episode.stalemate_s * 1000;
    const done = decided || timeout || stalemate;

    const side = (list, sideName) =>
      list.map((a) => {
        const { ev, wasOut } = out.get(a.username);
        if (wasOut) return { obs: zeroObs(OBS_DIM), events: ev, ready: false, done: false };
        const { o, ctx } = this._observe(a);
        if (o) {
          ev.dist = Math.round(o.geo.dist * 100) / 100;
          ev.angle_deg = Math.round(o.geo.angleDeg * 10) / 10;
          ev.ray_on_hitbox = a.lastRayHit === true; // crosshair ray on the enemy hitbox (crosshair_lock_per_tick, on_target_hit_bonus)
          // retreating while outnumbered (e.g. 1v2) is good team play, rewarded at most once a second
          const prev = this.prevNearest.get(a.username);
          this.prevNearest.set(a.username, o.geo.dist);
          // capped per round: otherwise stepping in and out every second would farm the bonus for free
          if (ctx.enemies > ctx.allies + 1 && prev !== undefined && o.geo.dist > prev + 0.05) {
            if (now - (this.lastRetreat.get(a.username) || 0) >= 1000 && (this.retreatCount.get(a.username) || 0) < MAX_RETREAT_REWARDS) {
              ev.outnumbered_retreat = true;
              this.lastRetreat.set(a.username, now);
              this.retreatCount.set(a.username, (this.retreatCount.get(a.username) || 0) + 1);
            }
          }
        }
        if (done && winner) {
          ev.win = winner === sideName && !a.eliminated;
          ev.loss = winner !== sideName;
        }
        const obs = o ? o.obs : this.lastObs.get(a.username) || zeroObs(OBS_DIM);
        return { obs, events: ev, ready: true, done: done || a.eliminated };
      });

    const result = {
      ready: true,
      done,
      reason: decided ? 'win' : timeout ? 'timeout' : stalemate ? 'stalemate' : null,
      winner,
      red: side(this.red, 'red'),
      blue: side(this.blue, 'blue'),
    };
    if (done) this.needsReset = true;
    return result;
  }

  telemetry() {
    return this.agents().map((a) => a.telemetry()).filter(Boolean);
  }
}

module.exports = { isBlueController, makeBlueController, Arena, blankEvents, teamNames };
