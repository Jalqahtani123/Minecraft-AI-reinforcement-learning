'use strict';

// One-click launcher behind START.bat / start.sh (and, with --choice 3, behind UPDATE_REPAIR.bat / update-repair.sh).
//
//   node scripts/launcher.js                    START.bat / start.sh: NO menu and NO question. Self-heals config/, restores /
//                                               backs up the external vault, starts the dashboard at http://localhost:3001 in
//                                               its idle "choose a mode" state (no PaperMC yet) and opens the browser. Training,
//                                               Screen Control, 1v1 Match and Fight Bot are picked there in one click.
//   node scripts/launcher.js --choice 3         UPDATE_REPAIR.bat / update-repair.sh: update & repair (--choice 4 = alias)
//   For scripts and tests (all optional):
//   --mode train|screen|match|idle              open the dashboard straight into that mode (--choice 1 = train, 2 = screen)
//   --arenas 1-60  --brain name  --new-brain name  --opponent name  --no-browser (or VEXBOT_NO_BROWSER=1, or
//   viewer.open_browser=false)  --server-ram 4G|6G|8G|12G (PaperMC max heap, saved as local_server.max_ram; default 8G)
//   --skip-check  --dry-run (print the command instead of running it)
//   Only an explicit `--choice 1` / `--mode train` typed in a terminal (no --arenas) asks one question: the parallel-arena
//   count (Enter = 20, 1-60). START.bat / start.sh never ask anything; the dashboard's Arenas dropdown (1-60, - / +) sets the count.
//
//   Update & Repair (--choice 3), in one run: (a) copies models/, your custom skills/ and config/settings.json into the external
//   backup vault (~/.mc-rl-bot-backups/, bot/vault.js) BEFORE any git or setup command, (b) scripts/updater.js (git pull
//   --ff-only, never git clean: models/, skills/, config/ and local_server/ are never deleted or overwritten), (c)
//   scripts/setup.ps1 / setup.sh (prerequisite check, .venv, PyTorch, pip + npm packages, config self-heal,
//   scripts/setup_local_server.js).
//   Every start first restores brains, custom skills and settings from the vault when models/ has no brain at all (the
//   folder was moved or re-cloned), then backs up to it. The launcher never asks for a brain (the saved active one is used;
//   default_brain is started only when models/ is empty): brains are managed on the dashboard.
//   Hidden aliases for scripts: --choice 4 (= 3), 5 (duel), 6 (= the default dashboard start).
//
// Runs the upfront prerequisite check (Java 21+, Python 3.10+, Node.js 18+; Java only warns for the dashboard start, since
// PaperMC starts only when Training / Fight Bot / a localhost match is picked), sets the environment up by itself on a first
// run, migrates legacy .zip checkpoints into brain folders and hands over to scripts/supervisor.js (bot server + rl.hub, PaperMC
// on demand). Ctrl+C (SIGINT) and SIGTERM are forwarded so every child process is stopped and no port stays occupied.

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { ROOT, load } = require('../bot/config');
const { writeJsonAtomic } = require('../bot/defaults');
const { Models, validName } = require('../bot/models');
const { MAX_ARENAS, DEFAULT_ARENAS, persistArenaCount } = require('../bot/counts');
const { SkillStore } = require('../bot/skills');
const { findPython, venvPython } = require('../bot/python');
const { checkAll, report } = require('./setup');
const vault = require('../bot/vault');
const { normalizeRam, RAM_CHOICES } = require('./setup_local_server');
const { runDoctor, formatReport } = require('./doctor');

const isWin = process.platform === 'win32';
// --choice values for scripts (there is no terminal menu: START.bat / start.sh open the dashboard, where the mode is picked).
const CHOICES = {
  1: 'Start Training (backend + arenas + dashboard)',
  2: 'Screen Control Mode (control your live Minecraft window)',
  3: 'Update & Repair Repository (latest code + dependencies + config — keeps brains & skills)',
};
const UPDATE_REPAIR = 3;
const DASHBOARD = 6; // the default: START.bat / start.sh with no flags
const ALIASES = { 4: UPDATE_REPAIR }; // the old "4) Update Repository" keeps working for scripts and muscle memory
const HIDDEN = { 5: 'Fight Against a Brain (1v1 duel on the local server)', [DASHBOARD]: 'Dashboard (pick Training, Screen Control, 1v1 Match or Fight Bot at the top)' };
const LABEL = { ...CHOICES, ...HIDDEN };
const NEEDS_RUNTIME = new Set([1, 2, 5, DASHBOARD]);
/** --mode for scripts -> [choice, the dashboard view it opens]. */
const MODES = { train: [1, 'train'], screen: [2, 'screen'], match: [DASHBOARD, 'match'], idle: [DASHBOARD, 'idle'] };
const UPDATE_HINT = isWin ? 'UPDATE_REPAIR.bat' : './update-repair.sh';

function parseArgs(argv) {
  const out = { dryRun: false, skipCheck: false, noBrowser: false };
  const valued = { '--choice': 'choice', '--mode': 'mode', '--brain': 'brain', '--opponent': 'opponent', '--new-brain': 'newBrain', '--arenas': 'arenas', '--server-ram': 'serverRam' };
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
  if (out.mode !== undefined && !MODES[out.mode]) throw new Error(`--mode must be one of ${Object.keys(MODES).join(', ')}`);
  if (out.mode !== undefined && out.choice !== undefined) throw new Error('use --mode or --choice, not both');
  if (out.serverRam !== undefined) {
    const ram = normalizeRam(out.serverRam);
    if (!ram) throw new Error(`--server-ram must be one of ${RAM_CHOICES.join(', ')}`);
    out.serverRam = ram;
  }
  return out;
}

/** Upfront prerequisite check. Prints every missing runtime at once; returns true when all are present. */
function checkPrerequisites(choice) {
  const result = checkAll();
  // Screen Control never starts PaperMC, and the dashboard start only starts it when Training / Fight Bot / a localhost match is
  // picked, so a missing Java only blocks --mode train / the duel (and Update & Repair, which installs the local server).
  const javaOptional = choice === 2 || choice === DASHBOARD;
  const noJava = !result.java.ok;
  if (javaOptional) result.java = { ...result.java, ok: true };
  const { missing, lines } = report(result);
  if (!missing.length) {
    if (noJava && choice === DASHBOARD) console.log('Note: Java 21+ was not found. Screen Control works without it; Training, Fight Bot and a localhost 1v1 Match need it (install Java 21, then run UPDATE_REPAIR.bat / ./update-repair.sh).');
    return true;
  }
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
 * Update & Repair (UPDATE_REPAIR.bat / update-repair.sh = --choice 3; 4 is an alias): backup -> update -> repair, in one run.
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
    console.log(`[vault] could not back up to the external vault: ${err.message}\nNothing was updated or changed. Free some disk space (or set MCRL_VAULT to another folder) and run ${UPDATE_HINT} again.`);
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
    return { request: { mode: 'train', ...(arenas ? { arenas } : {}) }, text: `Training starts as soon as the local server is up${arenas ? ` with ${arenas} parallel arena(s)` : ` (arena count: ${settings.parallel_arenas}, change it with the Arenas dropdown or - / +; 1 to ${MAX_ARENAS})`}.` };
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
  const viewerPort = (settings.viewer && settings.viewer.port) || 3001;
  return {
    request: { mode: 'idle' },
    text: `The dashboard opens at http://localhost:${viewerPort}: pick Training, Screen Control, 1v1 Match (No Training) or Fight Bot (1v1 Me) at the top.\nNothing else starts until you pick: the local PaperMC server boots only when Training, Fight Bot or a localhost match needs it.`,
  };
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

/** Everything but Training and the duel runs standalone (dashboard + rl.hub; PaperMC only when Training / Fight Bot / a localhost
 *  match is started from the dashboard, via the bot server's start-local-server IPC). `view` is the dashboard view the bot server
 *  opens directly (--mode train / screen / match / idle): no welcome card, no terminal question. */
function supervisorCommand(request, view) {
  const standalone = request.mode === 'screen' || request.mode === 'idle';
  const open = view || (['train', 'screen'].includes(request.mode) ? request.mode : 'idle');
  const bot = `--mode ${open}${standalone ? ' --standalone' : ''}`;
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
    writeJsonAtomic(path.join(models.dir, '.active.json'), { active: pick.create, opponent: null, new: true });
  } else {
    if (opts.dryRun) return pick;
    if (!models.has(pick.name)) throw new Error(`brain "${pick.name}" not found in models/ (create it with --new-brain, or train once first)`);
    models.select({ active: pick.name });
    new SkillStore({ models }).syncFromBrain(pick.name); // the brain's own skill set becomes the session's
  }
  return pick;
}

/** --choice / --mode -> [choice, dashboard view]. No flag at all = the dashboard start (START.bat / start.sh double-click). */
function resolveChoice(opts) {
  if (opts.mode !== undefined) return MODES[opts.mode];
  if (opts.choice === undefined) return [DASHBOARD, 'idle'];
  const n = Number(opts.choice);
  const choice = ALIASES[n] || (LABEL[n] ? n : DASHBOARD);
  return [choice, undefined];
}

/** --server-ram: saved as local_server.max_ram in config/settings.json (atomic; every other key kept). */
function persistServerRam(ram) {
  const { CONFIG_DIR, updateSettings } = require('../bot/config');
  updateSettings(path.join(CONFIG_DIR, 'settings.json'), (s) => {
    s.local_server = { ...(s.local_server || {}), max_ram: ram };
  });
  return ram;
}

/** Preflight Doctor (scripts/doctor.js) before PaperMC / Node / Python boot: prints its pass / repaired table, never blocks a start. */
function runPreflight(dryRun) {
  try {
    console.log(formatReport(runDoctor({ fix: !dryRun })));
  } catch (e) {
    console.log(`[doctor] skipped: ${e.message}`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const [choice, view] = resolveChoice(opts);
  // The only terminal question left: the arena count, and only when Training was asked for explicitly in a terminal without
  // --arenas. START.bat / start.sh (no flags) never wait for any input.
  const askArenas = choice === 1 && opts.arenas === undefined && process.stdin.isTTY && (opts.choice !== undefined || opts.mode !== undefined);
  const { ask, close } = askArenas ? makeAsk() : { ask: async (q, f) => f, close: () => {} };

  if (choice === UPDATE_REPAIR) process.exit(updateAndRepair(opts));

  // Upfront prerequisite check: every missing runtime is listed together, before anything is installed or started.
  if (!opts.skipCheck && !checkPrerequisites(choice)) process.exit(1);
  if (NEEDS_RUNTIME.has(choice) && !environmentReady()) {
    console.log('\nFirst run: setting up the environment (.venv, PyTorch, Python + npm packages, config, local server files).\nThis takes several minutes and needs internet - nothing to answer, the dashboard opens when it is done.');
    if (opts.dryRun) console.log(`[dry-run] would run ${isWin ? 'scripts/setup.ps1' : 'scripts/setup.sh'}`);
    else {
      const code = runSetup();
      if (code !== 0) {
        console.log(`\nSetup did not finish (message above). Fix it, then run ${UPDATE_HINT} (Update & Repair) or start again.`);
        process.exit(code);
      }
    }
  }

  restoreFromVault(opts.dryRun); // a moved / re-cloned folder gets its brains, custom skills and settings back first
  runPreflight(opts.dryRun); // scripts/doctor.js: folders, models/ hygiene, config self-heal, view-distance, brain contract
  const settings = load(); // bot/config self-heals config/ (settings.json, settings.default.json, rewards*.json) on require
  const models = new Models(settings);
  fs.mkdirSync(models.dir, { recursive: true });
  if (!opts.dryRun) migrateLegacy(models);

  if (opts.serverRam && !opts.dryRun) persistServerRam(opts.serverRam); // read by scripts/supervisor.js at every PaperMC start
  const pick = chooseBrain(choice, opts, models); // silent: the saved active brain (brains are managed on the dashboard)
  console.log(`\nBrain: ${pick.create || pick.name}${pick.create ? ' (new, created on the first save)' : ''} - pick, create or switch brains on the dashboard (BRAIN / Brains & Skills).`);
  if (!opts.dryRun) vaultSay(vault.describeSync(models.backup()).filter((l) => !/vault is off/.test(l))); // every start refreshes the external backup
  if (choice === 1) {
    // --arenas wins; otherwise the explicit terminal start asks (Enter = 20). The count is saved to config/settings.json.
    const n = opts.arenas !== undefined ? parseArenas(opts.arenas) : askArenas ? await promptArenas(ask) : undefined;
    if (n) {
      opts.arenas = String(n);
      if (!opts.dryRun) persistArenaCount(n);
    }
    const opp = { name: opts.opponent || null };
    if (opp.name && !models.has(opp.name)) throw new Error(`opponent brain "${opp.name}" not found in models/`);
    if (!opts.dryRun) models.select({ opponent: opp.name || null });
  } else if (choice !== DASHBOARD && !opts.dryRun) models.select({ opponent: null });
  close();

  const plan = buildPlan(choice, opts, settings);
  const sel = models.selection();
  const skills = new SkillStore({ models }).enabledIds();
  console.log(`\n${LABEL[choice]} - brain: ${sel.active}${sel.opponent ? `, sparring: ${sel.opponent}` : ''}\n${plan.text}\nSkills on: ${skills.join(', ') || 'none'}\nPaperMC max RAM: ${opts.serverRam || normalizeRam((settings.local_server || {}).max_ram) || '8G'} (--server-ram 4G|6G|8G|12G)\nDashboard: http://localhost:${settings.viewer.port}\nStop everything with Ctrl+C (the active brain is saved first). Update & Repair: ${UPDATE_HINT}\n`);

  const [cmd, args] = supervisorCommand(plan.request, view);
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

module.exports = { persistServerRam, checkPrerequisites, openWhenReady, shouldOpenBrowser, parseArgs, buildPlan, parseArenas, promptArenas, supervisorCommand, resolveChoice, autoBrain, CHOICES, ALIASES, MODES, DASHBOARD };
