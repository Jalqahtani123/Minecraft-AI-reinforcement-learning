'use strict';

const { Arena } = require('./arena');
const { PlaySession } = require('./play');
const { Referee, NullReferee } = require('./referee');
const { Viewer } = require('./viewer');
const { VARIANTS } = require('./mannequin');
const { presetName, PRESETS } = require('./kit');
const { validateCount, validateTeamSize } = require('./counts');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODES = ['idle', 'mannequin', 'scripted', 'selfplay', 'play'];
const BOT_NAME = /^(Red|Blue)(_\d+|\d+_\d+)$/;

// Commands understood from the terminal, the dashboard and `!bot ...` chat.
const COMMANDS = ['save', 'pause', 'resume', 'duel', 'train', 'watch', 'kit', 'team', 'status', 'quit', 'help'];
const HELP = '!bot save [tag] | pause | resume | duel | train | watch <n> | kit <sword|axe|utility> | team <1-10> | status | skill <1-10> | arenas <n> | mannequin [stand|strafe|jump]';

/** Owns the referee, the N team arenas, the dashboard and the DriftAI play session. */
class Manager {
  constructor(cfg, opts = {}) {
    this.cfg = cfg;
    this.external = !!opts.external; // LAN / multiplayer server: no referee, play mode only
    this.referee = this.external ? new NullReferee() : new Referee(cfg);
    this.viewer = new Viewer(cfg, this);
    this.arenas = [];
    this.count = validateCount(opts.arenas || cfg.parallel_arenas);
    this.teamSize = validateTeamSize(opts.teamSize || cfg.team_size);
    this.playBots = validateTeamSize(opts.bots || 1);
    this.kit = presetName(cfg.kit.preset);
    this.play = null;
    this.mode = 'idle';
    this.variant = 'stand';
    this.paused = false;
    this.skill = cfg.play.skill;
    this.watchIndex = cfg.viewer.default_arena;
    this.bridge = null;
    this.worldReady = false;
    this.built = new Set();
    this._lock = Promise.resolve();
  }

  arenaCount() {
    return this.mode === 'play' ? 0 : this.arenas.length || this.count;
  }

  currentArena() {
    return this.mode === 'play' ? null : this.arenas[this.watchIndex - 1] || null;
  }

  isBotName(name) {
    return BOT_NAME.test(name) || name === this.cfg.server.referee_name || /^DriftAI(_\d+)?$/.test(name);
  }

  async init() {
    await this.referee.connect();
    this.viewer.start();
    this.referee.onChat((user, msg) => {
      this.handleChat(user, msg).catch((err) => {
        log.warn('chat command failed:', err.message);
        this.referee.say(`error: ${err.message}`);
      });
    });
  }

  setBridge(bridge) {
    this.bridge = bridge;
  }

  say(text) {
    log.info(text);
    this.referee.say(text);
  }

  _enqueue(fn) {
    const p = this._lock.then(fn);
    this._lock = p.catch(() => {});
    return p;
  }

  /** `hello` from Python: mode, arena count, team size and kit in one go. */
  configure({ mode, variant, n_arenas: n, team_size: t, kit, bots }) {
    if (kit) this.setKit(kit);
    if (bots) this.playBots = validateTeamSize(bots);
    const p = this.setMode(mode, variant, 'python', n, t);
    if (!this.external) return p;
    // Nothing to retry against a server we do not control: report the join error and exit.
    return p.catch((err) => {
      log.error(`could not join the server: ${err.message}`);
      setTimeout(() => process.exit(2), 300);
      throw err;
    });
  }

  setMode(mode, variant, source = 'python', n = undefined, teamSize = undefined) {
    return this._enqueue(() => this._setMode(mode, variant, source, n, teamSize));
  }

  _isActive(mode) {
    if (mode === 'idle') return true;
    if (mode === 'play') return !!(this.play && this.play.active);
    return this.arenas.length > 0 && this.arenas.every((a) => a.started);
  }

  async _setMode(mode, variant, source, n, teamSize) {
    if (!MODES.includes(mode)) throw new Error(`unknown mode "${mode}"`);
    if (n !== undefined && n !== null) this.count = validateCount(n);
    if (teamSize !== undefined && teamSize !== null) this.teamSize = validateTeamSize(teamSize);
    variant = VARIANTS.includes(variant) ? variant : this.variant;
    const sameSize = this.arenas.length === 0 || (this.arenas.length === this.count && this.arenas[0].teamSize === this.teamSize);
    if (mode === this.mode && variant === this.variant && this._isActive(mode) && sameSize) return;

    switch (mode) {
      case 'idle':
        this.releaseAll();
        break;
      case 'mannequin':
      case 'scripted':
      case 'selfplay':
        if (this.play) {
          await this.play.stop();
          this.play = null;
        }
        await this.ensureArenas(this.count, this.teamSize);
        this.variant = variant;
        await Promise.all(this.arenas.map((a) => a.setMode(mode, variant)));
        break;
      case 'play':
        this.shutdownArenas();
        if (!this.play) {
          this.play = new PlaySession(this.cfg, this.referee, (u) => this.isBotName(u), {
            external: this.external,
            bots: this.playBots,
            kit: this.kit,
            onChat: (user, msg) => this.handleChat(user, msg).catch((e) => log.warn('chat command failed:', e.message)),
          });
        }
        await this.play.start();
        break;
      default:
        break;
    }
    this.mode = mode;
    if (mode === 'mannequin') this.variant = variant;
    if (source === 'chat') this.push({ type: 'mode', mode, variant: this.variant });
    log.info(`mode -> ${mode}${mode === 'mannequin' ? ` (${this.variant})` : ''}, ${this.arenas.length} arena(s) of ${this.teamSize}v${this.teamSize}`);
  }

  push(msg) {
    return !!(this.bridge && this.bridge.pushToControl(msg));
  }

  /** Create / start / stop arenas so exactly `n` arenas of `teamSize`v`teamSize` are online. */
  async ensureArenas(n, teamSize) {
    if (this.arenas.length && this.arenas[0].teamSize !== teamSize) this.shutdownArenas(); // rebuild teams
    while (this.arenas.length > n) this.arenas.pop().stop();
    if (this.watchIndex > n) this.watchIndex = 1;
    while (this.arenas.length < n) {
      const arena = new Arena(this.arenas.length + 1, this.cfg, this.referee, teamSize);
      arena.setKit(this.kit);
      this.arenas.push(arena);
    }
    const pending = this.arenas.filter((a) => !a.started);
    if (!pending.length) return;
    if (!this.worldReady) {
      await this.referee.setupWorld();
      this.worldReady = true;
    }
    if (this.cfg.arenas.build_on_start) {
      for (const arena of pending) {
        if (!this.built.has(arena.index)) {
          await this.referee.buildArena(arena);
          this.built.add(arena.index);
        }
      }
    }
    const stagger = this.cfg.server.join_stagger_ms * 2 * teamSize;
    log.info(`joining ${pending.length * 2 * teamSize} fighter bots for ${pending.length} arena(s) of ${teamSize}v${teamSize}...`);
    await Promise.all(pending.map((a, i) => a.start(i * stagger)));
    await Promise.all(pending.map((a) => a.initialize()));
    log.info(`${this.arenas.length} arena(s) online`);
  }

  shutdownArenas() {
    this.arenas.forEach((a) => a.stop());
    this.arenas = [];
  }

  releaseAll() {
    this.arenas.forEach((a) => a.release());
    if (this.play) this.play.release();
  }

  setPaused(value) {
    this.paused = !!value;
    if (this.paused) this.releaseAll();
    else this.arenas.forEach((a) => a.pauseClock());
    this.viewer.setInfo({ paused: this.paused });
  }

  setKit(preset) {
    this.kit = presetName(preset);
    this.arenas.forEach((a) => a.setKit(this.kit));
    if (this.play) this.play.kit = this.kit;
    return this.kit;
  }

  async watch(n) {
    const max = this.arenas.length || this.count;
    if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`arena must be 1-${max}`);
    this.watchIndex = n;
    return `dashboard now shows Arena${String(n).padStart(2, '0')}`;
  }

  // ---- batched stepping (one request per tick for every bot in every arena) -------------
  _blank() {
    return this.arenas.map((a) => a._notReady());
  }

  /** Initial observations for all arenas (resets any arena that needs it, in parallel). */
  async resetAll() {
    await this._lock;
    if (this.mode === 'play') return this.play ? [this.play.collect()] : [];
    if (this.mode === 'idle') return this._blank();
    await Promise.all(this.arenas.filter((a) => a.wantsReset()).map((a) => a.reset()));
    return this.arenas.map((a) => a.freshResult());
  }

  /**
   * red[i][k] / blue[i][k]: action of bot k of arena i (blue is null unless Python drives it).
   * All arenas advance concurrently; finished arenas reset in the background.
   */
  async stepAll(red, blue) {
    const stepMs = this.cfg.episode.step_ms;
    if (this.mode === 'play') {
      if (!this.play || this.paused) {
        await sleep(stepMs);
        return this.play ? [this.play.blank()] : [];
      }
      this.play.applyActions((red && red[0]) || []);
      await sleep(stepMs);
      return [this.play.collect()];
    }
    if (this.mode === 'idle' || this.paused || !this.arenas.length) {
      await sleep(stepMs);
      return this._blank();
    }
    this.arenas.forEach((a, i) => a.applyActions(red && red[i], blue && blue[i]));
    await sleep(stepMs);
    const results = this.arenas.map((a) => {
      const r = a.collect();
      a.kickReset();
      return r;
    });
    const w = this.currentArena();
    if (w) this.viewer.onStep(w, results[w.index - 1]);
    return results;
  }

  // ---- commands (terminal / dashboard / chat all end up here or in Python) ---------------
  async handleCommand(cmd, arg, source = 'dashboard') {
    cmd = String(cmd).trim().toLowerCase();
    if (!COMMANDS.includes(cmd)) throw new Error(`unknown command "${cmd}" (${COMMANDS.join(', ')})`);
    if (cmd === 'help') return HELP;
    if (cmd === 'watch') return this.watch(parseInt(arg, 10));
    if (cmd === 'kit') {
      const preset = this.setKit(arg);
      this.push({ type: 'command', cmd: 'kit', arg: preset, source });
      return `kit -> ${PRESETS[preset].label} (from the next round)`;
    }
    if (cmd === 'team') validateTeamSize(parseInt(arg, 10));
    if (this.push({ type: 'command', cmd, arg: arg === undefined ? null : arg, source })) return `${cmd} sent to the trainer`;
    if (cmd === 'pause' || cmd === 'resume') {
      this.setPaused(cmd === 'pause');
      return this.paused ? 'paused' : 'resumed';
    }
    throw new Error('no trainer connected: start scripts/train or scripts/play first');
  }

  async handleChat(username, message) {
    if (!message || !message.startsWith('!bot')) return;
    const allowed = this.cfg.controllers || [];
    if (allowed.length && !allowed.includes(username)) return;
    const [, cmdRaw, arg] = message.trim().split(/\s+/);
    const cmd = (cmdRaw || 'help').toLowerCase();
    switch (cmd) {
      case 'mannequin': {
        const variant = (arg || 'stand').toLowerCase();
        if (!VARIANTS.includes(variant)) {
          this.say(`mannequin variant must be one of: ${VARIANTS.join(', ')}`);
          return;
        }
        if (!this.push({ type: 'mode', mode: 'mannequin', variant })) this.say('no trainer connected');
        else this.say(`mannequin training (${variant})`);
        return;
      }
      case 'skill': {
        const v = parseInt(arg, 10);
        if (!Number.isInteger(v) || v < 1 || v > 10) {
          this.say('usage: !bot skill <1-10> (10 = full strength)');
          return;
        }
        this.skill = v;
        this.viewer.setInfo({ skill: v });
        this.push({ type: 'skill', value: v });
        this.say(`skill set to ${v}/10`);
        return;
      }
      case 'arenas': {
        const n = validateCount(parseInt(arg, 10));
        if (this.push({ type: 'resize', n })) this.say(`resizing to ${n} parallel arenas`);
        else this.say('no trainer connected');
        return;
      }
      case 'stop':
        this.say(await this.handleCommand('pause', null, 'chat'));
        return;
      case 'status':
        this.say(`mode=${this.mode} arenas=${this.arenas.length} team=${this.teamSize}v${this.teamSize} kit=${this.kit} watching=Arena${String(this.watchIndex).padStart(2, '0')} paused=${this.paused}`);
        return;
      default:
        if (COMMANDS.includes(cmd)) this.say(await this.handleCommand(cmd, arg, 'chat'));
        else this.say(HELP);
    }
  }

  async shutdown() {
    this.viewer.stop();
    this.arenas.forEach((a) => a.stop());
    if (this.play) await this.play.stop();
  }
}

module.exports = { Manager, MODES, COMMANDS };
