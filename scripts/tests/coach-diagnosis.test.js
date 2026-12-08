'use strict';
// Root-cause Combat Coach diagnostics, the Advisor no-op guard, Coach-value persistence across restarts and the Fresh Brain /
// Tuning Diff / Simulated Ping / Fix Raw Input / Warm-Start features. Temp folders and stubbed Python only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Coach, pruneFix, critConversion, lowHitPct, comboLocked, EMPTY_JUMP_FLOOR } = require('../../bot/coach');
const { suggestions, fixDiffs, isNoop } = require('../../bot/advisor');
const { migrateLegacyRewards, migrateLegacySettings, ensureConfig, pinCoachValues, CANONICAL_REWARDS, CANONICAL_SETTINGS } = require('../../bot/defaults');
const { pingDelayTicks } = require('../../bot/mechanics');
const { Models, tuningSnapshot, tuningDiff, brainTuning } = require('../../bot/models');
const combat = require('../../bot/combat');
const { Viewer } = require('../../bot/viewer');
const { Access } = require('../../bot/access');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG = path.join(ROOT, 'config');
const DEF = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));
const html = require('../../bot/ui/page');
const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `vexbot-${tag}-`));

/** One finished round of `steps` red events in arena `a`. */
function round(coach, a, steps, winner = 'red') {
  steps.forEach((ev, n) => {
    const done = n === steps.length - 1;
    coach.record([{ index: a }], [{ ready: true, done, winner: done ? winner : null, red: [{ events: ev.red || {} }], blue: [{ events: ev.blue || {} }] }]);
  });
}
const metrics = (o) => ({ crit_pct: 3, empty_jumps: 0, rising_swings: 0, early_pct: 5, ...o });

// ---- Low Crit Conversion --------------------------------------------------------------------------------------------------
test('crit conversion: a harsh empty-jump penalty (jump-freeze) is softened to -0.04 and falling crits pay 2.5', () => {
  const f = critConversion(metrics({ empty_jumps: 40 }), { empty_jump_penalty: -0.2, falling_crit_bonus: 1 }, {});
  assert.strictEqual(f.cause, 'jump_freeze');
  assert.deepStrictEqual(f.fix.rewards, { empty_jump_penalty: -0.04, falling_crit_bonus: 2.5 });
  assert.strictEqual(f.fix.settings, undefined);
  assert.match(f.detail, /jump-freeze/);
});

test('crit conversion: fewer than 10 empty jumps is a jump-freeze too, and a gentler penalty is never made harsher', () => {
  const f = critConversion(metrics({ empty_jumps: 3 }), { empty_jump_penalty: -0.02, falling_crit_bonus: 1 }, {});
  assert.strictEqual(f.cause, 'jump_freeze');
  assert.strictEqual(f.fix.rewards.empty_jump_penalty, -0.02, 'softening never pushes -0.02 to -0.04');
  assert.strictEqual(f.fix.rewards.falling_crit_bonus, 2.5);
  const pruned = pruneFix(f, { rewards: { empty_jump_penalty: -0.02, falling_crit_bonus: 1 } });
  assert.deepStrictEqual(pruned.fix.rewards, { falling_crit_bonus: 2.5 }, 'the unchanged row is stripped');
});

test('crit conversion: jumping but swinging early -> gentle -0.06, min_attack_charge 0.92, falling crit +0.5 capped at 3.0', () => {
  const f = critConversion(metrics({ empty_jumps: 30, rising_swings: 12, early_pct: 20 }), { empty_jump_penalty: -0.1, falling_crit_bonus: 1 }, { min_attack_charge: 0.9 });
  assert.strictEqual(f.cause, 'early_air_swing');
  assert.deepStrictEqual(f.fix.rewards, { empty_jump_penalty: -0.06, falling_crit_bonus: 1.5 });
  assert.deepStrictEqual(f.fix.settings, { combat: { min_attack_charge: 0.92 } });
  const capped = critConversion(metrics({ empty_jumps: 30 }), { empty_jump_penalty: -0.02, falling_crit_bonus: 2.8 }, {});
  assert.strictEqual(capped.fix.rewards.falling_crit_bonus, 3);
  assert.strictEqual(capped.fix.rewards.empty_jump_penalty, -0.02, 'an already gentle penalty is kept');
});

test('the coach never suggests an empty_jump_penalty harsher than -0.12', () => {
  assert.strictEqual(EMPTY_JUMP_FLOOR, -0.12);
  for (const jump of [-2, -1, -0.5, -0.15, -0.13, -0.12, -0.1, -0.06, -0.02, 0]) {
    for (const empty of [0, 5, 10, 50]) {
      const f = critConversion(metrics({ empty_jumps: empty }), { empty_jump_penalty: jump, falling_crit_bonus: 1 }, {});
      assert.ok(f.fix.rewards.empty_jump_penalty >= -0.12, `${jump} / ${empty} -> ${f.fix.rewards.empty_jump_penalty}`);
    }
  }
});

test('the Coach reads empty jumps and rising swings from the round telemetry', () => {
  const c = new Coach();
  for (let k = 0; k < 25; k++) {
    round(c, 1, [
      { red: { swing: true, hit: true, combo: 1, empty_jump: true, rising_swing: true }, blue: { damage_taken: 3 } },
      { red: { swing: true, hit: true, combo: 1, rising_swing: true }, blue: { damage_taken: 3 } },
    ]);
  }
  const m = c.metrics();
  assert.strictEqual(m.empty_jumps, 25);
  assert.strictEqual(m.rising_swings, 50);
  const f = c.findings({ rewards: { empty_jump_penalty: -0.02, falling_crit_bonus: 1 }, combat: { min_attack_charge: 0.9 } }).find((x) => x.id === 'crit_conversion');
  assert.strictEqual(f.cause, 'early_air_swing');
  assert.strictEqual(f.title, 'Low Crit Conversion');
});

// ---- Low Hit % ------------------------------------------------------------------------------------------------------------
const hitRounds = (ev) => {
  const c = new Coach();
  for (let k = 0; k < 20; k++) {
    const steps = [];
    for (let n = 0; n < 8; n++) steps.push({ red: { swing: true, miss: true, ...ev } });
    steps.push({ red: { swing: true, hit: true, combo: 1 }, blue: { damage_taken: 2 } });
    round(c, 3, steps);
  }
  return c;
};
const BASE = { missed_swing_penalty: -0.18, early_swing_penalty: -0.3, crosshair_lock_per_tick: 0.04, spacing_max: 2.95, spacing_min: 2.35, w_tap_combo_bonus: 1.1 };
const GATE = { smart_swing_gate: true, swing_aim_cone_deg: 30, max_swing_reach: 3.6 };

test('low Hit %: aim drift (off-cone misses) -> 20 degree cone + crosshair lock 0.06', () => {
  const f = hitRounds({ miss_reason: 'off_aim' }).findings({ rewards: BASE, combat: GATE }).find((x) => x.id === 'low_hit_pct');
  assert.strictEqual(f.cause, 'aim_drift');
  assert.deepStrictEqual(f.fix.rewards, { crosshair_lock_per_tick: 0.06 });
  assert.deepStrictEqual(f.fix.settings, { combat: { swing_aim_cone_deg: 20 } });
});

test('low Hit %: reach clipping (out-of-reach misses / held clicks) -> 3.15 reach + ideal distance (farthest) 2.8', () => {
  const f = hitRounds({ held: 'out_of_reach' }).findings({ rewards: BASE, combat: GATE }).find((x) => x.id === 'low_hit_pct');
  assert.strictEqual(f.cause, 'reach_clipping');
  assert.deepStrictEqual(f.fix.rewards, { spacing_max: 2.8 });
  assert.deepStrictEqual(f.fix.settings, { combat: { max_swing_reach: 3.15 } });
});

test('low Hit %: clicks into hurtTime immunity -> W-tap combo bonus 1.65', () => {
  const f = hitRounds({ immune_hit: true }).findings({ rewards: BASE, combat: GATE }).find((x) => x.id === 'low_hit_pct');
  assert.strictEqual(f.cause, 'hurt_time_spam');
  assert.deepStrictEqual(f.fix.rewards, { w_tap_combo_bonus: 1.65 });
  assert.strictEqual(f.fix.settings, undefined, 'gate already on, nothing else to change');
  const m = hitRounds({ immune_hit: true }).metrics(20);
  assert.strictEqual(m.immune_clicks, 160);
});

test('low Hit % with the gate off always turns it on with the -0.18 miss penalty', () => {
  const f = lowHitPct({ hit_pct: 10, hits: 1, swings: 10, engagements: 20, off_cone_misses: 0, out_of_reach_misses: 0, immune_clicks: 0 }, { missed_swing_penalty: -0.12 }, {});
  assert.strictEqual(f.cause, 'mixed');
  assert.strictEqual(f.fix.rewards.missed_swing_penalty, -0.18);
  assert.strictEqual(f.fix.settings.combat.smart_swing_gate, true);
});

// ---- Combo-locked -----------------------------------------------------------------------------------------------------------
test('combo-locked (damage ratio < 0.75): few jump-resets -> jump_reset_bonus 1.15 + strafe_switch_bonus 0.09', () => {
  const c = new Coach();
  for (let k = 0; k < 25; k++) round(c, 4, [{ red: { damage_taken: 4 } }, { red: { damage_taken: 4 } }, { red: { swing: true, hit: true, combo: 1, forward_pressure: true }, blue: { damage_taken: 3 } }], 'blue');
  const m = c.metrics();
  assert.ok(m.damage_ratio < 0.75);
  assert.strictEqual(m.jump_reset_pct, 0);
  const f = c.findings({ rewards: { jump_reset_bonus: 0.75, strafe_switch_bonus: 0.05 } }).find((x) => x.id === 'combo_locked');
  assert.strictEqual(f.cause, 'low_jump_reset');
  assert.deepStrictEqual(f.fix.rewards, { jump_reset_bonus: 1.15, strafe_switch_bonus: 0.09 });
});

test('combo-locked while retreating: taking-damage penalty -0.4 + forward pressure >= 0.75', () => {
  const m = { damage_ratio: 0.5, jump_reset_pct: 60, retreat_pct: 70, hits_taken: 40 };
  const f = comboLocked(m, { damage_taken: -0.8, forward_pressure_bonus: 0.45 });
  assert.strictEqual(f.cause, 'retreating');
  assert.deepStrictEqual(f.fix.rewards, { damage_taken: -0.4, forward_pressure_bonus: 0.75 });
  assert.strictEqual(comboLocked({ ...m, retreat_pct: 10 }, {}), null, 'no root cause found: no finding');
  const keep = comboLocked(m, { damage_taken: -0.8, forward_pressure_bonus: 0.8 });
  assert.strictEqual(keep.fix.rewards.forward_pressure_bonus, 0.8, 'never lowers a stronger pressure reward');
});

// ---- no-op guard ------------------------------------------------------------------------------------------------------------
test('pruneFix strips unchanged rows and removes a fix that changes nothing', () => {
  const f = { id: 'x', fix: { label: 'l', rewards: { a: 5, b: 1.2 }, settings: { combat: { g: true, r: 3.15 } } }, applied: 'already' };
  const p = pruneFix(f, { rewards: { a: 5, b: 1 }, combat: { g: true, r: 3.15 + 1e-9 } });
  assert.deepStrictEqual(p.fix.rewards, { b: 1.2 });
  assert.strictEqual(p.fix.settings, undefined);
  assert.strictEqual(p.applied, null);
  const none = pruneFix(f, { rewards: { a: 5, b: 1.2 }, combat: { g: true, r: 3.15 } });
  assert.strictEqual(none.fix, null);
  assert.strictEqual(none.applied, 'already');
});

test('the Advisor never renders "5 -> 5" and drops a suggestion with no real change', () => {
  assert.ok(isNoop(5, 5));
  assert.ok(isNoop(0.1 + 0.2, 0.3));
  assert.ok(!isNoop(null, 5));
  assert.ok(!isNoop(false, true));
  const ctx = { rewards: { hit_landed: 5, kill_win: 15 }, combat: { smart_swing_gate: true } };
  const rows = fixDiffs({ rewards: { hit_landed: 5, kill_win: 20 }, settings: { combat: { smart_swing_gate: true } } }, ctx);
  assert.deepStrictEqual(rows.map((r) => [r.key, r.current, r.suggested]), [['kill_win', 15, 20]]);
  const out = suggestions([
    { id: 'early_swing', title: 't', severity: 'high', detail: 'd', fix: { label: 'noop', rewards: { hit_landed: 5 } } },
    { id: 'retreat_bias', title: 't', severity: 'high', detail: 'd', fix: { label: 'real', rewards: { kill_win: 20 } } },
  ], ctx);
  assert.deepStrictEqual(out.map((s) => s.id), ['retreat_bias']);
  assert.deepStrictEqual(suggestions([{ id: 'early_swing', fix: { rewards: { hit_landed: 5 } } }], ctx), [], 'no modal when nothing changes');
});

test('cause-specific advisor sentences', () => {
  const out = suggestions([{ id: 'low_hit_pct', cause: 'aim_drift', title: 't', fix: { rewards: { crosshair_lock_per_tick: 0.06 } } }], { rewards: { crosshair_lock_per_tick: 0.04 } });
  assert.match(out[0].sentence, /crosshair drifting/);
});

test('the dashboard filters no-op advisor rows and never opens an empty modal', () => {
  assert.match(app, /function advisorChanges\(list\)/);
  assert.match(app, /Math\.abs\(cur - next\) < 1e-6/);
  assert.match(app, /advisor\.list = advisorChanges\(d\.suggestions\)/);
  assert.match(app, /nothing would change: no modal/);
});

// ---- persistence -------------------------------------------------------------------------------------------------------------
test('Coach-applied values survive startup migration (missed_swing_penalty -0.18 is also an old shipped default)', () => {
  const plain = { ...CANONICAL_REWARDS, missed_swing_penalty: -0.18, early_swing_penalty: -0.28 };
  migrateLegacyRewards(plain);
  assert.strictEqual(plain.missed_swing_penalty, -0.12, 'an untouched old default still migrates');
  const coached = { ...CANONICAL_REWARDS, missed_swing_penalty: -0.18, early_swing_penalty: -0.28 };
  const s = {};
  pinCoachValues(s, { rewards: { missed_swing_penalty: -0.18, early_swing_penalty: -0.28 }, settings: { combat: { min_attack_charge: 0.85 } } });
  assert.deepStrictEqual(s.coach_pins.settings, { 'combat.min_attack_charge': 0.85 });
  assert.strictEqual(migrateLegacyRewards(coached, CANONICAL_REWARDS, s.coach_pins.rewards), 0);
  assert.strictEqual(coached.missed_swing_penalty, -0.18);
  assert.strictEqual(coached.early_swing_penalty, -0.28);
  const set = JSON.parse(JSON.stringify(CANONICAL_SETTINGS));
  set.combat.min_attack_charge = 0.85;
  assert.strictEqual(migrateLegacySettings(set, CANONICAL_SETTINGS, s.coach_pins.settings), 0);
  assert.strictEqual(set.combat.min_attack_charge, 0.85);
});

test('ensureConfig keeps a pinned Coach value across restarts', () => {
  const dir = tmp('pins');
  try {
    ensureConfig(dir);
    const sf = path.join(dir, 'settings.json');
    const rf = path.join(dir, 'rewards.json');
    const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
    pinCoachValues(s, { rewards: { missed_swing_penalty: -0.18 } });
    fs.writeFileSync(sf, JSON.stringify(s));
    fs.writeFileSync(rf, JSON.stringify({ ...CANONICAL_REWARDS, missed_swing_penalty: -0.18 }));
    ensureConfig(dir);
    ensureConfig(dir);
    assert.strictEqual(JSON.parse(fs.readFileSync(rf, 'utf8')).missed_swing_penalty, -0.18);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('POST /api/coach/fix pins what it applied in settings.json coach_pins', async () => {
  const dir = tmp('coachpin');
  try {
    const settingsFile = path.join(dir, 'settings.json');
    const rewardsFile = path.join(dir, 'rewards.json');
    const s = JSON.parse(JSON.stringify(DEF));
    s.combat.smart_swing_gate = false;
    fs.writeFileSync(settingsFile, JSON.stringify(s));
    fs.writeFileSync(rewardsFile, JSON.stringify({ ...CANONICAL_REWARDS }));
    fs.mkdirSync(path.join(dir, 'models'));
    const coach = new Coach();
    for (let k = 0; k < 20; k++) round(coach, 1, [...Array(9).fill({ red: { swing: true, miss: true } }), { red: { swing: true, hit: true, combo: 1 }, blue: { damage_taken: 2 } }]);
    const manager = { mode: 'selfplay', arenas: [], coach, push: () => true };
    const cfg = { ...JSON.parse(JSON.stringify(s)), viewer: { enabled: false, port: 0, ws_port: 0 } };
    const v = new Viewer(cfg, manager, { settingsFile, rewardsFile, share: { pinHint: null }, access: { pin: '0000' }, models: new Models(cfg, path.join(dir, 'models')) });
    await v._post('/api/coach/fix', { id: 'low_hit_pct' }, {});
    const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.strictEqual(saved.coach_pins.rewards.missed_swing_penalty, -0.18);
    assert.strictEqual(saved.coach_pins.settings['combat.smart_swing_gate'], true);
    assert.strictEqual(JSON.parse(fs.readFileSync(rewardsFile, 'utf8')).missed_swing_penalty, -0.18);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Simulated ping -----------------------------------------------------------------------------------------------------------
test('combat.simulated_ping_ms: default 0, a 0-120 ms Tuning slider, whole-tick input delay', () => {
  assert.strictEqual(DEF.combat.simulated_ping_ms, 0);
  const spec = combat.SPEC['combat.simulated_ping_ms'];
  assert.deepStrictEqual([spec.type, spec.min, spec.max], ['int', 0, 120]);
  assert.ok(spec.help && spec.category === 'aim_crosshair');
  assert.ok(combat.BEST_KEYS.includes('combat.simulated_ping_ms'));
  assert.deepStrictEqual([0, 20, 25, 50, 80, 120, 500, -5, 'x'].map(pingDelayTicks), [0, 0, 1, 1, 2, 2, 2, 0, 0]);
  assert.throws(() => combat.validateCombat({ 'combat.simulated_ping_ms': 200 }));
  assert.deepStrictEqual(combat.validateCombat({ 'combat.simulated_ping_ms': 60 }), { 'combat.simulated_ping_ms': 60 });
});

test('the Agent applies controls `ping` ticks late', () => {
  const src = fs.readFileSync(path.join(ROOT, 'bot', 'agent.js'), 'utf8');
  assert.match(src, /pingDelayTicks\(\(this\.cfg\.combat \|\| \{\}\)\.simulated_ping_ms\)/);
  assert.match(src, /this\.pingQueue\.push\(d\)/);
});

// ---- Fresh Brain + Tuning Diff --------------------------------------------------------------------------------------------------
test('tuningSnapshot / tuningDiff / brainTuning', () => {
  const snap = tuningSnapshot({ ...CANONICAL_REWARDS }, DEF);
  assert.strictEqual(Object.keys(snap.rewards).length, 37);
  assert.strictEqual(snap.combat['combat.simulated_ping_ms'], 0);
  assert.strictEqual(snap.combat['kit.preset'], DEF.kit.preset);
  const other = JSON.parse(JSON.stringify(snap));
  other.rewards.hit_landed = 2;
  other.combat['combat.simulated_ping_ms'] = 80;
  assert.deepStrictEqual(tuningDiff(snap, other), [
    { key: 'hit_landed', kind: 'reward', a: 1.6, b: 2 },
    { key: 'combat.simulated_ping_ms', kind: 'combat', a: 0, b: 80 },
  ]);
  assert.deepStrictEqual(tuningDiff(snap, snap), []);
  const dir = tmp('tuning');
  try {
    fs.writeFileSync(path.join(dir, 'rewards_snapshot.json'), JSON.stringify({ hit_landed: 1.3 }));
    assert.deepStrictEqual(brainTuning({}, dir), { source: 'rewards_snapshot', rewards: { hit_landed: 1.3 }, combat: {} });
    assert.strictEqual(brainTuning({ tuning_snapshot: snap }, dir).source, 'tuning_snapshot');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Stub Python: `rl.brains create` writes a 0-step brain folder, `rl.demos finetune` answers like the real CLI. */
function stubPython(modelsDir, demo = { ok: true, files: 3, samples: 1200, agreement_before: 0.2, agreement_after: 0.55 }) {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    if (args[1] === 'rl.brains' && args[2] === 'create') {
      const f = path.join(modelsDir, args[3]);
      fs.mkdirSync(f, { recursive: true });
      fs.writeFileSync(path.join(f, 'weights.pt'), 'w');
      fs.writeFileSync(path.join(f, 'metadata.json'), JSON.stringify({ model_name: args[3], total_steps: 0, elo: 1000 }));
      return { code: 0, stdout: `created ${args[3]}`, stderr: '' };
    }
    if (args[1] === 'rl.demos') return { code: demo.ok ? 0 : 2, stdout: `${JSON.stringify({ brain: args[3], ...demo })}\n`, stderr: '' };
    if (args[1] === 'rl.keybinds') return { code: 0, stdout: `${JSON.stringify({ ok: true, changed: true, path: '/x/options.txt', backup: '/x/options.txt.mcrl-backup' })}\n`, stderr: '' };
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  return { run, calls };
}

function viewerIn(dir, run, mode = 'idle') {
  const settingsFile = path.join(dir, 'settings.json');
  const rewardsFile = path.join(dir, 'rewards.json');
  const modelsDir = path.join(dir, 'models');
  fs.mkdirSync(modelsDir, { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify(DEF));
  fs.writeFileSync(rewardsFile, JSON.stringify(CANONICAL_REWARDS));
  const demoDir = path.join(dir, 'demos');
  fs.mkdirSync(demoDir);
  fs.writeFileSync(path.join(demoDir, 'a.json'), '{}');
  const cfg = { ...JSON.parse(JSON.stringify(DEF)), viewer: { enabled: false, port: 0, ws_port: 0 }, demos: { ...DEF.demos, dir: demoDir } };
  const manager = { mode, arenas: [], push: () => true };
  const v = new Viewer(cfg, manager, { settingsFile, rewardsFile, share: { pinHint: null }, access: { pin: '0000' }, models: new Models(cfg, modelsDir), runPython: run });
  v.skills = { syncFromBrain() {} };
  return { v, modelsDir, manager };
}

test('Models.create saves a tuning_snapshot and the Tuning Diff lists only what differs', async () => {
  const dir = tmp('fresh');
  try {
    const modelsDir = path.join(dir, 'models');
    const { run } = stubPython(modelsDir);
    const models = new Models({}, modelsDir);
    await models.create('alpha', run, { tuning: tuningSnapshot(CANONICAL_REWARDS, DEF) });
    const meta = JSON.parse(fs.readFileSync(path.join(modelsDir, 'alpha', 'metadata.json'), 'utf8'));
    assert.strictEqual(meta.total_steps, 0, 'Python wrote the fresh brain, its keys are kept');
    assert.strictEqual(meta.tuning_snapshot.rewards.hit_landed, 1.6);
    await models.create('beta', run, { tuning: tuningSnapshot({ ...CANONICAL_REWARDS, hit_landed: 2.2 }, DEF) });
    const { v } = viewerIn(dir, run);
    v.models = models;
    const rows = tuningDiff(models.brains().find((b) => b.name === 'alpha').tuning, models.brains().find((b) => b.name === 'beta').tuning);
    assert.deepStrictEqual(rows, [{ key: 'hit_landed', kind: 'reward', a: 1.6, b: 2.2 }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('POST /api/models/warmstart creates a fresh brain and behaviour-clones it on the recorded duels', async () => {
  const dir = tmp('warm');
  try {
    const { run, calls } = stubPython(path.join(dir, 'models'));
    const { v, modelsDir, manager } = viewerIn(dir, run);
    const r = await v._post('/api/models/warmstart', { name: 'from_duels' }, {});
    assert.deepStrictEqual(calls.map((c) => c.slice(0, 4)), [['-m', 'rl.brains', 'create', 'from_duels'], ['-m', 'rl.demos', 'finetune', 'from_duels']]);
    assert.ok(!calls[1].includes('--confirm'), 'never with --confirm');
    const meta = JSON.parse(fs.readFileSync(path.join(modelsDir, 'from_duels', 'metadata.json'), 'utf8'));
    assert.ok(meta.tuning_snapshot && meta.tuning_snapshot.rewards);
    assert.strictEqual(meta.warm_start.samples, 1200);
    assert.match(r.message, /Warm-started from_duels from 1200 steps of 3 recorded duel\(s\)/);
    await assert.rejects(v._post('/api/models/warmstart', { name: 'from_duels' }, {}), (e) => e.status === 409 && /already exists/.test(e.message));
    await assert.rejects(v._post('/api/models/warmstart', {}, {}), (e) => e.status === 400);
    manager.mode = 'selfplay';
    await assert.rejects(v._post('/api/models/warmstart', { name: 'x2' }, {}), /Stop Training/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed warm-start moves the just-created brain to the trash', async () => {
  const dir = tmp('warmfail');
  try {
    const { run } = stubPython(path.join(dir, 'models'), { ok: false, error: 'not enough recorded duels yet' });
    const { v, modelsDir } = viewerIn(dir, run);
    await assert.rejects(v._post('/api/models/warmstart', { name: 'nope' }, {}), (e) => e.status === 409 && /not enough recorded duels/.test(e.message));
    assert.ok(!fs.existsSync(path.join(modelsDir, 'nope')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('POST /api/screen/rawinput/fix runs rl.keybinds --fix-raw-input, only for this PC', async () => {
  const dir = tmp('raw');
  try {
    const { run, calls } = stubPython(path.join(dir, 'models'));
    const { v } = viewerIn(dir, run);
    v.access = new Access({ pin: '0000' });
    const local = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:3001' } };
    const r = await v._post('/api/screen/rawinput/fix', {}, local);
    assert.deepStrictEqual(calls.pop(), ['-m', 'rl.keybinds', '--fix-raw-input']);
    assert.strictEqual(r.raw_mouse_input, false);
    assert.match(r.message, /Raw Input set to OFF/);
    await assert.rejects(v._post('/api/screen/rawinput/fix', {}, { socket: { remoteAddress: '192.168.1.9' }, headers: { host: '192.168.1.2:3001' } }), (e) => e.status === 403);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the dashboard wires + Fresh Brain, Warm-Start, Tuning Diff and Fix Raw Input', () => {
  assert.match(html, /id="brain-fresh"[^>]*>\+ Fresh Brain \(0 Steps\)</);
  assert.match(html, /id="brain-warmstart"[^>]*>Warm-Start Fresh Brain from Replays</);
  assert.match(html, /id="compare-dialog"[\s\S]*Tuning Diff[\s\S]*id="cmp-tuning"/);
  assert.match(html, /id="screen-rawinput"[\s\S]*id="screen-rawinput-fix"[^>]*>Fix Raw Input in options\.txt</);
  assert.match(app, /post\('\/api\/models\/warmstart'/);
  assert.match(app, /post\('\/api\/screen\/rawinput\/fix'/);
  assert.match(app, /\/api\/models\/tuning-diff\?a=/);
  assert.match(app, /renderTuningDiff\(pick\)/);
});
