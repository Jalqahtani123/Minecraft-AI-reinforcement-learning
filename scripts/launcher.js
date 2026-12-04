'use strict';

// Runs a command with its helpers' lifetimes tied to it:
//   node scripts/launcher.js [--local-server] [--bot "<bot/index.js args>"] [--bot-log <file|none>] -- <cmd> [args...]
//
//   --local-server  start local_server/paper.jar (java -Xms2G -Xmx3G -jar paper.jar --nogui), wait until
//                   127.0.0.1:<port> is ready, and send `stop` to it when the command exits
//   --bot           start the Node bot server (bot/index.js) after the server is ready; stopped on exit
// The command (e.g. the Python trainer) runs in the foreground with inherited stdio.

const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const settings = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[launcher]', ...a);

function parseArgs(argv) {
  const out = { localServer: false, bot: null, botLog: null, cmd: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      out.cmd = argv.slice(i + 1);
      break;
    }
    if (a === '--local-server') out.localServer = true;
    else if (a === '--bot') out.bot = (argv[++i] || '').split(/\s+/).filter(Boolean);
    else if (a === '--bot-log') out.botLog = argv[++i];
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

async function startLocalServer() {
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
  const args = [...ls.java_args, '-jar', ls.jar, '--nogui'];
  log(`starting local server: java ${args.join(' ')}`);
  const child = spawn(findJava(), args, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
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
  process.stdout.write(`[launcher] waiting for 127.0.0.1:${port} (first start generates the world)`);
  for (;;) {
    if (child.exitCode !== null) throw new Error(`local server exited early (code ${child.exitCode}); see logs/local_server.log`);
    if (sawDone && (await tcpOpen('127.0.0.1', port))) break;
    if (Date.now() > deadline) {
      child.kill();
      throw new Error(`local server not ready after ${ls.ready_timeout_s}s; see logs/local_server.log`);
    }
    process.stdout.write('.');
    await sleep(1000);
  }
  process.stdout.write('\n');
  log(`local server ready on 127.0.0.1:${port}`);
  return child;
}

function startBot(botArgs, botLog) {
  let stdio = 'ignore';
  if (botLog && botLog !== 'none') {
    fs.mkdirSync(path.dirname(path.resolve(ROOT, botLog)), { recursive: true });
    const fd = fs.openSync(path.resolve(ROOT, botLog), 'w');
    stdio = ['ignore', fd, fd];
  }
  log(`starting bot server: node bot/index.js ${botArgs.join(' ')}`);
  return spawn(process.execPath, [path.join('bot', 'index.js'), ...botArgs], { cwd: ROOT, stdio });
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
  let forced = false;

  const cleanup = async () => {
    await stopChild(bot, 'bot server', 10000, (c) => c.kill('SIGTERM'));
    await stopChild(server, 'local server', 60000, (c) => c.stdin.write('stop\n'));
  };

  // Ctrl+C reaches the foreground command too; let it finish saving, then clean up.
  process.on('SIGINT', () => {
    if (forced) process.exit(130);
    if (!cmd) forced = true;
  });
  for (const sig of ['SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      if (cmd) cmd.kill('SIGTERM');
      else forced = true;
    });
  }

  try {
    if (opts.localServer) server = await startLocalServer();
    if (opts.bot) bot = startBot(opts.bot, opts.botLog);
    if (!forced) {
      cmd = spawn(opts.cmd[0], opts.cmd.slice(1), { cwd: ROOT, stdio: 'inherit' });
      cmd.on('error', (e) => log(`could not run ${opts.cmd[0]}: ${e.message}`));
      code = await new Promise((resolve) => cmd.once('exit', (c) => resolve(c === null ? 1 : c)));
    }
  } catch (err) {
    console.error(`[launcher] ${err.message}`);
  } finally {
    await cleanup();
  }
  process.exit(code);
}

main();
