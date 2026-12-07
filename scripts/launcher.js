'use strict';

// Interactive launcher behind START.bat / start.sh.
//
//   node scripts/launcher.js                                   shows the menu
//   node scripts/launcher.js --choice 1 --brain my_bot [--new-brain name] [--opponent other] [--arenas 20]
//   node scripts/launcher.js --choice 2 --brain my_bot   Screen Control (screen capture, no server, no PaperMC)
//   add --no-browser (or VEXBOT_NO_BROWSER=1, or viewer.open_browser=false) to skip opening the browser
//   node scripts/launcher.js --choice 3                        update & repair (--choice 4 is a silent alias)
//   add --dry-run to print the command instead of running it
//
//   1 Start Training   2 Screen Control Mode   3 Update & Repair Repository
//   Option 3, in one run: (a) copies models/, your custom skills/ and config/settings.json into the external backup vault
//   (~/.mc-rl-bot-backups/, bot/vault.js) BEFORE any git or setup command, (b) scripts/updater.js (git pull --ff-only, never
//   git clean: models/, skills/, config/ and local_server/ are never deleted or overwritten), (c) scripts/setup.ps1 /
//   setup.sh (prerequisite check, .venv, PyTorch, pip + npm packages, config self-heal, scripts/setup_local_server.js).
//   Every start first restores brains, custom skills and settings from the vault when models/ has no brain at all (the
//   folder was moved or re-cloned), then backs up to it.
//   Brains, sparring opponents, arena count, skills, duels and rewards are all managed live on the dashboard
//   (http://localhost:3001), so the menu stays at these three and never asks for a brain (the saved active one is used;
//   default_brain is started only when models/ is empty). Only option 1 asks one question: the parallel-arena count.
//   Hidden aliases for scripts: --choice 4 (= 3), 5 (duel), 6 (dashboard only).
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
const vault = require('../bot/vault');

const isWin = process.platform === 'win32';
const CHOICES = {
  1: 'Start Training (backend + arenas + dashboard)',
  2: 'Screen Control Mode (control your live Minecraft window)',
  3: 'Update & Repair Repository (latest code + dependencies + config — keeps brains & skills)',
};
const UPDATE_REPAIR = 3;
const ALIASES = { 4: UPDATE_REPAIR }; // the old "4) Update Repository" keeps working for scripts and muscle memory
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

const vaultSay = (lines) => lines.forEach((l) => console.log(`[vault] ${l}`));

/** Moved / re-cloned folder: models/ has no brain but the external vault has some -> copy brains, skills, settings back. */
function restoreFromVault(dryRun) {
  if (dryRun) {
    const st = vault.status();
    const none = !vault.brainNames(new Models(load()).dir).length;
    if (none && st.brains.length) console.log(`[dry-run] would restore ${st.brains.length} brain(s) (${st.brains.join(', ')}) from the external backup ${st.path}`);
    return;
  }
  vaultSay(vault.describeRestore(vault.autoRestore()));
}

/**
 * Launcher option 3 (and its alias 4): backup -> update -> repair, in that order, in one run.
 * 1. external vault snapshot of models/, custom skills/, config/settings.json (a failed snapshot stops before anything changes)
 * 2. scripts/updater.js (git pull --ff-only + its own in-repo backup and brain verification; never git clean)
 * 3. scripts/setup.ps1 / setup.sh (dependencies, config self-heal, scripts/setup_local_server.js), even when the pull failed
 *    (a folder that is not a git clone still gets repaired); not when the bot is running (exit 3 from the updater)
 */
function updateAndRepair(opts) {
  console.log('\nUpdate & Repair Repository: 1) back up to the external vault  2) update the code  3) repair dependencies, config and the local server\n');
  if (opts.dryRun) {
    const st = vault.status();
    console.log(st.enabled ? `[dry-run] would back up models/, custom skills/ and config/settings.json to ${st.path}` : '[dry-run] the external backup vault is off (MCRL_VAULT=off)');
    runUpdater(true);
    console.log(`[dry-run] would run ${isWin ? 'scripts/setup.ps1' : 'scripts/setup.sh'} (dependencies, config self-heal, scripts/setup_local_server.js)`);
    return 0;
  }
  try {
    vaultSay(vault.describeSync(vault.sync()));
  } catch (err) {
    console.log(`[vault] could not back up to the external vault: ${err.message}\nNothing was updated or changed. Free some disk space (or set MCRL_VAULT to another folder) and choose 3 again.`);
    return 1;
  }
  const updated = runUpdater(false);
  if (updated === 3) return 3; // the bot / trainer is running: nothing changed, the message is printed
  if (updated !== 0) console.log('\n[update] the code update did not complete (message above); your files are untouched. Repairing the environment anyway...');
  if (!opts.skipCheck && !checkPrerequisites(UPDATE_REPAIR)) return 2;
  const repaired = runSetup();
  if (repaired === 0) vaultSay(vault.describeSync(vault.quietSync({}, (m) => console.log(`[vault] ${m}`)))); // settings merged by the repair
  console.log(repaired === 0 && updated === 0 ? '\nUpdate & Repair complete: your brains, custom skills and settings were kept (and are backed up outside this folder).' : '\nUpdate & Repair finished with problems (see above). Your brains, custom skills and settings were kept.');
  return repaired !== 0 ? repaired : updated;
}

/** One-time conversion of old checkpoint_*.zip files (also moves the zips into models/trash_backups/legacy_zips/). */
function migrateLegacy(models) {
  const zips = fs.existsSync(models.dir) ? fs.readdirSync(models.dir).filter((n) => /^checkpoint_.*\.zip$/.test(n)) : [];
  const legacyBackup = fs.existsSync(path.join(models.dir, 'backup_pre_refactor'));
  if (!zips.length && !legacyBackup && models.names().length) return;
  const r = spawnSync(findPython(), ['-m', 'rl.brains', 'migrate'], { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0 && zips.length) console.log('(could not convert the old checkpoints now; training will retry when it starts)');
}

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

/**
 * Brain for the menu entries that use one, chosen WITHOUT any terminal prompt: brains are picked, created, renamed and switched
 * on the dashboard (http://localhost:3001: the BRAIN dropdown and Brains & Skills). --brain / --new-brain still work for scripts.
 * Otherwise: the saved active brain (models/.active.json), else default_brain, else the first brain in models/; a new
 * `default_brain` is started only when models/ has no brain at all.
 */
function autoBrain(opts, models) {
  if (opts.newBrain) return { create: opts.newBrain };
  if (opts.brain) return { name: opts.brain };
  const sel = models.selection();
  if (sel.new) return { create: sel.active }; // still pending from an earlier start (not saved yet): keep its name, even beside other brains
  if (models.names().length) return { name: sel.active };
  return { create: 'default_brain' };
}

function chooseBrain(choice, opts, models) {
  const pick = autoBrain(opts, models);
  if (pick.create) {
    if (!validName(pick.create)) throw new Error(`"${pick.create}" is not a valid brain name (letters, digits, _ - .)`);
    if (models.has(pick.create)) throw new Error(`brain "${pick.create}" already exists - pick it instead of creating it`);
    if (opts.dryRun) return pick; // a dry run never touches models/
    // Pending brain: the trainer starts it from scratch (random weights) and saves models/<name>/ on the first checkpoint.
    fs.writeFileSync(path.join(models.dir, '.active.json'), `${JSON.stringify({ active: pick.create, opponent: null, new: true }, null, 2)}\n`);
  } else {
    if (opts.dryRun) return pick;
    if (!models.has(pick.name)) throw new Error(`brain "${pick.name}" not found in models/ (create it with --new-brain, or train once first)`);
    models.select({ active: pick.name });
    new SkillStore({ models }).syncFromBrain(pick.name); // the brain's own skill set becomes the session's
  }
  return pick;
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
      const answer = await ask('\nWhat do you want to do? (1-3, Enter = 1, q = quit): ', '1');
      if (/^q/i.test(answer)) {
        close();
        console.log('Nothing started and nothing changed.');
        process.exit(0);
      }
      choice = ALIASES[Number(answer)] || Number(answer);
      if (CHOICES[choice]) break;
      console.log('  please type a number from 1 to 3');
    }
  } else choice = ALIASES[choice] || (LABEL[choice] ? choice : 6);

  if (choice === UPDATE_REPAIR) {
    close();
    process.exit(updateAndRepair(opts));
  }

  // Upfront prerequisite check: every missing runtime is listed together, before anything is installed or started.
  if (!opts.skipCheck && !checkPrerequisites(choice)) process.exit(1);
  if (NEEDS_RUNTIME.has(choice) && !environmentReady()) {
    console.log('\nFirst run detected: the environment (.venv / node_modules) is not set up yet.');
    if (interactive && !/^(y|)$/i.test(await ask('Run Setup now? It takes several minutes and needs internet. (Y/n): ', 'y'))) {
      close();
      console.log('Setup skipped - nothing was started or changed. Choose "3) Update & Repair Repository" whenever you are ready.');
      process.exit(0);
    }
    if (opts.dryRun) console.log(`[dry-run] would run ${isWin ? 'scripts/setup.ps1' : 'scripts/setup.sh'}`);
    else {
      const code = runSetup();
      if (code !== 0) {
        close();
        process.exit(code);
      }
    }
  }

  restoreFromVault(opts.dryRun); // a moved / re-cloned folder gets its brains, custom skills and settings back first
  const settings = load();
  const models = new Models(settings);
  fs.mkdirSync(models.dir, { recursive: true });
  if (!opts.dryRun) migrateLegacy(models);

  if (choice === 1 || choice === 2 || choice === 5) {
    const pick = chooseBrain(choice, opts, models);
    console.log(`\nBrain: ${pick.create || pick.name}${pick.create ? ' (new, created on the first save)' : ''} - pick, create or switch brains on the dashboard (BRAIN / Brains & Skills).`);
  }
  if (!opts.dryRun) vaultSay(vault.describeSync(models.backup()).filter((l) => !/vault is off/.test(l))); // every start refreshes the external backup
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

module.exports = { checkPrerequisites, openWhenReady, shouldOpenBrowser, parseArgs, buildPlan, parseArenas, promptArenas, supervisorCommand, autoBrain, CHOICES, ALIASES };
