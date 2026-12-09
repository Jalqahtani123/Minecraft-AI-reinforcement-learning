'use strict';
// Bot Takeover (Fight Bot dialog > BOT TAKEOVER): one mineflayer bot joins a server and YOU drive it from the dashboard's
// Virtual Controller (W A S D / Space / Shift / Ctrl, mouse look through pointer lock, LMB / RMB, hotbar 1-9, slot clicks and
// a chat box). F7 (or "Turn On AI Brain [F7]") hands it to the active brain: the same 172-input observation (bot/obs.js, 43
// fields x 4 frames) and the Smart Swing Gate as in every Fight Bot duel, argmax only. F7 again ("Take Back Control [F7]")
// releases every key the brain held and gives it back to you. With "Record Takeover Into My Duels" on, every step you drive
// is saved as (the bot's own observation, your action) in the brain's exact format to replays/human_demos/ (outside models/),
// ready for Brains > Fine-Tune on My Duels. Nothing here writes a brain.
// Standalone Server Bot: the bot joins any server (host, port, username, offline / Microsoft login) without you joining it.
// The Bot Spectator View shows a top-down radar of nearby players, the chat log and the open server GUI (click its slots).
// Auto-Hunt Nearest Player (takeover.auto_hunt) lets the AI brain drive and walks it to the nearest real player first;
// the Auto-Queue & Re-Match Macro Loop (takeover.auto_requeue) re-queues after a death and reconnects after a kick (bot/hunter.js).
// The spectator view also has a 1st-Person Bot Eye View (bot/eyeview.js): state().eye is the bot's eye pose, opponent hitbox +
// health, hotbar and the same live "What the AI sees" reticle model as the arena POV; worldSnapshot() the nearby blocks it draws.

const O = require('./obs');
const { PlaySession } = require('./play');
const { blankEvents } = require('./arena');
const log = require('./log');
const { nearestPlayer, approachControls, radarEntries, windowSnapshot, RequeueLoop } = require('./hunter');
const { scanWorld, eyeState } = require('./eyeview');
const { Vec3 } = require('vec3');

const DEG = Math.PI / 180;
const KEYS = ['forward', 'back', 'left', 'right', 'jump', 'sneak', 'sprint'];
const MAX_LOOK_DEG = 90; // one input message never turns more than this (a runaway pointer-lock delta)
const CHAT_MAX = 256;
const CHAT_LOG = 40; // lines kept for the Bot Spectator View

const nearestBin = (bins, v) => bins.reduce((best, b, i) => (Math.abs(b - v) < Math.abs(bins[best] - v) ? i : best), 0);
const clampNum = (v, lo, hi) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : 0);

/** What the driver did during one step -> the 9 MultiDiscrete heads [W/S, A/D, jump, sprint, attack, yaw bin, pitch bin,
 *  shield / use, item]. Pure: unit-tested. `acc`: {keys, jumped, clicked, dyaw, dpitch, rmb, slot} (degrees, +yaw = left). */
function takeoverAction(acc, env) {
  const k = acc.keys || {};
  const a = new Array(9).fill(0);
  a[0] = k.forward && !k.back ? 1 : k.back && !k.forward ? 2 : 0;
  a[1] = k.left && !k.right ? 1 : k.right && !k.left ? 2 : 0;
  a[2] = k.jump || acc.jumped ? 1 : 0;
  a[3] = k.sprint && a[0] === 1 ? 1 : 0;
  a[4] = acc.clicked ? 1 : 0;
  a[5] = nearestBin(env.yaw_bins_deg, acc.dyaw || 0);
  a[6] = nearestBin(env.pitch_bins_deg, acc.dpitch || 0);
  a[7] = acc.rmb ? 1 : 0;
  a[8] = acc.slot >= 1 && acc.slot <= 9 ? acc.slot : 0;
  return a;
}

/** A Fight Bot session with one bot that a person drives until F7 hands it to the brain. */
class TakeoverSession extends PlaySession {
  constructor(cfg, referee, isBotName, opts = {}) {
    super(cfg, referee, isBotName, { ...opts, bots: 1 });
    this.takeover = true;
    this.controller = 'human'; // 'human' | 'brain'
    this.record = !!opts.record;
    this.demos = opts.demos || null; // the HumanDemoRecorder of the manager (replays/human_demos/)
    this.keys = Object.fromEntries(KEYS.map((k) => [k, false]));
    this.rmb = false;
    this.switches = 0;
    this.chatLog = [];
    this._acc = this._blankAcc();
    this._pendingObs = null;
    this.recorded = 0;
    const t = cfg.takeover || {};
    this.autoHunt = !!(opts.autoHunt !== undefined ? opts.autoHunt : t.auto_hunt);
    this.huntRadius = Number(t.hunt_radius) > 0 ? Number(t.hunt_radius) : 64;
    this.engage = Number(t.engage_distance) > 0 ? Number(t.engage_distance) : 6;
    this.hunt = { phase: 'idle', target: null, dist: null };
    this.requeue = new RequeueLoop({ enabled: opts.autoRequeue !== undefined ? opts.autoRequeue : t.auto_requeue, macro: t.requeue_macro, command: t.requeue_command,
      delay_s: t.requeue_delay_s, reconnect_delay_s: t.reconnect_delay_s, step_gap_s: t.requeue_step_gap_s });
    this._timer = null;
    this._now = opts.now || (() => Date.now());
    if (this.autoHunt || opts.controller === 'brain') this.controller = 'brain'; // Auto-Hunt, or 1v1 Match vs you: AI Brain [F7]
  }

  async start() {
    await super.start();
    this._hook();
    if (!this._timer) {
      this._timer = setInterval(() => this._tickLoop(), 250);
      if (this._timer.unref) this._timer.unref();
    }
    this.requeue.onEvent('joined', this._now());
  }

  /** Chat log, deaths (re-queue) and a lost connection (reconnect) of the current mineflayer bot. */
  _hook() {
    const agent = this.agent;
    const bot = agent.bot;
    if (!bot || bot._mcrlHooked) return;
    bot._mcrlHooked = true;
    bot.on('messagestr', (text, position) => {
      if (position === 'game_info') return; // the action bar would flood the log
      this._log(String(text || ''), 'in');
    });
    bot.on('death', () => this.requeue.onEvent('death', this._now()));
    bot.once('end', () => {
      if (this.active) this.requeue.onEvent('end', this._now()); // a kick / lost connection (not Stop)
    });
  }

  _log(text, dir) {
    const line = text.replace(/§./g, '').trim().slice(0, 300);
    if (!line) return;
    this.chatLog.push({ t: this._now(), text: line, dir });
    if (this.chatLog.length > CHAT_LOG) this.chatLog.splice(0, this.chatLog.length - CHAT_LOG);
  }

  /** The macro loop runs on its own 4 Hz timer, so it also works while no training step arrives (dead / disconnected). */
  _tickLoop() {
    if (!this.active) return;
    const agent = this.agent;
    const bot = agent.bot;
    this.requeue.tick(this._now(), {
      chat: (text) => bot && (bot.chat(text), this._log(text, 'out')),
      hotbar: (slot) => bot && bot.setQuickBarSlot(slot - 1),
      use: () => bot && bot.activateItem(),
      click: (slot, button) => bot && bot.currentWindow && bot.clickWindow(slot, button, 0).catch(() => {}),
      reconnect: () => this._reconnect(),
    });
  }

  async _reconnect() {
    if (!this.active || this._reconnecting) return;
    this._reconnecting = true;
    try {
      await this.agent.connect();
      this.agent.scanHotbar();
      this.agent.resetEpisode();
      this.agent.prepare();
      this._hook();
      this._log('reconnected', 'sys');
      this.requeue.onEvent('joined', this._now());
    } catch (e) {
      this._log(`reconnect failed: ${e.message}`, 'sys');
      this.requeue.onEvent('end', this._now());
    } finally {
      this._reconnecting = false;
    }
  }

  /** Auto-Hunt Nearest Player on / off. On hands the bot to the AI brain (it walks to the nearest player first). */
  setHunt(on) {
    this.autoHunt = !!on;
    if (this.autoHunt) this.setController('brain');
    else this._stopApproach();
    return this.autoHunt;
  }

  setRequeue(on) {
    return this.requeue.setEnabled(on);
  }

  _stopApproach() {
    if (this.hunt.phase === 'approach') {
      try {
        this.agent.bot.clearControlStates();
      } catch (_) {
        /* not connected */
      }
    }
    this.hunt = { phase: 'idle', target: null, dist: null };
  }

  /** Auto-Hunt: the nearest real player within takeover.hunt_radius; farther than engage_distance = walk there (the brain
   *  waits), closer = the brain fights. Returns true while approaching. */
  _huntStep() {
    const agent = this.agent;
    const bot = agent.bot;
    const me = agent.entity();
    if (!bot || !me || !agent.alive) {
      this.hunt = { phase: 'idle', target: null, dist: null };
      return true;
    }
    const near = nearestPlayer(me.position, this._players(agent), { radius: this.huntRadius, skip: (n) => this.isAlly(agent, n) });
    if (!near) {
      this._stopApproach();
      this.hunt.phase = 'searching';
      return true;
    }
    if (near.dist <= this.engage) {
      if (this.hunt.phase === 'approach') bot.clearControlStates();
      this.hunt = { phase: 'fight', target: near.entity.username, dist: Math.round(near.dist * 10) / 10 };
      return false;
    }
    const c = approachControls({ me: me.position, target: near.entity.position, collided: !!me.isCollidedHorizontally, onGround: !!me.onGround });
    bot.look(c.yaw, c.pitch, true).catch(() => {});
    bot.setControlState('forward', true);
    bot.setControlState('sprint', c.sprint);
    bot.setControlState('jump', c.jump);
    this.hunt = { phase: 'approach', target: near.entity.username, dist: Math.round(near.dist * 10) / 10 };
    return true;
  }

  async stop() {
    clearInterval(this._timer);
    this._timer = null;
    this.requeue.setEnabled(false);
    this._finishRecording('stopped');
    this._releaseManual();
    await PlaySession.prototype.stop.call(this);
  }

  get agent() {
    return this.agents[0];
  }

  _blankAcc() {
    return { keys: {}, jumped: false, clicked: false, dyaw: 0, dpitch: 0, rmb: false, slot: 0 };
  }

  _recKey() {
    return `takeover_${this.agent.username}`;
  }

  /** 'brain' | 'human' | 'toggle' -> the new controller. Every key and button is released at the switch. */
  setController(who) {
    const next = who === 'toggle' ? (this.controller === 'brain' ? 'human' : 'brain') : who === 'brain' ? 'brain' : 'human';
    if (next === this.controller) return this.controller;
    this.controller = next;
    this.switches += 1;
    if (next === 'human' && this.autoHunt) {
      this._stopApproach();
      this.autoHunt = false; // you took the wheel: Auto-Hunt is off until you switch it on again
    }
    this._releaseManual();
    this.agent.release();
    if (next === 'brain') this._finishRecording('brain took over');
    this._acc = this._blankAcc();
    this._pendingObs = null;
    log.info(`Bot Takeover: ${next === 'brain' ? 'the AI brain drives' : 'you drive'} ${this.agent.username}`);
    return this.controller;
  }

  setRecord(on) {
    this.record = !!on;
    if (!this.record) this._finishRecording('recording off');
    this._pendingObs = null;
    return this.record;
  }

  _finishRecording(reason) {
    if (this.demos && this.demos.sessions && this.demos.sessions.has(this._recKey())) this.demos.finish(this._recKey(), reason);
  }

  _releaseManual() {
    const bot = this.agent.bot;
    for (const k of KEYS) this.keys[k] = false;
    try {
      if (bot && bot.entity) {
        bot.clearControlStates();
        if (this.rmb) bot.deactivateItem();
      }
    } catch (_) {
      /* not connected */
    }
    this.rmb = false;
  }

  /**
   * One Virtual Controller message: {keys: {forward, back, left, right, jump, sneak, sprint}, look: {dyaw, dpitch} (degrees,
   * +dyaw = turn left, +dpitch = look up), lmb: true (one click), rmb: bool (held), slot: 1-9, chat: text}. Chat works in both
   * modes; everything else only while you drive. Returns what was applied.
   */
  input(msg = {}) {
    const out = { applied: [] };
    const agent = this.agent;
    const bot = agent.bot;
    const me = agent.entity();
    if (typeof msg.chat === 'string' && msg.chat.trim()) {
      const text = msg.chat.replace(/[\r\n]+/g, ' ').trim().slice(0, CHAT_MAX);
      if (bot) {
        try {
          bot.chat(text);
          this._log(text, 'out');
          out.applied.push('chat');
        } catch (_) {
          /* not connected */
        }
      }
    }
    // Bot Spectator View: a click on a slot of the open server GUI (queue menus, chests) works in both modes, like chat
    if (msg.click && typeof msg.click === 'object' && bot && bot.currentWindow) {
      const slot = Number(msg.click.slot);
      if (Number.isInteger(slot) && slot >= 0 && slot < bot.currentWindow.slots.length) {
        bot.clickWindow(slot, Number(msg.click.button) === 1 ? 1 : 0, 0).catch(() => {});
        out.applied.push('click');
      }
    }
    if (msg.close_window === true && bot && bot.currentWindow) {
      bot.closeWindow(bot.currentWindow);
      out.applied.push('close_window');
    }
    if (this.controller !== 'human' || !bot || !me || !agent.alive) return out;
    if (msg.keys && typeof msg.keys === 'object') {
      for (const k of KEYS) {
        if (msg.keys[k] === undefined) continue;
        const on = !!msg.keys[k];
        if (k === 'jump' && on && !this.keys.jump) this._acc.jumped = true;
        this.keys[k] = on;
      }
      for (const k of KEYS) {
        const on = k === 'sprint' ? this.keys.sprint && this.keys.forward : this.keys[k];
        bot.setControlState(k, !!on);
      }
      out.applied.push('keys');
    }
    if (msg.look && typeof msg.look === 'object') {
      const dyaw = clampNum(msg.look.dyaw, -MAX_LOOK_DEG, MAX_LOOK_DEG);
      const dpitch = clampNum(msg.look.dpitch, -MAX_LOOK_DEG, MAX_LOOK_DEG);
      if (dyaw || dpitch) {
        const yaw = me.yaw + dyaw * DEG;
        const pitch = O.clamp(me.pitch + dpitch * DEG, -Math.PI / 2, Math.PI / 2);
        bot.look(yaw, pitch, true).catch(() => {});
        me.yaw = yaw;
        me.pitch = pitch;
        this._acc.dyaw += dyaw;
        this._acc.dpitch += dpitch;
        out.applied.push('look');
      }
    }
    const slot = Number(msg.slot);
    if (Number.isInteger(slot) && slot >= 1 && slot <= 9) {
      if (bot.quickBarSlot !== slot - 1) {
        bot.setQuickBarSlot(slot - 1);
        agent.lastSwapAt = agent.now(); // vanilla resets the attack cooldown on item switch
      }
      this._acc.slot = slot;
      out.applied.push('slot');
    }
    if (typeof msg.rmb === 'boolean' && msg.rmb !== this.rmb) {
      this.rmb = msg.rmb;
      if (this.rmb) bot.activateItem(agent.hasShield() && /sword|axe|mace/.test(agent.heldKind() || '')); // shield in the offhand, else use the item in hand
      else bot.deactivateItem();
      if (this.rmb) this._acc.rmb = true;
      out.applied.push('rmb');
    }
    if (msg.lmb === true) {
      const reach = (this.cfg.combat && this.cfg.combat.reach) || 3;
      const target = typeof bot.entityAtCursor === 'function' ? bot.entityAtCursor(reach) : null;
      if (target) bot.attack(target);
      else bot.swingArm('right');
      agent.lastAttackAt = agent.now();
      this._acc.clicked = true;
      out.applied.push(target ? 'hit' : 'swing');
    }
    return out;
  }

  /** The brain drives: the normal Fight Bot step (Smart Swing Gate included). You drive: your inputs were applied on arrival. */
  applyActions(actions, blue = null) {
    if (this.controller === 'brain' && !(this.autoHunt && this.hunt.phase !== 'fight')) super.applyActions(actions, blue);
  }

  /** The brain gets observations only while it drives (Python resets its frame stack when it takes over). While you drive,
   *  the step pairs the previous observation with what you did since (Record Takeover Into My Duels). */
  collect() {
    if (this.controller === 'brain') {
      if (this.autoHunt && this._huntStep()) {
        this.agent.drain();
        return this._idleResult();
      }
      return super.collect();
    }
    const agent = this.agent;
    const target = this.findTarget(agent);
    agent.drain();
    const o = target && agent.alive ? agent.observe(target, this._counts(agent)) : null;
    if (this.record && this.demos) {
      const env = this.cfg.env;
      this._acc.keys = { ...this.keys };
      if (this._pendingObs && typeof this.demos.pushPair === 'function') {
        this.demos.pushPair(this._recKey(), this._pendingObs, takeoverAction(this._acc, env), { botName: agent.username, source: 'takeover' });
        this.recorded += 1;
      }
      this._pendingObs = o ? o.obs.slice() : null; // a copy: the agent refills its one observation buffer every tick
      if (!o) this._finishRecording('no target');
    }
    this._acc = this._blankAcc();
    return this._idleResult();
  }

  _idleResult() {
    return { ready: false, done: false, reason: null, winner: null, red: [{ obs: O.zeroObs(O.OBS_DIM), events: blankEvents(), ready: false, done: false }], blue: [] };
  }


  state() {
    const agent = this.agent;
    const me = agent.entity();
    const target = me ? this.findTarget(agent) : null;
    const bot = agent.bot;
    return {
      active: this.active,
      controller: this.controller,
      bot: agent.username,
      alive: !!agent.alive,
      hp: bot && Number.isFinite(bot.health) ? Math.round(bot.health * 10) / 10 : null,
      slot: bot && Number.isInteger(bot.quickBarSlot) ? bot.quickBarSlot + 1 : null,
      target: target ? { name: target.username, dist: Math.round(me.position.distanceTo(target.position) * 10) / 10 } : null,
      keys: agent.keyState(),
      record: this.record,
      recorded: this.recorded,
      switches: this.switches,
      server: `${this.cfg.server.host}:${this.cfg.server.port}`,
      auth: this.cfg.server.auth || 'offline',
      hunt: { on: this.autoHunt, ...this.hunt },
      requeue: this.requeue.state(),
      // Bot Spectator View
      yaw: me ? Math.round((me.yaw * 180) / Math.PI) : null,
      pos: me ? { x: Math.round(me.position.x), y: Math.round(me.position.y), z: Math.round(me.position.z) } : null,
      radar: me ? radarEntries(me.position, me.yaw, this._players(agent), { radius: 48, isBot: (n) => this.isBotName(n) }) : [],
      chat: this.chatLog.slice(-CHAT_LOG),
      window: bot ? windowSnapshot(bot.currentWindow) : null,
      eye: me ? this._eye(agent, me, target) : null,
    };
  }

  /** The bot's first-person view state (bot/eyeview.js): pose, opponent box + health, hotbar, the live perception model. */
  _eye(agent, me, target) {
    try {
      const others = this._players(agent).filter((e) => e.position && me.position.distanceTo(e.position) <= 32);
      return eyeState({
        me, bot: agent.bot, target, others, agentSee: agent.perception(), combat: this.cfg.combat || {},
        charge: agent.cooldownProgress(), targetHp: target ? agent.targetHp(target) : null, seq: this._world ? this._world.seq : 0,
      });
    } catch (e) {
      log.warn(`bot eye view: ${e.message}`);
      return null; // the dashboard frame never breaks
    }
  }

  /** The nearby blocks around the bot (a light snapshot refreshed at most every 400 ms); `since` = the seq the page already has. */
  worldSnapshot(since = null) {
    const bot = this.agent && this.agent.bot;
    const me = this.agent && this.agent.entity();
    if (!bot || !me || typeof bot.blockAt !== 'function') return null;
    const now = this._now();
    if (!this._world || now - this._worldAt > 400) {
      this._world = scanWorld((x, y, z) => bot.blockAt(new Vec3(x, y, z)), me.position);
      this._worldAt = now;
    }
    if (since !== null && Number(since) === this._world.seq) return { seq: this._world.seq, unchanged: true };
    return this._world;
  }
}

module.exports = { TakeoverSession, takeoverAction, TAKEOVER_KEYS: KEYS };
