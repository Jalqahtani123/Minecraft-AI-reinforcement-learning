'use strict';

const EventEmitter = require('events');
const mineflayer = require('mineflayer');
const { Vec3 } = require('vec3');
const O = require('./obs');
const { HOTBAR, ITEM_ACTIONS, scanHotbarNames } = require('./kit');
const { HumanAim } = require('./aim');
const { ServerClock, GameClock, gameClockFor, lockstepOn, lockstepPhysics, serverKey, WALL_CLOCK } = require('./clock');
const { perceptionOf } = require('./perception');
const { Mechanics, isCrit, shouldHoldForCrit, isEarlySwing, swingGate, MIN_SWING_CHARGE, pingDelayTicks } = require('./mechanics');
const log = require('./log');

const registry = new Map(); // username -> Agent, so other bots' internal state is observable
const DEG = Math.PI / 180;
const MELEE_SWING_SLACK = 1.0; // blocks beyond `combat.reach` in which a swing can still be a genuine (missed) attempt
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Everything that happened to/through this bot since the last drain (one tick). */
const blankPending = () => ({
  swing: false,
  landed: false, // our ray hit an enemy hitbox and the attack packet was sent
  hitName: null,
  crit: false,
  weapon: null,
  targetBlocking: false,
  mech: { w_tap_combo: false, sprint_crit: false, hit_select: false, combo: 0 },
  early_swing: false, // swung below combat.min_attack_cooldown (0.90: the vanilla crit / sprint-knockback threshold)
  charge: 0, // attack charge at the last swing (Combat Coach: cooldown accuracy)
  miss_reason: null, // an air swing: out_of_reach (farther than combat.reach) | off_aim (in reach, crosshair off the hitbox)
  held: null, // a click the Smart Swing Gate held: out_of_reach | off_aim | charging (Combat Coach root cause)
  rising_swing: false, // swung while airborne and still rising: the jump was not yet falling, so no crit (Combat Coach)
  jump_reset: false,
  strafe_switch: false,
  forward_pressure: false, // W again right after landing a hit
  retreat: false, // S held right after landing a hit (Combat Coach)
  empty_jump: false, // a jump that was neither a jump-reset nor a crit set-up / gap close
  sprint_hit: false, // the landed hit carried sprint knockback
  shield_disable: false,
  damage: 0,
  died: false,
  heal: null, // {smart, wasted}
  wind_play: false,
  pearl_play: false,
  web_trap: false,
  shot: false,
});

const decay = (since, now, ms) => Math.max(0, 1 - (now - since) / ms);

/** One headless mineflayer client: arena fighter, dummy, scripted opponent or a PvpBot play bot. */
/** Plain text of a kick reason (a string, JSON text, or a chat component object). */
function reasonText(reason) {
  if (reason === null || reason === undefined) return '';
  if (typeof reason === 'string') {
    try {
      return reasonText(JSON.parse(reason));
    } catch (_) {
      return reason;
    }
  }
  if (typeof reason !== 'object') return String(reason);
  if (reason.value !== undefined && reason.type) return reasonText(reason.value); // NBT-style component
  let out = typeof reason.text === 'string' ? reason.text : reason.text ? reasonText(reason.text) : '';
  if (reason.translate) out += reason.translate + (Array.isArray(reason.with) ? ` ${reason.with.map(reasonText).join(' ')}` : '');
  if (Array.isArray(reason.extra)) out += reason.extra.map(reasonText).join('');
  if (Array.isArray(reason)) out += reason.map(reasonText).join('');
  return out || JSON.stringify(reason);
}

class Agent extends EventEmitter {
  constructor(username, cfg, team = null) {
    super();
    this.username = username;
    this.cfg = cfg;
    this.team = team;
    this.bot = null;
    this.connected = false;
    this.alive = false;
    this.wantConnected = false;
    this.paused = false; // training paused: no swings, no inputs, no events
    this.reconnecting = false;
    this.slots = { ...HOTBAR }; // item kind -> hotbar index (re-scanned on external servers)
    this.aim = new HumanAim(cfg.aim || {}, cfg.humanize_aim !== false);
    this.mech = new Mechanics(cfg.mechanics || {});
    this.hurtSeen = new Map(); // entity id -> last hurt animation (works for humans too)
    this.swingSeen = new Map(); // entity id -> last swing animation
    // Lockstep (pacer.lockstep, default on): every combat timer counts SERVER time through the server's shared GameClock, and
    // the bot's physics steps once per server tick. Off (or combat.cooldown_sync false): wall time and 20 Hz physics.
    this.lockstep = lockstepOn(cfg);
    this.game = GameClock.for(serverKey(cfg)); // physics + rate sources (always this server's)
    this.timeClock = gameClockFor(cfg); // the timers: this.game, or the wall clock with combat.cooldown_sync off
    this.timeSync = this.timeClock !== WALL_CLOCK;
    registry.set(username, this);
    this.resetEpisode();
  }

  /** Game time in ms: server ticks x 50 (lockstep), else the wall clock. Every combat / observation timer uses it. */
  now() {
    return this.timeClock.now();
  }

  static lookup(name) {
    return registry.get(name) || null;
  }

  entity() {
    return this.bot && this.bot.entity ? this.bot.entity : null;
  }

  isUp() {
    return this.connected && !!this.entity();
  }

  /** Clear per-episode state (after teleporting to a fresh spawn). */
  resetEpisode() {
    const now = this.now();
    this.lastHealth = this.bot && this.bot.health ? this.bot.health : 20;
    this.pending = blankPending();
    this.track = new Map(); // target id -> {pos, at, yaw, pitch} for velocity / angular velocity
    this.lastAttackAt = 0;
    this.lastSwapAt = 0;
    this.lastHurtAt = -Infinity;
    this.lastMissAt = -Infinity;
    this.lastRayHit = false;
    this.onTargetTicks = 0; // consecutive observations with the crosshair on the enemy hitbox (close-range charge grace)
    this.pingQueue = []; // combat.simulated_ping_ms: decoded controls waiting to reach the server (oldest first)
    this.lastGate = null; // why the Smart Swing Gate held the last click (out_of_reach | off_aim | charging), null = it swung
    this.blocking = false;
    this.shieldDisabledUntil = 0;
    this.theirShield = new Map(); // human name -> shield disabled until
    this.eating = null; // {until, smart, wasted}
    this.drawing = null; // {at, crossbow, loaded}
    this.intent = null; // potion throw: {kind, until}
    this.restoreWeapon = false;
    this.weapon = 'sword';
    this.windReadyAt = 0;
    this.pearlReadyAt = 0;
    this.windEval = null;
    this.lastShot = null;
    this.pearlEval = null;
    this.webEval = null;
    this.airTopY = 0;
    this.fallDist = 0;
    this.critHold = null; // crit timing assist: {until} while a swing waits for the falling part of a jump
    this.sprintResetUntil = 0; // sprint-reset engine: W (or sprint) released until this time after a sprint hit
    this.eliminated = false;
    this.aim.reset();
    this.mech.reset();
    this.spawnedAt = now;
  }

  /** Sword in hand, shield down, at the start of an episode. */
  prepare() {
    try {
      if (!this.bot || !this.bot.entity) return;
      if (this.blocking || this.eating || this.drawing) this.bot.deactivateItem();
      this.blocking = false;
      this._select('sword') || this._select('axe');
    } catch (_) {
      /* inventory not synced yet */
    }
  }

  connect() {
    this.wantConnected = true;
    const { host, port, version, auth } = this.cfg.server;
    return new Promise((resolve, reject) => {
      const opts = { host, port, username: this.username, auth: auth || 'offline', hideErrors: true };
      if (version) opts.version = version;
      if (opts.auth === 'microsoft') {
        opts.onMsaCode = (r) => {
          const text = `Microsoft login: open ${r.verification_uri} and enter code ${r.user_code}`;
          console.log(`\n${text}\n`);
          this.emit('problem', text, 'info'); // shown in the dashboard banner
        };
      }
      // lockstep: mineflayer's own physics plugin, stepped once per server tick on the shared game clock (bot/clock.js)
      if (this.lockstep) opts.plugins = { physics: lockstepPhysics(() => this.game) };
      const bot = mineflayer.createBot(opts);
      this.bot = bot;
      this.clock = new ServerClock().attach(bot); // Cooldown Sync Guard: attack charge in server ticks
      this.game.addSource(this.clock); // its ticking_state / update_time packets set the game clock's rate
      // A first Microsoft sign-in waits for the user to type the code in a browser: give it 5 minutes.
      const joinMs = opts.auth === 'microsoft' ? 300000 : 45000;
      const timer = setTimeout(() => reject(new Error(`${this.username}: join timed out`)), joinMs);

      bot.once('spawn', () => {
        clearTimeout(timer);
        this.connected = true;
        this.alive = true;
        this.lastHealth = bot.health || 20;
        this.emit('connected');
        resolve();
      });
      bot.on('spawn', () => {
        this.alive = true;
        this.lastHealth = bot.health || 20;
      });
      bot.on('health', () => {
        const hp = bot.health;
        if (hp < this.lastHealth - 1e-3) {
          const now = this.now();
          this.pending.damage += this.lastHealth - hp;
          this.lastHurtAt = now;
          this.mech.onDamage(now);
        }
        this.lastHealth = hp;
      });
      bot.on('death', () => {
        this.alive = false;
        this.blocking = false;
        this.eating = null;
        this.drawing = null;
        this.pending.died = true;
        bot.clearControlStates();
      });
      bot.on('entityHurt', (e) => e && this.hurtSeen.set(e.id, this.now()));
      bot.on('entitySwingArm', (e) => e && this.swingSeen.set(e.id, this.now()));
      bot.on('kicked', (reason) => {
        const text = reasonText(reason).slice(0, 300);
        log.warn(`${this.username} kicked:`, text);
        this.emit('problem', `${this.username} was kicked: ${text}`);
        clearTimeout(timer);
        reject(new Error(`kicked: ${text}`));
      });
      let lastError = null; // mineflayer emits 'error' twice for one refused join: log it and show it in the banner once
      bot.on('error', (err) => {
        clearTimeout(timer);
        const text = (err && (err.message || err.code)) || String(err);
        if (text !== lastError) {
          log.warn(`${this.username} error: ${text}`);
          this.emit('problem', `${this.username}: ${text}`);
        }
        lastError = text;
        reject(err instanceof Error ? err : new Error(text));
      });
      bot.once('end', () => {
        clearTimeout(timer);
        this.connected = false;
        this.alive = false;
        this.emit('end');
      });
    });
  }

  disconnect() {
    this.wantConnected = false;
    try {
      if (this.bot) this.bot.quit();
    } catch (_) {
      /* already closed */
    }
    this.connected = false;
    this.alive = false;
  }

  /** Pause / resume: pausing releases every key and drops anything that was queued, so nothing is swung or penalised while on hold. */
  setPaused(value) {
    this.paused = !!value;
    if (this.paused) {
      this.release();
      this.pending.swing = false;
      this.pending.early_swing = false;
    }
  }

  /** release_all_inputs: no keys held, shield down, nothing being used. */
  release() {
    try {
      if (this.bot && this.bot.entity) {
        this.bot.clearControlStates();
        if (this.blocking || this.eating || this.drawing) this.bot.deactivateItem();
      }
    } catch (_) {
      /* ignore */
    }
    this.blocking = false;
    this.eating = null;
    this.drawing = null;
    this.intent = null;
  }

  async waitAlive(timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (this.connected && this.alive && this.entity()) return true;
      await sleep(50);
    }
    return false;
  }

  // ---- inventory --------------------------------------------------------------------
  slotItem(kind) {
    const s = this.slots[kind];
    if (s === null || s === undefined || !this.bot || !this.bot.inventory) return null;
    return this.bot.inventory.slots[36 + s] || null;
  }

  has(kind) {
    return !!this.slotItem(kind);
  }

  countItem(name) {
    if (!this.bot || !this.bot.inventory) return 0;
    return this.bot.inventory.items().filter((i) => i.name === name).reduce((n, i) => n + i.count, 0);
  }

  hasShield() {
    const off = this.bot && this.bot.inventory && this.bot.inventory.slots[45];
    return !!(off && off.name === 'shield');
  }

  /** External servers: find kit items in whatever hotbar the bot has. */
  scanHotbar() {
    const names = [];
    for (let i = 0; i < 9; i++) {
      const it = this.bot && this.bot.inventory ? this.bot.inventory.slots[36 + i] : null;
      names.push(it ? it.name : null);
    }
    this.slots = scanHotbarNames(names);
    return this.slots;
  }

  _select(kind) {
    const s = this.slots[kind];
    if (s === null || s === undefined || !this.slotItem(kind)) return false;
    if (this.bot.quickBarSlot !== s) {
      this.bot.setQuickBarSlot(s);
      this.lastSwapAt = this.now(); // vanilla resets the attack cooldown on item switch
    }
    return true;
  }

  _holdWeapon() {
    if (!this._select(this.weapon)) {
      if (this._select('sword')) this.weapon = 'sword';
      else if (this._select('axe')) this.weapon = 'axe';
    }
  }

  heldKind() {
    if (!this.bot) return null;
    for (const [kind, s] of Object.entries(this.slots)) if (s === this.bot.quickBarSlot) return kind;
    return null;
  }

  // ---- combat state (also read for other bots through the registry) ------------------
  cooldownTicks() {
    const c = this.cfg.combat;
    if (this.weapon !== 'axe') return c.sword_cooldown_ticks;
    return this.isMace() ? c.mace_cooldown_ticks || 33.33 : c.axe_cooldown_ticks;
  }

  /** The Mace & Wind Charge kit puts a mace in the axe slot (no shield-disable, slower swing, fall-damage smash). */
  isMace() {
    const it = this.slotItem('axe');
    return !!(it && it.name === 'mace');
  }

  /** A real axe (any material) is in the axe slot: only an axe disables shields. */
  hasRealAxe() {
    const it = this.slotItem('axe');
    return !!(it && /_axe$/.test(it.name));
  }

  /** Attack charge 0..1 (vanilla getAttackStrengthScale). With combat.cooldown_sync the server's own tick clock is used. */
  cooldownProgress() {
    const since = Math.max(this.lastAttackAt, this.lastSwapAt);
    let ticks;
    if (this.timeSync) ticks = (this.now() - since) / 50; // game time: exact across 1x / 5x / 20x and rate changes
    else {
      const clock = this.cfg.combat.cooldown_sync !== false && this.clock ? this.clock : null;
      ticks = clock ? clock.ticksSince(since) : (Date.now() - since) / 50;
    }
    return Math.min(1, ticks / this.cooldownTicks());
  }

  busy() {
    return !!(this.eating || this.drawing || this.intent);
  }

  isBlocking() {
    return this.blocking && this.now() >= this.shieldDisabledUntil;
  }

  shieldCd() {
    return Math.max(0, this.shieldDisabledUntil - this.now()) / this.cfg.combat.shield_disable_ms;
  }

  targetBlocking(target) {
    if (!target) return false;
    const other = registry.get(target.username);
    if (other) return other.isBlocking();
    const m = target.metadata && target.metadata[8]; // living flags: bit0 hand active, bit1 offhand
    return typeof m === 'number' && (m & 3) === 3;
  }

  targetShieldCd(target) {
    if (!target) return 0;
    const other = registry.get(target.username);
    if (other) return other.shieldCd();
    const until = this.theirShield.get(target.username) || 0;
    return Math.max(0, until - this.now()) / this.cfg.combat.shield_disable_ms;
  }

  targetHp(target) {
    const other = registry.get(target.username);
    if (other && other.bot) return other.bot.health || 0;
    const h = target.metadata && target.metadata[9]; // living entity health
    return typeof h === 'number' ? h : 20;
  }

  inWeb(pos) {
    try {
      const b = this.bot.blockAt(pos.floored ? pos.floored() : new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)));
      return !!(b && b.name === 'cobweb');
    } catch (_) {
      return false;
    }
  }

  /** The target's attack charge 0..1: exact for bots; for humans, time since their last seen swing (sword timing). */
  targetCharge(target, now = this.now()) {
    if (!target) return 1;
    const other = registry.get(target.username);
    if (other) return other.cooldownProgress();
    const swung = this.swingSeen.get(target.id);
    if (!swung) return 1;
    return Math.min(1, (now - swung) / (this.cfg.combat.sword_cooldown_ticks * 50));
  }

  /** Did the target swing and miss recently? Bots report it; for humans: swing with no damage to us. */
  targetMissedRecently(target, now) {
    const other = registry.get(target.username);
    if (other) return decay(other.lastMissAt, now, 600);
    const swung = this.swingSeen.get(target.id) || -Infinity;
    if (now - swung > 600 || this.lastHurtAt >= swung) return 0;
    return now - swung > 150 ? decay(swung, now, 600) : 0;
  }

  _updateFall(me) {
    if (me.onGround) {
      this.airTopY = me.position.y;
      this.fallDist = 0;
    } else {
      this.airTopY = Math.max(this.airTopY, me.position.y);
      this.fallDist = Math.max(0, this.airTopY - me.position.y);
    }
  }

  // ---- shield -----------------------------------------------------------------------
  _setBlock(want) {
    const can = want && !this.busy() && this.now() >= this.shieldDisabledUntil && this.hasShield();
    if (can && !this.blocking) {
      this.bot.activateItem(true); // offhand shield
      this.blocking = true;
    } else if (!can && this.blocking) {
      this.bot.deactivateItem();
      this.blocking = false;
    }
  }

  _forceUnblock() {
    this.shieldDisabledUntil = this.now() + this.cfg.combat.shield_disable_ms;
    if (this.blocking && this.bot) {
      try {
        this.bot.deactivateItem();
      } catch (_) {
        /* ignore */
      }
    }
    this.blocking = false;
  }

  // ---- abilities --------------------------------------------------------------------
  _healVerdict(hp, nearestEnemy) {
    const c = this.cfg.combat;
    const wasted = hp >= c.wasted_heal_hp;
    const smart = !wasted && (hp < c.heal_threshold_hp || nearestEnemy > c.safe_heal_dist);
    return { smart, wasted };
  }

  /** Item action. Returns true when a consumable was used (weapon is re-selected next tick). */
  _useItem(code, target, geo, now) {
    const kind = ITEM_ACTIONS[code];
    const c = this.cfg.combat;
    const hp = this.bot.health || 20;
    const dist = geo ? geo.dist3d : Infinity;
    if (!kind) return false;
    if (kind === 'sword' || kind === 'axe') {
      if (this.drawing) this._cancelDraw();
      if (this._select(kind)) this.weapon = kind;
      return false;
    }
    if (this.busy()) return false;
    if (kind === 'bow') {
      if (!this.has('bow') || this.countItem('arrow') < 1) return false;
      this._setBlock(false);
      this._select('bow');
      this.bot.activateItem();
      this.drawing = { at: now, crossbow: this.slotItem('bow').name === 'crossbow', loaded: false };
      return false;
    }
    if (kind === 'wind_charge') {
      if (now < this.windReadyAt || !this._select('wind_charge')) return false;
      this.bot.activateItem();
      this.windReadyAt = now + c.wind_charge_cooldown_ms;
      this.windEval = { at: now, dist0: dist, hp0: hp, launchVy: 0 };
      return true;
    }
    if (kind === 'ender_pearl') {
      if (now < this.pearlReadyAt || !this._select('ender_pearl')) return false;
      this.bot.activateItem();
      this.pearlReadyAt = now + c.pearl_cooldown_ms;
      this.pearlEval = { at: now, dist0: dist, hp0: hp, thp0: target ? this.targetHp(target) : 20 };
      return true;
    }
    if (kind === 'cobweb') {
      if (!target || dist > c.place_reach || !this.has('cobweb')) return false;
      const feet = target.position.floored();
      const below = this.bot.blockAt(feet.offset(0, -1, 0));
      const at = this.bot.blockAt(feet);
      if (!below || below.boundingBox !== 'block' || !at || at.name !== 'air') return false;
      this._select('cobweb');
      this._placeWeb(below);
      this.webEval = { at: now, id: target.id };
      return true;
    }
    if (kind === 'golden_apple') {
      if (hp >= 20 || !this._select('golden_apple')) return false;
      this._setBlock(false);
      this.bot.activateItem();
      this.eating = { until: now + c.eat_ms, ...this._healVerdict(hp, dist) };
      return false;
    }
    if (kind === 'heal_potion' || kind === 'buff_potion') {
      if (!this.has(kind)) return false;
      this._setBlock(false);
      this.intent = { kind, until: now + c.potion_intent_ms, verdict: this._healVerdict(hp, dist) };
      return false;
    }
    return false;
  }

  _cancelDraw() {
    try {
      this.bot.deactivateItem();
    } catch (_) {
      /* ignore */
    }
    this.drawing = null;
  }

  _tickBow(now, dist) {
    const d = this.drawing;
    if (!d) return;
    if (now - d.at < this.cfg.combat.bow_draw_ms) return;
    if (d.crossbow && !d.loaded) {
      this.bot.deactivateItem(); // crossbow is now loaded
      d.loaded = true;
      return;
    }
    if (d.crossbow) this.bot.activateItem();
    else this.bot.deactivateItem(); // release a fully drawn bow
    this.pending.shot = { at: now, dist };
    this.lastShot = { at: now, dist, credited: false };
    this.drawing = null;
    this.restoreWeapon = true;
  }

  /** Potion throw: look down at the feet with human-speed mouse movement, then throw. */
  _tickIntent(now, me) {
    const it = this.intent;
    if (now > it.until) {
      this.intent = null;
      return null;
    }
    const pitchDeg = me.pitch / DEG;
    if (pitchDeg <= -70 && this._select(it.kind)) {
      this.bot.activateItem();
      if (it.kind === 'heal_potion') this.pending.heal = it.verdict;
      this.intent = null;
      this.restoreWeapon = true;
      return null;
    }
    return { dyawDeg: 0, dpitchDeg: -88 - pitchDeg };
  }

  /** Places the selected block on top of `below` without turning the camera. mineflayer 4.39 only exposes the options form as
   *  `bot._placeBlockWithOptions`; older releases used `bot.placeBlockWithOptions`; `bot.placeBlock` is the public fallback. */
  _placeWeb(below) {
    const up = new Vec3(0, 1, 0);
    const opts = { forceLook: 'ignore', swingArm: 'right' };
    const place = this.bot.placeBlockWithOptions || this.bot._placeBlockWithOptions;
    const done = place ? place.call(this.bot, below, up, opts) : this.bot.placeBlock(below, up);
    if (done && typeof done.catch === 'function') done.catch(() => {});
  }

  /** Apply decoded controls (obs.decodeAction shape). */
  act(d, target) {
    const bot = this.bot;
    const me = this.entity();
    if (!bot || !me || !this.alive || this.eliminated || this.paused) return;
    const now = this.now();
    // Simulated ping: the controls decided now are applied `lag` ticks later (the previous ones stay held meanwhile)
    const lag = pingDelayTicks((this.cfg.combat || {}).simulated_ping_ms);
    if (lag > 0) {
      this.pingQueue.push(d);
      if (this.pingQueue.length > lag + 1) this.pingQueue.splice(0, this.pingQueue.length - lag - 1); // the setting was lowered
      if (this.pingQueue.length <= lag) return;
      d = this.pingQueue.shift();
    } else if (this.pingQueue.length) this.pingQueue.length = 0;
    try {
      this._updateFall(me);
      const geo = target && target.position ? O.geometry({ pos: me.position, yaw: me.yaw, pitch: me.pitch }, target.position) : null;
      if (this.eating && now >= this.eating.until) {
        bot.deactivateItem();
        this.pending.heal = { smart: this.eating.smart, wasted: this.eating.wasted };
        this.eating = null;
        this.restoreWeapon = true;
      }
      this._tickBow(now, geo ? geo.dist3d : Infinity);

      let consumed = false;
      if (d.item) consumed = this._useItem(d.item, target, geo, now);
      if (this.restoreWeapon && !consumed && !this.busy()) {
        this._holdWeapon();
        this.restoreWeapon = false;
      }
      if (consumed) this.restoreWeapon = true;
      this._setBlock(!!d.block && !d.attack);

      // movement (sprint only while moving forward, like a keyboard). The sprint-reset engine (combat.sprint_reset) lets go of
      // W ("wtap") or taps S ("stap") for sprint_reset_ticks right after a sprint hit, so the next press re-sends start_sprinting
      // and the next hit carries sprint knockback again (mineflayer only sends it when the sprint state changes).
      const c = this.cfg.combat;
      const mode = c.sprint_reset || 'off';
      const resetting = mode !== 'off' && now < this.sprintResetUntil;
      const moves = { ...d };
      if (resetting) {
        moves.sprint = false;
        if (mode === 'wtap' || mode === 'stap') moves.forward = false;
        if (mode === 'stap') moves.back = true;
      }
      bot.setControlState('forward', !!moves.forward);
      bot.setControlState('back', !!moves.back);
      bot.setControlState('left', !!moves.left);
      bot.setControlState('right', !!moves.right);
      bot.setControlState('jump', !!moves.jump);
      bot.setControlState('sprint', !!(moves.sprint && moves.forward));
      const latencyMs = (Number(this.cfg.reaction_delay_ticks ?? 1) || 0) * 50 + lag * 50;
      const m = this.mech.onControls(now, moves, { onGround: !!me.onGround, dist: geo ? geo.dist : Infinity, latencyMs });
      for (const k of ['jump_reset', 'strafe_switch', 'forward_pressure', 'retreat', 'empty_jump']) if (m[k]) this.pending[k] = true;

      // humanised mouse
      const want = this.intent ? this._tickIntent(now, me) || d : d;
      const turn = this.aim.step(want.dyawDeg || 0, want.dpitchDeg || 0);
      const yaw = me.yaw + turn.dyaw * DEG;
      const pitch = O.clamp(me.pitch + turn.dpitch * DEG, -Math.PI / 2, Math.PI / 2);
      bot.look(yaw, pitch, true).catch(() => {});
      me.yaw = yaw; // look(force) applies immediately; keep the local copy in sync for the ray test
      me.pitch = pitch;

      // crit timing assist (combat.crit_timing_assist): a swing asked for while airborne and still rising waits (at most 6 ticks) for
      // the falling part of the jump, so jump + click becomes a real falling crit instead of a wasted non-crit hit
      const wantSwing = (d.attack || (this.critHold && now <= this.critHold.until)) && !this.busy();
      if (wantSwing) {
        const vy = me.velocity ? me.velocity.y : 0;
        const inWater = !!(me.isInWater || me.isInLava);
        const hold = c.crit_timing_assist === true && shouldHoldForCrit({ onGround: me.onGround, vy, inWater, charge: this.cooldownProgress() }, c.crit_fall_vy ?? -0.08, c.min_attack_cooldown ?? MIN_SWING_CHARGE);
        if (hold && geo && geo.dist3d <= (c.reach ?? 3) + MELEE_SWING_SLACK) {
          if (!this.critHold) this.critHold = { until: now + 300 };
        } else {
          this.critHold = null;
          this._attack(target, now);
        }
      } else if (this.critHold) this.critHold = null;
    } catch (err) {
      log.warn(`${this.username} act failed: ${err.message}`);
    }
  }

  /**
   * What the Smart Swing Gate looks at: distance now and one tick ahead (both velocities), the aim error to the nearest edge
   * of the enemy's hit capsule (yaw and pitch, so a level crosshair on a point-blank enemy is on aim), the charge and how many
   * consecutive ticks the crosshair has been on the hitbox (close-range charge grace).
   */
  _gateState(me, target, dist, charge, blocked) {
    const st = { dist, leadDist: dist, yawErrDeg: 0, pitchErrDeg: 0, charge, shieldBreak: false, onTargetTicks: this.onTargetTicks || 0 };
    if (!me || !target || !target.position) return st;
    const mv = me.velocity || { x: 0, y: 0, z: 0 };
    const tv = target.velocity || { x: 0, y: 0, z: 0 };
    const dx = target.position.x + (tv.x || 0) - (me.position.x + (mv.x || 0));
    const dy = target.position.y + (tv.y || 0) - (me.position.y + (mv.y || 0));
    const dz = target.position.z + (tv.z || 0) - (me.position.z + (mv.z || 0));
    st.leadDist = Math.hypot(dx, dy, dz);
    const aim = O.capsuleAim({ pos: me.position, yaw: me.yaw, pitch: me.pitch }, target.position);
    st.yawErrDeg = aim.yawErr * O.RAD2DEG;
    st.pitchErrDeg = aim.pitchErr * O.RAD2DEG;
    st.shieldBreak = !!(blocked && (this.heldKind() === 'axe' || this.cfg.combat.auto_axe) && this.hasRealAxe());
    return st;
  }

  /** The eye ray against the enemy: the 0.6 x 1.8 AABB (+ hitbox_margin) or the hit capsule; the hit distance or null. */
  _rayOnTarget(me, target, reach) {
    const eye = { x: me.position.x, y: me.position.y + O.EYE_HEIGHT, z: me.position.z };
    const dir = O.lookDir(me.yaw, me.pitch);
    const box = O.rayHitsAabb(eye, dir, target.position, reach, this.cfg.combat.hitbox_margin);
    return box !== null ? box : O.rayHitsCapsule(eye, dir, target.position, reach);
  }

  /** Swing; the attack packet is only sent when the eye ray actually hits the enemy hitbox in reach. */
  _attack(target, now) {
    const me = this.entity();
    const c = this.cfg.combat;
    // No opponent within melee range: the click does nothing (no swing, no early-swing / missed-swing penalty, no HIT % sample).
    // Only a real attempt - an enemy close enough to be hit - can be a miss.
    const dist = target && target.position && me ? me.position.distanceTo(target.position) : Infinity;
    if (this.paused) return;
    if (dist > (c.reach ?? 3) + MELEE_SWING_SLACK) {
      this.lastGate = 'out_of_reach';
      return;
    }
    const charge = this.cooldownProgress();
    const blocked = target ? this.targetBlocking(target) : false;
    // Smart Swing Gate (combat.smart_swing_gate): no air swing out of reach / off aim / under-charged, so the weapon stays at
    // full charge for the tick the enemy steps into reach (an axe breaking a raised shield may swing early)
    const gate = swingGate(this._gateState(me, target, dist, charge, blocked), c);
    this.lastGate = gate.reason;
    if (!gate.allow) {
      this.pending.held = gate.reason;
      return;
    }
    if (this.blocking) this._setBlock(false); // lower the shield cleanly before swinging
    this.pending.charge = charge;
    if (isEarlySwing(charge, c.min_attack_cooldown ?? MIN_SWING_CHARGE)) this.pending.early_swing = true;
    if (blocked && c.auto_axe && this.weapon !== 'axe' && this.hasRealAxe()) {
      this._select('axe'); // shield stun: axe for this hit, sword again next tick
      this.restoreWeapon = true;
    }
    this.pending.swing = true;
    if (!me.onGround && me.velocity && me.velocity.y > 0) this.pending.rising_swing = true;
    this.mech.onSwing(now);
    const hit = target && target.position ? this._rayOnTarget(me, target, c.reach) : null;
    this.lastRayHit = hit !== null;
    if (hit !== null) {
      const vy = me.velocity ? me.velocity.y : 0;
      const inWater = !!(me.isInWater || me.isInLava);
      const crit = isCrit({ onGround: me.onGround, vy, fallDist: this.fallDist, inWater, charge }, c.crit_fall_vy ?? -0.08, c.min_attack_cooldown ?? MIN_SWING_CHARGE);
      const sprinting = this.bot.getControlState('sprint');
      if (crit && sprinting) this.bot.setControlState('sprint', false); // vanilla crits need sprint off
      if (sprinting && !crit) {
        this.pending.sprint_hit = true;
        if ((c.sprint_reset || 'off') !== 'off') this.sprintResetUntil = now + Math.max(1, Number(c.sprint_reset_ticks) || 1) * 50;
      }
      const held = this.heldKind() === 'axe' ? 'axe' : 'sword';
      this.pending.landed = true;
      this.pending.hitName = target.username || null;
      this.pending.crit = crit;
      this.pending.weapon = held;
      this.pending.targetBlocking = blocked;
      const m = this.mech.onHit(now, { sprinting, crit });
      for (const k of Object.keys(m)) this.pending.mech[k] = this.pending.mech[k] || m[k];
      if (held === 'axe' && blocked && this.hasRealAxe()) {
        const other = registry.get(target.username);
        if (other) other._forceUnblock();
        else this.theirShield.set(target.username, now + c.shield_disable_ms);
        this.pending.shield_disable = true;
      }
      this.bot.attack(target);
    } else {
      this.bot.swingArm('right');
      this.pending.miss_reason = dist > (c.reach ?? 3) ? 'out_of_reach' : 'off_aim';
      this.lastMissAt = now;
    }
    this.lastAttackAt = now;
  }

  // ---- observation --------------------------------------------------------------------
  /**
   * Observation against `target`. ctx: {allies, enemies, center, radius} (team counts within
   * 8 blocks, arena centre/radius for edge distance). Returns {geo, obs, feat} or null.
   */
  observe(target, ctx = {}) {
    const me = this.entity();
    if (!me || !target || !target.position) return null;
    const now = this.now();
    this._updateFall(me);
    const eye = { x: me.position.x, y: me.position.y + O.EYE_HEIGHT, z: me.position.z };
    const chest = { x: target.position.x, y: target.position.y + O.CHEST_HEIGHT, z: target.position.z };
    const geo = O.geometry({ pos: me.position, yaw: me.yaw, pitch: me.pitch }, target.position);
    const br = O.bearing(eye, chest);

    // target velocity + angular velocity of the line of sight, per tick, from real elapsed time
    const prev = this.track.get(target.id);
    let tvel = { x: 0, y: 0, z: 0 };
    let dYaw = 0;
    let dPitch = 0;
    if (prev) {
      const dt = Math.max((now - prev.at) / 50, 0.5);
      tvel = {
        x: (target.position.x - prev.pos.x) / dt,
        y: (target.position.y - prev.pos.y) / dt,
        z: (target.position.z - prev.pos.z) / dt,
      };
      dYaw = O.wrapPi(br.yaw - prev.yaw) / dt;
      dPitch = (br.pitch - prev.pitch) / dt;
    }
    this.track.set(target.id, { pos: target.position.clone(), at: now, yaw: br.yaw, pitch: br.pitch });
    const tv = O.localVelocity(tvel, me.yaw);
    const ray = this._rayOnTarget(me, target, this.cfg.combat.reach);
    this.lastRayHit = ray !== null;
    this.onTargetTicks = ray !== null ? (this.onTargetTicks || 0) + 1 : 0;
    const back = O.bearing(target.position, me.position);
    const facing = typeof target.yaw === 'number' ? Math.cos(O.wrapPi(back.yaw - target.yaw)) : 0;
    const vel = me.velocity || { x: 0, y: 0, z: 0 };
    const hp = this.bot.health || 0;

    this._evaluate(now, target, geo, tvel);

    const center = ctx.center;
    const feat = {
      yaw_err: geo.relYaw,
      pitch_err: geo.pitchErr,
      d_yaw: dYaw,
      d_pitch: dPitch,
      t_v_forward: tv.forward,
      t_v_right: tv.right,
      t_vy: tvel.y,
      dist: geo.dist3d,
      ray_on_hitbox: ray !== null,
      hp,
      self_vy: vel.y,
      on_ground: me.onGround,
      cooldown: this.cooldownProgress(),
      self_speed: Math.hypot(vel.x, vel.z),
      sprinting: this.bot.getControlState('sprint'),
      hurt_recent: decay(this.lastHurtAt, now, 500),
      fall_dist: this.fallDist,
      self_in_web: this.inWeb(me.position),
      t_hp: this.targetHp(target),
      t_on_ground: target.onGround,
      t_hurt_recent: decay(this.hurtSeen.get(target.id) || -Infinity, now, 500),
      t_blocking: this.targetBlocking(target),
      t_shield_cd: this.targetShieldCd(target),
      t_in_web: this.inWeb(target.position),
      t_facing_me: facing,
      t_missed_recent: this.targetMissedRecently(target, now),
      weapon_axe: this.weapon === 'axe',
      blocking: this.isBlocking(),
      shield_cd: this.shieldCd(),
      has_shield: this.hasShield(),
      wind_ready: now >= this.windReadyAt && this.has('wind_charge'),
      pearl_ready: now >= this.pearlReadyAt && this.has('ender_pearl'),
      web_ready: this.has('cobweb'),
      apple_ready: this.has('golden_apple'),
      heal_ready: this.has('heal_potion'),
      buff_ready: this.has('buff_potion'),
      bow_ready: this.has('bow') && this.countItem('arrow') > 0,
      draw_progress: this.drawing ? Math.min(1, (now - this.drawing.at) / this.cfg.combat.bow_draw_ms) : 0,
      busy: this.busy(),
      allies_near: ctx.allies || 0,
      enemies_near: ctx.enemies || 1,
      edge_dist: center ? O.edgeDistance(me.position, center, ctx.radius) : 1,
      t_edge_dist: center ? O.edgeDistance(target.position, center, ctx.radius) : 1,
    };
    this._obsBuf = O.buildObs(feat, this._obsBuf); // one reused buffer per fighter (filled in place every tick)
    this._see = { feat, target, at: now }; // what the dashboard's Bot Eye View shows (telemetry().see)
    return { geo, obs: this._obsBuf, feat };
  }

  /** Delayed verdicts for wind charges, pearls and cobwebs. */
  _evaluate(now, target, geo, tvel) {
    const c = this.cfg.combat;
    const w = this.windEval;
    if (w) {
      if (w.dist0 < 4) w.launchVy = Math.max(w.launchVy, tvel.y);
      if (now - w.at >= 1000) {
        const gap = w.dist0 > 5 && geo.dist3d < w.dist0 - 2.5;
        const escape = w.hp0 < c.heal_threshold_hp && geo.dist3d > w.dist0 + 3;
        const launch = w.launchVy > 0.4;
        this.pending.wind_play = gap || escape || launch;
        this.windEval = null;
      }
    }
    const p = this.pearlEval;
    if (p && now - p.at >= 1500) {
      const chase = p.thp0 < 8 && geo.dist3d < p.dist0 - 4;
      const disengage = p.hp0 < 6 && geo.dist3d > p.dist0 + 5;
      this.pending.pearl_play = chase || disengage;
      this.pearlEval = null;
    }
    const web = this.webEval;
    if (web) {
      if (web.id === target.id && this.inWeb(target.position)) {
        this.pending.web_trap = true;
        this.webEval = null;
      } else if (now - web.at > 2500) {
        this.webEval = null;
      }
    }
  }

  /** "What the AI sees" for the Bot Eye View (bot/perception.js): the last observation's values + the Smart Swing Gate verdict
   *  of this moment. Only computed for the watched arena (telemetry() is not called for the others); null when stale. */
  perception() {
    const see = this._see;
    const me = this.entity();
    if (!see || !me || this.now() - see.at > 750) return null;
    try {
      const dist = see.target && see.target.position ? me.position.distanceTo(see.target.position) : Infinity;
      const charge = this.cooldownProgress();
      const blocked = see.target ? this.targetBlocking(see.target) : false;
      const state = this._gateState(me, see.target, dist, charge, blocked);
      return perceptionOf({ ...see.feat, cooldown: charge }, this.cfg.combat, state);
    } catch (_) {
      return null; // the overlay never breaks a frame
    }
  }

  /** Live state for the dashboard (positions in world coordinates). */
  telemetry() {
    const me = this.entity();
    if (!me) return null;
    const now = this.now();
    const dir = O.lookDir(me.yaw, me.pitch);
    const v = me.velocity || { x: 0, y: 0, z: 0 };
    return {
      name: this.username,
      team: this.team,
      x: me.position.x,
      y: me.position.y,
      z: me.position.z,
      yaw: me.yaw,
      pitch: me.pitch,
      dir,
      vx: v.x,
      vy: v.y,
      vz: v.z,
      hp: this.bot.health || 0,
      hurt: now - this.lastHurtAt < 500,
      item: this.drawing ? 'bow' : this.eating ? 'golden_apple' : this.intent ? this.intent.kind : this.heldKind(),
      blocking: this.isBlocking(),
      cooldown: this.cooldownProgress(),
      on_target: this.onTargetTicks || 0, // consecutive ticks with the eye ray on the enemy (the close-range charge grace)
      rayHit: this.lastRayHit,
      eliminated: this.eliminated,
      keys: this.keyState(now),
      see: this.perception(),
    };
  }

  /** Virtual keystrokes for the dashboard: W A S D SPRINT JUMP LMB RMB. */
  keyState(now = this.now()) {
    const c = (this.bot && this.bot.controlState) || {};
    return {
      w: !!c.forward, a: !!c.left, s: !!c.back, d: !!c.right, sprint: !!c.sprint, jump: !!c.jump,
      lmb: now - this.lastAttackAt < 150,
      rmb: !!(this.blocking || this.eating || this.drawing),
    };
  }

  /** Events accumulated since the last drain. */
  drain() {
    const p = this.pending;
    this.pending = blankPending();
    return p;
  }
}

module.exports = { Agent, registry, reasonText };
