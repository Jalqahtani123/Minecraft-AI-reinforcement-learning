'use strict';

// Upfront runtime check shared by the setup scripts: Java 21+, Python 3.10+, Node.js 18+ with npm.
//
//   node scripts/setup.js          prints every missing requirement at once; exit 0 = all present, 1 = something missing
//   node scripts/setup.js --json   machine-readable result
//   node scripts/setup.js --install  on Windows, first tries `winget` for a missing Java 21 (skipped quietly when winget is absent / declined)
//
// It never throws a stack trace for a missing tool. setup.ps1 / setup.sh run their own copy of the same checks
// (Node itself may be the missing piece), so keep the wording of the messages below in sync with them.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { npmCommand } = require('../bot/python');

const isWin = process.platform === 'win32';

const MESSAGES = {
  java: [
    '[MISSING] Java 21 is required — the local Minecraft server will not work without it.',
    'Download: https://adoptium.net  |  Or run: winget install -e --id EclipseAdoptium.Temurin.21.JRE',
  ],
  python: [
    '[MISSING] Python 3.10+ is required — the AI trainer will not work without it.',
    'Download: https://www.python.org/downloads/ (check "Add python.exe to PATH")  |  Or run: winget install -e --id Python.Python.3.12',
  ],
  node: [
    '[MISSING] Node.js 18+ is required — the dashboard and bot bridge will not work without it.',
    'Download LTS: https://nodejs.org  |  Or run: winget install -e --id OpenJS.NodeJS.LTS',
  ],
};

/** Runs a command without ever throwing; stdout and stderr are merged because `java -version` writes to stderr. */
function probe(cmd, args) {
  const [c, a] = cmd === 'npm' ? npmCommand(args) : [cmd, args]; // never `shell: true` with an args array (Node DEP0190)
  const r = spawnSync(c, a, { encoding: 'utf8', timeout: 20000, windowsHide: true });
  return { ok: !r.error && r.status === 0, status: r.status, text: `${r.stdout || ''}\n${r.stderr || ''}`.trim() };
}

function javaMajor(text) {
  const m = /version "(\d+)(?:\.(\d+))?/.exec(text);
  if (!m) return 0;
  const major = Number(m[1]);
  return major === 1 && m[2] ? Number(m[2]) : major; // "1.8.0_x" means Java 8
}

function checkJava() {
  const r = probe('java', ['-version']);
  const major = r.ok ? javaMajor(r.text) : 0;
  return { ok: major >= 21, found: major ? String(major) : null };
}

/** "Python 3.12.4" -> [3, 12]; anything else (stub text, empty) -> null. */
function pythonVersion(text) {
  const m = /^Python (\d+)\.(\d+)/m.exec(text);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** The Microsoft Store python.exe stub lives in ...\WindowsApps and exits with 9009 / opens the Store instead of running. */
function isStoreStub(exe) {
  const where = isWin ? probe('where', [exe]) : { ok: false, text: '' };
  return where.ok && where.text.split(/\r?\n/).some((p) => /\\WindowsApps\\/i.test(p) && !/\\PythonSoftwareFoundation\./i.test(p));
}

/** Python installs in the usual places that may not be on PATH (python.org installer defaults on Windows). */
function standardPythonPaths() {
  if (!isWin) return [];
  const roots = [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Python'), process.env.ProgramFiles, 'C:\\'].filter(Boolean);
  const out = [];
  for (const root of roots) {
    try {
      for (const e of fs.readdirSync(root)) if (/^Python3\d+$/i.test(e)) out.push(path.join(root, e, 'python.exe'));
    } catch (_) {
      /* folder does not exist */
    }
  }
  return out.filter((f) => fs.existsSync(f));
}

function checkPython() {
  const candidates = isWin
    ? [['py', ['-3', '--version']], ['python3', ['--version']], ['python', ['--version']], ...standardPythonPaths().map((f) => [f, ['--version']])]
    : [['python3', ['--version']], ['python', ['--version']], ...['3.14', '3.13', '3.12', '3.11', '3.10'].map((v) => [`python${v}`, ['--version']])];
  for (const [cmd, args] of candidates) {
    if ((cmd === 'python' || cmd === 'python3') && isStoreStub(cmd)) continue;
    const r = probe(cmd, args);
    if (r.status === 9009 || !r.ok) continue;
    const v = pythonVersion(r.text);
    if (v && (v[0] > 3 || (v[0] === 3 && v[1] >= 10))) return { ok: true, found: `${v[0]}.${v[1]}`, command: cmd };
  }
  return { ok: false, found: null };
}

function checkNode() {
  const major = Number(process.versions.node.split('.')[0]);
  const npm = probe('npm', ['-v']);
  return { ok: major >= 18 && npm.ok && /^\d+\./.test(npm.text), found: process.versions.node, npm: npm.ok ? npm.text : null };
}

/** Windows only: install Temurin 21 with winget when it is available. Never throws; returns true when winget ran. */
function tryWingetJava() {
  if (!isWin || !probe('winget', ['--version']).ok) return false;
  console.log('Java 21+ not found - installing Eclipse Temurin 21 JRE with winget...');
  const r = spawnSync('winget', ['install', '-e', '--id', 'EclipseAdoptium.Temurin.21.JRE', '--accept-source-agreements', '--accept-package-agreements'], { stdio: 'inherit', windowsHide: true });
  if (r.error) return false;
  // The installer updates PATH for NEW terminals only: look in the default install folder for this process.
  const base = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Eclipse Adoptium');
  try {
    for (const e of fs.readdirSync(base)) {
      const bin = path.join(base, e, 'bin');
      if (fs.existsSync(path.join(bin, 'java.exe'))) process.env.PATH = `${bin};${process.env.PATH}`;
    }
  } catch (_) {
    /* not installed */
  }
  return true;
}

function checkAll({ install = false } = {}) {
  if (install && !checkJava().ok) tryWingetJava();
  return { java: checkJava(), python: checkPython(), node: checkNode() };
}

function report(result) {
  const missing = Object.keys(MESSAGES).filter((k) => !result[k].ok);
  if (!missing.length) return { missing, lines: [] };
  const lines = [''];
  for (const k of ['java', 'python', 'node']) if (missing.includes(k)) lines.push(...MESSAGES[k], '');
  lines.push(
    'The project will not work until the requirement(s) above are installed.',
    'After installing, CLOSE this terminal, open a new one (so it sees the new PATH), and run this again.',
  );
  return { missing, lines };
}

function main() {
  const cfg = require('../bot/defaults');
  const fixed = cfg.describe(cfg.ensureConfig()); // config/ self-heals before anything else (never on stdout with --json)
  if (!process.argv.includes('--json')) for (const line of fixed) console.log(`[config] ${line}`);
  const result = checkAll({ install: process.argv.includes('--install') });
  const { missing, lines } = report(result);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ...result, missing }));
  } else if (missing.length) {
    console.log(lines.join('\n'));
  } else {
    console.log(`Java ${result.java.found}, Python ${result.python.found}, Node ${result.node.found} (npm ${result.node.npm}) - all requirements found.`);
  }
  process.exitCode = missing.length ? 1 : 0;
}

if (require.main === module) main();

module.exports = { checkAll, tryWingetJava, standardPythonPaths, checkJava, checkPython, checkNode, javaMajor, pythonVersion, report, MESSAGES };
