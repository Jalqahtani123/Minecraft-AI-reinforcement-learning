'use strict';

const { Arena } = require('./arena');
const { PlaySession } = require('./play');
const { Referee } = require('./referee');
const { ViewerManager } = require('./viewer');
const { VARIANTS } = require('./mannequin');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODES = ['idle', 'mannequin', 'selfplay', 'play'];

const HELP =
  '!bot mannequin [stand|strafe|jump] | !bot train | !bot play | !bot stop | !bot watch <1-20> | !bot status';

/** Owns the referee, the 20 arenas, the single viewer and the DriftAI play session. */
class Controller {
  constructor(cfg) {
    this.cfg = cfg;
    this.referee = new Referee(cfg);
    this.viewer = new ViewerManager(cfg);
    this.arenas = [];
    this.play = null;
    this.mode = 'idle';
    this.variant = 'stand';
    this.watchIndex = cfg.viewer.default_arena;
    this.bridge = null;
    this.built = false;
    this._lock = Promise.resolve();
  }

  async init() {
    await this.referee.connect();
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

  setMode(mode, variant, source = 'python') {
    return this._enqueue(() => this._setMode(mode, variant, source));
  }

  _isActive(mode) {
    if (mode === 'idle') return true;
    if (mode === 'play') return !!(this.play && this.play.active);
    return this.arenas.length > 0 && this.arenas.every((a) => a.started);
  }

  async _setMode(mode, variant, source) {
    if (!MODES.includes(mode)) throw new Error(`unknown mode "${mode}"`);
    variant = VARIANTS.includes(variant) ? variant : this.variant;
    if (mode === this.mode && variant === this.variant && this._isActive(mode)) return;

    switch (mode) {
      case 'idle':
        this.arenas.forEach((a) => a.release());
        if (this.play) this.play.release();
        break;
      case 'mannequin':
      case 'selfplay':
        if (this.play) {
          await this.play.stop();
          this.play = null;
        }
        await this.ensureArenas();
        this.variant = variant;
        await Promise.all(this.arenas.map((a) => a.setMode(mode, variant)));
        break;
      case 'play':
        await this.shutdownArenas();
        if (!this.play) this.play = new PlaySession(this.cfg, this.referee, this._botNames());
        await this.play.start();
        break;
      default:
        break;
    }
    this.mode = mode;
    if (mode === 'mannequin') this.variant = variant;
    if (source === 'chat' && this.bridge) {
      this.bridge.sendMode({ mode, variant: this.variant });
    }
    log.info(`mode -> ${mode}${mode === 'mannequin' ? ` (${this.variant})` : ''}`);
  }

  _botNames() {
    const n = this.cfg.arenas.count;
    const names = [this.cfg.server.referee_name, this.cfg.server.play_name];
    for (let i = 1; i <= n; i++) {
      const p = String(i).padStart(2, '0');
      names.push(`Red_${p}`, `Blue_${p}`);
    }
    return names;
  }

  async ensureArenas() {
    if (this.arenas.length && this.arenas.every((a) => a.started)) return;
    const stagger = this.cfg.server.join_stagger_ms;
    if (!this.arenas.length) {
      const hooks = { onRedConnected: (arena) => this._onRedConnected(arena) };
      for (let i = 1; i <= this.cfg.arenas.count; i++) {
        this.arenas.push(new Arena(i, this.cfg, this.referee, hooks));
      }
    }
    await this.referee.setupWorld();
    if (!this.built && this.cfg.arenas.build_on_start) {
      for (const arena of this.arenas) await this.referee.buildArena(arena);
      this.built = true;
    }
    log.info(`joining ${this.arenas.length * 2} fighter bots...`);
    await Promise.all(this.arenas.map((a, i) => a.start(i * 2 * stagger)));
    await Promise.all(this.arenas.map((a) => a.initialize()));
    await this._attachViewer();
    log.info('all arenas online');
  }

  async shutdownArenas() {
    await this.viewer.detach();
    this.arenas.forEach((a) => a.stop());
  }

  async _attachViewer() {
    try {
      await this.viewer.watch(this.arenas[this.watchIndex - 1]);
    } catch (err) {
      log.warn('viewer failed to start:', err.message);
    }
  }

  _onRedConnected(arena) {
    if (arena.index === this.watchIndex && this.viewer.bot !== arena.red.bot) {
      this.viewer.watch(arena).catch((err) => log.warn('viewer reattach failed:', err.message));
    }
  }

  async watch(n) {
    const max = this.cfg.arenas.count;
    if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`arena must be 1-${max}`);
    this.watchIndex = n;
    if (this.mode === 'play') {
      this.say(`watch ${n} saved; there are no arenas in play mode`);
      return;
    }
    if (this.arenas.length && this.arenas.every((a) => a.started)) {
      await this._attachViewer();
    }
    this.say(`spectator window now shows Arena${String(n).padStart(2, '0')} (http://localhost:${this.cfg.viewer.port})`);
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
        this.say(`Mode A: mannequin training (${variant})`);
        await this.setMode('mannequin', variant, 'chat');
        break;
      }
      case 'train':
        this.say('Mode B: 20x parallel self-play');
        await this.setMode('selfplay', this.variant, 'chat');
        break;
      case 'play':
        this.say(`Mode C: ${this.cfg.server.play_name} inference-only duel (no data collected)`);
        await this.setMode('play', this.variant, 'chat');
        break;
      case 'stop':
        await this.setMode('idle', this.variant, 'chat');
        this.say('paused');
        break;
      case 'watch':
        await this.watch(parseInt(arg, 10));
        break;
      case 'status':
        this.say(`mode=${this.mode} watching=Arena${String(this.watchIndex).padStart(2, '0')}`);
        break;
      default:
        this.say(HELP);
    }
  }

  /** Reset every arena (or the play bot) and return fresh observations. */
  async resetAll() {
    await this._lock;
    if (this.mode === 'play') {
      return { mode: this.mode, arenas: this.play ? [this.play.collect()] : [] };
    }
    if (this.mode === 'idle' || !this.arenas.length) return { mode: this.mode, arenas: [] };
    await Promise.all(this.arenas.map((a) => a.reset()));
    return { mode: this.mode, watch: this.watchIndex, arenas: this.arenas.map((a) => a.freshResult()) };
  }

  /** One synchronous vectorised step across all arenas. */
  async step(msg) {
    const stepMs = this.cfg.episode.step_ms;
    if (this.mode === 'idle' || (this.mode !== 'play' && !this.arenas.length)) {
      await sleep(stepMs);
      return { mode: this.mode, arenas: [], active: 0 };
    }
    if (this.mode === 'play') {
      if (this.play) this.play.applyActions((msg.red || [])[0]);
      await sleep(stepMs);
      const r = this.play ? this.play.collect() : null;
      return { mode: this.mode, arenas: r ? [r] : [], active: r && r.ready ? 1 : 0 };
    }

    const red = msg.red || [];
    const blue = msg.blue || [];
    this.arenas.forEach((a, i) => a.applyActions(red[i], blue[i]));
    await sleep(stepMs);
    const results = this.arenas.map((a) => a.collect());
    const resets = this.arenas.filter((a, i) => results[i].done || a.wantsReset());
    if (resets.length) {
      await Promise.race([Promise.all(resets.map((a) => a.reset())), sleep(this.cfg.episode.reset_wait_ms)]);
    }
    this.arenas.forEach((a, i) => {
      if (results[i].done) a.attachFreshObs(results[i]);
    });
    return {
      mode: this.mode,
      watch: this.watchIndex,
      active: this.arenas.filter((a) => a.isReady()).length,
      arenas: results,
    };
  }

  async shutdown() {
    await this.viewer.detach();
    this.arenas.forEach((a) => a.stop());
    if (this.play) await this.play.stop();
  }
}

module.exports = { Controller, MODES };
