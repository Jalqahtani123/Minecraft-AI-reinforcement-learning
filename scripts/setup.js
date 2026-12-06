'use strict';

// Upfront runtime check shared by the setup scripts: Java 21+, Python 3.10+, Node.js 18+ with npm.
//
//   node scripts/setup.js          prints every missing requirement at once; exit 0 = all present, 1 = something missing
//   node scripts/setup.js --json   machine-readable result
//
// It never throws a stack trace for a missing tool. setup.ps1 / setup.sh run their own copy of the same checks
// (Node itself may be the missing piece), so keep the wording of the messages below in sync with them.

const { spawnSync } = require('child_process');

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
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, windowsHide: true, shell: isWin && /^(npm|npx)$/i.test(cmd) });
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

function checkPython() {
  const candidates = isWin ? [['py', ['-3', '--version']], ['python', ['--version']]] : [['python3', ['--version']], ['python', ['--version']]];
  for (const [cmd, args] of candidates) {
    if (cmd === 'python' && isStoreStub(cmd)) continue;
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

function checkAll() {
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
  const result = checkAll();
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

module.exports = { checkAll, checkJava, checkPython, checkNode, javaMajor, pythonVersion, report, MESSAGES };
