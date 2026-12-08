'use strict';
// Category Reward Freeze Switches (config/settings.json rewards_enabled), the "?" help popover data on every Tuning slider and
// the Relentless Rush one-click preset + the migration of unmodified legacy defaults. Temp folders only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG = path.join(ROOT, 'config');
const rewards = require('../../bot/rewards');
const combat = require('../../bot/combat');
const { REWARD_HELP, COMBAT_HELP } = require('../../bot/reward_help');
const { migrateLegacyRewards, migrateLegacySettings, CANONICAL_REWARDS, CANONICAL_SETTINGS } = require('../../bot/defaults');
const { Viewer } = require('../../bot/viewer');
const { Models } = require('../../bot/models');
const { SkillStore } = require('../../bot/skills');
const PAGE = require('../../bot/ui/page');
const STYLE = require('../../bot/ui/style');
const APP = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');

const py = process.platform === 'win32' ? 'python' : 'python3';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-cats-'));
  const cfgDir = path.join(dir, 'config');
  fs.mkdirSync(cfgDir);
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(CONFIG, f), path.join(cfgDir, f));
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), path.join(cfgDir, 'settings.json'));
  fs.copyFileSync(path.join(CONFIG, 'rewards.default.json'), path.join(cfgDir, 'rewards.json'));
  fs.mkdirSync(path.join(dir, 'models'));
  const models = new Models({}, path.join(dir, 'models'));
  const pushed = [];
  const manager = { push: (m) => (pushed.push(m), true), arenas: [], setKit() {} };
  const settingsFile = path.join(cfgDir, 'settings.json');
  const rewardsFile = path.join(cfgDir, 'rewards.json');
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile)), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { models, rewardsFile, settingsFile, skills: new SkillStore({ settingsFile, models }), share: { pinHint: null }, access: { pin: '0000' } });
  return { dir, viewer, pushed, settingsFile, rewardsFile, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('5 categories hold all 37 reward keys exactly once, default on, and Python mirrors them', () => {
  const all = Object.values(rewards.REWARD_CATEGORIES).flatMap((c) => c.keys);
  assert.strictEqual(all.length, 37);
  assert.deepStrictEqual([...new Set(all)].sort(), Object.keys(rewards.DEFAULT_REWARDS).sort());
  assert.deepStrictEqual(Object.keys(rewards.REWARD_CATEGORIES), ['aim_crosshair', 'melee_combos', 'movement_spacing', 'shields_utility', 'survival_match']);
  assert.deepStrictEqual(rewards.REWARD_CATEGORIES.survival_match.keys, ['kill_win', 'death_loss', 'damage_taken', 'ring_out_penalty', 'outnumbered_retreat_bonus']);
  assert.deepStrictEqual(CANONICAL_SETTINGS.rewards_enabled, { aim_crosshair: true, melee_combos: true, movement_spacing: true, shields_utility: true, survival_match: true });
  const r = spawnSync(py, ['-B', '-c', 'import json; from rl.skills import REWARD_CATEGORIES as C; print(json.dumps({k: list(v) for k, v in C.items()}))'], { cwd: ROOT, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout), Object.fromEntries(Object.entries(rewards.REWARD_CATEGORIES).map(([k, c]) => [k, c.keys])));
});

test('categoryBlocked / mergeCategories: only an explicit false freezes; bad input is refused', () => {
  assert.strictEqual(rewards.categoryBlocked(undefined).size, 0);
  assert.strictEqual(rewards.categoryBlocked({ survival_match: 'no' }).size, 0, 'anything but false is on');
  assert.deepStrictEqual([...rewards.categoryBlocked({ aim_crosshair: false })].sort(), ['close_engagement_bonus', 'crosshair_lock_per_tick', 'facing_away_angle_deg', 'facing_away_per_tick', 'on_target_hit_bonus']);
  assert.deepStrictEqual(rewards.mergeCategories({}, { survival_match: false }).survival_match, false);
  assert.throws(() => rewards.mergeCategories({}, { nope: false }), /unknown reward category/);
  assert.throws(() => rewards.mergeCategories({}, { melee_combos: 0 }), /true or false/);
  assert.throws(() => rewards.mergeCategories({}, []), /JSON object/);
});

test('rewardFlashes: a frozen category shows no flash, damage_taken included', () => {
  const ev = { hit: true, combo: 2, damage_taken: 2, win: true };
  const on = rewards.rewardFlashes(ev, rewards.DEFAULT_REWARDS, new Set()).map((f) => f.label);
  assert.deepStrictEqual(on.sort(), ['COMBO x2', 'HIT', 'HURT', 'WIN']);
  const surv = rewards.rewardFlashes(ev, rewards.DEFAULT_REWARDS, rewards.categoryBlocked({ survival_match: false })).map((f) => f.label);
  assert.deepStrictEqual(surv.sort(), ['COMBO x2', 'HIT'], 'HURT and WIN are frozen');
  const melee = rewards.rewardFlashes(ev, rewards.DEFAULT_REWARDS, rewards.categoryBlocked({ melee_combos: false })).map((f) => f.label);
  assert.deepStrictEqual(melee.sort(), ['HURT', 'WIN']);
});

test('POST /api/rewards/categories toggles each category, saves settings.json, keeps rewards.json, pushes settings', async () => {
  const s = setup();
  try {
    const before = fs.readFileSync(s.rewardsFile, 'utf8');
    for (const id of rewards.CATEGORY_IDS) {
      const r = await s.viewer._post('/api/rewards/categories', { [id]: false }, {});
      assert.strictEqual(r.enabled[id], false, id);
      assert.ok(r.frozen.includes(id));
      assert.strictEqual(JSON.parse(fs.readFileSync(s.settingsFile, 'utf8')).rewards_enabled[id], false);
      assert.match(r.message, /Frozen/);
      assert.deepStrictEqual(s.pushed.pop(), { type: 'settings', source: 'dashboard' });
      for (const k of rewards.REWARD_CATEGORIES[id].keys) assert.ok(s.viewer.skills.blocked().has(k), `${k} blocked for flashes`);
      const back = await s.viewer._post('/api/rewards/categories', { [id]: true }, {});
      assert.strictEqual(back.enabled[id], true);
    }
    const off = await s.viewer._post('/api/rewards/categories', { survival_match: false }, {});
    assert.strictEqual(off.survival_off, true, 'the amber warning badge is driven by this');
    assert.strictEqual(fs.readFileSync(s.rewardsFile, 'utf8'), before, 'slider values in rewards.json are never touched');
    await assert.rejects(s.viewer._post('/api/rewards/categories', { bogus: true }, {}), /unknown reward category/);
  } finally {
    s.cleanup();
  }
});

test('every one of the 37 reward sliders and every combat slider has the four ? help fields', () => {
  assert.strictEqual(Object.keys(REWARD_HELP).length, 37);
  for (const [k, m] of Object.entries(rewards.REWARD_META)) {
    for (const f of ['description', 'recommended', 'tooLow', 'tooHigh']) assert.ok(m.help && typeof m.help[f] === 'string' && m.help[f].length > 10, `${k}.${f}`);
  }
  for (const [k, spec] of Object.entries(combat.SPEC)) {
    assert.ok(COMBAT_HELP[k], `combat help for ${k}`);
    for (const f of ['description', 'recommended', 'tooLow', 'tooHigh']) assert.ok(spec.help[f] && spec.help[f].length > 3, `${k}.${f}`);
  }
});

test('the ? popover: >= 24 px touch target, aria-label, hover / focus / tap, Escape and outside tap close it, viewport clamp', () => {
  assert.match(STYLE, /\.help-q \{[^}]*min-width: 24px;[^}]*min-height: 24px;/);
  assert.match(STYLE, /\.help-pop \{[^}]*position: fixed;/);
  assert.match(APP, /setAttribute\('aria-label', `Help: \$\{title\}`\)/);
  for (const ev of ['mouseenter', 'focus', 'click', 'blur', 'mouseleave']) assert.match(APP, new RegExp(`addEventListener\\('${ev}'`));
  assert.match(APP, /e\.key !== 'Escape' \|\| !help\.btn/);
  assert.match(APP, /if \(help\.pinned && !helpPop\.contains\(e\.target\)\) hideHelp\(\)/, 'a tap outside closes it');
  assert.match(APP, /Math\.max\(8, Math\.min\(r\.left \+ r\.width \/ 2 - w \/ 2, vw - w - 8\)\)/, 'clamped to the viewport');
  for (const f of ["'What it does'", "'Recommended'", "'If too low'", "'If too high'"]) assert.ok(APP.includes(f), f);
  for (const id of ['reward-cats', 'cat-warning', 'btn-rush', 'rush-opt']) assert.match(PAGE, new RegExp(`id="${id}"`), id);
  assert.match(PAGE, /Survival &amp; Match is OFF/);
});

test('Relentless Rush: one click lays the 18 calibrated values over the current tuning (other values kept)', async () => {
  const s = setup();
  try {
    const custom = { ...JSON.parse(fs.readFileSync(s.rewardsFile, 'utf8')), hit_landed: 1.0, kill_win: 20, spacing_min: 1.5, spacing_max: 2.0 };
    fs.writeFileSync(s.rewardsFile, JSON.stringify(custom));
    const r = await s.viewer._post('/api/tuning/rush', {}, {});
    assert.strictEqual(r.preset, 'relentless_rush');
    const rw = JSON.parse(fs.readFileSync(s.rewardsFile, 'utf8'));
    for (const [k, v] of Object.entries(rewards.RELENTLESS_RUSH.rewards)) assert.strictEqual(rw[k], v, k);
    assert.strictEqual(rw.kill_win, 20, 'a value Rush does not set is kept');
    const st = JSON.parse(fs.readFileSync(s.settingsFile, 'utf8'));
    assert.deepStrictEqual([st.combat.smart_swing_gate, st.combat.max_swing_reach, st.combat.swing_aim_cone_deg, st.combat.min_attack_charge, st.combat.crit_timing_assist], [true, 3.15, 20, 0.9, false]);
    assert.ok(s.pushed.some((m) => m.type === 'settings'));
    assert.match(APP, /post\('\/api\/tuning\/rush'/);
  } finally {
    s.cleanup();
  }
});

test('legacy defaults migrate only while unmodified; ordered pairs never invert', () => {
  const old = { ...CANONICAL_REWARDS, hit_landed: 1.3, forward_pressure_bonus: 0.45, close_engagement_bonus: 0.03, missed_swing_penalty: -0.18, early_swing_penalty: -0.28, spacing_min: 2.75, spacing_max: 3.15 };
  assert.strictEqual(migrateLegacyRewards(old), 7);
  for (const [k, v] of Object.entries(rewards.RELENTLESS_RUSH.rewards)) assert.strictEqual(old[k], v, k);
  const tuned = { ...CANONICAL_REWARDS, hit_landed: 2.2, spacing_min: 3.0, spacing_max: 3.15, missed_swing_penalty: -0.18, early_swing_penalty: -0.02 };
  migrateLegacyRewards(tuned);
  assert.strictEqual(tuned.hit_landed, 2.2, 'a tuned value is kept');
  assert.deepStrictEqual([tuned.spacing_min, tuned.spacing_max], [3.0, 3.15], 'moving spacing_max to 2.95 would put it below a tuned spacing_min 3.0');
  assert.deepStrictEqual([tuned.missed_swing_penalty, tuned.early_swing_penalty], [-0.18, -0.02], 'missed -0.05 would no longer be milder than a tuned early -0.02');
  const s = { combat: { max_swing_reach: 3.35, swing_aim_cone_deg: 40, min_attack_charge: 0.9 } };
  migrateLegacySettings(s);
  assert.deepStrictEqual(s.combat, { max_swing_reach: 3.15, swing_aim_cone_deg: 40, min_attack_charge: 0.9 });
  // Anti-Miss Calibration: the unmodified Relentless Rush gate 3.65 / 52 / 0.85 and crit_assist true move to 3.15 / 20 / 0.90 / off
  const rush = { combat: { max_swing_reach: 3.65, swing_aim_cone_deg: 52, min_attack_charge: 0.85, crit_assist: true } };
  migrateLegacySettings(rush);
  assert.deepStrictEqual(rush.combat, { max_swing_reach: 3.15, swing_aim_cone_deg: 20, min_attack_charge: 0.9 }, 'crit_assist dropped: mergeMissing adds crit_timing_assist false');
  const mine = { combat: { max_swing_reach: 3.4, swing_aim_cone_deg: 30, crit_assist: false } };
  migrateLegacySettings(mine);
  assert.deepStrictEqual(mine.combat, { max_swing_reach: 3.4, swing_aim_cone_deg: 30, crit_timing_assist: false }, 'tuned values are kept, a tuned crit_assist moves');
  const prev = { ...CANONICAL_REWARDS, missed_swing_penalty: -0.05, early_swing_penalty: -0.1, facing_away_angle_deg: 45, empty_jump_penalty: -0.1, falling_crit_bonus: 1.8, jump_reset_bonus: 0.5 };
  assert.strictEqual(migrateLegacyRewards(prev), 6);
  assert.deepStrictEqual(prev, { ...CANONICAL_REWARDS });
});
