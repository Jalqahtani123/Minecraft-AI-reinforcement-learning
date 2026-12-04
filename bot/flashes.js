'use strict';

// Reward-event flash labels for the HUD. Pure (no dependencies) so it is unit-testable offline.

const DEFAULT_REWARDS = {
  melee_hit: 3,
  critical_bonus: 2,
  win_duel: 25,
  damage_taken: -2.5,
  lose_duel: -25,
  missed_swing: -0.2,
  mace_smash_bonus: 4,
  shield_block: 0.5,
  shield_break: 2,
  golden_apple_low_hp: 2,
  golden_apple_wasted: -0.5,
};

/** Flashes ("+3.0 HIT", "-2.5 HURT"...) from one agent's step events. */
function rewardFlashes(ev, r) {
  const rw = { ...DEFAULT_REWARDS, ...(r || {}) };
  const out = [];
  const add = (label, delta) => out.push({ label, delta });
  if (!ev) return out;
  if (ev.hit) add(ev.crit ? 'CRIT' : 'HIT', rw.melee_hit + (ev.crit ? rw.critical_bonus : 0));
  if (ev.smash) add('SMASH', rw.mace_smash_bonus);
  if (ev.shield_break) add('SHIELD BREAK', rw.shield_break);
  if (ev.shield_block) add('BLOCK', rw.shield_block);
  if (ev.apple_low_hp) add('HEAL', rw.golden_apple_low_hp);
  if (ev.apple_wasted) add('WASTED APPLE', rw.golden_apple_wasted);
  if (ev.kill) add('KILL', rw.win_duel);
  if (ev.damage_taken > 0) add('HURT', rw.damage_taken);
  if (ev.miss) add('MISS', rw.missed_swing);
  if (ev.death) add('DEATH', rw.lose_duel);
  return out;
}

module.exports = { rewardFlashes, DEFAULT_REWARDS };
