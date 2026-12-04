'use strict';

const { Arena } = require('./arena');
const { PlaySession } = require('./play');
const { Referee, NullReferee } = require('./referee');
const { ViewerManager } = require('./viewer');
const { Hud } = require('./hud');
const { VARIANTS } = require('./mannequin');
const { zeroObs } = require('./obs');
const { validateCount } = require('./counts');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODES = ['idle', 'mannequin', 'scripted', 'selfplay', 'play'];
const BOT_NAME = /^(Red|Blue)_\d+$/;

const HELP =
  '!bot mannequin [stand|strafe|jump] | train [stage] | play | skill <1-10> | stop | watch <n> | arenas <n> | status';

/** Owns the referee, the N arenas, the single viewer + HUD and the DriftAI play session. */
class Manager {
  constructor(cfg, opts = {}) {
    this.cfg = cfg;
    this.external = !!opts.external; // LAN / multiplayer server: no referee, play mode only
    this.referee = this.external ? new NullReferee() : new Referee(cfg);
    this.hud = new Hud(cfg, this);
    this.viewer = new ViewerManager(cfg, this.hud);
    this.arenas = [];
    this.count = validateCount(opts.arenas || cfg.parallel_arenas);
    this.play = null;
    this.mode = 'idle';
    this.variant = 'stand';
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
    return BOT_NAME.test(name) || name === this.cfg.server.referee_name || name === this.cfg.server.play_name;
  }

  async init() {
    await this.referee.connect();
    this.hud.start();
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

  /** `hello` from the Python trainer: arena count + mode in one go. */
  configure({ mode, variant, n_arenas: n }) {
    const p = this.setMode(mode, variant, 'python', n);
    if (!this.external) return p;
    // Nothing to retry against a server we do not control: report the join error and exit.
    return p.catch((err) => {
      log.error(`could not join the server: ${err.message}`);
      setTimeout(() => process.exit(2), 300);
      throw err;
    });
  }

  setMode(mode, variant, source = 'python', n = undefined) {
    return this._enqueue(() => this._setMode(mode, variant, source, n));
  }

  _isActive(mode) {
    if (mode === 'idle') return true;
    if (mode === 'play') return !!(this.play && this.play.active);
    return this.arenas.length > 0 && this.arenas.every((a) => a.started);
  }

  async _setMode(mode, variant, source, n) {
    if (!MODES.includes(mode)) throw new Error(`unknown mode "${mode}"`);
    if (n !== undefined && n !== null) this.count = validateCount(n);
    variant = VARIANTS.includes(variant) ? variant : this.variant;
    const sameSize = this.arenas.length === 0 || this.arenas.length === this.count;
    if (mode === this.mode && variant === this.variant && this._isActive(mode) && sameSize) return;

    switch (mode) {
      case 'idle':
        this.arenas.forEach((a) => a.release());
        if (this.play) this.play.release();
        break;
      case 'mannequin':
      case 'scripted':
      case 'selfplay':
        if (this.play) {
          await this.play.stop();
          this.play = null;
        }
        await this.ensureArenas(this.count);
        this.variant = variant;
        await Promise.all(this.arenas.map((a) => a.setMode(mode, variant)));
        break;
      case 'play':
        await this.shutdownArenas();
        if (!this.play) {
          this.play = new PlaySession(this.cfg, this.referee, (u) => this.isBotName(u), {
            external: this.external,
            onChat: (user, msg) => this.handleChat(user, msg).catch((e) => log.warn('chat command failed:', e.message)),
          });
        }
        await this.play.start();
        if (!this.viewer.bot) this.hud.standalone();
        break;
      default:
        break;
    }
    this.mode = mode;
    if (mode === 'mannequin') this.variant = variant;
    if (source === 'chat') this.push({ type: 'mode', mode, variant: this.variant });
    log.info(`mode -> ${mode}${mode === 'mannequin' ? ` (${this.variant})` : ''}, ${this.arenas.length} arena(s)`);
  }

  push(msg) {
    return !!(this.bridge && this.bridge.pushToControl(msg));
  }

  /** Create / start / stop arenas so exactly `n` are online (Arena01..Arena<n>). */
  async ensureArenas(n) {
    while (this.arenas.length > n) this.arenas.pop().stop();
    if (this.watchIndex > n) this.watchIndex = 1;
    const hooks = { onRedConnected: (arena) => this._onRedConnected(arena) };
    while (this.arenas.length < n) {
      this.arenas.push(new Arena(this.arenas.length + 1, this.cfg, this.referee, hooks));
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
    const stagger = this.cfg.server.join_stagger_ms;
    log.info(`joining ${pending.length * 2} fighter bots for ${pending.length} arena(s)...`);
    await Promise.all(pending.map((a, i) => a.start(i * 2 * stagger)));
    await Promise.all(pending.map((a) => a.initialize()));
    await this._attachViewer();
    log.info(`${this.arenas.length} arena(s) online`);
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
    if (!this.viewer.bot) this.hud.standalone();
  }

  _onRedConnected(arena) {
    if (arena.index === this.watchIndex && this.viewer.bot !== arena.red.bot) {
      this.viewer.watch(arena).catch((err) => log.warn('viewer reattach failed:', err.message));
    }
  }

  async watch(n) {
    const max = this.arenas.length || this.count;
    if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`arena must be 1-${max}`);
    this.watchIndex = n;
    if (this.mode === 'play') {
      this.say(`watch ${n} saved; there are no arenas in play mode`);
      return;
    }
    if (this.arenas.length && this.arenas.every((a) => a.started)) await this._attachViewer();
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
        if (!this.push({ type: 'mode', mode: 'train', stage: arg || undefined })) {
          this.say('no trainer connected: start scripts/train first');
        } else {
          this.say(`Mode B: curriculum training${arg ? ` from ${arg}` : ''}`);
        }
        break;
      case 'play':
        this.say(`Mode C: ${this.cfg.server.play_name} inference-only duel (skill ${this.skill}/10, no data collected)`);
        await this.setMode('play', this.variant, 'chat');
        break;
      case 'skill': {
        const v = parseInt(arg, 10);
        if (!Number.isInteger(v) || v < 1 || v > 10) {
          this.say('usage: !bot skill <1-10> (10 = full strength)');
          return;
        }
        this.skill = v;
        this.hud.setInfo({ skill: v });
        this.push({ type: 'skill', value: v });
        this.say(this.mode === 'play' ? `skill set to ${v}/10` : `skill ${v}/10 saved; it applies in !bot play`);
        break;
      }
      case 'arenas': {
        const n = validateCount(parseInt(arg, 10));
        if (this.push({ type: 'resize', n })) {
          this.say(`resizing to ${n} parallel arenas (the trainer rebuilds its environments)`);
        } else {
          await this.setMode(this.mode === 'idle' ? 'idle' : this.mode, this.variant, 'chat', n);
          this.say(`arena count set to ${n}`);
        }
        break;
      }
      case 'stop':
        await this.setMode('idle', this.variant, 'chat');
        this.say('paused');
        break;
      case 'watch':
        await this.watch(parseInt(arg, 10));
        break;
      case 'status':
        this.say(`mode=${this.mode} arenas=${this.arenas.length} watching=Arena${String(this.watchIndex).padStart(2, '0')} skill=${this.skill}`);
        break;
      default:
        this.say(HELP);
    }
  }

  _blankResult() {
    const dim = this.cfg.env.obs_dim;
    return {
      ready: false,
      done: false,
      reason: null,
      red: { obs: zeroObs(dim), events: {} },
      blue: { obs: zeroObs(dim), events: {} },
    };
  }

  /** Reset one arena (or fetch the play bot's observation) -> fresh result. */
  async resetArena(i) {
    await this._lock; // wait out any mode change in progress
    if (this.mode === 'play') return this.play && i === 0 ? this.play.collect() : this._blankResult();
    const a = this.arenas[i];
    if (this.mode === 'idle' || !a) return this._blankResult();
    await a.reset();
    return a.freshResult();
  }

  /** One independent step of arena `i` (all arenas advance concurrently on their own sockets). */
  async stepArena(i, red, blue) {
    const stepMs = this.cfg.episode.step_ms;
    if (this.mode === 'play') {
      if (!this.play || i !== 0) {
        await sleep(stepMs);
        return this._blankResult();
      }
      this.play.applyActions(red);
      await sleep(stepMs);
      return this.play.collect();
    }
    const a = this.arenas[i];
    if (this.mode === 'idle' || !a) {
      await sleep(stepMs);
      return this._blankResult();
    }
    a.applyActions(red, blue);
    await sleep(stepMs);
    const r = a.collect();
    if (r.done || a.wantsReset()) {
      await Promise.race([a.reset(), sleep(this.cfg.episode.reset_wait_ms)]);
    }
    if (r.done) a.attachFreshObs(r);
    r.watch = this.watchIndex;
    this.hud.onStep(a, r);
    return r;
  }

  async shutdown() {
    this.hud.stop();
    await this.viewer.detach();
    this.arenas.forEach((a) => a.stop());
    if (this.play) await this.play.stop();
  }
}

module.exports = { Manager, MODES };
