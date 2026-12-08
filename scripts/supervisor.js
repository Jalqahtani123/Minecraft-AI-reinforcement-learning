'use strict';

// Runs a command with its helpers' lifetimes tied to it:
//   node scripts/supervisor.js [--local-server] [--bot "<bot/index.js args>"] [--bot-early] [--bot-log <file|none>] -- <cmd> [args...]
//
//   --local-server  start local_server/paper.jar (java -Xms2G -Xmx8G <G1GC / AlwaysPreTouch / Netty flags> -jar paper.jar --nogui; the heap is
//                   local_server.max_ram 4G / 6G / 8G / 12G, or --server-ram / MCRL_SERVER_RAM), wait until
//                   127.0.0.1:<port> is ready, and send `stop` to it when the command exits
//   --bot           start the Node bot server (bot/index.js) after the server is ready; stopped on exit
//   --bot-early     START.bat: start the bot server (and the Python command) right away with --wait-server,
//                   so the dashboard is up while Paper is still booting
// The bot server's log goes to --bot-log; its Dashboard / Host PIN / Share Online lines are echoed here.
// The command (e.g. the Python trainer) runs in the foreground with inherited stdio.
//
// Ctrl+C: the helpers run detached (own process group, hidden window on Windows), so Ctrl+C only
// reaches the foreground command and this launcher. The trainer saves the active models/<brain>/ folder and exits
// on the 1st press (os._exit on the 2nd); the launcher then stops the bot server and sends `stop`
// to Paper so the world is saved. A 3rd press kills everything immediately.

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const { ROOT } = require('../bot/config'); // honours VEXBOT_ROOT, repairs config/ on load
const { javaArgs, tuneServerFiles } = require('./setup_local_server');
let settings = require('../bot/config').load();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = { aborting: false };
// Helpers never see the console's Ctrl+C: we stop them ourselves, in order.
const HELPER = { detached: true, windowsHide: true };
const log = (...a) => console.log('[launcher]', ...a);

function parseArgs(argv) {
  const out = { localServer: false, lazyServer: false, bot: null, botEarly: false, botLog: null, cmd: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      out.cmd = argv.slice(i + 1);
      break;
    }
    if (a === '--local-server') out.localServer = true;
    else if (a === '--lazy-server') out.lazyServer = true; // Screen Control: PaperMC only on request (Training / Fight Bot)
    else if (a === '--bot') out.bot = (argv[++i] || '').split(/\s+/).filter(Boolean);
    else if (a === '--bot-log') out.botLog = argv[++i];
    else if (a === '--bot-early') out.botEarly = true;
    else throw new Error(`unknown launcher flag ${a}`);
  }
  if (!out.cmd.length) throw new Error('no command given after --');
  return out;
}

function tcpOpen(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

function exited(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', resolve);
  });
}

/** `java` from PATH, else a fresh winget/Temurin install (PATH of this window predates the install). */
function findJava() {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  const dirs = [];
  if (process.env.JAVA_HOME) dirs.push(process.env.JAVA_HOME);
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
      if (!base) continue;
      for (const vendor of ['Eclipse Adoptium', 'Java', 'Microsoft']) {
        const root = path.join(base, vendor);
        if (!fs.existsSync(root)) continue;
        for (const d of fs.readdirSync(root).sort().reverse()) dirs.push(path.join(root, d));
      }
    }
  }
  for (const d of dirs) {
    const candidate = path.join(d, 'bin', exe);
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'java';
}

async function startLocalServer(quiet = false, onSpawn = () => {}) {
  try {
    settings = require('../bot/config').load(); // a lazy start picks up a RAM choice saved on the dashboard since launch
  } catch (_) {
    /* keep the settings read at launch */
  }
  const ls = settings.local_server;
  const dir = path.join(ROOT, ls.dir);
  const jar = path.join(dir, ls.jar);
  const { port } = settings.server;
  if (!fs.existsSync(jar)) throw new Error(`${path.join(ls.dir, ls.jar)} not found. Run scripts/setup first.`);
  if (await tcpOpen('127.0.0.1', port)) {
    log(`something is already listening on 127.0.0.1:${port}; reusing it (it will not be stopped).`);
    return null;
  }
  fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
  const out = fs.createWriteStream(path.join(ROOT, 'logs', 'local_server.log'));
  try {
    const tuned = tuneServerFiles(dir, settings.arenas || {}); // headless MSPT tuning (view distance from the arena width, simulation distance 2, no autosave, no spawns, ...)
    if (tuned.length) log(`tuned ${tuned.join(', ')} for headless training arenas`);
  } catch (e) {
    log(`could not tune the server files (${e.message}); starting with them as they are`);
  }
  const heap = javaArgs(ls, process.env.MCRL_SERVER_RAM || null);
  const args = [...heap.args, '-jar', ls.jar, '--nogui'];
  log(`starting local server (max RAM ${heap.max}): java ${args.join(' ')}`);
  const child = spawn(findJava(), args, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], ...HELPER });
  onSpawn(child);
  child.stdin.on('error', () => {});
  let sawDone = false;
  const onData = (d) => {
    out.write(d);
    if (/Done \(/.test(d.toString())) sawDone = true;
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('error', (e) => log(`could not start java: ${e.message} (install Java 21: https://adoptium.net)`));

  const deadline = Date.now() + ls.ready_timeout_s * 1000;
  if (!quiet) process.stdout.write(`[launcher] waiting for 127.0.0.1:${port} (first start generates the world)`);
  for (;;) {
    if (state.aborting) {
      process.stdout.write('\n');
      throw Object.assign(new Error('cancelled with Ctrl+C'), { server: child });
    }
    if (child.exitCode !== null) throw new Error(`local server exited early (code ${child.exitCode}); see logs/local_server.log`);
    if (sawDone && (await tcpOpen('127.0.0.1', port))) break;
    if (Date.now() > deadline) {
      child.kill();
      throw new Error(`local server not ready after ${ls.ready_timeout_s}s; see logs/local_server.log`);
    }
    if (!quiet) process.stdout.write('.');
    await sleep(1000);
  }
  if (!quiet) process.stdout.write('\n');
  log(`local server ready on 127.0.0.1:${port}`);
  return child;
}

// Bot-server log lines worth showing in this console (the rest stays in the log file).
const ECHO = /Dashboard:|Host PIN|Share Online|could not reach the Minecraft server|Microsoft login: open/;

function startBot(botArgs, botLog, onMessage = null) {
  const file = botLog && botLog !== 'none' ? path.resolve(ROOT, botLog) : null;
  let out = null;
  if (file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    out = fs.createWriteStream(file);
  }
  log(`starting bot server: node bot/index.js ${botArgs.join(' ')}`);
  const child = spawn(process.execPath, [path.join('bot', 'index.js'), ...botArgs], { cwd: ROOT, stdio: onMessage ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'], ...HELPER });
  if (onMessage) child.on('message', onMessage);
  let partial = '';
  const onData = (d) => {
    if (out) out.write(d);
    const lines = (partial + d.toString()).split(/\r?\n/);
    partial = lines.pop();
    for (const line of lines) if (ECHO.test(line)) console.log(`[bot] ${line.replace(/^\[\d\d:\d\d:\d\d\]\s+(WARN\s+|ERROR\s+)?/, '')}`);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.once('exit', () => out && out.end());
  return child;
}

/** Windows: TerminateProcess skips Node's exit handlers, so kill the whole tree (cloudflared included). */
function killTree(child) {
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    child.kill('SIGTERM');
  }
}

async function stopChild(child, name, softMs, stopFn) {
  if (!child || child.exitCode !== null) return;
  log(`stopping ${name}...`);
  try {
    stopFn(child);
  } catch (_) {
    /* already gone */
  }
  await Promise.race([exited(child), sleep(softMs)]);
  if (child.exitCode === null) {
    log(`${name} did not stop in ${softMs / 1000}s, killing it`);
    child.kill('SIGKILL');
    await Promise.race([exited(child), sleep(3000)]);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let server = null;
  let bot = null;
  let cmd = null;
  let code = 1;
  let interrupts = 0;

  const cleanup = async () => {
    await stopChild(bot, 'bot server', 10000, killTree);
    await stopChild(server, 'local server', 60000, (c) => c.stdin.write('stop\n'));
  };
  const hardKill = () => {
    for (const c of [cmd, bot, server]) {
      try {
        if (c && c.exitCode === null) c.kill('SIGKILL');
      } catch (_) {
        /* already gone */
      }
    }
  };

  process.on('SIGINT', () => {
    interrupts += 1;
    const running = cmd && cmd.exitCode === null;
    if (interrupts >= 3 || (!running && interrupts >= 2)) {
      log('forced exit: killing the trainer, bot server and local server');
      hardKill();
      process.exit(130);
    }
    if (running) {
      // The trainer saw the same Ctrl+C: it saves the active brain folder and exits; we clean up after it.
      if (interrupts === 1) log('Ctrl+C: letting Python finish (training saves the active brain folder), then stopping the servers (Ctrl+C x3 = kill all)');
    } else {
      state.aborting = true;
      log('Ctrl+C: stopping the servers cleanly (press again to kill them)');
    }
  });
  for (const sig of ['SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      if (cmd && cmd.exitCode === null) cmd.kill('SIGTERM');
      else state.aborting = true;
    });
  }

  try {
    if (opts.botEarly) {
      // Dashboard first: the bot server waits for Paper itself (--wait-server).
      const onBotMessage = opts.lazyServer
        ? (m) => {
            if (m && m.type === 'start-local-server' && !server && !state.aborting) {
              log('Training / 1v1 Match / Fight Bot requested the local Minecraft server: starting PaperMC');
              startLocalServer(true, (child) => {
                server = child;
              })
                .then((child) => child && (server = child))
                .catch((err) => {
                  if (err.server) server = err.server;
                  log(err.message);
                });
            }
          }
        : null;
      if (opts.bot) bot = startBot(opts.lazyServer ? opts.bot : [...opts.bot, '--wait-server'], opts.botLog, onBotMessage);
      if (opts.localServer) {
        log('starting the local Minecraft server in the background (first start generates the world, ~1 min)');
        startLocalServer(true, (child) => {
          server = child;
        })
          .then((child) => {
            if (child) server = child;
            if (!state.aborting) log('local server ready');
          })
          .catch((err) => {
            if (err.server) server = err.server;
            log(err.message);
          });
      }
    } else {
      if (opts.localServer) server = await startLocalServer();
      if (opts.bot && !state.aborting) bot = startBot(opts.bot, opts.botLog);
    }
    if (!state.aborting) {
      cmd = spawn(opts.cmd[0], opts.cmd.slice(1), { cwd: ROOT, stdio: 'inherit' });
      cmd.on('error', (e) => log(`could not run ${opts.cmd[0]}: ${e.message}`));
      code = await new Promise((resolve) => cmd.once('exit', (c) => resolve(c === null ? 1 : c)));
    } else {
      code = 130;
    }
  } catch (err) {
    if (err.server) server = err.server;
    console.error(`[launcher] ${err.message}`);
  } finally {
    await cleanup();
  }
  process.exit(code);
}

main();
