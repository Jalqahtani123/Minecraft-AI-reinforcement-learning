'use strict';

// Interactive launcher behind START.bat / start.sh.
//
//   node scripts/launcher.js                       asks what to do
//   node scripts/launcher.js --choice 1 --brain default_brain [--opponent other] [--new-brain my_bot]
//   node scripts/launcher.js --choice 4 --brain default_brain --server play.example.net:25565 [--microsoft]
//   add --dry-run to print the command instead of running it
//
//   1 Train / Continue Learning   2 Fight Against a Brain   3 Control / Live Dashboard   4 Deploy to Server
//
// It migrates old .zip checkpoints into brain folders, lists models/<name>/ (Elo + steps), stores the choice in
// models/.active.json and then hands over to scripts/supervisor.js (Paper server + bot server + rl.hub).

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { ROOT, load, readJson } = require('../bot/config');
const { Models } = require('../bot/models');

const isWin = process.platform === 'win32';
const CHOICES = {
  1: 'Train / Continue Learning',
  2: 'Fight Against a Brain (1v1 duel)',
  3: 'Control / Live Dashboard (switch brains live)',
  4: 'Deploy to a Server (Minecraft 1.21.11)',
};

function parseArgs(argv) {
  const out = { dryRun: false, microsoft: false };
  const valued = { '--choice': 'choice', '--brain': 'brain', '--opponent': 'opponent', '--new-brain': 'newBrain', '--server': 'server' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--microsoft') out.microsoft = true;
    else if (valued[a]) out[valued[a]] = argv[++i];
    else throw new Error(`unknown flag ${a}`);
  }
  return out;
}

/** The project's Python: .venv first, then whatever is on PATH. */
function findPython() {
  const venv = isWin ? path.join(ROOT, '.venv', 'Scripts', 'python.exe') : path.join(ROOT, '.venv', 'bin', 'python');
  if (fs.existsSync(venv)) return venv;
  return isWin ? 'python' : 'python3';
}

/** Legacy checkpoint_*.zip files that have not been converted into brain folders yet. */
function pendingZips(modelDir) {
  if (!fs.existsSync(modelDir)) return [];
  const done = new Set((readJson(path.join(modelDir, '.migrated.json'), {}) || {}).zips || []);
  return fs.readdirSync(modelDir).filter((n) => /^checkpoint_.*\.zip$/.test(n) && !done.has(n));
}

function migrate(models) {
  if (!pendingZips(models.dir).length) return;
  console.log('Converting your old .zip checkpoint(s) into brain folders (one time)...');
  const r = spawnSync(findPython(), ['-m', 'rl.brains', 'migrate'], { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0) console.log('(could not convert them now; training will retry when it starts)');
}

const fmtBrain = (b, i) => `  ${String(i + 1).padStart(2)}) ${b.name.padEnd(24)} Elo ${b.elo === null ? '--' : Math.round(b.elo)}  ${Number(b.total_steps).toLocaleString()} steps`;

function makeAsk() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let closed = false;
  rl.on('close', () => {
    closed = true;
  });
  const ask = (q, fallback = '') =>
    new Promise((resolve) => {
      if (closed) return resolve(fallback);
      rl.question(q, (a) => resolve(String(a).trim()));
      rl.once('close', () => resolve(fallback));
    });
  return { ask, close: () => rl.close() };
}

/** "3", "default_brain" or "" -> brain name (or the fallback). */
function resolveBrain(models, answer, fallback) {
  const brains = models.names();
  if (!answer) return fallback;
  if (/^\d+$/.test(answer)) return brains[Number(answer) - 1] || null;
  return brains.includes(answer) ? answer : null;
}

async function pickBrain(models, ask, label, { allowNew = false, allowNone = false } = {}) {
  const brains = models.brains();
  const sel = models.selection();
  if (brains.length) {
    console.log(`\nBrains in models/ (no size or count limit):`);
    brains.forEach((b, i) => console.log(fmtBrain(b, i)));
  } else console.log('\nNo brains yet - a new one is created automatically.');
  const hint = [`number or name`, allowNew ? 'N = new brain' : '', allowNone ? 'Enter = none' : `Enter = ${sel.active}`].filter(Boolean).join(', ');
  for (;;) {
    const a = await ask(`${label} (${hint}): `, allowNone ? '' : sel.active);
    if (allowNew && /^n$/i.test(a)) return { create: await newName(models, ask) };
    if (allowNone && !a) return { name: null };
    const name = resolveBrain(models, a, sel.active);
    if (name) return { name };
    console.log('  not a brain in the list, try again');
  }
}

async function newName(models, ask) {
  for (;;) {
    const name = await ask('Name for the new brain (letters, digits, _ - .): ', 'my_brain');
    if (/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name) && !['trash_backups', 'backup_pre_refactor', 'backups'].includes(name.toLowerCase())) {
      if (models.has(name)) console.log('  that brain already exists - pick it from the list instead');
      else return name;
    } else console.log('  use letters, digits, _ - . (max 64 characters)');
  }
}

function parseServer(text) {
  const raw = String(text || '').trim();
  const m = /^([A-Za-z0-9.-]{1,253})(?::(\d{1,5}))?$/.exec(raw);
  const port = m && m[2] ? Number(m[2]) : 25565;
  if (!m || port < 1 || port > 65535) throw new Error(`"${raw}" is not a server address (example: play.example.net:25565)`);
  return { host: m[1], port };
}

/** The mode request for rl.hub and the supervisor flags for the chosen menu entry. */
function buildPlan(choice, opts, settings) {
  const port = settings.server.port;
  if (choice === 1) return { request: { mode: 'train' }, text: 'Training starts as soon as the local server is up.' };
  if (choice === 2) return { request: { mode: 'play', bots: 1, kit: 'sword', host: '127.0.0.1', port }, text: `Join 127.0.0.1:${port} in Minecraft 1.21.11 (Multiplayer > Direct Connection) to duel the bot.` };
  if (choice === 4) {
    const { host, port: p } = parseServer(opts.server);
    const request = { mode: 'play', bots: 1, kit: 'sword', host, port: p, ...(opts.microsoft ? { microsoft: true } : {}) };
    return { request, text: `The bot joins ${host}:${p}${opts.microsoft ? ' with your Microsoft login (a sign-in code is shown here)' : ' in offline mode'}.` };
  }
  return { request: { mode: 'idle' }, text: 'Open the dashboard and use Brains to switch the active / sparring brain live.' };
}

function supervisorCommand(request) {
  const py = findPython();
  return [
    process.execPath,
    [path.join('scripts', 'supervisor.js'), '--local-server', '--bot-early', '--bot', '--mode idle', '--bot-log', path.join('logs', 'bot.log'), '--', py, '-m', 'rl.hub', '--request', JSON.stringify(request)],
  ];
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const settings = load();
  const models = new Models(settings);
  fs.mkdirSync(models.dir, { recursive: true });
  migrate(models);

  const interactive = process.stdin.isTTY && opts.choice === undefined;
  const { ask, close } = interactive ? makeAsk() : { ask: async (q, f) => f, close: () => {} };

  let choice = Number(opts.choice);
  if (interactive) {
    console.log('\n  MC-PvP-RL-Bot\n  -------------');
    for (const [k, v] of Object.entries(CHOICES)) console.log(`  ${k}) ${v}`);
    for (;;) {
      choice = Number(await ask('\nWhat do you want to do? (1-4): ', '3'));
      if (CHOICES[choice]) break;
      console.log('  please type 1, 2, 3 or 4');
    }
  } else if (!CHOICES[choice]) choice = 3;

  if (choice !== 3) {
    // Brain choice: flags in scripts, prompts when interactive, otherwise the remembered active brain.
    let pick = { name: opts.brain || models.selection().active };
    if (opts.newBrain) pick = { create: opts.newBrain };
    else if (interactive) pick = await pickBrain(models, ask, choice === 1 ? 'Brain to train' : choice === 2 ? 'Brain to fight' : 'Brain to deploy', { allowNew: choice === 1 });
    if (pick.create) {
      fs.writeFileSync(path.join(models.dir, '.active.json'), `${JSON.stringify({ active: pick.create, opponent: null, new: true }, null, 2)}\n`);
    } else {
      if (!models.has(pick.name)) throw new Error(`brain "${pick.name}" not found in models/ (create it with --new-brain, or train once first)`);
      models.select({ active: pick.name });
    }
    if (choice === 1) {
      let opp = { name: opts.opponent || null };
      if (interactive && models.names().filter((n) => n !== models.selection().active).length) {
        opp = await pickBrain(models, ask, 'Sparring opponent brain, optional', { allowNone: true });
      }
      if (opp.name && !models.has(opp.name)) throw new Error(`opponent brain "${opp.name}" not found in models/`);
      models.select({ opponent: opp.name || null });
    } else models.select({ opponent: null });
  }
  if (choice === 4 && !opts.server && interactive) {
    opts.server = await ask('Server address (host or host:port): ', '');
    opts.microsoft = /^y/i.test(await ask('Sign in with a Microsoft account? (y/N): ', 'n'));
  }
  close();

  const plan = buildPlan(choice, opts, settings);
  const sel = models.selection();
  console.log(`\n${CHOICES[choice]}${choice === 3 ? '' : ` - brain: ${sel.active}${sel.opponent ? `, sparring: ${sel.opponent}` : ''}`}\n${plan.text}\nDashboard: http://localhost:${settings.viewer.port}\n`);

  const [cmd, args] = supervisorCommand(plan.request);
  if (opts.dryRun) {
    console.log([cmd, ...args].join(' '));
    return;
  }
  fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
  const child = spawn(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  process.on('SIGINT', () => {}); // Ctrl+C reaches the supervisor too; it does the two-stage clean shutdown
  child.on('error', (e) => {
    console.error(`could not start: ${e.message}`);
    process.exit(1);
  });
  child.once('exit', (code) => process.exit(code === null ? 1 : code));
}

main().catch((err) => {
  console.error(`[launcher] ${err.message}`);
  process.exit(1);
});
