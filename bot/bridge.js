'use strict';

const { WebSocketServer } = require('ws');
const log = require('./log');
const { ARCHETYPE_IDS } = require('./archetypes');

/**
 * Local WebSocket server (ws://127.0.0.1:8765) between Node and the Python trainer / player.
 * One connection carries everything: hello, one batched step_all per tick (every bot of every
 * arena), control messages, and pushed events (chat / dashboard commands) going back to Python.
 */
class Bridge {
  constructor(cfg, manager) {
    this.cfg = cfg;
    this.manager = manager;
    this.control = null;
    this.wss = null;
  }

  start() {
    const { host, port } = this.cfg.bridge;
    this.wss = new WebSocketServer({ host, port, maxPayload: 64 * 1024 * 1024 });
    this.wss.on('connection', (ws) => {
      ws.on('message', (data) => this._onMessage(ws, data));
      ws.on('close', () => {
        if (this.control === ws) {
          this.control = null;
          this.manager.releaseAll(); // never leave keys held when Python goes away
          log.info('Python disconnected');
        }
      });
      ws.on('error', (err) => log.warn('bridge socket error:', err.message));
    });
    log.info(`Bridge listening on ws://${host}:${port}`);
  }

  _send(ws, obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  /** Push an event (chat / dashboard command) to Python. Returns false when none is connected. */
  pushToControl(msg) {
    if (!this.control || this.control.readyState !== 1) return false;
    this._send(this.control, msg);
    return true;
  }

  async _onMessage(ws, data) {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (_) {
      return;
    }
    const m = this.manager;
    try {
      switch (msg.type) {
        case 'hello':
          if (this.control !== ws) {
            this.control = ws;
            log.info('Python connected');
          }
          await m.configure(msg);
          this._send(ws, {
            type: 'ack',
            mode: m.mode,
            n_arenas: m.arenas.length,
            team_size: m.teamSize,
            bots: m.play ? m.play.agents.length : 0,
            kit: m.kit,
            env: this.cfg.env,
            skill: m.skill,
            archetypes: ARCHETYPE_IDS,
          });
          break;
        case 'hud':
          m.viewer.setInfo(msg);
          break;
        case 'xray': // Brain X-Ray: the policy's Win-Confidence + action head probabilities (4 Hz, one bot per side)
          m.viewer.setXray(msg);
          break;
        case 'screen_debug': // ~5 FPS JPEG of what the vision detector sees (served at /api/screen/debug.jpg)
          m.viewer.setScreenDebug(msg.jpg);
          break;
        case 'notice': // fire-and-forget from Python (no reply): shown in the dashboard banner
          m.report(String(msg.text || ''), msg.level === 'info' ? 'info' : 'error');
          break;
        case 'reset_all':
          this._send(ws, { type: 'reset_all_result', results: await m.resetAll() });
          break;
        case 'step_all':
          this._send(ws, { type: 'step_all_result', results: await m.stepAll(msg.red, msg.blue, msg.blue_ctrl, msg.red_ctrl || null), watch: m.watchIndex });
          break;
        case 'release_all_inputs':
          m.releaseAll();
          this._send(ws, { type: 'ok' });
          break;
        case 'pause':
          m.setPaused(!!msg.value);
          this._send(ws, { type: 'ok' });
          break;
        case 'kit':
          this._send(ws, { type: 'ok', kit: m.setKit(msg.preset) });
          break;
        case 'watch':
          this._send(ws, { type: 'ok', message: await m.watch(parseInt(msg.arena, 10)) });
          break;
        default:
          this._send(ws, { type: 'error', message: `unknown message type "${msg.type}"` });
      }
    } catch (err) {
      log.warn('bridge request failed:', err.message);
      this._send(ws, { type: 'error', message: err.message });
    }
  }

  close() {
    if (this.wss) this.wss.close();
  }
}

module.exports = { Bridge };
