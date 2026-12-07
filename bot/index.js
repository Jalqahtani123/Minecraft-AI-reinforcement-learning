'use strict';

// Entry point:
//   node bot/index.js [--arenas N] [--mode train|screen|match (launcher views) | idle|mannequin|scripted|selfplay|play]
//   node bot/index.js [--team-size 1-10] ...                                (Team A vs Team B arenas)
//   node bot/index.js --mode idle --standalone     (START.bat / start.sh: dashboard only, idle, top-bar mode switch; PaperMC on demand)
//   node bot/index.js --mode train --wait-server   (launcher --mode train: opens in Training; --mode screen / match = those views)
//   node bot/index.js --mode play --external --host <host> --port <port> [--bots k] [--microsoft]

const { load } = require('./config');
const { Manager, MODES } = require('./manager');
const { Bridge } = require('./bridge');
const log = require('./log');

// launcher --mode -> the dashboard view it opens directly (the bot server itself starts idle; Python starts the work).
const LAUNCH_VIEWS = ['train', 'screen', 'match'];

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const flag = (name) => process.argv.includes(`--${name}`);

async function main() {
  // The dashboard started on its own in a moved / re-cloned folder: brains, custom skills and settings come back from the
  // external backup vault first (~/.mc-rl-bot-backups/, only when models/ has no brain at all; nothing of yours is overwritten).
  const vault = require('./vault');
  try {
    for (const l of vault.describeRestore(vault.autoRestore())) log.info(`[vault] ${l}`);
  } catch (err) {
    log.warn(`[vault] restore skipped: ${err.message}`);
  }
  const cfg = load();
  const external = flag('external');
  if (external) {
    if (arg('mode', 'idle') !== 'play') throw new Error('--external only supports --mode play');
    cfg.server.host = arg('host', cfg.server.host);
    cfg.server.port = Number(arg('port', cfg.server.port));
    if (!Number.isInteger(cfg.server.port) || cfg.server.port < 1 || cfg.server.port > 65535) throw new Error('invalid --port');
    if (flag('microsoft')) cfg.server.auth = 'microsoft';
  }
  const requested = arg('mode', 'idle');
  const launch = LAUNCH_VIEWS.includes(requested) ? requested : 'idle'; // --mode train / screen / match (idle = START.bat's idle dashboard)
  const mode = launch === 'idle' ? requested : 'idle';
  const variant = arg('variant', 'stand');
  if (!MODES.includes(mode)) throw new Error(`--mode must be one of ${[...LAUNCH_VIEWS, ...MODES].join(', ')}`);

  const arenas = arg('arenas') ? Number(arg('arenas')) : undefined;
  const teamSize = arg('team-size') ? Number(arg('team-size')) : undefined;
  const bots = arg('bots') ? Number(arg('bots')) : undefined;
  // --standalone: Screen Control, no PaperMC until Training / a localhost match asks for it.
  const manager = new Manager(cfg, { arenas, external, teamSize, bots, standalone: flag('standalone'), launch });
  const bridge = new Bridge(cfg, manager);
  manager.setBridge(bridge);
  bridge.start();
  // --wait-server: START.bat starts this before the local Paper server is up; the dashboard opens
  // immediately and the referee joins as soon as the server accepts connections.
  await manager.init({ waitForServer: flag('wait-server') });

  const shutdown = async () => {
    log.info('shutting down...');
    setTimeout(() => process.exit(0), 5000).unref(); // never hang a launcher on a stuck connection
    bridge.close();
    await manager.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  if (mode !== 'idle') await manager.setMode(mode, variant, 'startup');
  log.info(`ready (${mode === 'play' ? 'play mode, no arenas' : `${manager.count} arenas`}). In-game: !bot help`);
}

process.on('unhandledRejection', (err) => log.error('unhandled rejection:', err && err.message));
process.on('uncaughtException', (err) => log.error('uncaught exception:', err && err.message));

main().catch((err) => {
  log.error(err.message);
  process.exit(1);
});
