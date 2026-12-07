'use strict';

const { Arena } = require('./arena');
const { PlaySession } = require('./play');
const { Referee, NullReferee } = require('./referee');
const { Viewer } = require('./viewer');
const { VARIANTS, ARENA_VARIANTS } = require('./opponents');
const { presetName, PRESETS } = require('./kit');
const { persistArenaCount, validateCount, validateTeamSize } = require('./counts');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODES = ['idle', 'mannequin', 'scripted', 'selfplay', 'play', 'match', 'screen'];
const SOLO_MODES = ['play', 'screen']; // no arenas
const BOT_NAME = /^(Red|Blue)(_\d+|\d+_\d+)$/;

// Commands understood from the terminal, the dashboard and `!bot ...` chat.
const COMMANDS = ['save', 'pause', 'resume', 'duel', 'train', 'watch', 'kit', 'team', 'status', 'quit', 'help'];
const HELP = '!bot save [tag] | pause | resume | duel | train | watch <n> | kit <sword|axe|utility> | team <1-10> | status | skill <1-10> | arenas <n> | mannequin [stand|strafe|jump]';

/** Owns the referee, the N team arenas, the dashboard and the PvpBot play session. */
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
    this.target = null; // {host, port, auth} for play; null = the configured server
    this.matchTarget = null; // 1v1 Match: {host, port} of the server to connect to; null = Localhost Only (local PaperMC arena)
    this.notice = null; // last problem shown in the dashboard banner {level, text, t}
    this.launch = opts.launch || 'idle'; // the view the launcher asked for (the dashboard opens it directly, no chooser)
    this.standalone = !!opts.standalone; // Screen Control: no PaperMC until Training / Fight Bot asks for it
    this.serverReady = this.external;
    this._ready = null;
    this.mode = 'idle';
    this.variant = 'stand';
    this.paused = false;
    this.speed = 1; // dashboard speed preset (1 / 5 / 20): local-server tick rate = 20 x speed
    this.skill = cfg.play.skill;
    this.watchIndex = cfg.viewer.default_arena;
    this.bridge = null;
    this.worldReady = false;
    this.built = new Set();
    this._lock = Promise.resolve();
  }

  /** No arenas right now: play / screen, or a match on another server (its bots are a PlaySession). */
  _solo() {
    return SOLO_MODES.includes(this.mode) || (this.mode === 'match' && !!this.play);
  }

  arenaCount() {
    return this._solo() ? 0 : this.arenas.length || this.count;
  }

  currentArena() {
    return this._solo() ? null : this.arenas[this.watchIndex - 1] || null;
  }

  /** Show a problem (join error, kick, ...) in the dashboard banner; the UI translates it to plain English. */
  report(text, level = 'error') {
    this.notice = { level, text: String(text).slice(0, 500), t: Date.now() };
    if (level === 'error') log.warn(text);
    else log.info(text);
  }

  /** Is {host, port} the server this bot server manages (the local Paper server)? */
  isHomeServer(t) {
    if (!t) return true;
    const local = (h) => ['127.0.0.1', 'localhost', '::1'].includes(String(h).toLowerCase());
    const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase() || (local(a) && local(b));
    return same(t.host, this.cfg.server.host) && Number(t.port) === Number(this.cfg.server.port);
  }

  /** cfg copy pointing at the requested play / screen server. */
  _targetCfg() {
    if (!this.target || this.isHomeServer(this.target)) return this.cfg;
    return { ...this.cfg, server: { ...this.cfg.server, host: this.target.host, port: this.target.port, auth: this.target.auth || 'offline' } };
  }

  isBotName(name) {
    return BOT_NAME.test(name) || name === this.cfg.server.referee_name || /^Pvp(Bot|Red|Blue)(_\d+)?$/.test(name);
  }

  /**
   * Dashboard first (so START.bat can open the browser right away), then the referee. With
   * `waitForServer` the referee keeps retrying while the local Paper server is still booting.
   */
  async init(opts = {}) {
    await this.viewer.start();
    if (this.standalone) return; // dashboard only: PaperMC starts on demand (ensureLocalServer)
    this._ready = this._connectReferee(opts.waitForServer ? opts.waitForServerS || 600 : 0);
    await this._ready;
  }

  async _connectReferee(waitS) {
    const deadline = Date.now() + waitS * 1000;
    for (;;) {
      try {
        await this.referee.connect();
        break;
      } catch (err) {
        if (Date.now() > deadline) {
          this.report(`could not reach the Minecraft server at ${this.cfg.server.host}:${this.cfg.server.port}: ${err.message || err.code || err}`);
          throw err;
        }
        await sleep(3000);
      }
    }
    this.serverReady = true;
    this.referee.onChat((user, msg) => {
      this.handleChat(user, msg).catch((err) => {
        log.warn('chat command failed:', err.message);
        this.referee.say(`error: ${err.message}`);
      });
    });
  }

  /** 'off' (standalone, never asked), 'starting' or 'ready'. */
  get localServer() {
    return this.serverReady ? 'ready' : this._ready ? 'starting' : this.standalone ? 'off' : 'starting';
  }

  /** Standalone mode: ask the supervisor to start PaperMC (Training / Fight Bot need it), then connect the referee. */
  ensureLocalServer() {
    if (this.serverReady || this._ready) return this._ready || Promise.resolve();
    if (typeof process.send !== 'function') throw new Error('the local server is not managed here: start MC-RL-bot with START.bat / ./start.sh or run PaperMC yourself');
    log.info('standalone: starting the local PaperMC server on request');
    process.send({ type: 'start-local-server' });
    this._ready = this._connectReferee(this.cfg.local_server ? this.cfg.local_server.ready_timeout_s + 120 : 600);
    return this._ready;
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
  configure({ mode, variant, n_arenas: n, team_size: t, kit, bots, host, port, microsoft, target }) {
    if (kit) this.setKit(kit);
    if (mode === 'match') {
      // 1v1 Match (no training): Localhost Only = one arena on the local PaperMC (started on demand); Connect to Server = the Red and
      // Blue bots join host:port directly and no local PaperMC is needed. Python drives both teams with their own brains.
      const next = target === 'server' && host ? { host: String(host), port: Number(port) || 25565, auth: 'offline' } : null;
      this.matchTarget = next && !this.isHomeServer(next) ? next : null;
      return this.setMode('match', 'stand', 'python', 1, t).catch((err) => {
        this.report(`could not start the match: ${err.message}`);
        throw err;
      });
    }
    if (bots) this.playBots = validateTeamSize(bots);
    if (mode === 'play' && !this.external) {
      const next = host ? { host: String(host), port: Number(port) || 25565, auth: microsoft ? 'microsoft' : 'offline' } : null;
      this.target = next && !this.isHomeServer(next) ? next : null;
    }
    const p = this.setMode(mode, variant, 'python', n, t);
    if (!this.external) {
      return p.catch((err) => {
        this.report(`could not start ${mode}: ${err.message}`);
        throw err;
      });
    }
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

  _matchKey() {
    return this.matchTarget ? `match:${this.matchTarget.host}:${this.matchTarget.port}:${this.teamSize}` : 'match:home';
  }

  _isActive(mode) {
    if (mode === 'idle') return true;
    if (mode === 'match') {
      if (this.matchTarget) return !!(this.play && this.play.active && this.play.targetKey === this._matchKey());
      return !this.play && this.arenas.length > 0 && this.arenas.every((a) => a.started && a.mode === 'selfplay');
    }
    if (mode === 'play') return !!(this.play && this.play.active && this.play.targetKey === this._targetKey() && this.play.agents.length === this.playBots);
    if (mode === 'screen') return this.mode === 'screen';
    return this.arenas.length > 0 && this.arenas.every((a) => a.started);
  }

  _targetKey() {
    return this.target ? `${this.target.host}:${this.target.port}` : 'home';
  }

  async _stopSolo() {
    if (this.play) await this.play.stop();
    this.play = null;
  }

  async _setMode(mode, variant, source, n, teamSize) {
    if (!MODES.includes(mode)) throw new Error(`unknown mode "${mode}"`);
    const remote = (mode === 'play' && this.target) || (mode === 'match' && this.matchTarget); // another server: no local referee
    if (mode !== 'idle' && mode !== 'screen' && !remote && !this.serverReady) { // Screen Control never needs PaperMC
      if (this.standalone) await this.ensureLocalServer(); // Training / Fight Bot (home server) need PaperMC
      else if (this._ready) await this._ready;
    }
    if (n !== undefined && n !== null) this.count = validateCount(n);
    if (teamSize !== undefined && teamSize !== null) this.teamSize = validateTeamSize(teamSize);
    variant = ARENA_VARIANTS.includes(variant) ? variant : this.variant;
    const sameSize = this.arenas.length === 0 || (this.arenas.length === this.count && this.arenas[0].teamSize === this.teamSize);
    if (mode === this.mode && variant === this.variant && this._isActive(mode) && sameSize) return;

    switch (mode) {
      case 'idle':
        this.releaseAll();
        if (!this.external) await this._stopSolo(); // dashboard menu: play / screen bots leave the world
        break;
      case 'mannequin':
      case 'scripted':
      case 'selfplay':
        await this._stopSolo();
        await this.ensureArenas(this.count, this.teamSize);
        this.variant = variant;
        await Promise.all(this.arenas.map((a) => a.setMode(mode, variant)));
        break;
      case 'play': {
        this.shutdownArenas();
        const key = this._targetKey();
        if (this.play && (this.play.targetKey !== key || this.play.agents.length !== this.playBots)) await this._stopSolo();
        if (!this.play) {
          const away = !!this.target;
          this.play = new PlaySession(this._targetCfg(), away ? new NullReferee() : this.referee, (u) => this.isBotName(u), {
            external: this.external || away,
            bots: this.playBots,
            kit: this.kit,
            onChat: (user, msg) => this.handleChat(user, msg).catch((e) => log.warn('chat command failed:', e.message)),
            onProblem: (text, level) => this.report(text, level),
          });
          this.play.targetKey = key;
        }
        try {
          await this.play.start();
        } catch (err) {
          await this._stopSolo();
          throw err;
        }
        break;
      }
      case 'match':
        if (this.matchTarget) {
          this.shutdownArenas();
          const key = this._matchKey();
          if (this.play && this.play.targetKey !== key) await this._stopSolo();
          if (!this.play) {
            const t = this.matchTarget;
            const cfg = { ...this.cfg, server: { ...this.cfg.server, host: t.host, port: t.port, auth: t.auth } };
            this.play = new PlaySession(cfg, new NullReferee(), (u) => this.isBotName(u), {
              external: true,
              teams: { red: this.teamSize, blue: this.teamSize },
              kit: this.kit,
              onProblem: (text, level) => this.report(text, level),
            });
            this.play.targetKey = key;
          }
          try {
            await this.play.start();
          } catch (err) {
            await this._stopSolo();
            throw err;
          }
        } else {
          await this._stopSolo();
          await this.ensureArenas(1, this.teamSize); // one arena you can join and watch at 127.0.0.1:25565
          await Promise.all(this.arenas.map((a) => a.setMode('selfplay', variant)));
        }
        break;
      case 'screen':
        // Screen Control is client-side: Python captures your Minecraft window (rl/screen_vision.py) and sends the input.
        // Node only shows the dashboard; no bot joins any server and no arenas run.
        this.shutdownArenas();
        await this._stopSolo();
        break;
      default:
        break;
    }
    this.mode = mode;
    if (mode !== 'idle') this.notice = null; // a fresh start clears the last problem
    if (mode === 'mannequin') this.variant = variant;
    if (source === 'chat') this.push({ type: 'mode', mode, variant: this.variant });
    log.info(`mode -> ${mode}${mode === 'mannequin' ? ` (${this.variant})` : ''}, ${this.arenas.length} arena(s) of ${this.teamSize}v${this.teamSize}`);
  }

  push(msg) {
    return !!(this.bridge && this.bridge.pushToControl(msg));
  }

  /** Is a trainer (Python) connected right now? */
  hasTrainer() {
    const c = this.bridge && this.bridge.control;
    return !!(c && c.readyState === 1);
  }

  /** Create / start / stop arenas so exactly `n` arenas of `teamSize`v`teamSize` are online. */
  async ensureArenas(n, teamSize) {
    if (this.arenas.length && this.arenas[0].teamSize !== teamSize) this.shutdownArenas(); // rebuild teams
    while (this.arenas.length > n) this.arenas.pop().stop();
    if (this.watchIndex > n) this.watchIndex = 1;
    while (this.arenas.length < n) {
      const arena = new Arena(this.arenas.length + 1, this.cfg, this.referee, teamSize);
      arena.setPaused(this.paused);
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
    this.arenas.forEach((a) => a.setPaused(this.paused)); // fighters swing nothing while paused
    if (this.paused) this.releaseAll();
    this.viewer.setInfo({ paused: this.paused });
  }

  /** Speed preset 1x / 5x / 20x: `/tick rate` on the local server (needs the op'd referee; no-op on external servers). */
  setSpeed(mult) {
    if (![1, 5, 20].includes(mult)) throw new Error('speed must be 1, 5 or 20');
    this.speed = mult;
    this.referee.run(`tick rate ${20 * mult}`);
    this.viewer.setInfo({ speed_preset: mult });
    return mult;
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
    if (this.mode === 'play' || (this.mode === 'match' && this.play)) return this.play ? [this.play.collect()] : [];
    if (this.mode === 'idle' || this.mode === 'screen') return this._blank();
    await Promise.all(this.arenas.filter((a) => a.wantsReset()).map((a) => a.reset()));
    return this.arenas.map((a) => a.freshResult());
  }

  /**
   * red[i][k] / blue[i][k]: action of bot k of arena i (blue is null unless Python drives it).
   * All arenas advance concurrently; finished arenas reset in the background.
   */
  async stepAll(red, blue, ctrl) {
    const stepMs = this.cfg.episode.step_ms;
    if (this.mode === 'play' || (this.mode === 'match' && this.play)) {
      if (!this.play || this.paused) {
        await sleep(stepMs);
        return this.play ? [this.play.blank()] : [];
      }
      this.play.applyActions((red && red[0]) || [], (blue && blue[0]) || []);
      await sleep(stepMs);
      return [this.play.collect()];
    }
    if (this.mode === 'idle' || this.mode === 'screen' || this.paused || !this.arenas.length) {
      await sleep(stepMs);
      return this._blank();
    }
    if (Array.isArray(ctrl)) this.arenas.forEach((a, i) => a.setBlueController(ctrl[i] || null));
    this.arenas.forEach((a, i) => a.applyActions(red && red[i], blue && blue[i]));
    await sleep(stepMs);
    const results = this.arenas.map((a) => {
      const r = a.collect();
      a.kickReset();
      return r;
    });
    this.viewer.recordStats(this.arenas, results); // dashboard: hit %, per-arena health (all arenas)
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
        try {
          persistArenaCount(n);
        } catch (_) {
          /* the resize itself still works */
        }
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
    if (this.speed !== 1) this.referee.run('tick rate 20'); // never leave the server fast-forwarded
    this.viewer.stop();
    this.arenas.forEach((a) => a.stop());
    await this._stopSolo();
  }
}

module.exports = { Manager, MODES, SOLO_MODES, COMMANDS };
