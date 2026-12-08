'use strict';
// "Frozen 1v1" fixes around the gate: the reward guardrails (crosshair lock 3.0 / round, looking away -0.04 at 40 degrees with
// the legacy migration), the poisoned-tuning banner + 1-click Restore Best Optimization, League Mix auto-activation and the
// Tale of the Tape per-fighter root cause with Apply Fix. Temp folders only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Viewer, leagueMixAutoReason, LEAGUE_MIX_AUTO } = require('../../bot/viewer');
const { Models } = require('../../bot/models');
const { Coach, tapeDiagnosis } = require('../../bot/coach');
const { TapeTracker } = require('../../bot/tape');
const { DEFAULT_REWARDS, POISON_RULES, poisonedRewards, RELENTLESS_RUSH } = require('../../bot/rewards');
const { migrateLegacyRewards, CANONICAL_REWARDS } = require('../../bot/defaults');
const combat = require('../../bot/combat');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG = path.join(ROOT, 'config');
const DEF = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));
const RW = JSON.parse(fs.readFileSync(path.join(CONFIG, 'rewards.default.json'), 'utf8'));

test('Best Optimization: looking away -0.04 at 40 degrees, crosshair lock 0.04, empty jump -0.02, 37 keys; old defaults migrate', () => {
  assert.strictEqual(Object.keys(RW).length, 37);
  assert.deepStrictEqual([RW.facing_away_per_tick, RW.facing_away_angle_deg, RW.crosshair_lock_per_tick, RW.empty_jump_penalty, RW.on_target_hit_bonus, RW.missed_swing_penalty, RW.early_swing_penalty],
    [-0.04, 40, 0.04, -0.02, 0.85, -0.12, -0.15]);
  assert.deepStrictEqual(CANONICAL_REWARDS, RW, 'the built-in copy in bot/defaults.js matches');
  assert.strictEqual(RELENTLESS_RUSH.rewards.facing_away_angle_deg, 40);
  const local = { ...RW, facing_away_per_tick: -0.05, facing_away_angle_deg: 25 };
  assert.strictEqual(migrateLegacyRewards(local), 2);
  assert.deepStrictEqual([local.facing_away_per_tick, local.facing_away_angle_deg], [-0.04, 40], 'the old shipped values move to the new ones');
  const tuned = { ...RW, facing_away_per_tick: -0.07, facing_away_angle_deg: 33 };
  assert.strictEqual(migrateLegacyRewards(tuned), 0, 'hand-tuned values are kept');
  const pinned = { ...RW, facing_away_angle_deg: 25 };
  migrateLegacyRewards(pinned, RW, { facing_away_angle_deg: 25 });
  assert.strictEqual(pinned.facing_away_angle_deg, 25, 'a coach-pinned value stays');
  const src = fs.readFileSync(path.join(ROOT, 'rl', 'rewards.py'), 'utf8');
  assert.match(src, /CROSSHAIR_LOCK_CAP = 3\.0/);
  assert.match(src, /MUTUAL_RANGE = 4\.2\nMUTUAL_GRACE_TICKS = 50\nMUTUAL_STEP = 0\.02/);
});

test('poisoned tuning: empty_jump_penalty < -0.15, crosshair_lock_per_tick > 0.06 or facing_away_angle_deg < 30', () => {
  assert.deepStrictEqual(POISON_RULES.map((r) => [r.key, r.op, r.limit]), [['empty_jump_penalty', '<', -0.15], ['crosshair_lock_per_tick', '>', 0.06], ['facing_away_angle_deg', '<', 30]]);
  assert.deepStrictEqual(poisonedRewards(RW), [], 'Best Optimization is never poisoned');
  assert.deepStrictEqual(poisonedRewards({ ...RW, empty_jump_penalty: -0.15, crosshair_lock_per_tick: 0.06, facing_away_angle_deg: 30 }), [], 'the limits themselves are fine');
  const bad = poisonedRewards({ ...RW, empty_jump_penalty: -0.3, crosshair_lock_per_tick: 0.1, facing_away_angle_deg: 25 });
  assert.deepStrictEqual(bad.map((b) => b.key), ['empty_jump_penalty', 'crosshair_lock_per_tick', 'facing_away_angle_deg']);
  assert.strictEqual(bad[0].value, -0.3);
});

const tmpViewer = (rewards = RW, settings = DEF) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-unfreeze-'));
  const settingsFile = path.join(dir, 'settings.json');
  const rewardsFile = path.join(dir, 'rewards.json');
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
  fs.writeFileSync(rewardsFile, JSON.stringify(rewards));
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), path.join(dir, 'settings.default.json'));
  fs.copyFileSync(path.join(CONFIG, 'rewards.default.json'), path.join(dir, 'rewards.default.json'));
  fs.mkdirSync(path.join(dir, 'models'));
  const pushed = [];
  const reports = [];
  const manager = { mode: 'selfplay', arenas: [], coach: new Coach(), push: (m) => (pushed.push(m), true), report: (t, l) => reports.push([l, t]) };
  const cfg = { ...JSON.parse(JSON.stringify(settings)), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const v = new Viewer(cfg, manager, { settingsFile, rewardsFile, share: { pinHint: null }, access: { pin: '0000' }, models: new Models(cfg, path.join(dir, 'models')) });
  return { dir, v, pushed, reports, settingsFile, rewardsFile, manager, cfg };
};

test('the banner sits in Control Hub > Tuning and on the training bar (never over the arena) and restores Best Optimization', async () => {
  const html = require('../../bot/ui/page');
  const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
  for (const id of ['poison-warn', 'poison-bar']) {
    const m = new RegExp(`<p id="${id}" class="poison-warn" role="alert" hidden>.*?Custom rewards may freeze 1v1 combat</b> &mdash; Reset to Best Optimization.*?class="primary poison-fix"[^>]*>Restore Best Optimization</button>`, 's');
    assert.match(html, m, id);
  }
  const stage = html.indexOf('id="stage-area"');
  assert.ok(stage > 0 && html.indexOf('id="poison-bar"') < stage, 'the training-bar banner is docked above the stage, not inside it');
  const tuning = html.indexOf('data-pane="tuning"');
  assert.ok(html.indexOf('id="poison-warn"') > tuning, 'the second banner lives in the Tuning pane');
  assert.match(app, /poisonRules = Array\.isArray\(rw\.poison_rules\)/);
  assert.match(app, /await applyBest\(b\.closest\('#poison-bar'\) \? 'quick-status' : 'rewards-status'\)/, 'one click = POST /api/tuning/best');
  const { dir, v, rewardsFile } = tmpViewer({ ...RW, empty_jump_penalty: -0.4, facing_away_angle_deg: 20 });
  try {
    const before = await new Promise((resolve, reject) => {
      const res = { writeHead() { return res; }, end: (b) => resolve(JSON.parse(String(b))), setHeader() {} };
      Promise.resolve(v._handle({ method: 'GET', url: '/api/rewards', headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } }, res)).catch(reject);
    });
    assert.deepStrictEqual(before.poisoned.map((p) => p.key), ['empty_jump_penalty', 'facing_away_angle_deg'], 'GET /api/rewards lists what is poisoned');
    assert.strictEqual(before.poison_rules.length, 3);
    const r = await v._post('/api/tuning/best', {}, {});
    assert.ok(r);
    const after = JSON.parse(fs.readFileSync(rewardsFile, 'utf8'));
    assert.deepStrictEqual(poisonedRewards(after), [], 'Restore Best Optimization clears the banner');
    assert.deepStrictEqual(after, RW);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('League Mix switches itself on at LEARN 4/6 (Stage Auto) or past 100,000 steps, unless you turned it off this session', async () => {
  assert.deepStrictEqual(LEAGUE_MIX_AUTO, { stage: 4, steps: 100000 });
  assert.strictEqual(leagueMixAutoReason({ curriculum: { index: 4, auto: true } }), 'stage');
  assert.strictEqual(leagueMixAutoReason({ curriculum: { index: 4, auto: false }, timesteps: 5000 }), null, 'a pinned stage alone does not');
  assert.strictEqual(leagueMixAutoReason({ curriculum: { index: 3, auto: true }, timesteps: 100001 }), 'steps');
  assert.strictEqual(leagueMixAutoReason({ timesteps: 100000 }), null);
  assert.strictEqual(leagueMixAutoReason({ mix: true, timesteps: 9e6 }), null, 'already on');
  assert.strictEqual(leagueMixAutoReason({ userOff: true, curriculum: { index: 6, auto: true } }), null, 'your Off wins');
  const { dir, v, pushed, reports, settingsFile } = tmpViewer();
  try {
    v.setInfo({ type: 'hud', curriculum: { index: 2, auto: true }, timesteps: 4000 });
    assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).league.mix, false);
    v.setInfo({ type: 'hud', curriculum: { index: 4, auto: true }, timesteps: 60000 });
    assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).league.mix, true, 'saved');
    assert.strictEqual(v.cfg.league.mix, true);
    assert.deepStrictEqual(pushed.pop(), { type: 'settings', source: 'league_mix_auto' }, 'a running trainer picks it up');
    assert.strictEqual(reports.at(-1)[0], 'ok');
    assert.match(reports.at(-1)[1], /35 %.*0-60 ms/);
    await v._post('/api/league/mix', { enabled: false }, {});
    v.setInfo({ type: 'hud', curriculum: { index: 6, auto: true }, timesteps: 900000 });
    assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).league.mix, false, 'stays off for the session');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const py = fs.readFileSync(path.join(ROOT, 'rl', 'league.py'), 'utf8');
  assert.match(py, /MIX_CHECKPOINT_SHARE = 0\.35\nMIX_LATENCY_MS = 60/);
  assert.match(fs.readFileSync(path.join(ROOT, 'rl', 'train.py'), 'utf8'), /"timesteps": int\(self\.model\.num_timesteps\)/);
});

const row = (o) => ({ side: 'red', label: 'Red', swings: 0, hits: 0, hit_pct: null, held_off_aim: 0, held_reach: 0, held_charging: 0, close_off_aim: 0, immune: 0, ...o });
const ctxOf = (rewards = RW, cmb = {}) => {
  const best = { rewards: RW, combat: combat.bestCombat(CONFIG) };
  return { rewards, combat: { ...best.combat, ...cmb }, best, poisoned: poisonedRewards(rewards) };
};

test('Tale of the Tape diagnosis: one line per fighter, Apply Fix only for a tuning mismatch', () => {
  const close = tapeDiagnosis(row({ held_off_aim: 40, close_off_aim: 35 }), ctxOf());
  assert.strictEqual(close.text, '0 swings: off-cone close strafe');
  assert.strictEqual(close.fix, null, 'at Best Optimization there is nothing to restore');
  const narrow = tapeDiagnosis(row({ held_off_aim: 40, close_off_aim: 35 }), ctxOf(RW, { 'combat.swing_aim_cone_deg': 12 }));
  assert.deepStrictEqual(narrow.fix.settings, { combat: { swing_aim_cone_deg: 20 } }, 'a narrowed cone is the mismatch');
  assert.strictEqual(tapeDiagnosis(row({ held_off_aim: 40, close_off_aim: 5 }), ctxOf()).code, 'off_cone');
  assert.strictEqual(tapeDiagnosis(row({ held_reach: 30 }), ctxOf()).text, '0 swings: never inside swing reach');
  const charge = tapeDiagnosis(row({ held_charging: 30 }), ctxOf(RW, { 'combat.min_attack_charge': 0.98 }));
  assert.strictEqual(charge.code, 'charge_hold');
  assert.deepStrictEqual(charge.fix.settings, { combat: { min_attack_charge: 0.9 } });
  assert.strictEqual(tapeDiagnosis(row({}), ctxOf()).code, 'passive');
  const hurt = tapeDiagnosis(row({ swings: 30, hits: 4, hit_pct: 13.3, immune: 12 }), ctxOf());
  assert.strictEqual(hurt.text, 'Low Hit %: swinging into hurtTime');
  assert.strictEqual(tapeDiagnosis(row({ swings: 30, hits: 4, hit_pct: 13.3, immune: 1 }), ctxOf()).code, 'missing');
  const stall = tapeDiagnosis(row({ held_off_aim: 9 }), ctxOf({ ...RW, empty_jump_penalty: -0.4 }));
  assert.strictEqual(stall.text, 'Reward stall: Custom tuning overrides Best Optimization');
  assert.deepStrictEqual(stall.fix.rewards, { empty_jump_penalty: -0.02 });
  assert.strictEqual(tapeDiagnosis(row({ swings: 30, hits: 20, hit_pct: 66.7 }), ctxOf()), null, 'a healthy fighter gets no line');
});

test('TapeTracker counts the held clicks behind the diagnosis; POST /api/tape/fix restores the mismatch', async () => {
  const t = new TapeTracker();
  t.start('match', { red: { brain: 'a', label: 'a' }, blue: { brain: 'b', label: 'b' } });
  const step = (redEv, blueEv, done = false) => t.feed([{ ready: true, done, winner: done ? 'blue' : null, red: [{ events: redEv }], blue: [{ events: blueEv }] }]);
  for (let k = 0; k < 30; k++) step({ held: 'off_aim', dist: 1.2 }, { swing: k % 4 === 0, hit: k % 4 === 0 });
  step({ held: 'charging', dist: 1.0 }, { swing: true, hit: true }, true);
  const card = t.finish();
  const red = card.sides[0];
  assert.deepStrictEqual([red.swings, red.held_off_aim, red.close_off_aim, red.held_charging], [0, 30, 30, 1]);
  const { dir, v, settingsFile, cfg, pushed } = tmpViewer(RW, { ...DEF, combat: { ...DEF.combat, swing_aim_cone_deg: 12 } });
  try {
    v.tape = t;
    const shown = v.tapeCard();
    assert.strictEqual(shown.sides[0].diag.text, '0 swings: off-cone close strafe');
    assert.ok(shown.sides[0].diag.fix, 'Apply Fix is offered');
    assert.strictEqual(shown.sides[1].diag, null);
    assert.strictEqual(v.tapeCard().sides[0].diag, shown.sides[0].diag, 'memoised per card + tuning state');
    const r = await v._post('/api/tape/fix', { side: 'red' }, {});
    assert.match(r.message, /off-cone close strafe: Best Optimization values restored in config\/settings\.json/);
    assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).combat.swing_aim_cone_deg, 20);
    assert.strictEqual(cfg.combat.swing_aim_cone_deg, 20, 'applied live');
    assert.deepStrictEqual(pushed.pop(), { type: 'settings', source: 'tape' });
    await assert.rejects(v._post('/api/tape/fix', { side: 'red' }, {}), /nothing to apply/);
    await assert.rejects(v._post('/api/tape/fix', { side: 'green' }, {}), /nothing was changed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const page = require('../../bot/ui/page');
  assert.match(page, /<div id="tape-diag" class="tape-diag" aria-label="Diagnosis" hidden><\/div>/);
  const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(app, /post\('\/api\/tape\/fix', \{ side: b\.dataset\.side \}\)/);
  assert.match(app, /r\.diag\.fix \? `<button type="button" class="primary tape-fix"/);
});

test('DEFAULT_REWARDS (Node) equals the shipped file', () => {
  assert.deepStrictEqual(DEFAULT_REWARDS, RW);
});
