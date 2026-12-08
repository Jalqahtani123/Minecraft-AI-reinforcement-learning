'use strict';

// Reward weights shared with the dashboard: defaults, slider ranges, HUD flash labels and the
// atomic writer behind POST /api/rewards. Pure Node (fs/path only) so it is unit-testable.
// rl/rewards.py holds the same keys and reloads config/rewards.json between rollouts.

const fs = require('fs');
const path = require('path');

const DEFAULTS_FILE = path.join(__dirname, '..', 'config', 'rewards.default.json');
const { CANONICAL_REWARDS, readObject, writeJsonAtomic, backupBroken } = require('./defaults');
const { REWARD_HELP } = require('./reward_help');

/** Reads the defaults file; when it is missing or not valid JSON it is recreated from the built-in copy in bot/defaults.js (a broken one is kept as .broken). */
function loadDefaultRewards(file = DEFAULTS_FILE) {
  const data = readObject(file);
  if (data) return { ...CANONICAL_REWARDS, ...data };
  const had = fs.existsSync(file);
  if (had) backupBroken(file);
  try {
    writeJsonAtomic(file, CANONICAL_REWARDS);
    console.warn(`[rewards] ${path.basename(file)} was ${had ? 'unreadable' : 'missing'}: recreated it from the built-in defaults`);
  } catch (_) {
    /* read-only checkout: the in-memory defaults still work */
  }
  return { ...CANONICAL_REWARDS };
}

const DEFAULT_REWARDS = loadDefaultRewards();

// [min, max, step, flash label (null = no flash), group]. The default VALUES live only in config/rewards.default.json.
// The group is the skill / item profile the Tuning tab shows the slider under (in REWARD_GROUPS order).
const SPEC = {
  hit_landed: [0, 5, 0.05, 'HIT', 'Melee'],
  sprint_crit_bonus: [0, 5, 0.05, 'SPRINT CRIT', 'Sword'],
  falling_crit_bonus: [0, 5, 0.05, 'FALLING CRIT', 'Sword'],
  w_tap_combo_bonus: [0, 3, 0.05, 'W-TAP COMBO', 'Sword'],
  combo_2_bonus: [0, 3, 0.05, 'COMBO x2', 'Melee'],
  combo_3_bonus: [0, 3, 0.05, 'COMBO x3', 'Melee'],
  combo_4_bonus: [0, 4, 0.05, 'COMBO x4+', 'Melee'],
  forward_pressure_bonus: [0, 2, 0.05, 'PRESSURE', 'Melee'],
  jump_reset_bonus: [0, 3, 0.05, 'JUMP RESET', 'Movement'],
  hit_select_bonus: [0, 3, 0.05, 'HIT SELECT', 'Sword'],
  strafe_switch_bonus: [0, 0.5, 0.01, null, 'Movement'],
  shield_disable_bonus: [0, 5, 0.05, 'SHIELD STUN', 'Axe & Shield'],
  shield_block_bonus: [0, 2, 0.05, 'BLOCK', 'Axe & Shield'],
  wind_charge_play_bonus: [0, 3, 0.05, 'WIND PLAY', 'Pearls & Wind Charges'],
  pearl_play_bonus: [0, 3, 0.05, 'PEARL', 'Pearls & Wind Charges'],
  cobweb_trap_bonus: [0, 3, 0.05, 'WEB TRAP', 'Cobwebs'],
  bow_hit_bonus: [0, 3, 0.05, 'BOW HIT', 'Bow & Crossbow'],
  smart_heal_bonus: [0, 3, 0.05, 'SMART HEAL', 'Potions & Golden Apples'],
  wasted_heal_penalty: [-3, 0, 0.05, 'WASTED HEAL', 'Potions & Golden Apples'],
  outnumbered_retreat_bonus: [0, 2, 0.05, 'RETREAT', 'Team'],
  kill_win: [0, 50, 0.5, 'WIN', 'Outcome'],
  death_loss: [-50, 0, 0.5, 'DEATH', 'Outcome'],
  damage_taken: [-5, 0, 0.05, 'HURT', 'Outcome'],
  ring_out_penalty: [-30, 0, 0.5, 'RING OUT', 'Outcome'],
  missed_swing_penalty: [-2, 0, 0.01, 'MISS', 'Melee'],
  early_swing_penalty: [-2, 0, 0.01, 'EARLY SWING', 'Melee'],
  empty_jump_penalty: [-1, 0, 0.01, 'EMPTY JUMP', 'Movement'],
  passive_stall_per_s: [-1, 0, 0.01, null, 'Spacing & Aim'],
  optimal_spacing_per_tick: [0, 0.2, 0.001, null, 'Spacing & Aim'],
  close_engagement_bonus: [0, 0.2, 0.001, null, 'Spacing & Aim'],
  crosshair_lock_per_tick: [0, 0.2, 0.005, null, 'Spacing & Aim'],
  on_target_hit_bonus: [0, 3, 0.05, 'ON-TARGET HIT', 'Melee'],
  facing_away_per_tick: [-0.2, 0, 0.005, null, 'Spacing & Aim'],
  spacing_min: [0, 6, 0.05, null, 'Spacing & Aim'],
  spacing_max: [0, 6, 0.05, null, 'Spacing & Aim'],
  facing_away_angle_deg: [0, 180, 1, null, 'Spacing & Aim'],
  stall_grace_s: [0.5, 10, 0.1, null, 'Spacing & Aim'],
};

/** The reward profiles in Tuning-tab order. `skill`: the skills/ folder(s) whose Train mode pays the group (the rest is always paid). */
const REWARD_GROUPS = [
  { id: 'Outcome', about: 'Winning, dying, taking damage and falling out of the arena.' },
  { id: 'Melee', about: 'Every sword or axe swing: landed, missed or spam-clicked, combo chains and pressing forward after a hit.' },
  { id: 'Sword', skill: 'sword_pvp', about: 'Sprint-jump and falling crits, W-tap combos and hit-selecting.' },
  { id: 'Axe & Shield', skill: 'axe_pvp, shield_pvp', about: 'Breaking shields with the axe and blocking with your own.' },
  { id: 'Bow & Crossbow', about: 'Ranged hits from more than 4.5 blocks.' },
  { id: 'Pearls & Wind Charges', about: 'Gap closes, escapes and launches.' },
  { id: 'Cobwebs', about: 'Trapping the enemy in a web.' },
  { id: 'Potions & Golden Apples', about: 'Healing at the right time, never at full health.' },
  { id: 'Movement', about: 'Jump-resets, A/D strafing near the enemy and no jumping for nothing.' },
  { id: 'Team', about: 'Team rounds (2v2 and up).' },
  { id: 'Spacing & Aim', about: 'Per-tick shaping: the ideal distance band, facing the enemy, a crosshair locked on the hitbox and no passive stalling.' },
];

// Plain-English slider labels for the Tuning tab.
const LABELS = {
  hit_landed: 'Landing a melee hit',
  sprint_crit_bonus: 'Sprint-jump critical hit (falling, vy < -0.08)',
  falling_crit_bonus: 'Falling critical hit (not sprinting: vy < -0.08, off the ground, charge >= 0.90)',
  w_tap_combo_bonus: 'W-tap / S-tap combo (sprint reset between hits)',
  combo_2_bonus: 'Combo: 2nd hit in a row (within 1.25 s, no hit taken)',
  combo_3_bonus: 'Combo: 3rd hit in a row',
  combo_4_bonus: 'Combo: 4th hit in a row and every one after',
  forward_pressure_bonus: 'Forward pressure: W again after landing a hit (instead of S)',
  jump_reset_bonus: 'Jump-reset when taking a hit (less knockback)',
  hit_select_bonus: 'Hit-selecting (let them swing and miss, then hit)',
  strafe_switch_bonus: 'A/D strafe switch near the enemy',
  shield_disable_bonus: 'Axe hit that disables an enemy shield (5 s)',
  shield_block_bonus: 'Blocking a hit with the shield',
  wind_charge_play_bonus: 'Good wind charge (gap close, escape or launch)',
  pearl_play_bonus: 'Good ender pearl (chase or disengage)',
  cobweb_trap_bonus: 'Trapping the enemy in a cobweb',
  bow_hit_bonus: 'Bow / crossbow hit from range',
  smart_heal_bonus: 'Healing at the right time (below 12 HP, or safe)',
  wasted_heal_penalty: 'Healing when already healthy (18+ HP)',
  outnumbered_retreat_bonus: 'Backing off when outnumbered (teams)',
  kill_win: 'Winning the round',
  death_loss: 'Dying',
  damage_taken: 'Taking damage (each hit)',
  ring_out_penalty: 'Falling out of the arena (worse than dying)',
  missed_swing_penalty: 'Missed melee swing (in reach, but no hit)',
  early_swing_penalty: 'Spam-clicking (swing below the Min swing charge)',
  empty_jump_penalty: 'Empty jump (no jump-reset, no falling crit within 0.65 s, no gap close)',
  passive_stall_per_s: 'Passive stalling, per second (out of range and not closing in)',
  stall_grace_s: 'Stalling starts after this many seconds without damage',
  optimal_spacing_per_tick: 'Staying at the ideal distance (every tick)',
  close_engagement_bonus: 'Close engagement: facing and closing in on the enemy at 1.8-3.2 blocks (every tick)',
  crosshair_lock_per_tick: 'Crosshair lock: the crosshair ray is on the enemy hitbox (every tick, capped per round)',
  on_target_hit_bonus: 'On-target hit: a landed hit with the crosshair ray on the hitbox (no lucky edge hits)',
  facing_away_per_tick: 'Looking away from the enemy (every tick)',
  spacing_min: 'Ideal distance: closest (blocks)',
  spacing_max: 'Ideal distance: farthest (blocks)',
  facing_away_angle_deg: '"Looking away" starts at this angle (degrees)',
};

const REWARD_META = Object.fromEntries(
  Object.entries(SPEC).map(([k, [min, max, step, flash, group]]) => [k, { default: DEFAULT_REWARDS[k], min, max, step, flash, group, label: LABELS[k] || k, help: REWARD_HELP[k] || null }])
);

// One-click presets (Tuning tab and the hero Behavior selector), each the defaults plus a few overrides. "best" IS the shipped
// default (config/rewards.default.json): the balanced-aggressive 1.21.11 tuning behind "Best Optimization (Recommended)".
const PRESET_OVERRIDES = {
  best: {
    label: 'Best Optimization (Recommended)',
    about: 'The tuned 1.21.11 PvP defaults: balanced-aggressive trades, full-charge crits and W-tap combos, axe shield breaks, pearls worth their 5 HP, well-timed heals, no stalling and no reward farming.',
    values: {},
  },
  aggressive_combo: {
    label: 'Aggressive Combo',
    about: 'All-in pressure: bigger rewards for hits, crits, W-tap combos and finishing, less fear of trading hits.',
    values: {
      hit_landed: 1.9, sprint_crit_bonus: 2.6, falling_crit_bonus: 2.0, w_tap_combo_bonus: 1.5, combo_3_bonus: 1.5, combo_4_bonus: 2.1,
      forward_pressure_bonus: 0.95, kill_win: 18, death_loss: -8, damage_taken: -0.55, missed_swing_penalty: -0.04, early_swing_penalty: -0.08,
      passive_stall_per_s: -0.25, outnumbered_retreat_bonus: 0.05,
    },
  },
  smart_tactical: {
    label: 'Smart Tactical',
    about: 'Patient and safe: hit-selecting, jump-resets, shields, traps, ranged pressure and well-timed healing.',
    values: {
      hit_select_bonus: 0.9, jump_reset_bonus: 0.9, shield_block_bonus: 0.6, shield_disable_bonus: 2.4, cobweb_trap_bonus: 0.9,
      bow_hit_bonus: 1.3, pearl_play_bonus: 1.6, smart_heal_bonus: 1.5, wasted_heal_penalty: -1.0, outnumbered_retreat_bonus: 0.8,
      damage_taken: -1.2, ring_out_penalty: -24, missed_swing_penalty: -0.25, early_swing_penalty: -0.5, forward_pressure_bonus: 0.2,
    },
  },
};
const REWARD_PRESETS = Object.fromEntries(
  Object.entries(PRESET_OVERRIDES).map(([id, p]) => [id, { label: p.label, about: p.about, values: { ...DEFAULT_REWARDS, ...p.values } }])
);

// Category Reward Freeze Switches (Control Hub > Tuning): the 37 reward keys in 5 categories. config/settings.json
// `rewards_enabled` {category: bool} (all true by default); a category switched off pays 0 for every key in it (rl/rewards.py
// gates with the same lists through SkillSet.blocked_rewards) while the saved slider values stay untouched in rewards.json.
// rl/skills.py REWARD_CATEGORIES mirrors this object (a test keeps them equal).
const REWARD_CATEGORIES = {
  aim_crosshair: {
    label: 'Aim & Crosshair',
    about: 'Keeping the crosshair on the enemy hitbox, landing on-target hits and closing in while facing it.',
    keys: ['crosshair_lock_per_tick', 'on_target_hit_bonus', 'facing_away_per_tick', 'facing_away_angle_deg', 'close_engagement_bonus'],
  },
  melee_combos: {
    label: 'Melee & Combos',
    about: 'Hits, crits, combo chains, W-tap resets, hit-selecting, missed and spam swings.',
    keys: ['hit_landed', 'combo_2_bonus', 'combo_3_bonus', 'combo_4_bonus', 'forward_pressure_bonus', 'missed_swing_penalty', 'early_swing_penalty',
      'sprint_crit_bonus', 'falling_crit_bonus', 'w_tap_combo_bonus', 'hit_select_bonus'],
  },
  movement_spacing: {
    label: 'Movement & Spacing',
    about: 'Jump-resets, strafing, empty jumps, the ideal distance band and passive stalling.',
    keys: ['jump_reset_bonus', 'strafe_switch_bonus', 'empty_jump_penalty', 'optimal_spacing_per_tick', 'spacing_min', 'spacing_max', 'passive_stall_per_s', 'stall_grace_s'],
  },
  shields_utility: {
    label: 'Shields & Utility',
    about: 'Shield breaks and blocks, wind charges, pearls, cobwebs, the bow and healing.',
    keys: ['shield_disable_bonus', 'shield_block_bonus', 'wind_charge_play_bonus', 'pearl_play_bonus', 'cobweb_trap_bonus', 'bow_hit_bonus', 'smart_heal_bonus', 'wasted_heal_penalty'],
  },
  survival_match: {
    label: 'Survival & Match',
    about: 'Winning, dying, taking damage, ringing out and team retreats: the terminal win / loss signals.',
    keys: ['kill_win', 'death_loss', 'damage_taken', 'ring_out_penalty', 'outnumbered_retreat_bonus'],
  },
};
const CATEGORY_IDS = Object.keys(REWARD_CATEGORIES);
/** reward key -> category id */
const CATEGORY_OF = Object.fromEntries(Object.entries(REWARD_CATEGORIES).flatMap(([id, c]) => c.keys.map((k) => [k, id])));

/** {category: bool} with every category present (anything but an explicit false is on). */
function normalizeCategories(saved) {
  const src = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  return Object.fromEntries(CATEGORY_IDS.map((id) => [id, src[id] !== false]));
}

/** The reward keys a rewards_enabled map freezes (a Set, empty when every category is on). */
function categoryBlocked(saved) {
  const on = normalizeCategories(saved);
  return new Set(CATEGORY_IDS.filter((id) => !on[id]).flatMap((id) => REWARD_CATEGORIES[id].keys));
}

/** Validates a partial {category: bool} update; throws a readable message, returns the full merged map. */
function mergeCategories(current, update) {
  if (!update || typeof update !== 'object' || Array.isArray(update)) throw new Error('expected a JSON object like {"survival_match": false}');
  const out = normalizeCategories(current);
  for (const [k, v] of Object.entries(update)) {
    if (!(k in REWARD_CATEGORIES)) throw new Error(`unknown reward category "${k}" (one of: ${CATEGORY_IDS.join(', ')})`);
    if (typeof v !== 'boolean') throw new Error(`"${k}" must be true or false`);
    out[k] = v;
  }
  return out;
}

// "Relentless Rush" (Control Hub > Tuning, POST /api/tuning/rush): the calibrated inside-reach values in one click, laid over your
// current tuning (every other slider keeps its value). They are also the shipped defaults, so Best Optimization = Rush + the rest.
// Anti-Miss Calibration (Kadambi aim): the gate swings only inside 3.15 blocks (vanilla 3.0 reach + a one-tick / 50 ms movement
// lead), inside a 20 degree cone (a player's angular hitbox width at 2.35-2.95 blocks) and at 0.90 charge; the crit timing assist
// is off so a swing is never held while knockback carries the enemy out of reach; a locked crosshair and on-target hits pay.
const RELENTLESS_RUSH = {
  label: 'Relentless Rush',
  about: 'Anti-miss inside-reach pressure: swing the moment the enemy steps into 3.15 blocks within a 20 degree cone at 90 % charge, an ideal band of 2.35-2.95 blocks, a crosshair locked on the hitbox (+0.04 a tick) and on-target hits (+0.85), clean misses -0.12.',
  rewards: {
    hit_landed: 1.6, forward_pressure_bonus: 0.8, close_engagement_bonus: 0.06, missed_swing_penalty: -0.12, early_swing_penalty: -0.15, spacing_min: 2.35, spacing_max: 2.95,
    facing_away_angle_deg: 40, empty_jump_penalty: -0.02, falling_crit_bonus: 1.0, jump_reset_bonus: 0.75, crosshair_lock_per_tick: 0.04, on_target_hit_bonus: 0.85,
  },
  combat: { 'combat.smart_swing_gate': true, 'combat.max_swing_reach': 3.15, 'combat.swing_aim_cone_deg': 20, 'combat.min_attack_charge': 0.9, 'combat.crit_timing_assist': false },
};

// event key (from arena.js) -> reward key
const EVENT_REWARD = {
  hit: 'hit_landed',
  sprint_crit: 'sprint_crit_bonus',
  falling_crit: 'falling_crit_bonus',
  forward_pressure: 'forward_pressure_bonus',
  empty_jump: 'empty_jump_penalty',
  w_tap_combo: 'w_tap_combo_bonus',
  jump_reset: 'jump_reset_bonus',
  hit_select: 'hit_select_bonus',
  strafe_switch: 'strafe_switch_bonus',
  shield_disable: 'shield_disable_bonus',
  shield_block: 'shield_block_bonus',
  wind_play: 'wind_charge_play_bonus',
  pearl_play: 'pearl_play_bonus',
  cobweb_trap: 'cobweb_trap_bonus',
  bow_hit: 'bow_hit_bonus',
  smart_heal: 'smart_heal_bonus',
  wasted_heal: 'wasted_heal_penalty',
  outnumbered_retreat: 'outnumbered_retreat_bonus',
  win: 'kill_win',
  death: 'death_loss',
  ring_out: 'ring_out_penalty',
  miss: 'missed_swing_penalty',
  early_swing: 'early_swing_penalty',
};

// the n-th hit of a chain -> its combo bonus (4 = the 4th hit and every one after)
const COMBO_KEYS = { 2: 'combo_2_bonus', 3: 'combo_3_bonus', 4: 'combo_4_bonus' };

/** Flashes ("+1.0 HIT", "-0.8 HURT"...) from one bot's step events. `blocked` = reward keys switched off by skills or by a frozen
 *  reward category (rewards_enabled): a frozen key pays 0, so it shows no flash either. */
function rewardFlashes(ev, r, blocked) {
  const rw = { ...DEFAULT_REWARDS, ...(r || {}) };
  const out = [];
  if (!ev) return out;
  const off = (key) => !!(blocked && blocked.has(key));
  for (const [event, key] of Object.entries(EVENT_REWARD)) {
    const label = REWARD_META[key].flash;
    if (ev[event] && label && !off(key)) out.push({ label, delta: rw[key] });
  }
  if (ev.hit && ev.ray_on_hitbox && !off('on_target_hit_bonus')) out.push({ label: REWARD_META.on_target_hit_bonus.flash, delta: rw.on_target_hit_bonus });
  if (ev.hit && ev.combo >= 2) {
    const key = COMBO_KEYS[Math.min(ev.combo, 4)];
    if (!off(key)) out.push({ label: REWARD_META[key].flash, delta: rw[key] });
  }
  if (ev.damage_taken > 0 && !off('damage_taken')) out.push({ label: 'HURT', delta: rw.damage_taken });
  return out;
}

// 2-column Live Reward & Penalty Feed (bottom HUD): every event and per-tick term the trainer pays, with a readable reason.
const FEED_LABELS = {
  hit_landed: 'Hit Landed', sprint_crit_bonus: 'Sprint Crit', falling_crit_bonus: 'Falling Crit', w_tap_combo_bonus: 'W-Tap Combo',
  forward_pressure_bonus: 'Forward Pressure', jump_reset_bonus: 'Jump Reset', hit_select_bonus: 'Hit Select', strafe_switch_bonus: 'Strafe Switch',
  shield_disable_bonus: 'Shield Stun', shield_block_bonus: 'Shield Block', wind_charge_play_bonus: 'Wind Charge Play', pearl_play_bonus: 'Pearl Play',
  cobweb_trap_bonus: 'Cobweb Trap', bow_hit_bonus: 'Bow Hit', smart_heal_bonus: 'Smart Heal', wasted_heal_penalty: 'Wasted Heal',
  outnumbered_retreat_bonus: 'Outnumbered Retreat', kill_win: 'Round Won', death_loss: 'Died', ring_out_penalty: 'Ring Out',
  missed_swing_penalty: 'Missed Swing', early_swing_penalty: 'Spam Click', empty_jump_penalty: 'Empty Jump', damage_taken: 'Damage Taken',
  combo_2_bonus: 'Combo x2', combo_3_bonus: 'Combo x3', combo_4_bonus: 'Combo x4+', on_target_hit_bonus: 'On-Target Hit',
  crosshair_lock_per_tick: 'Crosshair Lock', facing_away_per_tick: 'Looking Away', optimal_spacing_per_tick: 'Ideal Spacing',
};

/** One bot's step events as feed entries [{key, reason, delta}] (what rl/rewards.py pays for them, before its per-round caps and
 *  stall windows). Frozen keys (`blocked`) and zero weights are left out. */
function rewardFeedEntries(ev, r, blocked) {
  const rw = { ...DEFAULT_REWARDS, ...(r || {}) };
  const out = [];
  if (!ev) return out;
  const add = (key) => {
    if (blocked && blocked.has(key)) return;
    const delta = Number(rw[key]);
    if (Number.isFinite(delta) && delta !== 0) out.push({ key, reason: FEED_LABELS[key] || key, delta });
  };
  for (const [event, key] of Object.entries(EVENT_REWARD)) if (ev[event]) add(key);
  if (ev.hit && ev.combo >= 2) add(COMBO_KEYS[Math.min(ev.combo, 4)]);
  if (ev.hit && ev.ray_on_hitbox) add('on_target_hit_bonus');
  if (ev.damage_taken > 0) add('damage_taken');
  if (ev.dist > 0 && typeof ev.angle_deg === 'number') {
    if (ev.ray_on_hitbox) add('crosshair_lock_per_tick');
    if (ev.angle_deg > rw.facing_away_angle_deg) add('facing_away_per_tick');
    else if (ev.dist >= rw.spacing_min && ev.dist <= rw.spacing_max) add('optimal_spacing_per_tick');
  }
  return out;
}

/** Validates a partial update; returns the merged values or throws with a readable message. */
function mergeRewards(current, update) {
  if (!update || typeof update !== 'object' || Array.isArray(update)) throw new Error('expected a JSON object');
  const out = { ...DEFAULT_REWARDS, ...current };
  for (const [k, raw] of Object.entries(update)) {
    if (!(k in SPEC)) throw new Error(`unknown reward "${k}"`);
    const v = typeof raw === 'boolean' || raw === null || typeof raw === 'object' || (typeof raw === 'string' && !raw.trim()) ? NaN : Number(raw);
    if (!Number.isFinite(v)) throw new Error(`"${k}" must be a number`); // null / true / '' / [] used to become 0 or 1 silently
    const [min, max] = SPEC[k];
    if (v < min || v > max) throw new Error(`"${k}" must be between ${min} and ${max}`);
    out[k] = v;
  }
  if (('spacing_min' in update || 'spacing_max' in update) && out.spacing_min > out.spacing_max) throw new Error('"spacing_min" must not be larger than "spacing_max"');
  return out;
}

function readRewards(file) {
  try {
    return { ...DEFAULT_REWARDS, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (_) {
    return { ...DEFAULT_REWARDS };
  }
}

/** Write via temp file + rename so the trainer never reads a half-written file. */
function writeRewardsAtomic(file, values) {
  const ordered = Object.fromEntries(Object.keys(SPEC).map((k) => [k, values[k]]));
  writeJsonAtomic(file, ordered);
  return ordered;
}

/**
 * Poisoned tuning: custom reward values known to freeze 1v1 combat (the brain stops jumping, stares instead of fighting, or is
 * punished for point-blank strafes). The dashboard shows a banner in Control Hub > Tuning and on the training bar with a 1-click
 * Restore Best Optimization (POST /api/tuning/best) while any of these holds.
 */
const POISON_RULES = [
  { key: 'empty_jump_penalty', op: '<', limit: -0.15, why: 'every jump is punished: no crits, no jump-resets, frozen feet' },
  { key: 'crosshair_lock_per_tick', op: '>', limit: 0.06, why: 'staring at the hitbox out-pays swinging' },
  { key: 'facing_away_angle_deg', op: '<', limit: 30, why: 'point-blank strafes count as looking away' },
];
/** The POISON_RULES a reward set breaks: [{key, value, limit, op, why}] (empty = safe). */
function poisonedRewards(values = {}) {
  const out = [];
  for (const r of POISON_RULES) {
    const v = Number((values || {})[r.key]);
    if (!Number.isFinite(v)) continue;
    if (r.op === '<' ? v < r.limit : v > r.limit) out.push({ ...r, value: v });
  }
  return out;
}

module.exports = {
  POISON_RULES, poisonedRewards,
  CANONICAL_REWARDS, loadDefaultRewards, DEFAULT_REWARDS, REWARD_META, REWARD_GROUPS, REWARD_PRESETS, REWARD_HELP, EVENT_REWARD, COMBO_KEYS, rewardFlashes, mergeRewards, readRewards, writeRewardsAtomic,
  REWARD_CATEGORIES, CATEGORY_IDS, CATEGORY_OF, normalizeCategories, categoryBlocked, mergeCategories, RELENTLESS_RUSH, FEED_LABELS, rewardFeedEntries,
};
