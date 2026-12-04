'use strict';

const EventEmitter = require('events');
const mineflayer = require('mineflayer');
const { geometry, buildObs, clamp } = require('./obs');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const blankPending = () => ({ swing: false, landed: false, crit: false, damage: 0, died: false });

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
    this.resetEpisode();
  }

  entity() {
    return this.bot && this.bot.entity ? this.bot.entity : null;
  }

  isUp() {
    return this.connected && !!this.entity();
  }

  resetEpisode() {
    this.lastHealth = this.bot && this.bot.health ? this.bot.health : 20;
    this.prevTargetPos = null;
    this.prevTargetKey = null;
    this.lastAttackAt = 0;
    this.pending = blankPending();
  }

  connect() {
    this.wantConnected = true;
    const { host, port, version } = this.cfg.server;
    return new Promise((resolve, reject) => {
      const opts = { host, port, username: this.username, auth: 'offline', hideErrors: true };
      if (version) opts.version = version;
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
      if (this.bot && this.bot.entity) this.bot.clearControlStates();
    } catch (_) {
      /* ignore */
    }
  }

  async waitAlive(timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (this.connected && this.alive && this.entity()) return true;
      await sleep(50);
    }
    return false;
  }

  hasSword() {
    return !!(this.bot && this.bot.inventory && this.bot.inventory.items().some((i) => i.name.endsWith('_sword')));
  }

  async equipSword() {
    try {
      const bot = this.bot;
      if (!bot || !bot.inventory) return;
      const sword = bot.inventory.items().find((i) => i.name.endsWith('_sword'));
      if (sword && (!bot.heldItem || bot.heldItem.name !== sword.name)) {
        await bot.equip(sword, 'hand');
      }
    } catch (_) {
      /* inventory not synced yet; retried on next reset */
    }
  }

  /** Apply decoded controls (see obs.decodeAction). */
  act(d, target) {
    const bot = this.bot;
    const me = this.entity();
    if (!bot || !me || !this.alive) return;
    try {
      bot.setControlState('forward', !!d.forward);
      bot.setControlState('back', !!d.back);
      bot.setControlState('left', !!d.left);
      bot.setControlState('right', !!d.right);
      bot.setControlState('jump', !!d.jump);
      bot.setControlState('sprint', !!(d.sprint && d.forward));
      const yaw = me.yaw + (d.dyaw || 0);
      const pitch = clamp(me.pitch + (d.dpitch || 0), -1.45, 1.45);
      Promise.resolve(bot.look(yaw, pitch, true)).catch(() => {});
      if (d.attack) this._attack(target, yaw, pitch);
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
        Math.abs(g.relYaw) * (180 / Math.PI) <= c.aim_yaw_deg &&
        Math.abs(g.pitchErr) * (180 / Math.PI) <= c.aim_pitch_deg;
    }
    if (landed) {
      const vy = me.velocity ? me.velocity.y : 0;
      this.pending.crit = !me.onGround && vy < -0.05 && !this.bot.getControlState('sprint');
      this.pending.landed = true;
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
    const cooldown = Math.min(1, (Date.now() - this.lastAttackAt) / 50 / this.cfg.combat.cooldown_ticks);
    const obs = buildObs({
      geo,
      hp: this.bot.health || 0,
      selfVy: me.velocity ? me.velocity.y : 0,
      onGround: !!me.onGround,
      cooldown,
      tvel,
      yaw: me.yaw,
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
