'use strict';

const EventEmitter = require('events');
const mineflayer = require('mineflayer');
const { geometry, buildObs, clamp } = require('./obs');
const { HOTBAR, WEAPONS } = require('./kit');
const log = require('./log');

const registry = new Map(); // username -> Agent, so opponents' shield state is observable

const blankPending = () => ({
  swing: false,
  landed: false,
  crit: false,
  smash: false,
  weapon: null,
  targetBlocking: false,
  damage: 0,
  died: false,
  apple: null, // {low: bool} when a golden apple finished this step
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RAD2DEG = 180 / Math.PI;

/** One headless mineflayer packet client (a fighter, mannequin or the DriftAI play bot). */
class Agent extends EventEmitter {
  constructor(username, cfg) {
    super();
    this.username = username;
    this.cfg = cfg;
    this.bot = null;
    this.connected = false;
    this.alive = false;
    this.wantConnected = false;
    this.reconnecting = false;
    this.slots = { ...HOTBAR }; // item -> hotbar slot (rescanned on external servers)
    registry.set(username, this);
    this.resetEpisode();
  }

  entity() {
    return this.bot && this.bot.entity ? this.bot.entity : null;
  }

  isUp() {
    return this.connected && !!this.entity();
  }

  /** Clear per-episode combat state (call after teleporting to a fresh spawn). */
  resetEpisode() {
    this.lastHealth = this.bot && this.bot.health ? this.bot.health : 20;
    this.prevTargetPos = null;
    this.prevTargetKey = null;
    this.lastAttackAt = 0;
    this.pending = blankPending();
    this.blocking = false;
    this.shieldDisabledUntil = 0;
    this.theirShield = new Map();
    this.eating = false;
    this.eatingUntil = 0;
    this.eatStartHp = 20;
    this.weapon = 'sword';
    this.chargeReadyAt = 0;
    this.airTopY = 0;
    this.fallDist = 0;
    this.forcedPitch = null;
  }

  /** Put the sword in hand and lower the shield at the start of an episode. */
  prepare() {
    try {
      if (!this.bot || !this.bot.entity) return;
      if (this.blocking) this.bot.deactivateItem();
      this.blocking = false;
      this._equip('sword');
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
        opts.onMsaCode = (r) =>
          console.log(`\nMicrosoft login: open ${r.verification_uri} and enter code ${r.user_code}\n`);
      }
      const bot = mineflayer.createBot(opts);
      this.bot = bot;
      const timer = setTimeout(
        () => reject(new Error(`${this.username}: join timed out`)),
        45000
      );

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
        if (hp < this.lastHealth - 1e-3) this.pending.damage += this.lastHealth - hp;
        this.lastHealth = hp;
      });
      bot.on('death', () => {
        this.alive = false;
        this.blocking = false;
        this.eating = false;
        this.pending.died = true;
        bot.clearControlStates();
      });
      bot.on('kicked', (reason) => log.warn(`${this.username} kicked:`, String(reason).slice(0, 160)));
      bot.on('error', (err) => {
        clearTimeout(timer);
        log.warn(`${this.username} error: ${err && err.message}`);
        reject(err);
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

  release() {
    try {
      if (this.bot && this.bot.entity) {
        this.bot.clearControlStates();
        if (this.blocking) this.bot.deactivateItem();
      }
    } catch (_) {
      /* ignore */
    }
    this.blocking = false;
  }

  async waitAlive(timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (this.connected && this.alive && this.entity()) return true;
      await sleep(50);
    }
    return false;
  }

  countItem(name) {
    if (!this.bot || !this.bot.inventory) return 0;
    return this.bot.inventory
      .items()
      .filter((i) => i.name === name)
      .reduce((n, i) => n + i.count, 0);
  }

  needsRestock() {
    return { needApples: this.countItem('golden_apple') < 2, needCharges: this.countItem('wind_charge') < 8 };
  }

  cooldownProgress() {
    return Math.min(1, (Date.now() - this.lastAttackAt) / 50 / this.cfg.combat.cooldown_ticks);
  }

  // ---- shield / combat-state queries (also used for opponents) ----------------------
  isBlocking() {
    return this.blocking && Date.now() >= this.shieldDisabledUntil;
  }

  shieldCd() {
    return Math.max(0, this.shieldDisabledUntil - Date.now()) / this.cfg.combat.shield_disable_ms;
  }

  /** Is `target` (another agent or a human) currently blocking with a shield? Best effort for humans. */
  targetBlocking(target) {
    if (!target) return false;
    const other = registry.get(target.username);
    if (other) return other.isBlocking();
    const m = target.metadata && target.metadata[8]; // living-entity flags: bit0 hand active, bit1 offhand
    return typeof m === 'number' && (m & 3) === 3;
  }

  targetShieldCd(target) {
    if (!target) return 0;
    const other = registry.get(target.username);
    if (other) return other.shieldCd();
    const until = this.theirShield.get(target.username) || 0;
    return Math.max(0, until - Date.now()) / this.cfg.combat.shield_disable_ms;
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

  // ---- kit actions ------------------------------------------------------------------
  /** Select the hotbar slot holding `name`; false when the kit item is not in the hotbar. */
  _equip(name) {
    const slot = this.slots[name];
    if (slot === null || slot === undefined) return false;
    if (this.bot.quickBarSlot !== slot) this.bot.setQuickBarSlot(slot);
    return true;
  }

  /** External servers (LAN / multiplayer): find kit items in the hotbar instead of using the fixed layout. */
  scanHotbar() {
    const found = { sword: null, axe: null, mace: null, charge: null, apple: null };
    const kinds = [
      ['sword', /_sword$/], ['axe', /_axe$/], ['mace', /^mace$/],
      ['charge', /^wind_charge$/], ['apple', /^(enchanted_)?golden_apple$/],
    ];
    for (let i = 0; i < 9; i++) {
      const it = this.bot.inventory.slots[36 + i];
      if (!it) continue;
      for (const [key, re] of kinds) {
        if (found[key] === null && re.test(it.name)) found[key] = i;
      }
    }
    this.slots = found;
    return found;
  }

  _selectWeapon(name) {
    if (this._equip(name)) this.weapon = name;
  }

  _setBlock(want) {
    const can = want && !this.eating && Date.now() >= this.shieldDisabledUntil;
    if (can && !this.blocking) {
      this.bot.activateItem(true); // offhand shield
      this.blocking = true;
    } else if (!can && this.blocking) {
      this.bot.deactivateItem();
      this.blocking = false;
    }
  }

  _forceUnblock() {
    this.shieldDisabledUntil = Date.now() + this.cfg.combat.shield_disable_ms;
    this.blocking = false;
  }

  /** Returns true when a consumable slot was used this step (so the weapon is restored later). */
  _useItem(code) {
    if (code >= 1 && code <= 3) {
      this._selectWeapon(WEAPONS[code - 1]);
      return false;
    }
    const now = Date.now();
    if (code === 4) {
      if (now < this.chargeReadyAt || this.countItem('wind_charge') < 1 || !this._equip('charge')) return false;
      this.forcedPitch = -1.5; // look straight down: the burst launches us upward
      this.bot.activateItem();
      this.chargeReadyAt = now + this.cfg.combat.wind_charge_cooldown_ms;
      return true;
    }
    if (code === 5) {
      if (this.eating || this.countItem('golden_apple') < 1 || this.slots.apple == null) return false;
      this._setBlock(false);
      this._equip('apple');
      this.bot.activateItem();
      this.eating = true;
      this.eatingUntil = now + this.cfg.combat.eat_ms;
      this.eatStartHp = this.bot.health || 20;
      return true;
    }
    return false;
  }

  _finishEat() {
    try {
      this.bot.deactivateItem();
    } catch (_) {
      /* ignore */
    }
    this.eating = false;
    this.pending.apple = { low: this.eatStartHp < 8 };
  }

  /** Apply decoded controls (see obs.decodeAction). */
  act(d, target) {
    const bot = this.bot;
    const me = this.entity();
    if (!bot || !me || !this.alive) return;
    try {
      this._updateFall(me);
      if (this.eating && Date.now() >= this.eatingUntil) this._finishEat();

      let consumable = false;
      if (!this.eating) {
        if (d.item) consumable = this._useItem(d.item);
        this._setBlock(!!d.block);
      }
      if (!consumable && !this.eating) this._equip(this.weapon); // back to the weapon after a throw / apple

      bot.setControlState('forward', !!d.forward);
      bot.setControlState('back', !!d.back);
      bot.setControlState('left', !!d.left);
      bot.setControlState('right', !!d.right);
      bot.setControlState('jump', !!d.jump);
      bot.setControlState('sprint', !!(d.sprint && d.forward));
      const yaw = me.yaw + (d.dyaw || 0);
      let pitch = clamp(me.pitch + (d.dpitch || 0), -1.45, 1.45);
      if (this.forcedPitch !== null) {
        pitch = this.forcedPitch;
        this.forcedPitch = null;
      }
      Promise.resolve(bot.look(yaw, pitch, true)).catch(() => {});
      if (d.attack && !this.eating) this._attack(target, yaw, pitch);
    } catch (err) {
      log.warn(`${this.username} act failed: ${err.message}`);
    }
  }

  /**
   * Swings; the attack packet is only sent when the target is in reach AND under the
   * crosshair (vanilla servers do not check aim, so the bot must earn it).
   */
  _attack(target, yaw, pitch) {
    const me = this.entity();
    const c = this.cfg.combat;
    this.pending.swing = true;
    let landed = false;
    if (target && target.position) {
      const g = geometry({ pos: me.position, yaw, pitch }, target.position);
      landed =
        g.dist3d <= c.reach &&
        Math.abs(g.relYaw) * RAD2DEG <= c.aim_yaw_deg &&
        Math.abs(g.pitchErr) * RAD2DEG <= c.aim_pitch_deg;
    }
    if (landed) {
      const vy = me.velocity ? me.velocity.y : 0;
      const blocked = this.targetBlocking(target);
      this.pending.landed = true;
      this.pending.weapon = this.weapon;
      this.pending.targetBlocking = blocked;
      this.pending.crit = !me.onGround && vy < -0.05 && !this.bot.getControlState('sprint');
      this.pending.smash = this.weapon === 'mace' && this.fallDist > c.smash_fall_blocks;
      if (this.weapon === 'axe' && blocked) {
        // axes disable the shield for ~5 s: track that cooldown
        const other = registry.get(target.username);
        if (other) other._forceUnblock();
        else this.theirShield.set(target.username, Date.now() + c.shield_disable_ms);
      }
      this.bot.attack(target);
    } else {
      this.bot.swingArm('right');
    }
    this.lastAttackAt = Date.now();
  }

  /** Returns {geo, obs} relative to `target`, or null when either side is missing. */
  observe(target, dtTicks, key) {
    const me = this.entity();
    if (!me || !target || !target.position) return null;
    this._updateFall(me);
    const geo = geometry({ pos: me.position, yaw: me.yaw, pitch: me.pitch }, target.position);
    let tvel = { x: 0, y: 0, z: 0 };
    if (this.prevTargetPos && this.prevTargetKey === key) {
      const dt = Math.max(dtTicks, 1);
      tvel = {
        x: (target.position.x - this.prevTargetPos.x) / dt,
        y: (target.position.y - this.prevTargetPos.y) / dt,
        z: (target.position.z - this.prevTargetPos.z) / dt,
      };
    }
    this.prevTargetPos = { x: target.position.x, y: target.position.y, z: target.position.z };
    this.prevTargetKey = key;
    const obs = buildObs({
      geo,
      hp: this.bot.health || 0,
      selfVy: me.velocity ? me.velocity.y : 0,
      onGround: !!me.onGround,
      cooldown: this.cooldownProgress(),
      tvel,
      yaw: me.yaw,
      kit: {
        selfBlock: this.isBlocking(),
        selfShieldCd: this.shieldCd(),
        tgtBlock: this.targetBlocking(target),
        tgtShieldCd: this.targetShieldCd(target),
        weaponSlot: this.slots[this.weapon] || 0,
        chargeReady: Date.now() >= this.chargeReadyAt && this.countItem('wind_charge') > 0,
        hasApple: this.countItem('golden_apple') > 0,
        fall: this.fallDist,
        eating: this.eating,
      },
    });
    return { geo, obs };
  }

  /** Events accumulated since the last drain. */
  drain() {
    const p = this.pending;
    this.pending = blankPending();
    return p;
  }
}

module.exports = { Agent };
