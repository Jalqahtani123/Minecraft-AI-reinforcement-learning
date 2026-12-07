'use strict';
// Option 1 (Start Training) never stops in the terminal to ask for a brain: brains are picked, created and switched on the
// dashboard (http://localhost:3001). The launcher uses the saved active brain, else default_brain / the first brain, and starts
// a new default_brain only when models/ is empty. No child process is ever spawned with an args array AND `shell: true` (DEP0190).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { Models } = require('../../bot/models');
const { autoBrain } = require('../launcher');
const { npmCommand } = require('../../bot/python');

const ROOT = path.resolve(__dirname, '..', '..');
const py = process.platform === 'win32' ? 'python' : 'python3';

/** A scratch VEXBOT_ROOT with brains, a ready-looking environment (.venv + node_modules) and an optional .active.json. */
function scratch(brains = [], active = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-noprompt-'));
  for (const name of brains) {
    fs.mkdirSync(path.join(dir, 'models', name), { recursive: true });
    fs.writeFileSync(path.join(dir, 'models', name, 'weights.pt'), 'w');
    fs.writeFileSync(path.join(dir, 'models', name, 'metadata.json'), JSON.stringify({ model_name: name, total_steps: 5, elo: 1000 }));
  }
  fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
  if (active) fs.writeFileSync(path.join(dir, 'models', '.active.json'), JSON.stringify(active));
  const bin = path.join(dir, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'python.exe' : 'python'), '');
  fs.mkdirSync(path.join(dir, 'node_modules'));
  return dir;
}

const cleanup = (dir) => fs.rmSync(dir, { recursive: true, force: true });

/**
 * Runs the real interactive menu on a pseudo-terminal (the menu only prompts when stdin is a TTY), types `keys` one line at a
 * time as each prompt appears, and returns everything the launcher printed. Any extra prompt times out and fails the test.
 */
function menu(dir, keys) {
  const script = `
import os, pty, re, select, subprocess, sys, time, json
keys = json.loads(sys.argv[1]); cmd = json.loads(sys.argv[2])
master, slave = pty.openpty()
env = dict(os.environ, VEXBOT_ROOT=sys.argv[3], VEXBOT_NO_BROWSER="1", NODE_OPTIONS="--pending-deprecation")
p = subprocess.Popen(cmd, stdin=slave, stdout=slave, stderr=slave, env=env, close_fds=True)
os.close(slave)
out = b""; deadline = time.time() + 60; sent = 0; mark = 0
while time.time() < deadline:
    r, _, _ = select.select([master], [], [], 0.2)
    if r:
        try:
            chunk = os.read(master, 4096)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
    if sent < len(keys) and len(out) > mark and re.sub(rb"\\x1b\\[[0-9;]*[A-Za-z]", b"", out[mark:]).rstrip().endswith(b":"):  # a NEW prompt, printed after the last answer
        os.write(master, (keys[sent] + "\\r").encode()); sent += 1; mark = len(out) + len(keys[sent - 1]) + 2
    elif p.poll() is not None and not r:
        break
p.wait(timeout=10)
clean = re.sub(rb"\\x1b\\[[0-9;]*[A-Za-z]", b"", out).decode("utf-8", "replace")
sys.stdout.write(json.dumps({"code": p.returncode, "out": clean, "sent": sent}))
`;
  const cmd = [process.execPath, path.join(ROOT, 'scripts', 'launcher.js'), '--skip-check', '--dry-run', '--no-browser'];
  const r = spawnSync(py, ['-c', script, JSON.stringify(keys), JSON.stringify(cmd), dir], { encoding: 'utf8', timeout: 90000 });
  assert.strictEqual(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('autoBrain: the saved active brain, else default_brain / the first brain; default_brain is started only when models/ is empty', () => {
  const cases = [
    [[], null, { create: 'default_brain' }],
    [[], { active: 'fresh_one', new: true }, { create: 'fresh_one' }], // a brain still pending from an earlier start
    [['alpha'], { active: 'fresh_one', new: true }, { create: 'fresh_one' }], // regression: pending + a dashboard brain used to throw "not found"
    [['alpha', 'beta'], null, { name: 'alpha' }],
    [['alpha', 'default_brain'], null, { name: 'default_brain' }],
    [['alpha', 'beta'], { active: 'beta' }, { name: 'beta' }],
    [['alpha', 'beta'], { active: 'deleted_brain' }, { name: 'alpha' }],
  ];
  for (const [brains, active, want] of cases) {
    const dir = scratch(brains, active);
    try {
      assert.deepStrictEqual(autoBrain({}, new Models({}, path.join(dir, 'models'))), want, JSON.stringify({ brains, active }));
    } finally {
      cleanup(dir);
    }
  }
  const dir = scratch(['alpha']);
  try {
    const models = new Models({}, path.join(dir, 'models'));
    assert.deepStrictEqual(autoBrain({ brain: 'alpha' }, models), { name: 'alpha' }, '--brain still works for scripts');
    assert.deepStrictEqual(autoBrain({ newBrain: 'next' }, models), { create: 'next' }, '--new-brain still works for scripts');
  } finally {
    cleanup(dir);
  }
});

test('START.bat / start.sh option 1: no "Brain to train" prompt on stdin, only the arena count; the saved brain is used; no DEP0190', () => {
  const dir = scratch(['default_brain', 'pro'], { active: 'pro' });
  try {
    const r = menu(dir, ['1', '']); // "What do you want to do?" -> 1, then Enter at the arena prompt
    assert.strictEqual(r.code, 0, r.out);
    assert.strictEqual(r.sent, 2, `exactly two prompts were answered\n${r.out}`);
    assert.ok(!/Brain to train|number or name|N = new brain|Name for the new brain|Brains in models\//.test(r.out), `no brain prompt\n${r.out}`);
    assert.match(r.out, /How many parallel arenas\? \(1-60, Enter = 20\)/);
    assert.match(r.out, /Brain: pro - pick, create or switch brains on the dashboard/);
    assert.match(r.out, /supervisor\.js .*--mode train/);
    assert.ok(!/DEP0190|DeprecationWarning/.test(r.out), r.out);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'models', '.active.json'))), { active: 'pro' }, 'a dry run changes nothing');
  } finally {
    cleanup(dir);
  }
  const empty = scratch([]);
  try {
    const r = menu(empty, ['1', '']);
    assert.strictEqual(r.code, 0, r.out);
    assert.strictEqual(r.sent, 2, r.out);
    assert.match(r.out, /Brain: default_brain \(new, created on the first save\)/);
    assert.ok(!/Brain to train|Name for the new brain/.test(r.out), r.out);
  } finally {
    cleanup(empty);
  }
});

test('option 2 (Screen Control) does not ask for a brain either', () => {
  const dir = scratch(['default_brain', 'pro'], { active: 'pro' });
  try {
    const r = menu(dir, ['2']);
    assert.strictEqual(r.code, 0, r.out);
    assert.strictEqual(r.sent, 1, r.out);
    assert.ok(!/Brain for Screen Control|number or name/.test(r.out), r.out);
    assert.match(r.out, /Brain: pro/);
  } finally {
    cleanup(dir);
  }
});

test('no child process is spawned with an args array and `shell: true` (Node DEP0190); npm runs without a shell on Windows too', () => {
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', 'vendor', 'tests'].includes(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith('.js') && /(?<!`)\bshell\s*:/.test(fs.readFileSync(full, 'utf8'))) offenders.push(path.relative(ROOT, full));
    }
  };
  for (const d of ['bot', 'scripts']) walk(path.join(ROOT, d));
  assert.deepStrictEqual(offenders, [], 'spawn options must not set `shell`');

  assert.deepStrictEqual(npmCommand(['-v'], 'linux'), ['npm', ['-v']]);
  const fakeNode = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-npm-'));
  try {
    const exe = path.join(fakeNode, 'node.exe');
    assert.deepStrictEqual(npmCommand(['install'], 'win32', exe, { ComSpec: 'C:\\Windows\\system32\\cmd.exe' }),
      ['C:\\Windows\\system32\\cmd.exe', ['/d', '/s', '/c', 'npm', 'install']], 'no npm-cli.js next to node.exe: cmd.exe, still no shell option');
    fs.mkdirSync(path.join(fakeNode, 'node_modules', 'npm', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(fakeNode, 'node_modules', 'npm', 'bin', 'npm-cli.js'), '');
    assert.deepStrictEqual(npmCommand(['-v'], 'win32', exe, {}), [exe, [path.join(fakeNode, 'node_modules', 'npm', 'bin', 'npm-cli.js'), '-v']], 'the standard install: node npm-cli.js');
  } finally {
    cleanup(fakeNode);
  }
  const r = spawnSync(process.execPath, ['--throw-deprecation', '-e', "require('./scripts/setup').checkAll()"], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  assert.ok(!/DEP0190/.test(r.stderr), r.stderr);
});
