'use strict';
// "Best Optimization (Recommended)": the shipped defaults ARE the tuned 1.21.11 PvP values, every in-code fallback agrees,
// the one-click restore saves them all (kit kept), every reward preset is exploit-free, and the 1v1 Match dropdowns are
// never blank. Also: one mode switcher (top bar), no Deploy tab, Brains only in Control Hub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG = path.join(ROOT, 'config');
const PAGE = require('../../bot/ui/page');
const APP = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
const STYLE = require('../../bot/ui/style');
const combat = require('../../bot/combat');
const { REWARD_PRESETS, REWARD_META, REWARD_GROUPS, DEFAULT_REWARDS } = require('../../bot/rewards');
const { CANONICAL_SETTINGS, CANONICAL_REWARDS } = require('../../bot/defaults');
const { matchPicks, BASELINES } = require('../../bot/viewer');

const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(...p), 'utf8'));

// The tuned values, written out once so a silent change to a default file fails here.
const BEST_REWARDS = {
  hit_landed: 1.6, sprint_crit_bonus: 2, falling_crit_bonus: 1, w_tap_combo_bonus: 1.1, combo_2_bonus: 0.85, combo_3_bonus: 1.35, combo_4_bonus: 1.85,
  forward_pressure_bonus: 0.8, jump_reset_bonus: 0.75, hit_select_bonus: 0.5, strafe_switch_bonus: 0.05,
  shield_disable_bonus: 1.8, shield_block_bonus: 0.3, wind_charge_play_bonus: 0.5, pearl_play_bonus: 1.3, cobweb_trap_bonus: 0.6, bow_hit_bonus: 1,
  smart_heal_bonus: 0.8, wasted_heal_penalty: -0.5, outnumbered_retreat_bonus: 0.1, kill_win: 15, death_loss: -10, damage_taken: -0.8,
  ring_out_penalty: -22, missed_swing_penalty: -0.12, early_swing_penalty: -0.15, empty_jump_penalty: -0.02, passive_stall_per_s: -0.15,
  optimal_spacing_per_tick: 0.03, close_engagement_bonus: 0.06, crosshair_lock_per_tick: 0.04, on_target_hit_bonus: 0.85,
  facing_away_per_tick: -0.04, spacing_min: 2.35, spacing_max: 2.95, facing_away_angle_deg: 40, stall_grace_s: 2.5,
};
const N_REWARDS = 37;
const BEST_COMBAT = {
  'combat.min_attack_cooldown': 0.9, 'combat.smart_swing_gate': true, 'combat.max_swing_reach': 3.15, 'combat.min_attack_charge': 0.9,
  'combat.swing_aim_cone_deg': 20, 'combat.sprint_reset': 'wtap', 'combat.sprint_reset_ticks': 1, 'combat.crit_timing_assist': false, 'combat.auto_axe': true,
  'combat.axe_cooldown_ticks': 22.22, 'combat.heal_threshold_hp': 12, reaction_delay_ticks: 1, 'combat.simulated_ping_ms': 0, humanize_aim: true, 'episode.max_steps': 2400,
  'episode.stalemate_s': 15, 'aim.sensitivity': 0.65, 'aim.acceleration': 0.8, 'aim.max_yaw_snap_deg': 50, 'aim.max_pitch_snap_deg': 35,
};

test('the shipped defaults are the Best Optimization values (file, built-in copy and every preset list agree)', () => {
  assert.deepStrictEqual(readJson(CONFIG, 'rewards.default.json'), BEST_REWARDS);
  assert.deepStrictEqual(CANONICAL_REWARDS, BEST_REWARDS);
  assert.deepStrictEqual(DEFAULT_REWARDS, BEST_REWARDS);
  assert.strictEqual(Object.keys(BEST_REWARDS).length, N_REWARDS);
  assert.deepStrictEqual(combat.bestCombat(CONFIG), BEST_COMBAT);
  assert.deepStrictEqual(combat.BEST_KEYS, Object.keys(BEST_COMBAT), 'every tunable but the kit');
  const s = readJson(CONFIG, 'settings.default.json');
  assert.deepStrictEqual(s, CANONICAL_SETTINGS);
  assert.strictEqual(s.combat.sword_cooldown_ticks, 12.5, 'vanilla sword: 1.6 attacks/s');
  assert.strictEqual(s.combat.axe_cooldown_ticks, 22.22, 'vanilla iron axe: 0.9 attacks/s = 20 / 0.9 ticks');
  assert.strictEqual(s.kit.preset, 'utility');
  assert.strictEqual(s.parallel_arenas, 20);
  // Anti-Miss Calibration (Relentless Rush): a clean miss -0.12, spam-clicking -0.15 (always worse), 40 degree facing line at -0.04,
  // crosshair lock 0.04 / tick and on-target hits 0.85; gate 3.15 blocks / 20 degrees / 0.90 charge, crit timing assist off
  assert.deepStrictEqual([BEST_REWARDS.optimal_spacing_per_tick, BEST_REWARDS.missed_swing_penalty, BEST_REWARDS.facing_away_per_tick, BEST_REWARDS.early_swing_penalty], [0.03, -0.12, -0.04, -0.15]);
  assert.deepStrictEqual([BEST_REWARDS.facing_away_angle_deg, BEST_REWARDS.empty_jump_penalty, BEST_REWARDS.falling_crit_bonus, BEST_REWARDS.jump_reset_bonus, BEST_REWARDS.crosshair_lock_per_tick, BEST_REWARDS.on_target_hit_bonus], [40, -0.02, 1, 0.75, 0.04, 0.85]);
  assert.deepStrictEqual([BEST_COMBAT['combat.max_swing_reach'], BEST_COMBAT['combat.swing_aim_cone_deg'], BEST_COMBAT['combat.min_attack_charge'], BEST_COMBAT['combat.crit_timing_assist']], [3.15, 20, 0.9, false]);
  // relentless continuous pressure: the combo chain, pressure, close engagement and the 2.35-2.95 band
  assert.deepStrictEqual([BEST_REWARDS.combo_2_bonus, BEST_REWARDS.combo_3_bonus, BEST_REWARDS.combo_4_bonus, BEST_REWARDS.forward_pressure_bonus, BEST_REWARDS.close_engagement_bonus], [0.85, 1.35, 1.85, 0.8, 0.06]);
  assert.deepStrictEqual([BEST_REWARDS.hit_landed, BEST_REWARDS.spacing_min, BEST_REWARDS.spacing_max], [1.6, 2.35, 2.95]);
  // Relentless Rush (POST /api/tuning/rush) = exactly these shipped values
  const { RELENTLESS_RUSH } = require('../../bot/rewards');
  for (const [k, v] of Object.entries(RELENTLESS_RUSH.rewards)) assert.strictEqual(BEST_REWARDS[k], v, `rush ${k}`);
  for (const [k, v] of Object.entries(RELENTLESS_RUSH.combat)) assert.strictEqual(BEST_COMBAT[k], v, `rush ${k}`);
  assert.deepStrictEqual([BEST_REWARDS.empty_jump_penalty, BEST_REWARDS.passive_stall_per_s, BEST_REWARDS.stall_grace_s], [-0.02, -0.15, 2.5]);
  // Snappy is the recommended aim preset and equals the Best aim values
  const snappy = combat.AIM_PRESETS.snappy;
  assert.match(snappy.label, /Recommended/);
  for (const [k, v] of Object.entries(snappy.values)) assert.strictEqual(BEST_COMBAT[k], v, k);
  for (const k of Object.keys(combat.SPEC)) assert.ok(combat.SPEC[k].about && combat.SPEC[k].about.length > 30, `${k} explains its value`);
});

test('every in-code fallback equals the Best Optimization value (a missing key never silently changes behaviour)', () => {
  const { MIN_SWING_CHARGE, isEarlySwing } = require('../../bot/mechanics');
  assert.strictEqual(MIN_SWING_CHARGE, 0.9);
  assert.strictEqual(isEarlySwing(0.89), true);
  assert.strictEqual(isEarlySwing(0.9), false);
  const { HumanAim } = require('../../bot/aim');
  const aim = new HumanAim({});
  assert.deepStrictEqual([aim.sens, aim.accel, aim.maxYaw], [0.65, 0.8, 50]);
  const py = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', 'from rl.config import DEFAULT_REACTION_DELAY_TICKS as d;print(d)'], { cwd: ROOT, encoding: 'utf8' });
  if (py.status === 0) assert.strictEqual(Number(py.stdout.trim()), BEST_COMBAT.reaction_delay_ticks);
  for (const f of ['env.py', 'match.py', 'play.py', 'train.py']) {
    const src = fs.readFileSync(path.join(ROOT, 'rl', f), 'utf8');
    assert.doesNotMatch(src, /get\("reaction_delay_ticks", 0\)/, `rl/${f} falls back to DEFAULT_REACTION_DELAY_TICKS`);
  }
  assert.match(fs.readFileSync(path.join(ROOT, 'bot', 'agent.js'), 'utf8'), /c\.min_attack_cooldown \?\? MIN_SWING_CHARGE/);
});

test('every reward preset is exploit-free: winning beats any farm, ringing out is no escape hatch, trades are fair', () => {
  assert.deepStrictEqual(Object.keys(REWARD_PRESETS), ['best', 'aggressive_combo', 'smart_tactical']);
  assert.strictEqual(REWARD_PRESETS.best.label, 'Best Optimization (Recommended)');
  for (const [id, { values: r }] of Object.entries(REWARD_PRESETS)) {
    assert.strictEqual(Object.keys(r).length, N_REWARDS, id);
    exploitFree(id, r);
  }
  const b = REWARD_PRESETS.best.values;
  assert.ok(b.hit_landed - 2 * Math.abs(b.damage_taken) <= 0, 'Best: losing a trade 1-for-2 never pays (Relentless Rush: exactly 0 before bonuses)');
  const { RELENTLESS_RUSH } = require('../../bot/rewards');
  exploitFree('relentless_rush', { ...DEFAULT_REWARDS, ...RELENTLESS_RUSH.rewards });
});

/** The exploit rules every reward set (presets and Pro Kit & Balance Presets) must keep. */
function exploitFree(id, r) {
  {
    for (const [k, v] of Object.entries(r)) assert.ok(v >= REWARD_META[k].min && v <= REWARD_META[k].max, `${id}.${k} within its slider`);
    assert.ok(r.ring_out_penalty <= r.death_loss, `${id}: falling out costs at least as much as dying`);
    assert.ok(r.kill_win > -r.death_loss * 0.5 && r.kill_win > 0, `${id}: a win is worth fighting for`);
    assert.ok(r.pearl_play_bonus + r.damage_taken > 0, `${id}: a good pearl pays more than its own 5 HP teleport damage`);
    assert.ok(r.hit_landed + r.damage_taken >= 0, `${id}: an even trade is not punished`);
    assert.ok(r.wind_charge_play_bonus * 16 < r.kill_win, `${id}: a full stack of wind charges never out-pays a win`);
    assert.ok(r.smart_heal_bonus * 9 < r.kill_win, `${id}: 3 potions + 6 golden apples never out-pay a win`);
    assert.ok(r.cobweb_trap_bonus * 8 < r.kill_win, `${id}: cobwebs never out-pay a win`);
    assert.ok(r.missed_swing_penalty < 0 && r.early_swing_penalty < r.missed_swing_penalty, `${id}: spam-clicking costs more than a clean miss`);
    assert.ok(r.close_engagement_bonus * 100 < r.kill_win / 2, `${id}: closing in (paid at most CLOSE_ENGAGE_TICKS = 100 calm ticks) never out-pays half a win`);
    assert.ok(r.spacing_min < r.spacing_max && r.spacing_max <= 3.3, `${id}: the spacing band is inside sword reach`);
    assert.ok(r.empty_jump_penalty < 0 && r.passive_stall_per_s < 0, `${id}: jumping for nothing and stalling cost something`);
    assert.ok(r.combo_2_bonus <= r.combo_3_bonus && r.combo_3_bonus <= r.combo_4_bonus, `${id}: longer combos pay more`);
    assert.ok(r.forward_pressure_bonus < r.hit_landed, `${id}: pressure never pays more than the hit it follows`);
    assert.ok(r.falling_crit_bonus <= r.sprint_crit_bonus + 0.5, `${id}: a plain falling crit is not worth much more than a sprint crit`);
    // a stall ends as a stalemate after at most 20 s (episode.stalemate_s of every preset): it must never cost more than dying,
    // or ending the round on purpose would look better (rl/rewards.py also caps it per round, like facing-away)
    assert.ok(-r.passive_stall_per_s * 20 < Math.abs(r.death_loss), `${id}: a full stall costs less than dying`);
  }
}

test('Pro Kit & Balance Presets: 6 formats, each the defaults + its overrides, exploit-free, with a kit that exists', () => {
  const { PRO_PRESETS, proPresetList, resolvePro } = require('../../bot/pro_presets');
  const { PRESETS } = require('../../bot/kit');
  assert.deepStrictEqual(Object.keys(PRO_PRESETS), ['sword_pure', 'axe_shield', 'uhc', 'smp', 'mace', 'potpvp']);
  assert.deepStrictEqual(proPresetList().map((p) => p.label), ['Sword Pure (Tournament)', 'Axe & Shield (1.21 Duel)', 'UHC / Diamond Classic', 'SMP / Utility Chaos', 'Mace & Wind Charge (Experimental)', 'PotPvP (Pots & Gapples)']);
  const defaults = { rewards: DEFAULT_REWARDS, combat: combat.bestCombat(CONFIG) };
  for (const id of Object.keys(PRO_PRESETS)) {
    const p = resolvePro(id, defaults);
    assert.strictEqual(Object.keys(p.rewards).length, N_REWARDS, id);
    for (const [k, v] of Object.entries(p.rewards)) assert.ok(v >= REWARD_META[k].min && v <= REWARD_META[k].max, `${id}.${k} within its slider`);
    exploitFree(id, p.rewards);
    assert.ok(PRESETS[p.combat['kit.preset']], `${id}: kit ${p.combat['kit.preset']}`);
    assert.doesNotThrow(() => combat.validateCombat(p.combat), id);
  }
  assert.strictEqual(resolvePro('axe_shield', defaults).combat['combat.axe_cooldown_ticks'], 22.22);
  assert.throws(() => resolvePro('nope', defaults), /unknown preset/);
});

test('reward profiles: every slider belongs to a listed profile; sword / axe / shield profiles name their skill', () => {
  const ids = REWARD_GROUPS.map((g) => g.id);
  assert.deepStrictEqual(ids.slice(0, 4), ['Outcome', 'Melee', 'Sword', 'Axe & Shield']);
  for (const p of ['Bow & Crossbow', 'Potions & Golden Apples', 'Pearls & Wind Charges', 'Cobwebs']) assert.ok(ids.includes(p), p);
  for (const [k, m] of Object.entries(REWARD_META)) assert.ok(ids.includes(m.group), `${k} -> ${m.group}`);
  for (const id of ids) assert.ok(Object.values(REWARD_META).some((m) => m.group === id), `${id} is not empty`);
  assert.strictEqual(REWARD_GROUPS.find((g) => g.id === 'Sword').skill, 'sword_pvp');
  assert.match(REWARD_GROUPS.find((g) => g.id === 'Axe & Shield').skill, /axe_pvp.*shield_pvp/);
});

/** A Viewer on scratch config / models folders (same code path as the HTTP API). */
function setup({ brains = [], active = null, pending = false, settings = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-best-'));
  const cfgDir = path.join(dir, 'config');
  fs.mkdirSync(cfgDir);
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(CONFIG, f), path.join(cfgDir, f));
  const settingsFile = path.join(cfgDir, 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({ ...readJson(CONFIG, 'settings.default.json'), ...settings }, null, 2));
  fs.copyFileSync(path.join(CONFIG, 'rewards.default.json'), path.join(cfgDir, 'rewards.json'));
  const modelsDir = path.join(dir, 'models');
  fs.mkdirSync(modelsDir);
  for (const n of brains) {
    fs.mkdirSync(path.join(modelsDir, n));
    fs.writeFileSync(path.join(modelsDir, n, 'weights.pt'), 'w');
    fs.writeFileSync(path.join(modelsDir, n, 'metadata.json'), JSON.stringify({ model_name: n, total_steps: 1000, elo: 1000 }));
  }
  if (active) fs.writeFileSync(path.join(modelsDir, '.active.json'), JSON.stringify(pending ? { active, new: true } : { active }));
  const { Viewer } = require('../../bot/viewer');
  const { Models } = require('../../bot/models');
  const { SkillStore } = require('../../bot/skills');
  const { Access } = require('../../bot/access');
  const models = new Models({}, modelsDir);
  const manager = { push: () => true, arenas: [], setKit() {}, currentArena: () => null, arenaCount: () => 0, kit: 'sword', mode: 'idle', paused: false, play: null, screen: null, serverReady: true, speed: 1, teamSize: 1, watchIndex: 0 };
  const cfg = { ...readJson(settingsFile), viewer: { enabled: true, port: 0, ws_port: 0, host: '127.0.0.1' } };
  const viewer = new Viewer(cfg, manager, { models, rewardsFile: path.join(cfgDir, 'rewards.json'), settingsFile, skills: new SkillStore({ settingsFile, models }), share: { pinHint: null, status: () => ({}), stop() {}, start: async () => {} }, access: new Access({ pin: '0000' }) });
  return { viewer, models, cfgDir, settingsFile, dir, close: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('POST /api/tuning/best restores and saves all 37 rewards + every combat / aim / round value in one click; the kit and other settings are kept', async () => {
  const s = setup();
  try {
    const post = (p, b) => s.viewer._post(p, b, {});
    await post('/api/tuning', {
      rewards: { hit_landed: 3, kill_win: 40, ring_out_penalty: -2, smart_heal_bonus: 2.5 },
      combat: { 'combat.min_attack_cooldown': 0.6, reaction_delay_ticks: 3, humanize_aim: false, 'episode.stalemate_s': 60, 'aim.sensitivity': 0.2, 'kit.preset': 'axe_shield' },
    });
    const before = readJson(s.settingsFile);
    assert.strictEqual(before.combat.min_attack_cooldown, 0.6);
    const r = await post('/api/tuning/best', {});
    assert.match(r.message, /Best Optimization applied and saved/);
    assert.deepStrictEqual(readJson(s.cfgDir, 'rewards.json'), BEST_REWARDS);
    const after = readJson(s.settingsFile);
    assert.deepStrictEqual(combat.readCombat(s.settingsFile), { ...BEST_COMBAT, 'kit.preset': 'axe_shield' }, 'the kit you train with is kept');
    for (const k of ['parallel_arenas', 'server', 'local_server', 'match', 'training', 'curriculum']) assert.deepStrictEqual(after[k], before[k], `${k} untouched`);
    assert.deepStrictEqual(r.best, BEST_COMBAT, 'the panel learns the Best values from the same answer');
    // applying it again is a no-op
    await post('/api/tuning/best', {});
    assert.deepStrictEqual(readJson(s.settingsFile), after);
  } finally {
    s.close();
  }
});

test('GET /api/combat and /api/rewards give the panel the Best values, the profiles and the presets', async () => {
  const s = setup();
  await s.viewer.start();
  try {
    const base = `http://127.0.0.1:${s.viewer.server.address().port}`;
    const cb = await (await fetch(`${base}/api/combat`)).json();
    assert.deepStrictEqual(cb.best, BEST_COMBAT);
    assert.deepStrictEqual(Object.keys(cb.presets), ['smooth', 'human', 'snappy']);
    const rw = await (await fetch(`${base}/api/rewards`)).json();
    assert.deepStrictEqual(rw.groups, REWARD_GROUPS);
    assert.deepStrictEqual(rw.presets.best.values, BEST_REWARDS);
  } finally {
    await s.viewer.stop();
    s.close();
  }
});

test('matchPicks: the saved choice while it exists, else valid defaults; never blank', () => {
  const list = (names, active) => ({ active, models: names.map((name) => ({ name })) });
  assert.deepStrictEqual(BASELINES, ['standing_dummy', 'random']);
  assert.deepStrictEqual(matchPicks(list([], 'default_brain'), { red_brain: '', blue_brain: 'standing_dummy' }), { red: 'random', blue: 'standing_dummy' }, 'fresh install: the active brain has no weights yet');
  assert.deepStrictEqual(matchPicks(list(['pro'], 'pro'), { red_brain: '', blue_brain: 'standing_dummy' }), { red: '', blue: 'standing_dummy' });
  assert.deepStrictEqual(matchPicks(list(['pro', 'old'], 'pro'), { red_brain: 'old', blue_brain: 'pro' }), { red: 'old', blue: 'pro' });
  assert.deepStrictEqual(matchPicks(list(['pro'], 'pro'), { red_brain: 'deleted', blue_brain: 'gone' }), { red: '', blue: 'standing_dummy' }, 'a deleted brain falls back');
  assert.deepStrictEqual(matchPicks(list(['a', 'b'], 'new_one'), { red_brain: '' }), { red: 'a', blue: 'standing_dummy' }, 'untrained active brain: a saved brain instead');
  assert.deepStrictEqual(matchPicks(list([], null), {}), { red: 'random', blue: 'standing_dummy' });
  assert.deepStrictEqual(matchPicks(list(['x'], 'x'), { red_brain: 'random', blue_brain: '  x ' }), { red: 'random', blue: 'x' });
});

test('GET /api/models always lists the active brain state, every saved brain, the baselines and valid match picks', async () => {
  for (const [opts, want] of [
    [{}, { red: 'random', blue: 'standing_dummy' }],
    [{ brains: ['alpha', 'beta'], active: 'beta' }, { red: '', blue: 'standing_dummy' }],
    [{ brains: ['alpha'], active: 'fresh_brain', pending: true }, { red: 'alpha', blue: 'standing_dummy' }], // newly initialized, not saved yet
    [{ brains: ['alpha'], active: 'alpha', settings: { match: { target: 'local', host: '', port: 25565, team_size: 1, red_brain: 'standing_dummy', blue_brain: 'alpha' } } }, { red: 'standing_dummy', blue: 'alpha' }],
  ]) {
    const s = setup(opts);
    await s.viewer.start();
    try {
      const d = await (await fetch(`http://127.0.0.1:${s.viewer.server.address().port}/api/models`)).json();
      assert.deepStrictEqual(d.baselines, ['standing_dummy', 'random']);
      assert.deepStrictEqual(d.models.map((m) => m.name).sort(), (opts.brains || []).slice().sort());
      assert.strictEqual(d.active_saved, d.models.some((m) => m.name === d.active));
      if (opts.pending) assert.deepStrictEqual([d.active, d.active_saved], ['fresh_brain', false], 'the newly initialized active brain is still reported');
      assert.deepStrictEqual(d.match_picks, want, JSON.stringify(opts));
    } finally {
      await s.viewer.stop();
      s.close();
    }
  }
});

test('a match with an untrained active brain is refused with a plain answer (not a crash in Python)', async () => {
  const s = setup();
  try {
    await assert.rejects(s.viewer._post('/api/start', { mode: 'match', target: 'local', team_size: 1, red_brain: '', blue_brain: 'standing_dummy' }, {}), /not trained yet/);
  } finally {
    s.close();
  }
});

test('page: one mode switcher, the 1v1 Match panel has pre-selected defaults, no Deploy, Brains and Skills only in Control Hub, Best card on top of Tuning', () => {
  assert.doesNotMatch(PAGE, /id="mode-pick"|data-pick=|CHOOSE A MODE/i, 'no second mode row');
  assert.strictEqual((PAGE.match(/data-go="/g) || []).length, 3, 'Training | 1v1 Match | Screen Control');
  assert.doesNotMatch(PAGE, /data-tab="deploy"|data-pane="deploy"|id="deploy-form"|DEPLOY TO SERVER/i);
  assert.doesNotMatch(PAGE, /id="btn-manage"/);
  assert.strictEqual((PAGE.match(/>Brains</g) || []).length, 2, 'Brains: the drawer tab and its brain-list sub-tab, nothing else');
  assert.match(PAGE, /<button role="tab" data-tab="brains" class="on">Brains<\/button>\s*<button role="tab" data-tab="skills">Skills<\/button>/, 'Skills is a top-row drawer tab next to Brains');
  assert.match(PAGE, /<button type="button" id="save-chip"/, 'the brain status chip is a button (opens Brains)');
  assert.match(APP, /\$\('save-chip'\)\.addEventListener\('click', \(\) => openBrains\('brains'\)\)/);
  for (const side of ['red', 'blue']) {
    const sel = PAGE.slice(PAGE.indexOf(`id="match-${side}"`), PAGE.indexOf('</select>', PAGE.indexOf(`id="match-${side}"`)));
    assert.strictEqual((sel.match(/ selected>/g) || []).length, 1, `${side} has a pre-selected option before any data loads`);
    for (const v of ['', 'standing_dummy', 'random', 'human']) assert.match(sel, new RegExp(`<option value="${v}"`), `${side} lists "${v}"`);
  }
  const tuning = PAGE.slice(PAGE.indexOf('data-pane="tuning"'), PAGE.indexOf('</section>', PAGE.indexOf('data-pane="tuning"')));
  assert.ok(tuning.indexOf('id="best-opt"') > 0 && tuning.indexOf('id="best-opt"') < tuning.indexOf('id="presets"'), 'Best Optimization sits at the top of Tuning');
  assert.match(tuning, /id="best-opt" class="best-opt" data-state="active"/, 'active by default');
  assert.match(tuning, /id="btn-best"[^>]*>Apply Best Optimization</);
  assert.doesNotMatch(PAGE, /id="rewards-reset"/, 'Best Optimization replaces Reset to Defaults');
  assert.match(PAGE, /<select id="preset-select"[^>]*><option value="best">Best Optimization \(Recommended\)<\/option>/);
  assert.match(APP, /post\('\/api\/tuning\/best', \{\}\)/);
  assert.match(STYLE, /#arenas \{[^}]*scrollbar-color/);
  assert.match(STYLE, /::-webkit-scrollbar/);
});
