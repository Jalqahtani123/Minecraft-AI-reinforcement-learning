'use strict';

const { Agent } = require('./agent');
const { kitCommands } = require('./kit');
const { decodeAction, zeroObs, lookDir, OBS_DIM } = require('./obs');
const { blankEvents } = require('./arena');
const log = require('./log');
const { nearestPlayer, approachControls } = require('./hunter');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NEAR_BLOCKS = 8;

/** `PvpBot`, `PvpBot_2`, ... */
function playNames(base, n) {
  return Array.from({ length: n }, (_, k) => (k === 0 ? base : `${base}_${k + 1}`));
}

/** Team names of a brain-vs-brain match: `PvpRed`, `PvpRed_2`, ... vs `PvpBlue`, `PvpBlue_2`, ... */
const TEAM_BASE = { red: 'PvpRed', blue: 'PvpBlue' };

/**
 * Real-match mode: k PvpBot bots (1v1, 2v2, 3v3 or NvN) join a world with human players.
 * Targets are strictly opposing players: never another PvpBot bot and, when the server uses
 * scoreboard teams, never a player on the bot's own team (entity.team !== self.team).
 *
 * With `opts.teams` ({red: n, blue: n}) it is a brain-vs-brain match instead (1v1 Match, Connect to Server): a Red and a Blue
 * team of bots join the server, each team driven by its own brain, and they only target each other. Deaths count as the score.
 */
class PlaySession {
  constructor(cfg, referee, isBotName, opts = {}) {
    this.cfg = cfg;
    this.referee = referee;
    this.isBotName = isBotName;
    this.external = !!opts.external;
    this.kit = opts.kit || 'utility';
    this.onChat = opts.onChat || null;
    this.teams = null;
    if (opts.teams) {
      this.teams = {};
      for (const side of ['red', 'blue']) this.teams[side] = playNames(TEAM_BASE[side], opts.teams[side] || 1).map((n) => new Agent(n, cfg, null));
      this.agents = [...this.teams.red, ...this.teams.blue];
      this.side = new Map(this.agents.map((a) => [a.username, this.teams.red.includes(a) ? 'red' : 'blue']));
    } else this.agents = playNames(cfg.server.play_name, opts.bots || 1).map((n) => new Agent(n, cfg, null));
    this.score = { red: 0, blue: 0 };
    if (opts.onProblem) this.agents.forEach((a) => a.on('problem', opts.onProblem));
    this.names = new Set(this.agents.map((a) => a.username));
    this.lastScan = 0;
    this.active = false;
    // Auto-Hunt for every bot of a plain session (1v1 Match with Me (Human Player), 2v2): beyond takeover.engage_distance a bot
    // walks / sprints / jumps to the nearest real player within takeover.hunt_radius, inside it the brain fights (bot/hunter.js).
    const t = cfg.takeover || {};
    this.huntAll = !this.teams && !!opts.hunt;
    this.huntRadius = Number(t.hunt_radius) > 0 ? Number(t.hunt_radius) : 64;
    this.huntEngage = Number(t.engage_distance) > 0 ? Number(t.engage_distance) : 6;
    this.hunts = new Map(); // bot name -> {phase: idle | searching | approach | fight, target, dist}
  }

  /** Auto-Hunt on / off for every bot (TakeoverSession has its own one-bot version). */
  setHunt(on) {
    this.huntAll = !this.teams && !!on;
    if (!this.huntAll) {
      for (const a of this.agents) this._stopWalk(a);
      this.hunts.clear();
    }
    return this.huntAll;
  }

  _stopWalk(agent) {
    const h = this.hunts.get(agent.username);
    if (h && h.phase === 'approach') {
      try {
        agent.bot.clearControlStates();
      } catch (_) {
        /* not connected */
      }
    }
  }

  /** One Auto-Hunt tick for one bot; true while it walks (the brain waits), false once it is close enough to fight. */
  _huntWalk(agent) {
    const bot = agent.bot;
    const me = agent.entity();
    if (!bot || !me || !agent.alive) {
      this.hunts.set(agent.username, { phase: 'idle', target: null, dist: null });
      return true;
    }
    const near = nearestPlayer(me.position, this._players(agent), { radius: this.huntRadius, skip: (n) => this.isAlly(agent, n) });
    if (!near) {
      this._stopWalk(agent);
      this.hunts.set(agent.username, { phase: 'searching', target: null, dist: null });
      return true;
    }
    const dist = Math.round(near.dist * 10) / 10;
    if (near.dist <= this.huntEngage) {
      this._stopWalk(agent);
      this.hunts.set(agent.username, { phase: 'fight', target: near.entity.username, dist });
      return false;
    }
    const c = approachControls({ me: me.position, target: near.entity.position, collided: !!me.isCollidedHorizontally, onGround: !!me.onGround });
    bot.look(c.yaw, c.pitch, true).catch(() => {});
    bot.setControlState('forward', true);
    bot.setControlState('sprint', c.sprint);
    bot.setControlState('jump', c.jump);
    this.hunts.set(agent.username, { phase: 'approach', target: near.entity.username, dist });
    return true;
  }

  /** Auto-Hunt state per bot (the dashboard's 1v1 Match status line). */
  huntState() {
    return this.huntAll ? this.agents.map((a) => ({ bot: a.username, ...(this.hunts.get(a.username) || { phase: 'idle', target: null, dist: null }) })) : null;
  }

  async start() {
    if (this.active) return;
    for (const agent of this.agents) {
      await agent.connect();
      if (this.teams) agent.bot.on('death', () => (this.score[this.side.get(agent.username) === 'red' ? 'blue' : 'red'] += 1));
      await sleep(this.agents.length > 1 ? 1000 : 0);
    }
    const lead = this.agents[0].bot;
    if (this.external) {
      // Someone else's world: play with whatever is in each hotbar. PvpBot listens for !bot commands.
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
    if (this.teams) return this.side.get(name) === this.side.get(agent.username); // a match: only the other team is an enemy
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
      if (this.isAlly(agent, e.username) || (this.teams && !this.side.has(e.username))) continue; // a match ignores bystanders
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

  /** actions[k] for bot k (play), or red[k] / blue[k] per team (match). */
  applyActions(actions, blue = null) {
    const drive = (agents, acts) => agents.forEach((agent, k) => {
      const h = this.huntAll ? this.hunts.get(agent.username) : null;
      if (h && h.phase !== 'fight') return; // Auto-Hunt walks this bot; the brain takes over within engage_distance
      const target = this.findTarget(agent);
      if (!target || !agent.alive) {
        agent.release();
        return;
      }
      agent.act(decodeAction(acts && acts[k], this.cfg.env), target);
    });
    if (this.teams) {
      drive(this.teams.red, actions);
      drive(this.teams.blue, blue);
    } else drive(this.agents, actions);
  }

  blank() {
    const none = (agents) => agents.map(() => ({ obs: zeroObs(OBS_DIM), events: blankEvents(), ready: false, done: false }));
    if (this.teams) return { ready: false, done: false, reason: null, winner: null, red: none(this.teams.red), blue: none(this.teams.blue), score: { ...this.score } };
    return { ready: false, done: false, reason: null, winner: null, red: none(this.agents), blue: [] };
  }

  collect() {
    if (this.external && Date.now() - this.lastScan > 2000) {
      this.lastScan = Date.now();
      this.agents.forEach((a) => a.bot && a.bot.inventory && a.scanHotbar());
    }
    const look = (agent) => {
      if (this.huntAll && this._huntWalk(agent)) {
        agent.drain();
        return { obs: zeroObs(OBS_DIM), events: blankEvents(), ready: false, done: false };
      }
      const target = this.findTarget(agent);
      agent.drain(); // nothing is kept: play mode collects zero data
      const o = target && agent.alive ? agent.observe(target, this._counts(agent)) : null;
      return { obs: o ? o.obs : zeroObs(OBS_DIM), events: blankEvents(), ready: !!o, done: false };
    };
    if (this.teams) {
      const red = this.teams.red.map(look);
      const blue = this.teams.blue.map(look);
      return { ready: red.some((b) => b.ready) || blue.some((b) => b.ready), done: false, reason: null, winner: null, red, blue, score: { ...this.score } };
    }
    const bots = this.agents.map(look);
    return { ready: bots.some((b) => b.ready), done: false, reason: null, winner: null, red: bots, blue: [] };
  }

  telemetry() {
    const out = this.agents.map((a) => ({ ...a.telemetry(), team: this.teams && this.side.get(a.username) === 'blue' ? 'TeamB' : 'TeamA' })).filter((t) => t.name);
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

module.exports = { PlaySession, playNames, TEAM_BASE };
