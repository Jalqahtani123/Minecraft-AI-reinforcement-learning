'use strict';

// Entry point: node bot/index.js [--mode idle|mannequin|selfplay|play] [--variant stand|strafe|jump]

const { load } = require('./config');
const { Controller, MODES } = require('./controller');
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

  const controller = new Controller(cfg);
  const bridge = new Bridge(cfg, controller);
  controller.setBridge(bridge);
  bridge.start();
  await controller.init();

  const shutdown = async () => {
    log.info('shutting down...');
    bridge.close();
    await controller.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  if (mode !== 'idle') await controller.setMode(mode, variant, 'startup');
  log.info('ready. In-game: !bot mannequin | !bot train | !bot play | !bot stop | !bot watch <1-20>');
}

process.on('unhandledRejection', (err) => log.error('unhandled rejection:', err && err.message));
process.on('uncaughtException', (err) => log.error('uncaught exception:', err && err.message));

main().catch((err) => {
  log.error(err.message);
  process.exit(1);
});
