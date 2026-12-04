'use strict';

const { WebSocketServer } = require('ws');
const log = require('./log');

/**
 * Local WebSocket server (ws://127.0.0.1:8765).
 *  - control connection: the Python trainer (sends hello / hud, receives pushed chat events)
 *  - env connections: one per arena environment, carrying independent step / reset requests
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
          log.info('Python trainer disconnected');
        }
      });
      ws.on('error', (err) => log.warn('bridge socket error:', err.message));
    });
    log.info(`Bridge listening on ws://${host}:${port}`);
  }

  _send(ws, obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  /** Push an event (chat command) to the trainer. Returns false when none is connected. */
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
    try {
      switch (msg.type) {
        case 'hello':
          if (this.control !== ws) {
            this.control = ws;
            log.info('Python trainer connected');
          }
          await this.manager.configure(msg);
          this._send(ws, {
            type: 'ack',
            mode: this.manager.mode,
            n_arenas: this.manager.arenas.length,
            env: this.cfg.env,
            skill: this.manager.skill,
          });
          break;
        case 'hud':
          this.manager.hud.setInfo(msg);
          break;
        case 'reset':
          this._send(ws, { type: 'reset_result', arena: msg.arena, ...(await this.manager.resetArena(msg.arena)) });
          break;
        case 'step':
          this._send(ws, {
            type: 'step_result',
            arena: msg.arena,
            ...(await this.manager.stepArena(msg.arena, msg.red, msg.blue)),
          });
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
