'use strict';

const log = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Exactly ONE prismarine-viewer exists at any time. It is attached to the Red bot of the
 * watched arena (default Arena01); every other arena stays 100% headless.
 */
class ViewerManager {
  constructor(cfg) {
    this.cfg = cfg;
    this.bot = null;
    this.arenaIndex = null;
  }

  async detach() {
    const bot = this.bot;
    this.bot = null;
    this.arenaIndex = null;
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
    mineflayerViewer(bot, { port: v.port, firstPerson: v.firstPerson, viewDistance: v.viewDistance });
    this.bot = bot;
    this.arenaIndex = arena.index;
    log.info(`Spectator window: http://localhost:${v.port}  (${arena.name}, Red vs Blue)`);
    return true;
  }
}

module.exports = { ViewerManager };
