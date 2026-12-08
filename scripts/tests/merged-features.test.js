'use strict';
// Features merged in from main next to S1-S7: the MSPT-aware Auto optimizer, batched referee resets, reused observation
// buffers (copied wherever they are kept), styled prompt dialogs, and the doctor's arena clamp + read-only brain contract
// check. Temp folders only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CANONICAL_SETTINGS } = require('../../bot/defaults');
const doctor = require('../../scripts/doctor');
const { ArenaOptimizer } = require('../../bot/optimizer');
const { Referee, interleave } = require('../../bot/referee');
const O = require('../../bot/obs');
const PAGE = require('../../bot/ui/page');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `vexbot-${p}-`));

test('Auto optimizer: down fast above 2.8 ms MSPT, one arena above 2.2 ms, more arenas only under 1.8 ms', () => {
  const o = new ArenaOptimizer({ enabled: true, min_arenas: 2, max_arenas: 60, window_s: 15 });
  assert.deepStrictEqual([o.msptBand(3.1), o.msptBand(2.5), o.msptBand(2.0), o.msptBand(1.5), o.msptBand(1.5, false), o.msptBand(null)],
    ['down_fast', 'down', 'hold_up', 'free', 'hold_up', 'free']);
  o.setEnabled(true, 60, 30);
  let t = 0;
  o.update(t, 60);
  const step = (mspt, healthy = true) => {
    o.record(30 * 300, 100, 100);
    t += 15000;
    o.update(t, 60, false, { mspt, tpsHealthy: healthy });
    return o.active;
  };
  assert.strictEqual(step(3.4), 28);
  assert.strictEqual(step(2.5), 27);
  const held = step(2.0);
  assert.ok(held <= 27);
  o.dir = 1;
  const up = step(1.2);
  assert.ok(up > held);
  o.dir = 1;
  assert.ok(step(1.2, false) <= up);
  const ao = CANONICAL_SETTINGS.auto_optimize;
  assert.deepStrictEqual([ao.mspt_target_ms, ao.mspt_up_ms, ao.mspt_down_ms], [2.2, 1.8, 2.8]);
  assert.match(read('bot', 'manager.js'), /this\.optimizer\.update\(now, this\.arenas\.length, this\.paused, \{ mspt, tpsHealthy \}\)/);
});

test('arenas resetting on the same tick share one interleaved referee batch', async () => {
  assert.deepStrictEqual(interleave([['a1', 'a2', 'a3'], ['b1', 'b2'], []]), ['a1', 'b1', 'a2', 'b2', 'a3']);
  const ref = new Referee({ server: { command_interval_ms: 0 } });
  const sent = [];
  ref.bot = { chat: (m) => sent.push(m) };
  ref.queue.push('/mspt');
  const a = ref.resetBatch(['fill A', 'kill A', 'tp A', 'give A x', 'give A x']);
  const b = ref.resetBatch(['fill B', 'kill B', 'mspt']);
  assert.strictEqual(a, b);
  await Promise.all([a, b]);
  assert.deepStrictEqual(sent, ['/mspt', '/fill A', '/fill B', '/kill A', '/kill B', '/tp A', '/give A x', '/give A x']);
  assert.match(read('bot', 'arena.js'), /this\.referee\.resetBatch\(cmds\)/);
});

test('observation buffers are filled in place; takeover and demo recordings keep copies', () => {
  const f = { dist: 3.3, hp: 17, yaw_err: 0.4, ray_on_hitbox: true, cooldown: 0.93 };
  const buf = new Array(O.OBS_DIM).fill(9);
  const out = O.buildObs(f, buf);
  assert.strictEqual(out, buf);
  assert.deepStrictEqual(out, O.buildObs(f));
  O.buildObs({ dist: 1 }, out);
  assert.deepStrictEqual(out, O.buildObs({ dist: 1 }), 'nothing stale');
  assert.notStrictEqual(O.buildObs(f, [1, 2]), O.buildObs(f));
  assert.match(read('bot', 'agent.js'), /this\._obsBuf = O\.buildObs\(feat, this\._obsBuf\)/);
  assert.match(read('bot', 'takeover.js'), /o\.obs\.slice\(\)/);
  assert.match(read('bot', 'demos.js'), /s\.obs\.push\(obs\.slice\(\)\)/);
});

test('dashboard dialogs are styled modals: no native confirm / alert / prompt', () => {
  for (const f of ['app.js', 'errors.js']) {
    const file = path.join(ROOT, 'bot', 'ui', f);
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, /(^|[^\w.])(window\.)?(confirm|alert|prompt)\(/m, f);
  }
  assert.match(read('bot', 'ui', 'app.js'), /function promptDialog\(/);
  assert.match(PAGE, /id="confirm-input"/);
});

test('doctor clamps parallel_arenas / max_arenas to 1-60 (--check writes nothing) and checks brains read-only', () => {
  assert.deepStrictEqual([doctor.clampArenas(0), doctor.clampArenas(61), doctor.clampArenas('x'), doctor.clampArenas(7.4)], [1, 60, 20, 7]);
  const good = { shape_signature: { obs_shape: [172], action_dims: [3, 3, 2, 2, 2, 9, 7, 2, 10], net_arch: { pi: [256, 256], vf: [256, 256] } } };
  assert.deepStrictEqual(doctor.contractProblems(good), []);
  assert.deepStrictEqual(doctor.contractProblems({}), []);
  assert.strictEqual(doctor.contractProblems({ shape_signature: { obs_shape: [43], action_dims: [3, 3] } }).length, 2);
  const root = tmp('doctor-merge');
  try {
    const cfg = path.join(root, 'config');
    fs.mkdirSync(cfg, { recursive: true });
    const s = JSON.parse(JSON.stringify(CANONICAL_SETTINGS));
    s.parallel_arenas = 99;
    s.auto_optimize.max_arenas = 0;
    fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify(s));
    const before = fs.readFileSync(path.join(cfg, 'settings.json'), 'utf8');
    assert.strictEqual(doctor.clampSettings(root, { check: true }).clamped.length, 2);
    assert.strictEqual(fs.readFileSync(path.join(cfg, 'settings.json'), 'utf8'), before, '--check writes nothing');
    doctor.clampSettings(root);
    const after = JSON.parse(fs.readFileSync(path.join(cfg, 'settings.json'), 'utf8'));
    assert.deepStrictEqual([after.parallel_arenas, after.auto_optimize.max_arenas], [60, 1]);
    const b = path.join(root, 'models', 'default_brain');
    fs.mkdirSync(b, { recursive: true });
    fs.writeFileSync(path.join(b, 'weights.pt'), 'x');
    fs.writeFileSync(path.join(b, 'metadata.json'), JSON.stringify(good));
    assert.deepStrictEqual(doctor.checkContracts(root).mismatched, []);
    const bad = JSON.stringify({ shape_signature: { ...good.shape_signature, net_arch: { pi: [128], vf: [128] } } });
    fs.writeFileSync(path.join(b, 'metadata.json'), bad);
    assert.strictEqual(doctor.checkContracts(root).mismatched.length, 1);
    assert.strictEqual(fs.readFileSync(path.join(b, 'metadata.json'), 'utf8'), bad, 'the brain is never rewritten');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
