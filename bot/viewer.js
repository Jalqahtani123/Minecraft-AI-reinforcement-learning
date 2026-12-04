'use strict';

const http = require('http');
const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Exactly ONE prismarine-viewer exists at any time, however many arenas run. It is attached
 * to the Red bot of the watched arena (default Arena01); every other arena stays headless.
 * The HUD overlay is spliced into that viewer's HTTP server (same port).
 */
class ViewerManager {
  constructor(cfg, hud) {
    this.cfg = cfg;
    this.hud = hud;
    this.bot = null;
    this.arenaIndex = null;
  }

  async detach() {
    const bot = this.bot;
    this.bot = null;
    this.arenaIndex = null;
    this.hud.detach();
    if (bot && bot.viewer && typeof bot.viewer.close === 'function') {
      try {
        bot.viewer.close();
      } catch (_) {
        /* already closed */
      }
      await sleep(400); // let the port free up before re-binding
    }
  }

  async watch(arena) {
    const v = this.cfg.viewer;
    if (!v.enabled || !arena) return false;
    const bot = arena.red.bot;
    if (!bot || !bot.entity) return false;
    if (this.bot === bot) return true;
    await this.detach();
    const { mineflayer: mineflayerViewer } = require('prismarine-viewer');

    // prismarine-viewer does not expose its HTTP server, so capture it while it is created.
    const original = http.createServer;
    let captured = null;
    http.createServer = function patched(...args) {
      captured = original.apply(this, args);
      return captured;
    };
    try {
      mineflayerViewer(bot, { port: v.port, firstPerson: v.firstPerson, viewDistance: v.viewDistance });
    } finally {
      http.createServer = original;
    }
    this.bot = bot;
    this.arenaIndex = arena.index;
    if (captured) this.hud.attach(captured);
    else this.hud.standalone();
    log.info(`Spectator window: http://localhost:${v.port}  (${arena.name}, Red vs Blue)`);
    return true;
  }
}

module.exports = { ViewerManager };
