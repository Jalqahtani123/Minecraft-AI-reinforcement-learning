'use strict';
// START.bat / start.sh have NO terminal menu and ask NOTHING: they open the dashboard (http://localhost:3001) in its idle
// idle state, where Training / 1v1 Match / Screen Control are chosen in the top bar. Brains are picked, created and switched
// on the dashboard too: the launcher uses the saved active brain, else default_brain / the first brain, and starts a new
// default_brain only when models/ is empty. Only an explicit `--choice 1` typed in a terminal asks the arena count (Enter = 20).
// No child process is ever spawned with an args array AND `shell: true` (DEP0190).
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
 * Runs the real launcher on a pseudo-terminal (a double-clicked START.bat has a TTY on stdin), types `keys` one line at a time
 * as each prompt appears, and returns everything the launcher printed. Any extra prompt times out and fails the test.
 */
function onTerminal(dir, keys, extra = []) {
  const script = `
import os, pty, re, select, subprocess, sys, time, json
keys = json.loads(sys.argv[1]); cmd = json.loads(sys.argv[2])
master, slave = pty.openpty()
env = dict(os.environ, VEXBOT_ROOT=sys.argv[3], VEXBOT_NO_BROWSER="1", MCRL_VAULT="off", NODE_OPTIONS="--pending-deprecation")
p = subprocess.Popen(cmd, stdin=slave, stdout=slave, stderr=slave, env=env, close_fds=True)
os.close(slave)
out = b""; deadline = time.time() + 45; sent = 0; mark = 0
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
try:
    p.wait(timeout=5)  # the pty reports EOF a moment before the process is reaped
    timed_out = False
except subprocess.TimeoutExpired:
    timed_out = True  # still running after the deadline: it sat waiting for terminal input
    p.kill()
    p.wait(timeout=10)
clean = re.sub(rb"\\x1b\\[[0-9;]*[A-Za-z]", b"", out).decode("utf-8", "replace")
sys.stdout.write(json.dumps({"code": p.returncode, "out": clean, "sent": sent, "waited": timed_out}))
`;
  const cmd = [process.execPath, path.join(ROOT, 'scripts', 'launcher.js'), '--skip-check', '--dry-run', '--no-browser', ...extra];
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

test('START.bat / start.sh (no flags, on a terminal): no menu and zero prompts; the dashboard opens idle with no PaperMC; no DEP0190', () => {
  const dir = scratch(['default_brain', 'pro'], { active: 'pro' });
  try {
    const r = onTerminal(dir, []);
    assert.strictEqual(r.waited, false, `the launcher waited for terminal input\n${r.out}`);
    assert.strictEqual(r.code, 0, r.out);
    assert.ok(!/What do you want to do|How many parallel arenas|Run Setup now|\(Y\/n\)|1\) Start Training/.test(r.out), `no menu and no question\n${r.out}`);
    assert.ok(!/Brain to train|number or name|N = new brain|Name for the new brain/.test(r.out), `no brain prompt\n${r.out}`);
    assert.match(r.out, /Brain: pro - pick, create or switch brains on the dashboard/);
    assert.match(r.out, /pick Training, Screen Control or 1v1 Match \(No Training; Me \(Human Player\) fights the bot\) at the top/);
    assert.match(r.out, /supervisor\.js --lazy-server .*--mode idle --standalone/);
    assert.ok(!/--local-server/.test(r.out), 'PaperMC is not booted until a mode needs it');
    assert.ok(!/DEP0190|DeprecationWarning/.test(r.out), r.out);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'models', '.active.json'))), { active: 'pro' }, 'a dry run changes nothing');
  } finally {
    cleanup(dir);
  }
  const empty = scratch([]);
  try {
    const r = onTerminal(empty, []);
    assert.strictEqual(r.waited, false, r.out);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /Brain: default_brain \(new, created on the first save\)/);
  } finally {
    cleanup(empty);
  }
});

test('a first run sets the environment up by itself (no "Run Setup now?" question)', () => {
  const dir = scratch(['pro'], { active: 'pro' });
  try {
    fs.rmSync(path.join(dir, 'node_modules'), { recursive: true, force: true }); // not set up yet
    const r = onTerminal(dir, []);
    assert.strictEqual(r.waited, false, r.out);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /First run: setting up the environment/);
    assert.match(r.out, /\[dry-run\] would run scripts\/setup\.(sh|ps1)/);
    assert.ok(!/Run Setup now|\(Y\/n\)/.test(r.out), r.out);
  } finally {
    cleanup(dir);
  }
});

test('scripts: --choice 1 typed in a terminal asks only the arena count (Enter = 20); --choice 2 / --mode screen / --mode match ask nothing', () => {
  const dir = scratch(['default_brain', 'pro'], { active: 'pro' });
  try {
    const r = onTerminal(dir, [''], ['--choice', '1']);
    assert.strictEqual(r.code, 0, r.out);
    assert.strictEqual(r.sent, 1, `exactly one prompt was answered\n${r.out}`);
    assert.match(r.out, /How many parallel arenas\? \(1-60, Enter = 20\)/);
    assert.match(r.out, /supervisor\.js --local-server .*--mode train/);
    for (const extra of [['--choice', '2'], ['--mode', 'screen'], ['--mode', 'match'], ['--choice', '1', '--arenas', '5']]) {
      const q = onTerminal(dir, [], extra);
      assert.strictEqual(q.waited, false, `${extra.join(' ')} waited for input\n${q.out}`);
      assert.strictEqual(q.code, 0, q.out);
      assert.ok(!/How many parallel arenas|Brain for Screen Control|number or name/.test(q.out), q.out);
      assert.match(q.out, /Brain: pro/);
    }
  } finally {
    cleanup(dir);
  }
});
