'use strict';

const { WebSocketServer } = require('ws');
const log = require('./log');

/** Local WebSocket server the Python gymnasium VecEnv connects to (ws://127.0.0.1:8765). */
class Bridge {
  constructor(cfg, controller) {
    this.cfg = cfg;
    this.controller = controller;
    this.client = null;
    this.wss = null;
  }

  start() {
    const { host, port } = this.cfg.bridge;
    this.wss = new WebSocketServer({ host, port, maxPayload: 256 * 1024 * 1024 });
    this.wss.on('connection', (ws) => {
      if (this.client && this.client !== ws) {
        try {
          this.client.close();
        } catch (_) {
          /* ignore */
        }
      }
      this.client = ws;
      log.info('Python trainer connected');
      ws.on('message', (data) => this._onMessage(ws, data));
      ws.on('close', () => {
        if (this.client === ws) this.client = null;
        log.info('Python trainer disconnected');
      });
      ws.on('error', (err) => log.warn('bridge socket error:', err.message));
    });
    log.info(`Bridge listening on ws://${host}:${port}`);
  }

  _send(ws, obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  sendMode(info) {
    this._send(this.client, { type: 'mode', ...info });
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
          await this.controller.setMode(msg.mode, msg.variant, 'python');
          this._send(ws, {
            type: 'ack',
            mode: this.controller.mode,
            n_arenas: this.cfg.arenas.count,
            env: this.cfg.env,
          });
          break;
        case 'reset':
          this._send(ws, { type: 'reset_result', ...(await this.controller.resetAll()) });
          break;
        case 'step':
          this._send(ws, { type: 'step_result', ...(await this.controller.step(msg)) });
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
