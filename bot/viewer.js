'use strict';

// RLViser-style dashboard backend. No prismarine-viewer, no native `canvas`: the browser draws a
// line-only Three.js scene from telemetry, so it runs on any Node version and on mobile Safari.
//   http://<host>:3001        viewer/index.html, style.css, app.js + JSON API
//   ws://<host>:3002          telemetry frames for the watched arena (every viewer.interval_ms)
// API: GET /api/state, GET /api/rewards, POST /api/rewards (atomic write of config/rewards.json),
//      POST /api/command {cmd, arg}, POST /api/watch {arena}

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { WebSocketServer } = require('ws');
const { ROOT } = require('./config');
const { REWARD_META, rewardFlashes, mergeRewards, readRewards, writeRewardsAtomic } = require('./rewards');
const log = require('./log');

const STATIC = path.join(ROOT, 'viewer');
const FILES = { '/': 'index.html', '/index.html': 'index.html', '/style.css': 'style.css', '/app.js': 'app.js' };
const MIME = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8' };
const REWARDS_FILE = path.join(ROOT, 'config', 'rewards.json');

/** Non-internal IPv4 addresses of this machine (for the phone URL). */
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal) out.push(a.address);
    }
  }
  return out;
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('request body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (_) {
        reject(new Error('body must be JSON'));
      }
    });
    req.on('error', reject);
  });
}

const send = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};

class Viewer {
  constructor(cfg, manager, opts = {}) {
    this.cfg = cfg;
    this.manager = manager;
    this.v = cfg.viewer;
    this.rewardsFile = opts.rewardsFile || REWARDS_FILE;
    this._rw = { mtime: -1, values: null };
    this.info = { elo: null, stage: '', win_rate: null, skill: cfg.play.skill, deterministic: false, sps: null };
    this.flashes = [];
    this.server = null;
    this.wss = null;
    this.timer = null;
  }

  /** Current reward weights, re-read only when the file changed (onStep runs 20x per second). */
  rewards() {
    let mtime = 0;
    try {
      mtime = fs.statSync(this.rewardsFile).mtimeMs;
    } catch (_) {
      /* missing file -> defaults */
    }
    if (mtime !== this._rw.mtime || !this._rw.values) this._rw = { mtime, values: readRewards(this.rewardsFile) };
    return this._rw.values;
  }

  /** Resolves once both listeners are up (ports: viewer.port / viewer.ws_port; 0 = any free port). */
  start() {
    if (!this.v.enabled || this.server) return Promise.resolve();
    this.server = http.createServer((req, res) => this._handle(req, res).catch((e) => send(res, 500, { error: e.message })));
    this.server.on('error', (e) => log.warn(`dashboard http: ${e.message}`));
    const httpUp = new Promise((resolve) => {
      this.server.listen(this.v.port, this.v.host, () => {
        const port = this.server.address().port;
        const lan = lanAddresses().map((ip) => `http://${ip}:${port}`);
        log.info(`Dashboard: http://localhost:${port}${lan.length ? `  | phone (same Wi-Fi): ${lan.join(', ')}` : ''}`);
        resolve();
      });
      this.server.once('error', resolve);
    });
    this.wss = new WebSocketServer({ host: this.v.host, port: this.v.ws_port });
    const wsUp = new Promise((resolve) => {
      this.wss.once('listening', resolve);
      this.wss.once('error', resolve);
    });
    this.wss.on('error', (e) => log.warn(`dashboard telemetry: ${e.message}`));
    this.wss.on('connection', (ws) => ws.send(JSON.stringify(this.frame(false))));
    this.timer = setInterval(() => this.broadcast(), this.v.interval_ms);
    return Promise.all([httpUp, wsUp]);
  }

  /** Actual {http, ws} ports (useful when started on port 0). */
  ports() {
    return {
      http: this.server && this.server.address() ? this.server.address().port : null,
      ws: this.wss && this.wss.address() ? this.wss.address().port : null,
    };
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try {
      if (this.wss) this.wss.close();
      if (this.server) this.server.close();
    } catch (_) {
      /* ignore */
    }
    this.wss = null;
    this.server = null;
  }

  setInfo(partial) {
    for (const [k, v] of Object.entries(partial)) if (k !== 'type' && v !== undefined) this.info[k] = v;
  }

  /** Called after every batched tick; only the watched arena produces reward flashes. */
  onStep(arena, result) {
    if (!arena || arena.index !== this.manager.watchIndex || !result.ready) return;
    const rewards = this.rewards();
    for (const [side, list] of [['red', arena.red], ['blue', arena.blue]]) {
      result[side].forEach((bot, k) => {
        for (const f of rewardFlashes(bot.events, rewards)) this.flashes.push({ name: list[k].username, side, ...f });
      });
    }
    if (this.flashes.length > 60) this.flashes.splice(0, this.flashes.length - 60);
  }

  frame(consume = true) {
    const m = this.manager;
    const arena = m.currentArena();
    let fighters = [];
    let center = null;
    if (arena) {
      fighters = arena.telemetry();
      center = arena.center;
    } else if (m.play && m.play.active) {
      fighters = m.play.telemetry();
      const first = fighters[0];
      center = first ? { x: Math.round(first.x), y: Math.round(first.y), z: Math.round(first.z) } : null;
    }
    const flashes = this.flashes;
    if (consume) this.flashes = [];
    return {
      type: 'frame',
      t: Date.now(),
      mode: m.mode,
      paused: m.paused,
      arena: m.watchIndex,
      arenas: m.arenaCount(),
      team_size: m.teamSize,
      kit: m.kit,
      radius: this.cfg.arenas.radius,
      reach: this.cfg.combat.reach,
      center,
      info: this.info,
      fighters,
      flashes,
    };
  }

  broadcast() {
    if (!this.wss || this.wss.clients.size === 0) {
      this.flashes = [];
      return;
    }
    const msg = JSON.stringify(this.frame());
    for (const ws of this.wss.clients) if (ws.readyState === 1) ws.send(msg);
  }

  async _handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    if (req.method === 'GET' && FILES[p]) {
      const file = path.join(STATIC, FILES[p]);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)], 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(file));
    }
    if (p === '/api/state' && req.method === 'GET') return send(res, 200, { ...this.frame(false), ws_port: this.ports().ws || this.v.ws_port });
    if (p === '/api/rewards' && req.method === 'GET') return send(res, 200, { values: this.rewards(), meta: REWARD_META });
    if (p === '/api/rewards' && req.method === 'POST') {
      try {
        const values = writeRewardsAtomic(this.rewardsFile, mergeRewards(readRewards(this.rewardsFile), await readBody(req)));
        return send(res, 200, { ok: true, values });
      } catch (e) {
        return send(res, 400, { error: e.message });
      }
    }
    if (p === '/api/command' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const message = await this.manager.handleCommand(String(body.cmd || ''), body.arg, 'dashboard');
        return send(res, 200, { ok: true, message });
      } catch (e) {
        return send(res, 400, { error: e.message });
      }
    }
    if (p === '/api/watch' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        await this.manager.watch(parseInt(body.arena, 10));
        return send(res, 200, { ok: true });
      } catch (e) {
        return send(res, 400, { error: e.message });
      }
    }
    res.writeHead(404).end();
  }
}

module.exports = { Viewer, lanAddresses };
