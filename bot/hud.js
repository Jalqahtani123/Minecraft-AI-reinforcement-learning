'use strict';

// Rocket-League-style HUD overlay: injected into the prismarine-viewer page on
// http://localhost:3000 and fed over a tiny WebSocket (/hud) on the same port.

const fs = require('fs');
const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');
const { ROOT } = require('./config');
const log = require('./log');
const { rewardFlashes, DEFAULT_REWARDS } = require('./flashes');

const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };

class Hud {
  constructor(cfg, manager) {
    this.cfg = cfg;
    this.manager = manager;
    this.clients = new Set();
    this.flashes = [];
    this.info = { elo: null, stage: '', win_rate: null, skill: cfg.play.skill };
    this.rewards = DEFAULT_REWARDS;
    this.rewardsMtime = 0;
    this.timer = null;
    this.wss = null;
    this.attached = null;
    this.standaloneServer = null;
  }

  start() {
    if (!this.cfg.hud.enabled || this.timer) return;
    this.timer = setInterval(() => this.broadcast(), this.cfg.hud.interval_ms);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.detach();
    this.stopStandalone();
  }

  setInfo(partial) {
    for (const [k, v] of Object.entries(partial)) {
      if (k !== 'type' && v !== undefined) this.info[k] = v;
    }
  }

  _loadRewards() {
    const file = path.join(ROOT, 'config', 'rewards.json');
    try {
      const m = fs.statSync(file).mtimeMs;
      if (m !== this.rewardsMtime) {
        this.rewards = { ...DEFAULT_REWARDS, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
        this.rewardsMtime = m;
      }
    } catch (_) {
      /* keep previous values */
    }
  }

  /** Called after every arena step; only the watched arena produces flashes. */
  onStep(arena, result) {
    if (!this.cfg.hud.enabled || arena.index !== this.manager.watchIndex) return;
    this._loadRewards();
    for (const side of ['red', 'blue']) {
      for (const f of rewardFlashes(result[side].events, this.rewards)) {
        this.flashes.push({ side, ...f });
      }
    }
    if (this.flashes.length > 40) this.flashes.splice(0, this.flashes.length - 40);
  }

  _side(agent) {
    if (!agent || !agent.bot) return null;
    return {
      name: agent.username,
      hp: agent.bot.health || 0,
      cd: agent.cooldownProgress(),
      blocking: agent.isBlocking(),
      weapon: agent.weapon,
    };
  }

  state() {
    const m = this.manager;
    const arena = m.currentArena();
    let red = null;
    let blue = null;
    if (arena) {
      red = this._side(arena.red);
      blue = this._side(arena.blue);
    } else if (m.play && m.play.active) {
      red = this._side(m.play.agent);
      const t = m.play.findTarget();
      blue = t ? { name: t.username, hp: null, cd: 0, blocking: false, weapon: '' } : null;
    }
    const flashes = this.flashes;
    this.flashes = [];
    return {
      mode: m.mode,
      arena: m.watchIndex,
      arenas: m.arenaCount(),
      ...this.info,
      red,
      blue,
      flashes,
    };
  }

  broadcast() {
    if (!this.clients.size) {
      this.flashes = [];
      return;
    }
    const msg = JSON.stringify(this.state());
    for (const ws of this.clients) {
      if (ws.readyState === 1) ws.send(msg);
    }
  }

  // ---- HTTP -----------------------------------------------------------------------
  _serveStatic(res, file) {
    try {
      const body = fs.readFileSync(path.join(PUBLIC, file));
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch (_) {
      res.writeHead(404).end();
    }
  }

  _viewerIndex() {
    const dir = path.dirname(require.resolve('prismarine-viewer/package.json'));
    return fs.readFileSync(path.join(dir, 'public', 'index.html'), 'utf8');
  }

  /** Returns true when the request was handled here (otherwise the viewer's own app serves it). */
  handleHttp(req, res, withViewerPage) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/hud.js' || url.pathname === '/hud.css') {
      this._serveStatic(res, url.pathname.slice(1));
      return true;
    }
    if (url.pathname === '/api/watch') {
      const n = parseInt(url.searchParams.get('arena'), 10);
      this.manager
        .watch(n)
        .then(() => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}'))
        .catch((e) => res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: e.message })));
      return true;
    }
    if (url.pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(this.state()));
      return true;
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      let html;
      if (withViewerPage) {
        try {
          html = this._viewerIndex();
        } catch (_) {
          return false; // fall back to the stock viewer page
        }
        const tag = '<link rel="stylesheet" href="/hud.css"><script src="/hud.js" defer></script>';
        html = html.includes('</body>') ? html.replace('</body>', `${tag}</body>`) : html + tag;
      } else {
        html =
          '<!doctype html><meta charset="utf-8"><title>DriftAI HUD</title>' +
          '<body style="background:#111;color:#ccc;font-family:sans-serif">' +
          '<p style="padding:90px 20px">HUD only (no 3D viewer is attached right now).</p>' +
          '<link rel="stylesheet" href="/hud.css"><script src="/hud.js" defer></script></body>';
      }
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      res.end(html);
      return true;
    }
    return false;
  }

  _wsServer() {
    const wss = new WebSocketServer({ noServer: true });
    wss.on('connection', (ws) => {
      this.clients.add(ws);
      ws.on('close', () => this.clients.delete(ws));
      ws.on('error', () => this.clients.delete(ws));
    });
    return wss;
  }

  /** Splice the HUD into the prismarine-viewer HTTP server (same port, e.g. 3000). */
  attach(server) {
    if (!this.cfg.hud.enabled) return;
    this.detach();
    const original = server.listeners('request');
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      if (this.handleHttp(req, res, true)) return;
      original.forEach((fn) => fn.call(server, req, res));
    });
    const wss = this._wsServer();
    server.on('upgrade', (req, socket, head) => {
      if (req.url && req.url.startsWith('/hud')) wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    });
    this.wss = wss;
    this.attached = server;
    this.stopStandalone();
    this.start();
    log.info(`HUD overlay active on http://localhost:${this.cfg.viewer.port}`);
  }

  detach() {
    for (const ws of this.clients) {
      try {
        ws.close();
      } catch (_) {
        /* ignore */
      }
    }
    this.clients.clear();
    if (this.wss) this.wss.close();
    this.wss = null;
    this.attached = null;
  }

  /** HUD-only page, used when no 3D viewer is attached (e.g. play mode). */
  standalone() {
    if (!this.cfg.hud.enabled || this.standaloneServer || this.attached) return;
    const server = http.createServer((req, res) => {
      if (!this.handleHttp(req, res, false)) res.writeHead(404).end();
    });
    const wss = this._wsServer();
    server.on('upgrade', (req, socket, head) => {
      if (req.url && req.url.startsWith('/hud')) wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    });
    server.on('error', (e) => log.warn(`HUD fallback server: ${e.message}`));
    server.listen(this.cfg.hud.fallback_port, () =>
      log.info(`HUD-only page: http://localhost:${this.cfg.hud.fallback_port}`)
    );
    this.standaloneServer = { server, wss };
    this.start();
  }

  stopStandalone() {
    if (!this.standaloneServer) return;
    const { server, wss } = this.standaloneServer;
    this.standaloneServer = null;
    try {
      wss.close();
      server.close();
    } catch (_) {
      /* ignore */
    }
  }
}

module.exports = { Hud };
