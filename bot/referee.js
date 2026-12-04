'use strict';

const mineflayer = require('mineflayer');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The op'd `Referee` bot: builds arenas, teleports/heals fighters and listens for `!bot` chat.
 * Ops are exempt from vanilla's chat-spam kick, which is why it must be opped.
 */
class Referee {
  constructor(cfg) {
    this.cfg = cfg;
    this.bot = null;
    this.queue = [];
    this.pumping = false;
    this.waiters = [];
    this.chatHandler = null;
  }

  async connect() {
    const { host, port, version, auth, referee_name: name } = this.cfg.server;
    await new Promise((resolve, reject) => {
      const opts = { host, port, username: name, auth: auth || 'offline', hideErrors: true };
      if (version) opts.version = version;
      const bot = mineflayer.createBot(opts);
      this.bot = bot;
      const timer = setTimeout(() => reject(new Error('Referee join timed out')), 45000);
      bot.once('spawn', () => {
        clearTimeout(timer);
        resolve();
      });
      bot.on('error', (e) => {
        clearTimeout(timer);
        log.warn('Referee error:', e && e.message);
        reject(e);
      });
      bot.on('kicked', (r) => log.warn('Referee kicked:', String(r).slice(0, 160)));
      bot.on('chat', (username, message) => {
        if (username === name || !this.chatHandler) return;
        this.chatHandler(username, message);
      });
    });
    this.run(`gamemode spectator ${name}`);
    log.info(`Referee connected as ${name} (must be op: run "op ${name}" in the server console)`);
  }

  onChat(handler) {
    this.chatHandler = handler;
  }

  run(cmd) {
    this.queue.push(cmd.startsWith('/') ? cmd : `/${cmd}`);
    this._pump();
  }

  say(text) {
    this.queue.push(`[AI] ${text}`.slice(0, 250));
    this._pump();
  }

  idle() {
    if (!this.pumping && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  async _pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length) {
        const msg = this.queue.shift();
        try {
          this.bot.chat(msg);
        } catch (_) {
          /* not connected */
        }
        await sleep(this.cfg.server.command_interval_ms);
      }
    } finally {
      this.pumping = false;
      this.waiters.splice(0).forEach((resolve) => resolve());
    }
  }

  async setupWorld() {
    for (const rule of [
      'doImmediateRespawn true',
      'keepInventory true',
      'doDaylightCycle false',
      'doWeatherCycle false',
      'doMobSpawning false',
      'announceAdvancements false',
      'sendCommandFeedback false',
      'logAdminCommands false',
    ]) {
      this.run(`gamerule ${rule}`);
    }
    this.run('time set day');
    this.run('difficulty normal');
    await this.idle();
  }

  /** Floor + invisible barrier box (walls and ceiling) so fights never leave the arena. */
  async buildArena(arena) {
    const { x, y, z } = arena.center;
    const r = this.cfg.arenas.radius;
    this.run(`forceload add ${x - r - 1} ${z - r - 1} ${x + r + 1} ${z + r + 1}`);
    await this.idle();
    await sleep(500); // let the forced chunks load before /fill
    this.run(`fill ${x - r} ${y - 1} ${z - r} ${x + r} ${y - 1} ${z + r} minecraft:stone_bricks`);
    this.run(
      `fill ${x - r - 1} ${y} ${z - r - 1} ${x + r + 1} ${y + 6} ${z + r + 1} minecraft:barrier hollow`
    );
    await this.idle();
    log.info(`${arena.name} built at ${x},${y},${z}`);
  }
}

/**
 * Stand-in used on external servers (singleplayer LAN world / multiplayer): there is no op'd referee,
 * so no arenas, kits or teleports. `say` is routed to a sink (the DriftAI chat) when one is set.
 */
class NullReferee {
  constructor() {
    this.bot = null;
    this.chatHandler = null;
    this.sink = null;
  }

  async connect() {}

  onChat(handler) {
    this.chatHandler = handler;
  }

  run() {}

  say(text) {
    if (this.sink) this.sink(`[AI] ${text}`.slice(0, 250));
  }

  idle() {
    return Promise.resolve();
  }

  async setupWorld() {}

  async buildArena() {}
}

module.exports = { Referee, NullReferee };
