'use strict';

// Finds the project's Python (.venv first, then PATH) and runs small `python -m rl.<module>` helpers.
// Used by the launcher, the updater and the dashboard's "New Brain" button (creating a brain needs PyTorch).

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ROOT } = require('./config');

const isWin = process.platform === 'win32';

/** The project's virtual-env Python (it may not exist yet: Setup creates it). */
const venvPython = () => path.join(ROOT, '.venv', isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python');

/** .venv first, then the Python on PATH. */
function findPython() {
  const venv = venvPython();
  return fs.existsSync(venv) ? venv : isWin ? 'python' : 'python3';
}

/** Runs python with `args` in the project root. Never rejects: resolves {code, stdout, stderr}. */
function runPython(args, { timeoutMs = 180000 } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    const child = spawn(findPython(), args, { cwd: ROOT, windowsHide: true });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout: out, stderr: `${err}${e.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code === null ? 1 : code, stdout: out, stderr: err });
    });
  });
}

/**
 * [cmd, args] that runs npm WITHOUT a shell. Passing an argument array together with `shell: true` is deprecated (Node DEP0190)
 * and lets arguments slip past escaping, so it is never done here. On Windows npm is only a .cmd shim: run its npm-cli.js with
 * this very Node when it sits next to node.exe (the standard install), otherwise cmd.exe /d /s /c npm ... (still no shell option).
 */
function npmCommand(args = [], platform = process.platform, execPath = process.execPath, env = process.env) {
  if (platform !== 'win32') return ['npm', [...args]];
  const cli = path.join(path.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (fs.existsSync(cli)) return [execPath, [cli, ...args]];
  return [env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm', ...args]];
}

module.exports = { venvPython, findPython, runPython, npmCommand };
