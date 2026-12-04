'use strict';

const { Agent } = require('./agent');
const { decodeAction, zeroObs } = require('./obs');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Mode C: one DriftAI bot joins the real world and fights the nearest human player. */
class PlaySession {
  constructor(cfg, referee, ignoreNames) {
    this.cfg = cfg;
    this.referee = referee;
    this.ignore = new Set(ignoreNames);
    this.agent = new Agent(cfg.server.play_name, cfg);
    this.dtTicks = cfg.episode.step_ms / 50;
    this.active = false;
  }

  async start() {
    if (this.active) return;
    const name = this.agent.username;
    await this.agent.connect();
    this.referee.run(`gamemode survival ${name}`);
    if (!this.agent.hasSword()) this.referee.run(`give ${name} minecraft:iron_sword`);
    await this.referee.idle();
    await sleep(400);
    await this.agent.equipSword();
    this.active = true;
    log.info(`${name} is in the world and ready to duel`);
  }

  async stop() {
    this.active = false;
    this.agent.disconnect();
  }

  release() {
    this.agent.release();
  }

  findTarget() {
    const bot = this.agent.bot;
    const me = this.agent.entity();
    if (!bot || !me) return null;
    let best = null;
    let bestDist = 40;
    for (const e of Object.values(bot.entities)) {
      if (e.type !== 'player' || !e.username || e.username === bot.username) continue;
      if (this.ignore.has(e.username)) continue;
      const d = me.position.distanceTo(e.position);
      if (d < bestDist) {
        best = e;
        bestDist = d;
      }
    }
    return best;
  }

  applyActions(action) {
    const target = this.findTarget();
    if (!target || !this.agent.alive) {
      this.agent.release();
      return;
    }
    this.agent.act(decodeAction(action, this.cfg.env), target);
  }

  collect() {
    const dim = this.cfg.env.obs_dim;
    const target = this.findTarget();
    this.agent.drain();
    const o = target && this.agent.alive ? this.agent.observe(target, this.dtTicks, target.username) : null;
    return {
      ready: !!o,
      done: false,
      reason: null,
      red: { obs: o ? o.obs : zeroObs(dim), events: {} },
    };
  }
}

module.exports = { PlaySession };
