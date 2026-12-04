'use strict';

// Reward weights shared with the dashboard: defaults, slider ranges, HUD flash labels and the
// atomic writer behind POST /api/rewards. Pure Node (fs/path only) so it is unit-testable.
// rl/rewards.py holds the same keys and reloads config/rewards.json between rollouts.

const fs = require('fs');
const path = require('path');

// [default, min, max, step, flash label (null = no flash), group]
const SPEC = {
  hit_landed: [1.0, 0, 5, 0.05, 'HIT', 'Melee'],
  sprint_crit_bonus: [1.5, 0, 5, 0.05, 'SPRINT CRIT', 'Melee'],
  w_tap_combo_bonus: [0.7, 0, 3, 0.05, 'W-TAP COMBO', 'Melee'],
  jump_reset_bonus: [0.6, 0, 3, 0.05, 'JUMP RESET', 'Movement'],
  hit_select_bonus: [0.5, 0, 3, 0.05, 'HIT SELECT', 'Melee'],
  strafe_switch_bonus: [0.05, 0, 0.5, 0.01, null, 'Movement'],
  shield_disable_bonus: [1.4, 0, 5, 0.05, 'SHIELD STUN', 'Abilities'],
  shield_block_bonus: [0.3, 0, 2, 0.05, 'BLOCK', 'Abilities'],
  wind_charge_play_bonus: [0.8, 0, 3, 0.05, 'WIND PLAY', 'Abilities'],
  pearl_play_bonus: [0.5, 0, 3, 0.05, 'PEARL', 'Abilities'],
  cobweb_trap_bonus: [0.6, 0, 3, 0.05, 'WEB TRAP', 'Abilities'],
  bow_hit_bonus: [0.6, 0, 3, 0.05, 'BOW HIT', 'Abilities'],
  smart_heal_bonus: [1.0, 0, 3, 0.05, 'SMART HEAL', 'Healing'],
  wasted_heal_penalty: [-0.5, -3, 0, 0.05, 'WASTED HEAL', 'Healing'],
  outnumbered_retreat_bonus: [0.4, 0, 2, 0.05, 'RETREAT', 'Team'],
  kill_win: [10.0, 0, 50, 0.5, 'WIN', 'Outcome'],
  death_loss: [-10.0, -50, 0, 0.5, 'DEATH', 'Outcome'],
  damage_taken: [-0.8, -5, 0, 0.05, 'HURT', 'Outcome'],
  ring_out_penalty: [-5.0, -30, 0, 0.5, 'RING OUT', 'Outcome'],
  missed_swing: [-0.1, -2, 0, 0.01, 'MISS', 'Shaping'],
  optimal_spacing_per_tick: [0.02, 0, 0.2, 0.005, null, 'Shaping'],
  facing_away_per_tick: [-0.02, -0.2, 0, 0.005, null, 'Shaping'],
  spacing_min: [2.5, 0, 6, 0.1, null, 'Shaping'],
  spacing_max: [3.0, 0, 6, 0.1, null, 'Shaping'],
  facing_away_angle_deg: [45, 0, 180, 1, null, 'Shaping'],
};

const DEFAULT_REWARDS = Object.fromEntries(Object.entries(SPEC).map(([k, s]) => [k, s[0]]));
const REWARD_META = Object.fromEntries(
  Object.entries(SPEC).map(([k, [def, min, max, step, flash, group]]) => [k, { default: def, min, max, step, flash, group }])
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
};

/** Flashes ("+1.0 HIT", "-0.8 HURT"...) from one bot's step events. */
function rewardFlashes(ev, r) {
  const rw = { ...DEFAULT_REWARDS, ...(r || {}) };
  const out = [];
  if (!ev) return out;
  for (const [event, key] of Object.entries(EVENT_REWARD)) {
    const label = REWARD_META[key].flash;
    if (ev[event] && label) out.push({ label, delta: rw[key] });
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
    const v = Number(raw);
    if (!Number.isFinite(v)) throw new Error(`"${k}" must be a number`);
    if (Math.abs(v) > 1000) throw new Error(`"${k}" is out of range`);
    out[k] = v;
  }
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

module.exports = { DEFAULT_REWARDS, REWARD_META, EVENT_REWARD, rewardFlashes, mergeRewards, readRewards, writeRewardsAtomic };
