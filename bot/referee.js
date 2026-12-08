'use strict';

const mineflayer = require('mineflayer');
const log = require('./log');
const { arenaGeometry, buildCommands, forceloadArea } = require('./arena_layout');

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
      this.ended = false;
      bot.once('end', () => {
        if (this.bot === bot) this.ended = true;
      });
      const timer = setTimeout(() => reject(new Error('Referee join timed out')), 45000);
      bot.once('spawn', () => {
        clearTimeout(timer);
        resolve();
      });
      let lastError = null; // mineflayer emits 'error' twice for one refused connection: report it once
      bot.on('error', (e) => {
        clearTimeout(timer);
        const text = (e && (e.message || e.code)) || String(e);
        if (text !== lastError) log.warn('Referee error:', text);
        lastError = text;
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

  /** Connected and spawned (the arena watchdog reconnects a referee that dropped). */
  isUp() {
    return !!(this.bot && this.bot.entity && !this.ended);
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

  /** Game rules (1.21.11 snake_case names, verified against the Paper 1.21.11 GameRules class) + Team A / Team B. */
  async setupWorld() {
    for (const rule of WORLD_RULES) this.run(`gamerule ${rule}`);
    this.run('time set day');
    this.run('weather clear');
    this.run('difficulty normal');
    this.run('save-off'); // headless arenas: no world autosave while training (nothing in the arenas needs saving)
    for (const [team, color] of [['TeamA', 'red'], ['TeamB', 'blue']]) {
      this.run(`team add ${team}`);
      this.run(`team modify ${team} color ${color}`);
      this.run(`team modify ${team} friendlyFire false`);
    }
    await this.idle();
  }

  /**
   * Open stone-brick platform (no walls: getting knocked off is a ring-out) of the arena's layout (bot/arena_layout.js:
   * Flat Standard, Pillar / Void Ring-Out, Obstacle Cover, High-Ceiling Wind-Charge) under an invisible barrier ceiling.
   * Clears whatever an older / bigger arena left there first, so switching layout or size rebuilds cleanly.
   */
  async buildArena(arena) {
    const geo = arena.geo || arenaGeometry(this.cfg.arenas);
    const [x1, z1, x2, z2] = forceloadArea(arena.center, geo);
    this.run(`forceload add ${x1} ${z1} ${x2} ${z2}`);
    await this.idle();
    await sleep(500); // let the forced chunks load before /fill
    for (const cmd of buildCommands(arena.center, geo)) this.run(cmd);
    await this.idle();
    const { x, y, z } = arena.center;
    log.info(`${arena.name} built at ${x},${y},${z}: ${geo.label}, ${geo.width}x${geo.width} floor, ${geo.height} blocks of headroom`);
  }
}

/**
 * Stand-in used on external servers (singleplayer LAN world / multiplayer): there is no op'd referee,
 * so no arenas, kits or teleports. `say` is routed to a sink (a PvpBot bot's chat) when one is set.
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

  isUp() {
    return true;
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

const WORLD_RULES = [
  'immediate_respawn true',
  'keep_inventory true',
  'advance_time false',
  'advance_weather false',
  'spawn_mobs false',
  'spawn_monsters false',
  'spawn_phantoms false',
  'spawn_patrols false',
  'spawn_wandering_traders false',
  'spawn_wardens false',
  'random_tick_speed 0', // no crop / leaf / fire random ticks: the arenas are stone bricks and air
  'spread_vines false',
  'mob_griefing false',
  'max_entity_cramming 0', // no cramming checks between players standing in each other
  'locator_bar false', // no waypoint packets for every player
  'global_sound_events false',
  // Lockstep 20x: the bots step their physics on the server's own tick clock, but a burst after a Node / GC hiccup must
  // not be rubber-banded back ("moved too quickly"); every player on this local server is one of our bots.
  'player_movement_check false',
  'show_advancement_messages false',
  'show_death_messages false',
  'send_command_feedback false',
  'log_admin_commands false',
];

module.exports = { Referee, NullReferee, WORLD_RULES };
