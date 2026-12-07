'use strict';

// Reward weights shared with the dashboard: defaults, slider ranges, HUD flash labels and the
// atomic writer behind POST /api/rewards. Pure Node (fs/path only) so it is unit-testable.
// rl/rewards.py holds the same keys and reloads config/rewards.json between rollouts.

const fs = require('fs');
const path = require('path');

const DEFAULTS_FILE = path.join(__dirname, '..', 'config', 'rewards.default.json');

// Built-in canonical copy of config/rewards.default.json (a test keeps both identical). It is only used to RECREATE the file
// if it was deleted or corrupted locally, so the bot never crashes on startup with ENOENT.
const CANONICAL_REWARDS = Object.freeze({
  hit_landed: 1.3,
  sprint_crit_bonus: 2,
  w_tap_combo_bonus: 1.1,
  jump_reset_bonus: 0.6,
  hit_select_bonus: 0.3,
  strafe_switch_bonus: 0.05,
  shield_disable_bonus: 1.4,
  shield_block_bonus: 0.3,
  wind_charge_play_bonus: 1,
  pearl_play_bonus: 0.7,
  cobweb_trap_bonus: 0.6,
  bow_hit_bonus: 0.6,
  smart_heal_bonus: 0.6,
  wasted_heal_penalty: -0.5,
  outnumbered_retreat_bonus: 0.1,
  kill_win: 12,
  death_loss: -8,
  damage_taken: -0.5,
  ring_out_penalty: -5,
  missed_swing: -0.05,
  early_swing_penalty: -0.15,
  optimal_spacing_per_tick: 0.03,
  facing_away_per_tick: -0.05,
  spacing_min: 2.5,
  spacing_max: 3,
  facing_away_angle_deg: 45,
});

/** Reads the defaults file; when it is missing or not valid JSON it is recreated from the built-in copy (a broken one is kept as .broken). */
function loadDefaultRewards(file = DEFAULTS_FILE) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return { ...CANONICAL_REWARDS, ...data };
    throw new SyntaxError('not an object');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      try {
        fs.copyFileSync(file, `${file}.broken`);
      } catch (_) {
        /* nothing to keep */
      }
    }
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(CANONICAL_REWARDS, null, 2)}\n`);
      fs.renameSync(tmp, file);
      console.warn(`[rewards] ${path.basename(file)} was missing or unreadable: recreated it from the built-in defaults`);
    } catch (_) {
      /* read-only checkout: the in-memory defaults still work */
    }
    return { ...CANONICAL_REWARDS };
  }
}

const DEFAULT_REWARDS = loadDefaultRewards();

// [min, max, step, flash label (null = no flash), group]. The default VALUES live only in config/rewards.default.json.
const SPEC = {
  hit_landed: [0, 5, 0.05, 'HIT', 'Melee'],
  sprint_crit_bonus: [0, 5, 0.05, 'SPRINT CRIT', 'Melee'],
  w_tap_combo_bonus: [0, 3, 0.05, 'W-TAP COMBO', 'Melee'],
  jump_reset_bonus: [0, 3, 0.05, 'JUMP RESET', 'Movement'],
  hit_select_bonus: [0, 3, 0.05, 'HIT SELECT', 'Melee'],
  strafe_switch_bonus: [0, 0.5, 0.01, null, 'Movement'],
  shield_disable_bonus: [0, 5, 0.05, 'SHIELD STUN', 'Abilities'],
  shield_block_bonus: [0, 2, 0.05, 'BLOCK', 'Abilities'],
  wind_charge_play_bonus: [0, 3, 0.05, 'WIND PLAY', 'Abilities'],
  pearl_play_bonus: [0, 3, 0.05, 'PEARL', 'Abilities'],
  cobweb_trap_bonus: [0, 3, 0.05, 'WEB TRAP', 'Abilities'],
  bow_hit_bonus: [0, 3, 0.05, 'BOW HIT', 'Abilities'],
  smart_heal_bonus: [0, 3, 0.05, 'SMART HEAL', 'Healing'],
  wasted_heal_penalty: [-3, 0, 0.05, 'WASTED HEAL', 'Healing'],
  outnumbered_retreat_bonus: [0, 2, 0.05, 'RETREAT', 'Team'],
  kill_win: [0, 50, 0.5, 'WIN', 'Outcome'],
  death_loss: [-50, 0, 0.5, 'DEATH', 'Outcome'],
  damage_taken: [-5, 0, 0.05, 'HURT', 'Outcome'],
  ring_out_penalty: [-30, 0, 0.5, 'RING OUT', 'Outcome'],
  missed_swing: [-2, 0, 0.01, 'MISS', 'Shaping'],
  early_swing_penalty: [-2, 0, 0.01, 'EARLY SWING', 'Melee'],
  optimal_spacing_per_tick: [0, 0.2, 0.001, null, 'Shaping'],
  facing_away_per_tick: [-0.2, 0, 0.005, null, 'Shaping'],
  spacing_min: [0, 6, 0.1, null, 'Shaping'],
  spacing_max: [0, 6, 0.1, null, 'Shaping'],
  facing_away_angle_deg: [0, 180, 1, null, 'Shaping'],
};

// Plain-English slider labels for the dashboard's "Brain & Rewards" drawer.
const LABELS = {
  hit_landed: 'Landing a melee hit',
  sprint_crit_bonus: 'Sprint-reset critical hit (falling, vy < -0.08)',
  w_tap_combo_bonus: 'W-tap / S-tap combo (sprint reset between hits)',
  jump_reset_bonus: 'Jump-reset when taking a hit (less knockback)',
  hit_select_bonus: 'Hit-selecting (let them swing and miss, then hit)',
  strafe_switch_bonus: 'A/D strafe switch near the enemy',
  shield_disable_bonus: 'Axe hit that disables an enemy shield',
  shield_block_bonus: 'Blocking a hit with the shield',
  wind_charge_play_bonus: 'Good wind charge (gap close, escape or launch)',
  pearl_play_bonus: 'Good ender pearl (chase or disengage)',
  cobweb_trap_bonus: 'Trapping the enemy in a cobweb',
  bow_hit_bonus: 'Bow / crossbow hit from range',
  smart_heal_bonus: 'Healing at the right time (below 12 HP, safe)',
  wasted_heal_penalty: 'Healing when already healthy (18+ HP)',
  outnumbered_retreat_bonus: 'Backing off when outnumbered (teams)',
  kill_win: 'Winning the round',
  death_loss: 'Dying',
  damage_taken: 'Taking damage',
  ring_out_penalty: 'Falling out of the arena',
  missed_swing: 'Air swing (swinging at nothing)',
  early_swing_penalty: 'Spam-clicking (swing before 88% attack cooldown)',
  optimal_spacing_per_tick: 'Staying at the ideal distance (every tick)',
  facing_away_per_tick: 'Looking away from the enemy (every tick)',
  spacing_min: 'Ideal distance: closest (blocks)',
  spacing_max: 'Ideal distance: farthest (blocks)',
  facing_away_angle_deg: '"Looking away" starts at this angle (degrees)',
};

const REWARD_META = Object.fromEntries(
  Object.entries(SPEC).map(([k, [min, max, step, flash, group]]) => [k, { default: DEFAULT_REWARDS[k], min, max, step, flash, group, label: LABELS[k] || k }])
);

// One-click presets (dashboard "Brain & Rewards" drawer). Each is the defaults plus a few overrides.
const PRESET_OVERRIDES = {
  balanced_pro: {
    label: 'Balanced Pro',
    about: 'The default mix: clean hits, crits, combos and smart utility, without spam-clicking.',
    values: {},
  },
  aggressive_combo: {
    label: 'Aggressive Combo',
    about: 'Pushes forward: bigger rewards for hits, crits and W-tap combos, smaller fear of taking damage.',
    values: {
      hit_landed: 1.6, sprint_crit_bonus: 2.6, w_tap_combo_bonus: 1.5, kill_win: 14, death_loss: -6, damage_taken: -0.3,
      missed_swing: -0.03, early_swing_penalty: -0.1, outnumbered_retreat_bonus: 0.05,
    },
  },
  smart_tactical: {
    label: 'Smart Tactical',
    about: 'Patient and safe: hit-selecting, jump-resets, shields, traps, ranged pressure and well-timed healing.',
    values: {
      hit_select_bonus: 0.9, jump_reset_bonus: 0.9, shield_block_bonus: 0.6, shield_disable_bonus: 1.8, cobweb_trap_bonus: 0.9,
      bow_hit_bonus: 0.9, smart_heal_bonus: 1.5, wasted_heal_penalty: -1.0, outnumbered_retreat_bonus: 0.8, damage_taken: -1.2,
      ring_out_penalty: -8, missed_swing: -0.2, early_swing_penalty: -0.5,
    },
  },
};
const REWARD_PRESETS = Object.fromEntries(
  Object.entries(PRESET_OVERRIDES).map(([id, p]) => [id, { label: p.label, about: p.about, values: { ...DEFAULT_REWARDS, ...p.values } }])
);

// event key (from arena.js) -> reward key
const EVENT_REWARD = {
  hit: 'hit_landed',
  sprint_crit: 'sprint_crit_bonus',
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
  miss: 'missed_swing',
  early_swing: 'early_swing_penalty',
};

/** Flashes ("+1.0 HIT", "-0.8 HURT"...) from one bot's step events. `blocked` = reward keys switched off by skills. */
function rewardFlashes(ev, r, blocked) {
  const rw = { ...DEFAULT_REWARDS, ...(r || {}) };
  const out = [];
  if (!ev) return out;
  for (const [event, key] of Object.entries(EVENT_REWARD)) {
    const label = REWARD_META[key].flash;
    if (ev[event] && label && !(blocked && blocked.has(key))) out.push({ label, delta: rw[key] });
  }
  if (ev.damage_taken > 0) out.push({ label: 'HURT', delta: rw.damage_taken });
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
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(ordered, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return ordered;
}

module.exports = { CANONICAL_REWARDS, loadDefaultRewards, DEFAULT_REWARDS, REWARD_META, REWARD_PRESETS, EVENT_REWARD, rewardFlashes, mergeRewards, readRewards, writeRewardsAtomic };
