'use strict';

// Entry point:
//   node bot/index.js [--arenas N] [--mode idle|mannequin|scripted|selfplay|play|screen] [--variant stand|strafe|jump]
//   node bot/index.js [--team-size 1-10] ...                                (Team A vs Team B arenas)
//   node bot/index.js --mode idle --wait-server                             (START.bat: dashboard first)
//   node bot/index.js --mode play --external --host <host> --port <port> [--bots k] [--microsoft]

const { load } = require('./config');
const { Manager, MODES } = require('./manager');
const { Bridge } = require('./bridge');
const log = require('./log');

const LAUNCH_VIEWS = ['train', 'screen', 'play', 'idle'];

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const flag = (name) => process.argv.includes(`--${name}`);

async function main() {
  const cfg = load();
  const external = flag('external');
  if (external) {
    if (arg('mode', 'idle') !== 'play') throw new Error('--external only supports --mode play');
    cfg.server.host = arg('host', cfg.server.host);
    cfg.server.port = Number(arg('port', cfg.server.port));
    if (!Number.isInteger(cfg.server.port) || cfg.server.port < 1 || cfg.server.port > 65535) throw new Error('invalid --port');
    if (flag('microsoft')) cfg.server.auth = 'microsoft';
  }
  const mode = arg('mode', 'idle');
  const variant = arg('variant', 'stand');
  if (!MODES.includes(mode)) throw new Error(`--mode must be one of ${MODES.join(', ')}`);

  const arenas = arg('arenas') ? Number(arg('arenas')) : undefined;
  const teamSize = arg('team-size') ? Number(arg('team-size')) : undefined;
  const bots = arg('bots') ? Number(arg('bots')) : undefined;
  // --standalone: Screen Control, no PaperMC. --launch: the view the dashboard opens with (launcher option 1 = train, 2 = screen).
  const launch = LAUNCH_VIEWS.includes(arg('launch')) ? arg('launch') : 'idle';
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
