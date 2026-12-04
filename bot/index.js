'use strict';

// Entry point:
//   node bot/index.js [--arenas N] [--mode idle|mannequin|scripted|selfplay|play] [--variant stand|strafe|jump]

const { load } = require('./config');
const { Manager, MODES } = require('./manager');
const { Bridge } = require('./bridge');
const log = require('./log');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const cfg = load();
  const mode = arg('mode', 'idle');
  const variant = arg('variant', 'stand');
  if (!MODES.includes(mode)) throw new Error(`--mode must be one of ${MODES.join(', ')}`);

  const arenas = arg('arenas') ? Number(arg('arenas')) : undefined;
  const manager = new Manager(cfg, { arenas });
  const bridge = new Bridge(cfg, manager);
  manager.setBridge(bridge);
  bridge.start();
  await manager.init();

  const shutdown = async () => {
    log.info('shutting down...');
    bridge.close();
    await manager.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  if (mode !== 'idle') await manager.setMode(mode, variant, 'startup');
  log.info(`ready (${manager.count} arenas). In-game: ${'!bot mannequin | train | play | skill | stop | watch | arenas'}`);
}

process.on('unhandledRejection', (err) => log.error('unhandled rejection:', err && err.message));
process.on('uncaughtException', (err) => log.error('uncaught exception:', err && err.message));

main().catch((err) => {
  log.error(err.message);
  process.exit(1);
});
