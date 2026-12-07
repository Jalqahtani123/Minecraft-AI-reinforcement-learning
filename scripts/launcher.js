'use strict';

// Interactive launcher behind START.bat / start.sh.
//
//   node scripts/launcher.js                                   shows the menu
//   node scripts/launcher.js --choice 1 --brain my_bot [--new-brain name] [--opponent other] [--arenas 20]
//   node scripts/launcher.js --choice 2 --brain my_bot   Screen Control (screen capture, no server, no PaperMC)
//   add --no-browser (or VEXBOT_NO_BROWSER=1, or viewer.open_browser=false) to skip opening the browser
//   node scripts/launcher.js --choice 3 | --choice 4           setup / repair, update repository
//   add --dry-run to print the command instead of running it
//
//   1 Start Training   2 Screen Control Mode   3 Setup / Repair Environment   4 Update Repository
//   Brains, sparring opponents, arena count, skills, duels and rewards are all managed live on the dashboard
//   (http://localhost:3001), so the menu stays at these four. Hidden aliases for scripts: --choice 5 (duel), 6 (dashboard only).
//
// Runs the upfront prerequisite check (Java 21+, Python 3.10+, Node.js 18+) first, guides through setup on a first run,
// migrates legacy .zip checkpoints into brain folders and hands over to scripts/supervisor.js (Paper server + bot server
// + rl.hub). Ctrl+C (SIGINT) and SIGTERM are forwarded so every child process is stopped and no port stays occupied.

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { ROOT, load } = require('../bot/config');
const { Models, validName } = require('../bot/models');
const { MAX_ARENAS, DEFAULT_ARENAS, persistArenaCount } = require('../bot/counts');
const { SkillStore } = require('../bot/skills');
const { findPython, venvPython } = require('../bot/python');
const { checkAll, report } = require('./setup');

const isWin = process.platform === 'win32';
const CHOICES = {
  1: 'Start Training (backend + arenas + dashboard)',
  2: 'Screen Control Mode (control your live Minecraft window)',
  3: 'Setup / Repair Environment',
  4: 'Update Repository (keeps your brains, config and custom skills)',
};
const HIDDEN = { 5: 'Fight Against a Brain (1v1 duel on the local server)', 6: 'Dashboard only (switch brains and modes live)' };
const LABEL = { ...CHOICES, ...HIDDEN };
const NEEDS_RUNTIME = new Set([1, 2, 5, 6]);

function parseArgs(argv) {
  const out = { dryRun: false, skipCheck: false, noBrowser: false };
  const valued = { '--choice': 'choice', '--brain': 'brain', '--opponent': 'opponent', '--new-brain': 'newBrain', '--arenas': 'arenas' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--skip-check') out.skipCheck = true;
    else if (a === '--no-browser') out.noBrowser = true;
    else if (valued[a]) {
      if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`);
      out[valued[a]] = argv[++i];
    } else throw new Error(`unknown flag ${a}`);
  }
  return out;
}

/** Upfront prerequisite check. Prints every missing runtime at once; returns true when all are present. */
function checkPrerequisites(choice) {
  const result = checkAll();
  if (choice === 2) result.java = { ...result.java, ok: true }; // Screen Control never starts PaperMC, so Java is not needed for it
  const { missing, lines } = report(result);
  if (!missing.length) return true;
  console.log(lines.join('\n'));
  return false;
}

const environmentReady = () => fs.existsSync(venvPython()) && fs.existsSync(path.join(ROOT, 'node_modules'));

/** Runs scripts/setup.ps1 (Windows) or scripts/setup.sh. Exit code 2 = prerequisites missing (message already printed). */
function runSetup() {
  const [cmd, args] = isWin
    ? ['powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'scripts', 'setup.ps1')]]
    : ['bash', [path.join(ROOT, 'scripts', 'setup.sh')]];
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  if (r.error) {
    console.log(`Could not start the setup script (${r.error.message}).`);
    return 1;
  }
  return r.status === null ? 1 : r.status;
}

function runUpdater(dryRun = false) {
  const args = [path.join(ROOT, 'scripts', 'updater.js'), ...(dryRun ? ['--dry-run'] : [])]; // --dry-run really is a dry run
  const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  return r.status === null ? 1 : r.status;
}

/** One-time conversion of old checkpoint_*.zip files (also moves the zips into models/trash_backups/legacy_zips/). */
function migrateLegacy(models) {
  const zips = fs.existsSync(models.dir) ? fs.readdirSync(models.dir).filter((n) => /^checkpoint_.*\.zip$/.test(n)) : [];
  const legacyBackup = fs.existsSync(path.join(models.dir, 'backup_pre_refactor'));
  if (!zips.length && !legacyBackup && models.names().length) return;
  const r = spawnSync(findPython(), ['-m', 'rl.brains', 'migrate'], { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0 && zips.length) console.log('(could not convert the old checkpoints now; training will retry when it starts)');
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
    console.log('\nBrains in models/ (no size or count limit):');
    brains.forEach((b, i) => console.log(fmtBrain(b, i)));
  } else console.log('\nNo brains yet - a new one is created automatically.');
  const hint = ['number or name', allowNew ? 'N = new brain' : '', allowNone ? 'Enter = none' : `Enter = ${sel.active}`].filter(Boolean).join(', ');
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
    if (validName(name) && !['trash_backups', 'backup_pre_refactor', 'backups'].includes(name.toLowerCase())) {
      if (models.has(name)) console.log('  that brain already exists - pick it from the list instead');
      else return name;
    } else console.log('  use letters, digits, _ - . (max 64 characters)');
  }
}

function parseArenas(value) {
  if (value === undefined || value === '') return undefined;
  const n = /^\s*\d+\s*$/.test(String(value)) ? Number(value) : NaN; // digits only: no 1e1, 0x10, 2.5 or true
  if (!Number.isInteger(n) || n < 1 || n > MAX_ARENAS) throw new Error(`arenas must be a whole number from 1 to ${MAX_ARENAS}`);
  return n;
}

/** "How many parallel arenas?" - Enter (blank) = 20, anything else must be a whole number from 1 to 60. */
async function promptArenas(ask) {
  for (;;) {
    const answer = String(await ask(`How many parallel arenas? (1-${MAX_ARENAS}, Enter = ${DEFAULT_ARENAS}): `, String(DEFAULT_ARENAS))).trim();
    if (!answer) return DEFAULT_ARENAS;
    const n = /^\d+$/.test(answer) ? Number(answer) : NaN;
    if (Number.isInteger(n) && n >= 1 && n <= MAX_ARENAS) return n;
    console.log(`  please type a whole number from 1 to ${MAX_ARENAS} (or just press Enter for ${DEFAULT_ARENAS})`);
  }
}

/** The mode request for rl.hub and the explanation printed for the chosen menu entry. */
function buildPlan(choice, opts, settings) {
  const port = settings.server.port;
  if (choice === 1) {
    const arenas = parseArenas(opts.arenas);
    return { request: { mode: 'train', ...(arenas ? { arenas } : {}) }, text: `Training starts as soon as the local server is up${arenas ? ` with ${arenas} parallel arena(s)` : ` (arena count: ${settings.parallel_arenas}, change it with the Arenas slider; up to ${MAX_ARENAS})`}.` };
  }
  if (choice === 5) return { request: { mode: 'play', bots: 1, kit: 'sword', host: '127.0.0.1', port }, text: `Join 127.0.0.1:${port} in Minecraft 1.21.11 (Multiplayer > Direct Connection) to duel the bot.` };
  if (choice === 2) {
    // Screen Control: no host / port, no server, no player name. F8 in the Minecraft window or the dashboard's
    // Start Screen Control button starts it, F8 / Stop hands control back.
    return {
      request: { mode: 'screen', standby: true },
      text: 'Screen Control runs standalone: only the dashboard and the Screen Control worker start (no PaperMC, no server, no observer bot).\nIt captures your Minecraft window (Singleplayer or any server) and drives your own keybinds from options.txt.\nFocus Minecraft and press F8 (or F9) to start (or click Start Screen Control at the dashboard); press it again, or Stop, to release every key and take over.\nTraining / Fight Bot in the dashboard start PaperMC on request.',
    };
  }
  return { request: { mode: 'idle' }, text: 'Open the dashboard and use Brains & Skills / Start to pick brains and modes live.' };
}

/** Opens the dashboard in the default browser once it answers (best effort, gives up after ~2 minutes). */
function openWhenReady(port, tries = 120) {
  const http = require('http');
  const url = `http://localhost:${port}`;
  const attempt = (n) => {
    const req = http.get(`${url}/api/ping`, { timeout: 2000 }, (res) => {
      res.resume();
      const [cmd, args] = isWin ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
      try {
        spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref();
      } catch (_) {
        /* no browser opener: the URL is printed above */
      }
    });
    const retry = () => n > 1 && setTimeout(() => attempt(n - 1), 1000).unref();
    req.on('error', retry);
    req.on('timeout', () => req.destroy());
  };
  attempt(tries);
}

/** Screen Control (mode 'screen') runs standalone: dashboard + worker only; PaperMC starts only if Training / a match is chosen later.
 *  The menu choice goes to the bot server as --mode train (option 1) / --mode screen (option 2): the dashboard opens that view
 *  directly, with no welcome or mode question. */
function supervisorCommand(request) {
  const standalone = request.mode === 'screen';
  const view = ['train', 'screen'].includes(request.mode) ? request.mode : 'idle';
  const bot = `--mode ${view}${standalone ? ' --standalone' : ''}`;
  return [
    process.execPath,
    [path.join('scripts', 'supervisor.js'), ...(standalone ? ['--lazy-server'] : ['--local-server']), '--bot-early', '--bot', bot, '--bot-log', path.join('logs', 'bot.log'), '--', findPython(), '-m', 'rl.hub', '--request', JSON.stringify(request)],
  ];
}

/** Browser auto-open: off with --no-browser, VEXBOT_NO_BROWSER=1 or viewer.open_browser=false in config/settings.json. */
function shouldOpenBrowser(opts = {}, env = process.env, settings = {}) {
  if (opts.noBrowser || (env.VEXBOT_NO_BROWSER && env.VEXBOT_NO_BROWSER !== '0')) return false;
  return !(settings.viewer && settings.viewer.open_browser === false);
}

/** Brain selection for the menu entries that use one (flags in scripts, prompts when interactive, else the remembered brain). */
async function chooseBrain(choice, opts, models, ask, interactive) {
  let pick = { name: opts.brain || models.selection().active };
  if (opts.newBrain) pick = { create: opts.newBrain };
  else if (!opts.brain && !models.names().length && !interactive) pick = { create: pick.name || 'default_brain' }; // fresh install: start a new brain
  else if (interactive) {
    // Brains are created / renamed / switched on the dashboard; here only the remembered one is offered (Enter = keep it).
    pick = await pickBrain(models, ask, choice === 1 ? 'Brain to train' : choice === 2 ? 'Brain for Screen Control' : 'Brain to fight', { allowNew: choice === 1 });
  }
  if (pick.create) {
    if (!validName(pick.create)) throw new Error(`"${pick.create}" is not a valid brain name (letters, digits, _ - .)`);
    if (models.has(pick.create)) throw new Error(`brain "${pick.create}" already exists - pick it instead of creating it`);
    if (opts.dryRun) return; // a dry run never touches models/
    // Pending brain: the trainer starts it from scratch (random weights) and saves models/<name>/ on the first checkpoint.
    fs.writeFileSync(path.join(models.dir, '.active.json'), `${JSON.stringify({ active: pick.create, opponent: null, new: true }, null, 2)}\n`);
  } else {
    if (opts.dryRun) return;
    if (!models.has(pick.name)) throw new Error(`brain "${pick.name}" not found in models/ (create it with --new-brain, or train once first)`);
    models.select({ active: pick.name });
    new SkillStore({ models }).syncFromBrain(pick.name); // the brain's own skill set becomes the session's
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const interactive = process.stdin.isTTY && opts.choice === undefined;
  const { ask, close } = interactive ? makeAsk() : { ask: async (q, f) => f, close: () => {} };

  let choice = Number(opts.choice);
  if (interactive) {
    console.log('\n  MC-RL-bot\n  ----------------------');
    for (const [k, v] of Object.entries(CHOICES)) console.log(`  ${k}) ${v}`);
    for (;;) {
      const answer = await ask('\nWhat do you want to do? (1-4, Enter = 1, q = quit): ', '1');
      if (/^q/i.test(answer)) {
        close();
        console.log('Nothing started and nothing changed.');
        process.exit(0);
      }
      choice = Number(answer);
      if (CHOICES[choice]) break;
      console.log('  please type a number from 1 to 4');
    }
  } else if (!LABEL[choice]) choice = 6;

  if (choice === 4) {
    close();
    process.exit(runUpdater(opts.dryRun));
  }

  // Upfront prerequisite check: every missing runtime is listed together, before anything is installed or started.
  if (!opts.skipCheck && !checkPrerequisites(choice)) process.exit(1);
  if (choice === 3 || (NEEDS_RUNTIME.has(choice) && !environmentReady())) {
    if (choice !== 3) console.log('\nFirst run detected: the environment (.venv / node_modules) is not set up yet.');
    if (interactive && choice !== 3 && !/^(y|)$/i.test(await ask('Run Setup now? It takes several minutes and needs internet. (Y/n): ', 'y'))) {
      close();
      console.log('Setup skipped - nothing was started or changed. Choose "3) Setup / Repair Environment" whenever you are ready.');
      process.exit(0);
    }
    close();
    if (opts.dryRun) {
      console.log(`[dry-run] would run ${isWin ? 'scripts/setup.ps1' : 'scripts/setup.sh'}`);
      if (choice === 3) return;
    } else {
      const code = runSetup();
      if (code !== 0 || choice === 3) process.exit(code);
    }
  }
  if (choice === 3) return;

  const settings = load();
  const models = new Models(settings);
  fs.mkdirSync(models.dir, { recursive: true });
  if (!opts.dryRun) migrateLegacy(models);

  if (choice === 1 || choice === 2 || choice === 5) await chooseBrain(choice, opts, models, ask, interactive);
  if (choice === 1) {
    // --arenas wins; otherwise ask (Enter = 20). The choice is saved to config/settings.json so nobody edits it by hand.
    const n = opts.arenas !== undefined ? parseArenas(opts.arenas) : interactive ? await promptArenas(ask) : undefined;
    if (n) {
      opts.arenas = String(n);
      if (!opts.dryRun) persistArenaCount(n);
    }
  }
  if (choice === 1) {
    const opp = { name: opts.opponent || null };
    if (opp.name && !models.has(opp.name)) throw new Error(`opponent brain "${opp.name}" not found in models/`);
    if (!opts.dryRun) models.select({ opponent: opp.name || null });
  } else if (choice !== 6 && !opts.dryRun) models.select({ opponent: null });
  close();

  const plan = buildPlan(choice, opts, settings);
  const sel = models.selection();
  const skills = new SkillStore({ models }).enabledIds();
  console.log(`\n${LABEL[choice]}${choice === 6 ? '' : ` - brain: ${sel.active}${sel.opponent ? `, sparring: ${sel.opponent}` : ''}`}\n${plan.text}\nSkills on: ${skills.join(', ') || 'none'}\nDashboard: http://localhost:${settings.viewer.port}\nStop everything with Ctrl+C (the active brain is saved first).\n`);

  const [cmd, args] = supervisorCommand(plan.request);
  if (opts.dryRun) {
    console.log([cmd, ...args].join(' '));
    return;
  }
  fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
  const child = spawn(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  if (shouldOpenBrowser(opts, process.env, settings)) openWhenReady(settings.viewer.port);
  process.on('SIGINT', () => {}); // Ctrl+C reaches the supervisor too; it does the staged clean shutdown of Python, the bot server and Paper
  for (const sig of ['SIGTERM', 'SIGHUP']) process.on(sig, () => child.exitCode === null && child.kill('SIGTERM')); // closing the terminal / `kill` also tears everything down
  child.on('error', (e) => {
    console.error(`could not start: ${e.message}`);
    process.exit(1);
  });
  child.once('exit', (code) => process.exit(code === null ? 1 : code));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[launcher] ${err.message}`);
    process.exit(1);
  });
}

module.exports = { checkPrerequisites, openWhenReady, shouldOpenBrowser, parseArgs, buildPlan, parseArenas, promptArenas, supervisorCommand, CHOICES };
