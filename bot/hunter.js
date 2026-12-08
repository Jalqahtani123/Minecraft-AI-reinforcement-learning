'use strict';

// Standalone Server Bot helpers (Bot Takeover on any server, no need for you to join it):
//   - Auto-Hunt Nearest Player (takeover.auto_hunt): the AI brain drives; while the nearest real player is farther than
//     takeover.engage_distance the bot walks / sprints / jumps toward them (approachControls), inside it the brain fights.
//   - Auto-Queue & Re-Match Macro Loop (takeover.auto_requeue): after a death or a finished duel the macro
//     (takeover.requeue_macro: chat / hotbar / use / click / wait steps, else takeover.requeue_command) re-queues the bot;
//     a kick or a lost connection reconnects after takeover.reconnect_delay_s (doubling up to 60 s).
//   - Bot Spectator View: a top-down radar of nearby players (radarEntries) and the open server GUI (windowSnapshot).
// Pure: no mineflayer, no timers. bot/takeover.js calls these with live entities and its own clock.

const MAX_MACRO_STEPS = 12;
const STEP_TYPES = ['chat', 'hotbar', 'use', 'click', 'wait'];
const RECONNECT_MAX_S = 60;

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** The nearest player within `radius` blocks (3D), skipping `skip(name)` (allies, the bot itself). */
function nearestPlayer(me, players, { radius = 64, skip = () => false } = {}) {
  let best = null;
  let bestDist = radius;
  for (const p of players || []) {
    if (!p || !p.position || skip(p.username)) continue;
    const d = me.distanceTo ? me.distanceTo(p.position) : Math.hypot(p.position.x - me.x, p.position.y - me.y, p.position.z - me.z);
    if (d <= bestDist) {
      best = p;
      bestDist = d;
    }
  }
  return best ? { entity: best, dist: bestDist } : null;
}

/** Yaw / pitch (radians, mineflayer convention: yaw 0 = -Z, +yaw turns left) that look from `from` (eye) at `to`. */
function lookAngles(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}

/**
 * Auto-Hunt approach phase: face the target and close in. {yaw, pitch, forward, sprint, jump}.
 * Jumps when the bot is pushing into a block (horizontal collision) or the target stands >= 1 block higher.
 */
function approachControls({ me, eye, target, collided = false, onGround = true }) {
  const from = eye || { x: me.x, y: me.y + 1.62, z: me.z };
  const { yaw, pitch } = lookAngles(from, { x: target.x, y: target.y + 1.62, z: target.z });
  const dist = flat(me, target);
  const jump = onGround && (collided || target.y - me.y >= 1);
  return { yaw, pitch: Math.max(-0.6, Math.min(0.6, pitch)), forward: true, sprint: dist > 3, jump, dist };
}

/** Bot Spectator View radar: players around the bot in its own frame (+up = where it looks), within `radius` blocks. */
function radarEntries(me, yaw, players, { radius = 48, isBot = () => false } = {}) {
  const out = [];
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  for (const p of players || []) {
    if (!p || !p.position) continue;
    const dx = p.position.x - me.x;
    const dz = p.position.z - me.z;
    const dist = Math.hypot(dx, dz);
    if (dist > radius) continue;
    // world -> view: forward (yaw 0) is -Z; +yaw turns left
    const right = dx * c - dz * s;
    const ahead = -dx * s - dz * c;
    out.push({ name: p.username, right: Math.round(right * 10) / 10, ahead: Math.round(ahead * 10) / 10, dist: Math.round(dist * 10) / 10,
      dy: Math.round((p.position.y - me.y) * 10) / 10, bot: !!isBot(p.username) });
  }
  return out.sort((a, b) => a.dist - b.dist).slice(0, 24);
}

/** The open server GUI (chest, queue menu, ...) for the dashboard: {id, title, slots: [{slot, name, count}]} or null. */
function windowSnapshot(win) {
  if (!win || !Array.isArray(win.slots)) return null;
  const size = Number.isInteger(win.inventoryStart) ? win.inventoryStart : win.slots.length;
  let title = win.title;
  if (title && typeof title === 'object') title = title.text || title.translate || JSON.stringify(title);
  title = String(title || win.type || 'Container').replace(/§./g, '').replace(/^"|"$/g, '').slice(0, 64);
  const slots = [];
  for (let i = 0; i < size; i++) {
    const it = win.slots[i];
    slots.push(it ? { slot: i, name: String(it.displayName || it.name || '?').slice(0, 40), count: it.count || 1 } : { slot: i, name: null, count: 0 });
  }
  return { id: win.id, title, size, slots };
}

/** takeover.requeue_macro (or the single requeue_command) -> validated steps [{type, ...}]. Throws a readable message. */
function normalizeMacro(macro, command = '') {
  const list = Array.isArray(macro) && macro.length ? macro : command && String(command).trim() ? [{ type: 'chat', text: String(command).trim() }] : [];
  if (list.length > MAX_MACRO_STEPS) throw new Error(`the re-queue macro has at most ${MAX_MACRO_STEPS} steps`);
  return list.map((step, i) => {
    const s = typeof step === 'string' ? { type: 'chat', text: step } : step || {};
    if (!STEP_TYPES.includes(s.type)) throw new Error(`macro step ${i + 1}: type must be one of ${STEP_TYPES.join(', ')}`);
    if (s.type === 'chat') {
      const text = String(s.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 256);
      if (!text) throw new Error(`macro step ${i + 1}: chat needs a text, e.g. "/queue sword"`);
      return { type: 'chat', text };
    }
    if (s.type === 'hotbar') {
      const slot = Number(s.slot);
      if (!Number.isInteger(slot) || slot < 1 || slot > 9) throw new Error(`macro step ${i + 1}: hotbar slot must be 1-9`);
      return { type: 'hotbar', slot };
    }
    if (s.type === 'click') {
      const slot = Number(s.slot);
      if (!Number.isInteger(slot) || slot < 0 || slot > 89) throw new Error(`macro step ${i + 1}: click slot must be 0-89 (a slot of the open GUI)`);
      return { type: 'click', slot, button: Number(s.button) === 1 ? 1 : 0 };
    }
    if (s.type === 'wait') return { type: 'wait', s: Math.max(0.1, Math.min(30, num(s.s, 1))) };
    return { type: 'use' };
  });
}

/**
 * Auto-Queue & Re-Match Macro Loop. onEvent('death' | 'round_end') schedules the macro after `delay_s`; onEvent('end')
 * (kicked / disconnected) schedules a reconnect (10 s, doubling up to 60 s, reset by a successful join). tick(now, io) runs
 * whatever is due through io = {chat(text), hotbar(slot), use(), click(slot, button), reconnect()}; each step waits
 * `step_gap_s` (a GUI needs a moment to open). Never runs while switched off.
 */
class RequeueLoop {
  constructor(opts = {}) {
    this.configure(opts);
    this.enabled = !!opts.enabled;
    this.queue = []; // [{at, step}]
    this.reconnectAt = null;
    this.reconnects = 0;
    this.backoff = this.reconnectDelay;
    this.runs = 0;
    this.last = null; // what happened last (for the dashboard)
  }

  configure(opts = {}) {
    this.macro = normalizeMacro(opts.macro, opts.command);
    this.delay = Math.max(0, num(opts.delay_s, 3));
    this.gap = Math.max(0.1, num(opts.step_gap_s, 0.6));
    this.reconnectDelay = Math.max(1, num(opts.reconnect_delay_s, 10));
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (!this.enabled) {
      this.queue = [];
      this.reconnectAt = null;
    }
    return this.enabled;
  }

  onEvent(kind, now) {
    if (!this.enabled) return false;
    if (kind === 'end') {
      this.queue = [];
      this.reconnectAt = now + this.backoff * 1000;
      this.last = { t: now, what: `reconnect in ${this.backoff} s` };
      this.backoff = Math.min(RECONNECT_MAX_S, this.backoff * 2);
      return true;
    }
    if (kind === 'joined') {
      this.backoff = this.reconnectDelay;
      this.reconnectAt = null;
      return this.onEvent('round_end', now);
    }
    if (kind !== 'death' && kind !== 'round_end') return false;
    if (this.queue.length) return false; // already re-queuing
    let at = now + this.delay * 1000;
    this.queue = this.macro.map((step) => {
      const item = { at, step };
      at += (step.type === 'wait' ? step.s : this.gap) * 1000;
      return item;
    });
    this.runs += this.macro.length ? 1 : 0;
    this.last = { t: now, what: this.macro.length ? `re-queue after ${kind === 'death' ? 'a death' : 'the round'}` : 'respawned (no re-queue macro set)' };
    return true;
  }

  /** Runs every due step; returns the steps run (for tests / logs). */
  tick(now, io = {}) {
    const ran = [];
    if (!this.enabled) return ran;
    if (this.reconnectAt !== null && now >= this.reconnectAt) {
      this.reconnectAt = null;
      this.reconnects += 1;
      ran.push({ type: 'reconnect' });
      if (io.reconnect) io.reconnect();
    }
    while (this.queue.length && this.queue[0].at <= now) {
      const { step } = this.queue.shift();
      ran.push(step);
      try {
        if (step.type === 'chat' && io.chat) io.chat(step.text);
        else if (step.type === 'hotbar' && io.hotbar) io.hotbar(step.slot);
        else if (step.type === 'use' && io.use) io.use();
        else if (step.type === 'click' && io.click) io.click(step.slot, step.button);
      } catch (e) {
        this.last = { t: now, what: `macro step failed: ${e.message}` };
      }
    }
    return ran;
  }

  state() {
    return { enabled: this.enabled, steps: this.macro.length, pending: this.queue.length, reconnecting: this.reconnectAt !== null, reconnects: this.reconnects, runs: this.runs, last: this.last ? this.last.what : null };
  }
}

module.exports = { nearestPlayer, lookAngles, approachControls, radarEntries, windowSnapshot, normalizeMacro, RequeueLoop, MAX_MACRO_STEPS };
