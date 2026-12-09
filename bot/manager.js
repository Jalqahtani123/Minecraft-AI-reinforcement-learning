'use strict';

const { Arena } = require('./arena');
const { PlaySession } = require('./play');
const { TakeoverSession } = require('./takeover');
const { Referee, NullReferee } = require('./referee');
const { Viewer } = require('./viewer');
const { VARIANTS, ARENA_VARIANTS } = require('./opponents');
const { presetName, PRESETS } = require('./kit');
const { persistArenaCount, validateCount, validateTeamSize } = require('./counts');
const { Pacer, StepGapGuard, arenaVerdict, parsePreset } = require('./pacer');
const { stepClockFor, sleepUntil, WALL_CLOCK } = require('./clock');
const { performance } = require('perf_hooks');
const { ArenaOptimizer } = require('./optimizer');
const { Coach } = require('./coach');
const { ReplayRecorder } = require('./replays');
const { HumanDemoRecorder } = require('./demos');
const { arenaGeometry } = require('./arena_layout');
const { ROOT } = require('./config');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODES = ['idle', 'mannequin', 'scripted', 'selfplay', 'play', 'match', 'screen'];
const SOLO_MODES = ['play', 'screen']; // no arenas
const BOT_NAME = /^(Red|Blue)(_\d+|\d+_\d+)$/;

// Commands understood from the terminal, the dashboard and `!bot ...` chat.
const COMMANDS = ['save', 'pause', 'resume', 'duel', 'train', 'watch', 'kit', 'team', 'status', 'quit', 'help'];
const HELP = '!bot save [tag] | pause | resume | duel | train | watch <n> | kit <sword|axe|utility> | team <1-10> | status | skill <1-10> | arenas <n> | mannequin [stand|strafe|jump]';

/** Owns the referee, the N team arenas, the dashboard and the PvpBot play session. */
/** A Minecraft username: 3-16 letters, digits or _. */
const validUsername = (v) => typeof v === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(v);

class Manager {
  constructor(cfg, opts = {}) {
    this.cfg = cfg;
    this.external = !!opts.external; // LAN / multiplayer server: no referee, play mode only
    this.referee = this.external ? new NullReferee() : new Referee(cfg);
    this.viewer = new Viewer(cfg, this);
    this.arenas = [];
    this.count = validateCount(opts.arenas || cfg.parallel_arenas);
    this.arenaSetting = this.count; // the count chosen in the dashboard Arenas dropdown (parallel_arenas), shown while idle
    this.teamSize = validateTeamSize(opts.teamSize || cfg.team_size);
    this.playBots = validateTeamSize(opts.bots || 1);
    this.kit = presetName(cfg.kit.preset);
    this.play = null;
    this.takeover = false; // Bot Takeover: the Fight Bot session is one bot that you drive until F7 hands it to the brain
    this.takeoverRecord = !!(cfg.takeover && cfg.takeover.record); // Record Takeover Into My Duels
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
    this.speed = 1; // dashboard speed preset: 1 (20 TPS), 5 (100 TPS), 20 (lockstep turbo to 400 TPS) or 'max' (adaptive 20-200)
    this.stepClock = stepClockFor(cfg); // lockstep: the local server's game clock (bot/clock.js), else the wall clock
    this._lastObs = null; // {w, g}: wall / game ms of the last batched observation (lockstep cycle telemetry)
    this._deferred = []; // dashboard / Coach / Replay bookkeeping, run after the step's results went back to the trainer
    this._deferTimer = null;
    this.pacer = new Pacer(cfg.pacer || {}, (tps) => this.referee.run(`tick rate ${tps}`));
    this.gapGuard = new StepGapGuard((cfg.pacer && cfg.pacer.gap_ms) || 250);
    this.optimizer = new ArenaOptimizer(cfg.auto_optimize || {});
    this.evaluating = false; // set by a Pro Gauntlet hello (`eval: true`)
    this.coach = new Coach(); // Live AI Combat Coach: the last 100 training engagements (bot/coach.js)
    // Replay Studio: the last 25 1v1 Match / Fight Bot duels, kept in replays/ at the repository root (bot/replays.js); tests
    // (node --test) keep them in memory unless they name a folder
    this.replays = new ReplayRecorder(cfg.replay || {}, { root: process.env.NODE_TEST_CONTEXT ? null : ROOT });
    // Learn From My Duels (off by default): the human's (observation, action) pairs of Fight Bot duels -> replays/human_demos/
    this.demos = new HumanDemoRecorder(cfg.demos || {}, cfg.env || {}, { root: process.env.NODE_TEST_CONTEXT ? null : ROOT, reach: (cfg.combat || {}).reach });
    this.downSince = new Map(); // fighter -> when it was last seen going down (3 s arena watchdog)
    this._flowTimer = null;
    this._refereeRetryAt = 0;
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
    if (this._solo()) return 0;
    if (this.mode === 'idle') return this.arenaSetting; // idle: the saved choice (ACTIVE ARENAS reads 0/<N>)
    return this.arenas.length || this.count;
  }

  /**
   * Dashboard Arenas dropdown / - / + (POST /api/arenas): any count from 1 to 60. Picking a number switches the Auto Arena
   * Optimizer off (every arena of the new count is active, nothing is parked). With no trainer connected the count is simply
   * remembered for the next start; a running trainer gets a `resize` from the viewer and restarts its arenas at `n`, so
   * `count` itself follows its next hello (it must always equal the arenas Python steps). Returns {arenas, auto_was_on, optimizer}.
   */
  setArenaCount(n) {
    const v = validateCount(n);
    this.arenaSetting = v;
    if (!this.hasTrainer()) this.count = v;
    const autoWasOn = !!this.optimizer.enabled;
    const optimizer = autoWasOn ? this.setAutoOptimize(false) : this.optimizer.state(this.arenas.length || this.count);
    return { arenas: v, auto_was_on: autoWasOn, optimizer };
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
    const name = this.takeover && this.takeoverOpts && this.takeoverOpts.username;
    const base = name ? { ...this.cfg, server: { ...this.cfg.server, play_name: name } } : this.cfg;
    if (!this.target || this.isHomeServer(this.target)) return base;
    return { ...base, server: { ...base.server, host: this.target.host, port: this.target.port, auth: this.target.auth || 'offline' } };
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
    this.startFlowControl();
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
  configure({ mode, variant, n_arenas: n, team_size: t, kit, bots, host, port, microsoft, target, eval: evaluate, seed, takeover, username, auto_hunt: autoHunt, auto_requeue: autoRequeue, controller }) {
    if (kit) this.setKit(kit);
    this.evaluating = !!evaluate; // 50-Match Pro Gauntlet: every arena plays (the Auto Arena Optimizer stays out of the exam)
    this.ctrlSeed = Number.isFinite(Number(seed)) && seed !== null && seed !== undefined ? Number(seed) : null; // fixed-seed stability benchmark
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
    if (mode === 'play') {
      this.takeover = !!takeover;
      if (this.takeover) this.playBots = 1;
      // Standalone Server Bot: its own username and the Auto-Hunt / Auto-Queue switches of this start (else the saved ones)
      const t = this.cfg.takeover || {};
      this.takeoverOpts = this.takeover ? {
        username: validUsername(username) ? String(username) : null,
        autoHunt: autoHunt === undefined || autoHunt === null ? !!t.auto_hunt : !!autoHunt,
        autoRequeue: autoRequeue === undefined || autoRequeue === null ? !!t.auto_requeue : !!autoRequeue,
        controller: controller === 'brain' || controller === 'human' ? controller : null, // 1v1 Match vs you: who drives first
      } : null;
      // 1v1 Match with Me (Human Player), 2v2: every AI bot hunts you (PlaySession autoHunt); a plain Fight Bot start does not
      this.playHunt = !this.takeover && autoHunt === true;
    }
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
    if (mode === 'play') {
      return !!(this.play && this.play.active && this.play.targetKey === this._targetKey() && this.play.agents.length === this.playBots && !!this.play.takeover === !!this.takeover);
    }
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
    if (mode !== this.mode) {
      this.replays.finish('stopped'); // a duel in progress ends with the mode
      if (this.demos) this.demos.finishAll('stopped');
    }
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
        const wantName = this._targetCfg().server.play_name;
        if (this.play && (this.play.targetKey !== key || this.play.agents.length !== this.playBots || !!this.play.takeover !== !!this.takeover || this.play.agents[0].username !== wantName)) await this._stopSolo();
        if (!this.play) {
          const away = !!this.target;
          const Session = this.takeover ? TakeoverSession : PlaySession;
          this.play = new Session(this._targetCfg(), away ? new NullReferee() : this.referee, (u) => this.isBotName(u), {
            external: this.external || away,
            bots: this.playBots,
            kit: this.kit,
            record: this.takeoverRecord,
            demos: this.demos,
            ...(this.takeover && this.takeoverOpts ? { autoHunt: this.takeoverOpts.autoHunt, autoRequeue: this.takeoverOpts.autoRequeue, controller: this.takeoverOpts.controller } : { hunt: !!this.playHunt }),
            onChat: (user, msg) => this.handleChat(user, msg).catch((e) => log.warn('chat command failed:', e.message)),
            onProblem: (text, level) => this.report(text, level),
          });
          this.play.targetKey = key;
        } else if (this.play.takeover && this.takeoverOpts) {
          // the same bot on the same server: this start's Auto-Hunt / Auto-Re-Match / first driver apply live
          this.play.setHunt(this.takeoverOpts.autoHunt);
          this.play.setRequeue(this.takeoverOpts.autoRequeue);
          if (!this.takeoverOpts.autoHunt && this.takeoverOpts.controller) this.play.setController(this.takeoverOpts.controller);
        } else if (!this.play.takeover) this.play.setHunt(!!this.playHunt);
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
    if (this.optimizer.enabled && !this.evaluating && this.arenas.length) {
      if (this.optimizer.active === null) this.optimizer.setEnabled(true, this.arenas.length);
      this.applyParking(); // new / resized arenas follow the Auto Arena Optimizer
    } else this.arenas.forEach((a) => a.setParked(false));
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

  /** Speed preset: 1x (20 TPS), 5x (100 TPS), 20x (lockstep turbo toward pacer.turbo_tps 400 with backpressure) or 'max'
   *  (adaptive Step-Ack pacing, 20-200 TPS). Needs the op'd referee; a no-op on external servers. In lockstep (pacer.lockstep)
   *  the bots' physics and the step loop follow the server clock, so the server's tick rate multiplies env steps per second. */
  /**
   * Arena width / height / layout (Control Hub > Tuning > Arena, POST /api/arena/layout). Running local arenas are rebuilt
   * in place by the referee and start a fresh round; arenas created later use it too. Returns the new geometry.
   */
  async setArenaGeometry(patch = {}) {
    const a = { ...this.cfg.arenas };
    for (const k of ['width', 'height', 'layout']) if (patch[k] !== undefined && patch[k] !== null && patch[k] !== '') a[k] = patch[k];
    const geo = arenaGeometry(a);
    this.cfg.arenas = { ...a, width: geo.width, height: geo.height, layout: geo.layout, radius: geo.radius };
    const live = (this.arenas || []).filter((x) => x.started);
    for (const arena of this.arenas || []) arena.applyGeometry(geo);
    if (live.length && this.referee && !this.external) {
      for (const arena of live) {
        try {
          await this.referee.buildArena(arena);
          arena.needsReset = true; // a fresh round on the new floor
        } catch (e) {
          log.warn(`${arena.name}: rebuild failed: ${e.message}`);
        }
      }
    }
    this.viewer.setInfo({ arena_geo: geo });
    return { ...geo, rebuilt: live.length };
  }

  setSpeed(preset) {
    const p = parsePreset(preset);
    if (p === null) throw new Error('speed must be 1, 5, 20 or max');
    this.speed = p;
    const tps = this.pacer.setPreset(p);
    this.viewer.setInfo({ speed_preset: p, pacer: this.pacer.state() });
    return { preset: p, tps, target: this.pacer.target, lockstep: this.stepClock !== WALL_CLOCK };
  }

  // ---- flow control: step-gap guard, adaptive pacer, Auto Arena Optimizer, 3 s arena watchdog (250 ms timer) ----------
  startFlowControl() {
    if (this._flowTimer) return;
    this._flowTimer = setInterval(() => {
      try {
        this._flowTick(Date.now());
      } catch (err) {
        log.warn(`flow control: ${err.message}`);
      }
    }, 250);
    if (this._flowTimer.unref) this._flowTimer.unref();
  }

  stopFlowControl() {
    clearInterval(this._flowTimer);
    this._flowTimer = null;
  }

  _arenaTraining() {
    return this.arenas.length > 0 && !this._solo() && !['idle', 'screen'].includes(this.mode);
  }

  _flowTick(now) {
    if (!this._arenaTraining()) {
      this.gapGuard.stop();
      return;
    }
    if (!this.paused && this.gapGuard.check(now)) this.arenas.forEach((a) => a.release()); // trainer busy (PPO update)
    const tps = this.viewer.serverTps();
    // live PaperMC ms/tick: the referee asks /mspt every pacer.mspt_poll_ms (2 s); the reply is parsed by its MsptTracker
    const pollMs = (this.cfg.pacer && this.cfg.pacer.mspt_poll_ms) || 2000;
    if (!this.external && this.referee.pollMspt && (!this._msptPolledAt || now - this._msptPolledAt >= pollMs)) {
      if (this.referee.pollMspt(now)) this._msptPolledAt = now;
    }
    const mspt = this.referee.mspt ? this.referee.mspt.value(now) : null;
    if (mspt !== null) this.pacer.setMspt(mspt);
    const rate = this.pacer.update(now, tps, mspt);
    if (rate !== null) log.info(`pacer: server tick rate -> ${rate} TPS (${JSON.stringify(this.pacer.state())})`);
    // the Auto Arena Optimizer keeps PaperMC under its MSPT budget while maximising Steps/s (active arenas x measured TPS)
    const tpsHealthy = !tps || !this.pacer.rate || tps >= 0.9 * this.pacer.rate;
    if (!this.evaluating && this.optimizer.update(now, this.arenas.length, this.paused, { mspt, tpsHealthy }) !== null) this.applyParking();
    this.watchdog(now);
    this.viewer.setInfo({ pacer: this.pacer.state(), optimizer: this.optimizer.state(this.arenas.length) });
  }

  /** Auto Arena Optimizer on / off (the Auto toggle next to the Arenas dropdown). */
  setAutoOptimize(on, start = null) {
    this.optimizer.setEnabled(on, this.arenas.length || this.count, start);
    this.applyParking();
    const st = this.optimizer.state(this.arenas.length || this.count);
    this.viewer.setInfo({ optimizer: st });
    return st;
  }

  applyParking() {
    const auto = this.optimizer.enabled && !this.evaluating;
    const active = auto && this.optimizer.active ? this.optimizer.active : this.arenas.length;
    this.arenas.forEach((a, i) => a.setParked(i >= active));
    if (auto) log.info(`auto arena optimizer: ${Math.min(active, this.arenas.length)}/${this.arenas.length} arenas active`);
  }

  /** Per-arena 3 s watchdog: reconnect fighters that stay down, unstick hung resets, bring a dropped referee back. */
  watchdog(now) {
    const stallS = (this.cfg.pacer && this.cfg.pacer.arena_stall_s) || 3;
    for (const a of this.arenas) {
      const agents = a.agents().map((g) => {
        const up = g.isUp();
        if (up) this.downSince.delete(g.username);
        else if (!this.downSince.has(g.username)) this.downSince.set(g.username, now);
        return { up, reconnecting: !!g.reconnecting, downSince: up ? null : this.downSince.get(g.username) };
      });
      const v = arenaVerdict({ started: a.started, parked: a.parked, resetting: a.resetting, resetSince: a.resetSince, agents }, now, stallS);
      for (const k of v.reconnect) {
        const g = a.agents()[k];
        this.downSince.set(g.username, now); // one attempt per stall window
        log.warn(`watchdog: ${g.username} down for ${stallS}+ s, reconnecting`);
        a._scheduleReconnect(g, 0);
      }
      if (v.unstick) {
        log.warn(`watchdog: ${a.name} reset hung, retrying`);
        a.resetting = false;
        a.resetSince = null;
        a.needsReset = true;
      }
    }
    if (this.serverReady && !this.external && !this.referee.isUp() && now >= this._refereeRetryAt) {
      this._refereeRetryAt = now + 10000;
      log.warn('watchdog: the referee left the server, reconnecting');
      this.referee.connect().then(() => log.info('referee reconnected')).catch((err) => log.warn(`referee reconnect failed: ${err.message || err}`));
    }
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
    await Promise.all(this.arenas.filter((a) => !a.parked && a.wantsReset()).map((a) => a.reset()));
    return this.arenas.map((a) => (a.parked ? a._notReady() : a.freshResult()));
  }

  /**
   * red[i][k] / blue[i][k]: action of bot k of arena i (blue is null unless Python drives it).
   * All arenas advance concurrently; finished arenas reset in the background.
   */
  async stepAll(red, blue, ctrl, redCtrl = null) {
    const stepMs = this.cfg.episode.step_ms;
    if (this.mode === 'play' || (this.mode === 'match' && this.play)) {
      if (!this.play || this.paused) {
        await sleep(stepMs);
        return this.play ? [this.play.blank()] : [];
      }
      this.play.applyActions((red && red[0]) || [], (blue && blue[0]) || []);
      await sleep(stepMs);
      const res = this.play.collect();
      this._record([res]);
      return [res];
    }
    if (this.mode === 'idle' || this.mode === 'screen' || this.paused || !this.arenas.length) {
      await sleep(stepMs);
      return this._blank();
    }
    const t0 = Date.now();
    const gap = this.gapGuard.onStep(t0); // keys were released while the trainer was away: the round clocks skip that time
    if (gap > 0) this.arenas.forEach((a) => a.shiftClock(gap));
    if (Array.isArray(ctrl)) this.arenas.forEach((a, i) => a.setBlueController(ctrl[i] || null, this.ctrlSeed === null || this.ctrlSeed === undefined ? null : this.ctrlSeed + 101 * i));
    if (Array.isArray(redCtrl) || redCtrl === null) this.arenas.forEach((a, i) => a.setRedController && a.setRedController(Array.isArray(redCtrl) ? redCtrl[i] || null : null)); // Tournament: archetype vs archetype
    // Anti-overfitting movement noise on the stage 3-6 scripted sparring bots: training only (curriculum.sparring_noise)
    const noise = !this.evaluating && (this.ctrlSeed === null || this.ctrlSeed === undefined) && ((this.cfg.curriculum || {}).sparring_noise !== false) && !['match', 'play'].includes(this.mode);
    this.arenas.forEach((a) => { a.sparringNoise = noise; });
    const live = this.arenas.map((a) => !a.parked && a.isReady());
    this.arenas.forEach((a, i) => {
      if (live[i]) a.applyActions(red && red[i], blue && blue[i]);
    });
    const lock = this.stepClock !== WALL_CLOCK;
    const wallStep = lock ? this.stepClock.wallFor(stepMs) : stepMs;
    if (lock) {
      // Lockstep: hold the decision for one step of SERVER time, counted from the observation it was made on (Python's
      // round trip is part of it), but at least half a step after the keys went down. 50 ms at 1x, 2.5 ms at 20x.
      const applied = performance.now();
      const from = this._lastObs && applied - this._lastObs.w < 1000 ? this._lastObs.w : applied;
      await sleepUntil(Math.max(applied + 0.5 * wallStep, from + wallStep));
    } else await sleep(stepMs);
    const results = this.arenas.map((a) => {
      if (a.parked) return a.parkedResult();
      const r = a.collect();
      a.kickReset();
      return r;
    });
    const obs = { w: performance.now(), g: this.stepClock.now() };
    const cycle = this._lastObs ? { cycleMs: obs.w - this._lastObs.w, cycleGameMs: obs.g - this._lastObs.g, stepGameMs: stepMs } : {};
    this._lastObs = obs;
    this._flowSample(live, results, Date.now() - t0, wallStep, lock ? cycle : {});
    // dashboard stats, the watched arena's frame, the Coach and the Replay Studio run after this step's results are on their
    // way back to the trainer: the 20x step-ack loop never waits for them (replay frames are captured now, recorded later)
    const w = this.currentArena();
    const frames = this._replayFrames(results);
    this._defer(() => {
      this.viewer.recordStats(this.arenas, results); // dashboard: hit %, per-arena health (all arenas)
      this._record(results, frames);
      if (w) this.viewer.onStep(w, results[w.index - 1]);
    });
    return results;
  }

  /** Queue bookkeeping after the current step (one setImmediate flush; a backlog past 32 steps drops the oldest stats). */
  _defer(fn) {
    this._deferred.push(fn);
    if (this._deferred.length > 32) this._deferred.splice(0, this._deferred.length - 32);
    if (this._deferTimer) return;
    this._deferTimer = setImmediate(() => {
      this._deferTimer = null;
      const jobs = this._deferred.splice(0);
      for (const job of jobs) {
        try {
          job();
        } catch (e) {
          log.warn(`step bookkeeping: ${e.message}`);
        }
      }
    });
  }

  /** Replay Studio input captured at step time (positions, HP, keys and reward tags of the local 1v1 Match arena). */
  _replayFrames(results) {
    if (this.mode !== 'match' || this.play || !this.arenas[0] || !results[0] || !results[0].ready) return null;
    try {
      const a = this.arenas[0];
      return { fighters: a.telemetry(), tags: this.viewer.stepTags ? this.viewer.stepTags(a, results[0]) : null };
    } catch (_) {
      return null;
    }
  }

  /** Combat Coach (training arenas) and Replay Studio (1v1 Match / Fight Bot) bookkeeping for one step; never breaks a step.
   *  `frames`: the local match arena's replay input captured at step time (else it is read now). */
  _record(results, frames = null) {
    try {
      if (this.viewer && typeof this.viewer.tapeFeed === 'function') this.viewer.tapeFeed(this.mode, this.evaluating, results); // Tale of the Tape
      if (['selfplay', 'scripted', 'mannequin'].includes(this.mode) && !this.evaluating) {
        this.coach.record(this.arenas, results);
        return;
      }
      const brains = (this.viewer.info && this.viewer.info.match) || null;
      const meta = brains ? { red: brains.red && brains.red.brain, blue: brains.blue && brains.blue.brain } : {};
      if (this.play && (this.mode === 'play' || this.mode === 'match')) {
        if (results[0] && results[0].ready) this.replays.step(this.mode === 'match' ? 'match' : 'fight', this.play.telemetry(), null, { ...meta, server: true });
        if (this.mode === 'play' && !this.play.takeover && this.demos && this.demos.enabled) this.demos.step(this.play);
      } else if (this.mode === 'match' && this.arenas[0]) {
        const a = this.arenas[0];
        const r = results[0];
        if (!r || !r.ready) return;
        const f = frames || { fighters: a.telemetry(), tags: this.viewer.stepTags ? this.viewer.stepTags(a, r) : null };
        const geo = a.geo || null; // Replay Studio draws the real arena box (width, layout) around the fighters
        const arena = geo ? { center: a.center, width: geo.width, height: geo.height, layout: geo.layout, structures: geo.structures } : undefined;
        this.replays.step('match', f.fighters, f.tags, arena ? { ...meta, arena } : meta);
        if (r.done) this.replays.finish(r.reason || 'end', r.winner || null);
      }
    } catch (e) {
      log.warn(`coach / replay bookkeeping: ${e.message}`);
    }
  }

  /** Step-Ack sample for the pacer and the optimizer: live arenas that answered, learner bot steps, valid (>= 0.90) swings. */
  _flowSample(live, results, ms, stepMs, cycle = {}) {
    let total = 0;
    let acked = 0;
    let botSteps = 0;
    let swings = 0;
    let valid = 0;
    results.forEach((r, i) => {
      if (!live[i]) return;
      total += 1;
      if (r && r.ready) acked += 1;
      for (const b of (r && r.red) || []) {
        if (!b.ready) continue;
        botSteps += 1;
        const ev = b.events || {};
        if (ev.swing) {
          swings += 1;
          if (ev.charge === null || ev.charge === undefined || ev.charge >= 0.9) valid += 1;
        }
      }
    });
    this.pacer.record({ total, acked, ms, stepMs, ...cycle });
    this.optimizer.record(botSteps, swings, valid);
  }

  // ---- Bot Takeover (bot/takeover.js) ---------------------------------------------------
  _takeover() {
    if (this.mode !== 'play' || !this.play || !this.play.takeover) {
      const err = new Error('Start Bot Takeover first (1v1 Match > Me (Human Player), 1v1): the bot has to join a server before you can drive it.');
      err.status = 409;
      throw err;
    }
    return this.play;
  }

  takeoverState() {
    return this.mode === 'play' && this.play && this.play.takeover ? this.play.state() : null;
  }

  /** Bot Eye View: the blocks around the standalone server bot (a snapshot; `since` = the seq the dashboard already has). */
  takeoverWorld(since = null) {
    return this.mode === 'play' && this.play && this.play.takeover && typeof this.play.worldSnapshot === 'function' ? this.play.worldSnapshot(since) : null;
  }

  /** Virtual Controller input from the dashboard (keys, mouse look, clicks, hotbar, chat). */
  takeoverInput(msg) {
    return this._takeover().input(msg);
  }

  /** F7: 'brain' | 'human' | 'toggle'. */
  takeoverControl(who) {
    const s = this._takeover();
    s.setController(who);
    return s.state();
  }

  /** Auto-Hunt Nearest Player / Auto-Queue & Re-Match: saved by the viewer, applied live to a running takeover. */
  takeoverHunt(on) {
    if (this.takeoverOpts) this.takeoverOpts.autoHunt = !!on;
    return this.mode === 'play' && this.play && this.play.takeover ? this.play.setHunt(on) : !!on;
  }

  takeoverRequeue(on) {
    if (this.takeoverOpts) this.takeoverOpts.autoRequeue = !!on;
    return this.mode === 'play' && this.play && this.play.takeover ? this.play.setRequeue(on) : !!on;
  }

  /** Record Takeover Into My Duels: saved by the viewer, applied live to a running takeover. */
  setTakeoverRecord(on) {
    this.takeoverRecord = !!on;
    if (this.play && this.play.takeover) this.play.setRecord(this.takeoverRecord);
    return this.takeoverRecord;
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
        this.setArenaCount(n); // like the dashboard dropdown: a chosen count switches the Auto Arena Optimizer off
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
    this.referee.run('save-on'); // setupWorld turned autosave off for the training rounds
    this.viewer.stop();
    this.arenas.forEach((a) => a.stop());
    await this._stopSolo();
  }
}

module.exports = { Manager, MODES, SOLO_MODES, COMMANDS };
