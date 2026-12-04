'use strict';

const { Agent } = require('./agent');
const { Mannequin } = require('./mannequin');
const { ScriptedFighter } = require('./scripted');
const { kitCommands, restockCommands } = require('./kit');
const { decodeAction, zeroObs } = require('./obs');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad2 = (n) => String(n).padStart(2, '0');
const rnd = (a, b) => a + Math.random() * (b - a);
const f2 = (v) => v.toFixed(2);

const blankEvents = () => ({
  swing: false,
  hit: false,
  crit: false,
  smash: false,
  miss: false,
  shield_block: false,
  shield_break: false,
  apple_low_hp: false,
  apple_wasted: false,
  damage_taken: 0,
  kill: false,
  death: false,
  dist: 0,
  angle_deg: 180,
});

/** One isolated 1v1 arena: Red_NN vs Blue_NN, 500 blocks away from its neighbours. */
class Arena {
  constructor(index, cfg, referee, hooks = {}) {
    this.index = index; // 1-based
    this.cfg = cfg;
    this.referee = referee;
    this.hooks = hooks;
    this.name = `Arena${pad2(index)}`;
    const a = cfg.arenas;
    this.center = { x: a.origin.x + (index - 1) * a.spacing, y: a.origin.y, z: a.origin.z };
    this.red = new Agent(`Red_${pad2(index)}`, cfg);
    this.blue = new Agent(`Blue_${pad2(index)}`, cfg);
    this.mannequin = new Mannequin('stand');
    this.scripted = new ScriptedFighter();
    this.mode = 'selfplay'; // mannequin | scripted | selfplay
    this.variant = 'stand';
    this.steps = 0;
    this.started = false;
    this.resetting = false;
    this.needsReset = true;
    this.dtTicks = cfg.episode.step_ms / 50;

    for (const agent of [this.red, this.blue]) {
      agent.on('end', () => this._scheduleReconnect(agent, 3000));
    }
    this.red.on('connected', () => this.hooks.onRedConnected && this.hooks.onRedConnected(this));
  }

  _scheduleReconnect(agent, delay) {
    if (!agent.wantConnected) return;
    setTimeout(async () => {
      if (!agent.wantConnected || agent.connected || agent.reconnecting) return;
      agent.reconnecting = true;
      try {
        await agent.connect();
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
    await this._connectWithRetry(this.red);
    await sleep(this.cfg.server.join_stagger_ms);
    await this._connectWithRetry(this.blue);
    this.started = true;
  }

  stop() {
    this.started = false;
    this.red.disconnect();
    this.blue.disconnect();
  }

  /** Survival mode + the 1.21.11 kit (sword, axe, mace, wind charges, golden apples, shield, armor). */
  async initialize() {
    for (const agent of [this.red, this.blue]) {
      this.referee.run(`gamemode survival ${agent.username}`);
      kitCommands(agent.username).forEach((c) => this.referee.run(c));
    }
    await this.referee.idle();
    await sleep(400);
    this.red.prepare();
    this.blue.prepare();
  }

  release() {
    this.red.release();
    this.blue.release();
  }

  async setMode(mode, variant) {
    this.mode = mode;
    this.variant = variant;
    this.mannequin.setVariant(variant);
    await this.reset();
  }

  bothUp() {
    return this.red.isUp() && this.blue.isUp();
  }

  isReady() {
    return this.started && !this.resetting && !this.needsReset && this.bothUp();
  }

  wantsReset() {
    return this.started && this.needsReset && !this.resetting && this.bothUp();
  }

  /** Teleport both fighters to fresh spawns, heal, feed and restock them, clear episode state. */
  async reset() {
    if (this.resetting) return;
    this.resetting = true;
    try {
      this.release();
      await Promise.all([this.red.waitAlive(3000), this.blue.waitAlive(3000)]);
      const { x, y, z } = this.center;
      const d = this.cfg.arenas.spawn_distance + rnd(-1.5, 1.5);
      // Minecraft /tp yaw: 0 = +Z (south). Red stands north of centre looking south, Blue the reverse.
      this.referee.run(
        `tp ${this.red.username} ${f2(x + rnd(-3, 3))} ${y} ${f2(z - d)} ${f2(rnd(-40, 40))} 0`
      );
      this.referee.run(
        `tp ${this.blue.username} ${f2(x + rnd(-3, 3))} ${y} ${f2(z + d)} ${f2(180 + rnd(-40, 40))} 0`
      );
      const near = `execute positioned ${x} ${y} ${z} run effect give @a[distance=..30] minecraft:`;
      this.referee.run(`${near}instant_health 1 10 true`);
      this.referee.run(`${near}saturation 1 20 true`);
      for (const agent of [this.red, this.blue]) {
        restockCommands(agent.username, agent.needsRestock()).forEach((c) => this.referee.run(c));
      }
      await this.referee.idle();
      await sleep(this.cfg.episode.settle_ms);
      this.red.resetEpisode();
      this.blue.resetEpisode();
      this.red.prepare();
      this.blue.prepare();
      this.mannequin.reset();
      this.scripted.reset();
      this.steps = 0;
      this.needsReset = false;
    } catch (err) {
      log.warn(`${this.name} reset failed: ${err.message}`);
    } finally {
      this.resetting = false;
    }
  }

  applyActions(redAct, blueAct) {
    if (!this.isReady()) return;
    const env = this.cfg.env;
    this.red.act(decodeAction(redAct, env), this.blue.entity());
    const redEntity = this.red.entity();
    if (this.mode === 'mannequin') {
      this.blue.act(this.mannequin.next(), redEntity);
    } else if (this.mode === 'scripted') {
      this.blue.act(this.scripted.next(this.blue, redEntity), redEntity);
    } else {
      this.blue.act(decodeAction(blueAct, env), redEntity);
    }
  }

  _notReady() {
    const dim = this.cfg.env.obs_dim;
    return {
      ready: false,
      done: false,
      reason: null,
      red: { obs: zeroObs(dim), events: blankEvents() },
      blue: { obs: zeroObs(dim), events: blankEvents() },
    };
  }

  /** Observations for a freshly reset arena (no events). */
  freshResult() {
    if (!this.isReady()) return this._notReady();
    const dim = this.cfg.env.obs_dim;
    const ro = this.red.observe(this.blue.entity(), this.dtTicks, 'opp');
    const bo = this.blue.observe(this.red.entity(), this.dtTicks, 'opp');
    return {
      ready: true,
      done: false,
      reason: null,
      red: { obs: ro ? ro.obs : zeroObs(dim), events: blankEvents() },
      blue: { obs: bo ? bo.obs : zeroObs(dim), events: blankEvents() },
    };
  }

  /** Resolve one step: observations, combat events, done flag. */
  collect() {
    if (!this.isReady()) return this._notReady();
    this.steps++;
    const dim = this.cfg.env.obs_dim;
    const ro = this.red.observe(this.blue.entity(), this.dtTicks, 'opp');
    const bo = this.blue.observe(this.red.entity(), this.dtTicks, 'opp');
    const er = this.red.drain();
    const eb = this.blue.drain();

    // `e` = my pending events, `o` = opponent's, `m` = my observation geometry.
    const build = (e, o, m) => {
      const hit = e.landed && o.damage > 0;
      const blockedContact = e.landed && e.targetBlocking && !hit;
      return {
        swing: e.swing,
        hit,
        crit: hit && e.crit,
        smash: hit && e.smash,
        miss: e.swing && !hit && !blockedContact,
        shield_break: blockedContact && e.weapon === 'axe',
        shield_block: o.landed && o.targetBlocking && o.weapon !== 'axe' && e.damage === 0,
        apple_low_hp: !!(e.apple && e.apple.low),
        apple_wasted: !!(e.apple && !e.apple.low),
        damage_taken: Math.round(e.damage * 100) / 100,
        kill: o.died,
        death: e.died,
        dist: m ? Math.round(m.geo.dist * 100) / 100 : 0,
        angle_deg: m ? Math.round(m.geo.angleDeg * 10) / 10 : 180,
      };
    };

    const killed = er.died || eb.died;
    const timeout = !killed && this.steps >= this.cfg.episode.max_steps;
    if (killed || timeout) this.needsReset = true;
    return {
      ready: true,
      done: killed || timeout,
      reason: killed ? 'kill' : timeout ? 'timeout' : null,
      red: { obs: ro ? ro.obs : zeroObs(dim), events: build(er, eb, ro) },
      blue: { obs: bo ? bo.obs : zeroObs(dim), events: build(eb, er, bo) },
    };
  }

  /** After a done step: keep the terminal obs and attach the post-reset obs. */
  attachFreshObs(result) {
    result.red.terminal_obs = result.red.obs;
    result.blue.terminal_obs = result.blue.obs;
    const fresh = this.freshResult();
    if (fresh.ready) {
      result.red.obs = fresh.red.obs;
      result.blue.obs = fresh.blue.obs;
    }
    result.ready = fresh.ready;
  }
}

module.exports = { Arena, blankEvents };
