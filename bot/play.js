'use strict';

const { Agent } = require('./agent');
const { kitCommands } = require('./kit');
const { decodeAction, zeroObs, lookDir, OBS_DIM } = require('./obs');
const { blankEvents } = require('./arena');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NEAR_BLOCKS = 8;

/** `DriftAI`, `DriftAI_2`, ... */
function playNames(base, n) {
  return Array.from({ length: n }, (_, k) => (k === 0 ? base : `${base}_${k + 1}`));
}

/**
 * Real-match mode: k DriftAI bots (1v1, 2v2, 3v3 or NvN) join a world with human players.
 * Targets are strictly opposing players: never another DriftAI bot and, when the server uses
 * scoreboard teams, never a player on the bot's own team (entity.team !== self.team).
 */
class PlaySession {
  constructor(cfg, referee, isBotName, opts = {}) {
    this.cfg = cfg;
    this.referee = referee;
    this.isBotName = isBotName;
    this.external = !!opts.external;
    this.kit = opts.kit || 'utility';
    this.onChat = opts.onChat || null;
    this.agents = playNames(cfg.server.play_name, opts.bots || 1).map((n) => new Agent(n, cfg, null));
    if (opts.onProblem) this.agents.forEach((a) => a.on('problem', opts.onProblem));
    this.names = new Set(this.agents.map((a) => a.username));
    this.lastScan = 0;
    this.active = false;
  }

  async start() {
    if (this.active) return;
    for (const agent of this.agents) {
      await agent.connect();
      await sleep(this.agents.length > 1 ? 1000 : 0);
    }
    const lead = this.agents[0].bot;
    if (this.external) {
      // Someone else's world: play with whatever is in each hotbar. DriftAI listens for !bot commands.
      await sleep(1500);
      this.agents.forEach((a) => a.scanHotbar());
      this.referee.sink = (text) => {
        try {
          lead.chat(text);
        } catch (_) {
          /* not connected */
        }
      };
      lead.on('chat', (user, msg) => {
        if (!this.names.has(user) && this.onChat) this.onChat(user, msg);
      });
    } else {
      for (const a of this.agents) {
        this.referee.run(`gamemode survival ${a.username}`);
        kitCommands(a.username, this.kit, 'strength').forEach((c) => this.referee.run(c));
      }
      await this.referee.idle();
      await sleep(400);
    }
    this.agents.forEach((a) => {
      a.resetEpisode();
      a.prepare();
    });
    this.active = true;
    log.info(`${[...this.names].join(', ')} in the world and ready to duel`);
  }

  async stop() {
    this.active = false;
    this.referee.sink = null;
    this.agents.forEach((a) => a.disconnect());
  }

  release() {
    this.agents.forEach((a) => a.release());
  }

  _teamOf(bot, name) {
    const t = bot.teamMap && bot.teamMap[name];
    return t ? t.team || t.name || null : null;
  }

  isAlly(agent, name) {
    if (this.names.has(name)) return true;
    const mine = this._teamOf(agent.bot, agent.username);
    return !!mine && this._teamOf(agent.bot, name) === mine;
  }

  _players(agent) {
    const bot = agent.bot;
    if (!bot) return [];
    return Object.values(bot.entities).filter(
      (e) => e.type === 'player' && e.username && e.username !== bot.username && !(this.isBotName(e.username) && !this.names.has(e.username))
    );
  }

  findTarget(agent) {
    const me = agent.entity();
    if (!me) return null;
    let best = null;
    let bestDist = 40;
    for (const e of this._players(agent)) {
      if (this.isAlly(agent, e.username)) continue;
      const d = me.position.distanceTo(e.position);
      if (d < bestDist) {
        best = e;
        bestDist = d;
      }
    }
    return best;
  }

  _counts(agent) {
    const me = agent.entity();
    let allies = 0;
    let enemies = 0;
    if (!me) return { allies, enemies };
    for (const e of this._players(agent)) {
      if (me.position.distanceTo(e.position) > NEAR_BLOCKS) continue;
      if (this.isAlly(agent, e.username)) allies++;
      else enemies++;
    }
    return { allies, enemies };
  }

  applyActions(actions) {
    this.agents.forEach((agent, k) => {
      const target = this.findTarget(agent);
      if (!target || !agent.alive) {
        agent.release();
        return;
      }
      agent.act(decodeAction(actions[k], this.cfg.env), target);
    });
  }

  blank() {
    const bots = this.agents.map(() => ({ obs: zeroObs(OBS_DIM), events: blankEvents(), ready: false, done: false }));
    return { ready: false, done: false, reason: null, winner: null, red: bots, blue: [] };
  }

  collect() {
    if (this.external && Date.now() - this.lastScan > 2000) {
      this.lastScan = Date.now();
      this.agents.forEach((a) => a.bot && a.bot.inventory && a.scanHotbar());
    }
    const bots = this.agents.map((agent) => {
      const target = this.findTarget(agent);
      agent.drain(); // nothing is kept: play mode collects zero data
      const o = target && agent.alive ? agent.observe(target, this._counts(agent)) : null;
      return { obs: o ? o.obs : zeroObs(OBS_DIM), events: blankEvents(), ready: !!o, done: false };
    });
    return { ready: bots.some((b) => b.ready), done: false, reason: null, winner: null, red: bots, blue: [] };
  }

  telemetry() {
    const out = this.agents.map((a) => ({ ...a.telemetry(), team: 'TeamA' })).filter((t) => t.name);
    const seen = new Set(out.map((t) => t.name));
    for (const agent of this.agents) {
      for (const e of this._players(agent)) {
        if (seen.has(e.username)) continue;
        seen.add(e.username);
        out.push({
          name: e.username,
          team: this.isAlly(agent, e.username) ? 'TeamA' : 'TeamB',
          x: e.position.x,
          y: e.position.y,
          z: e.position.z,
          yaw: e.yaw,
          pitch: e.pitch,
          dir: lookDir(e.yaw || 0, e.pitch || 0),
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
      }
    }
    return out;
  }
}

module.exports = { PlaySession, playNames };
