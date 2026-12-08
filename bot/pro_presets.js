'use strict';

// "Pro Kit & Balance Presets" (Control Hub > Tuning): one click sets the kit, the reward balance and the combat values a
// format is played with. Each preset = the shipped defaults (config/rewards.default.json, the Best Optimization combat
// values) + the overrides below, so a preset never carries a stale value. Applied by POST /api/tuning/pro {id}: rewards and
// settings are validated first, then written atomically (config/rewards.json, config/settings.json) and pushed to the
// trainer, which picks them up at the next rollout. The brain itself (weights.pt) is never touched.

const PRO_PRESETS = {
  sword_pure: {
    label: 'Sword Pure (Tournament)',
    about: 'Iron sword only: W-tap combos, falling crits, hit-selecting at the 3-block edge, strict 0.90 charge discipline.',
    rewards: { falling_crit_bonus: 2.0, combo_3_bonus: 1.45, combo_4_bonus: 1.95, forward_pressure_bonus: 0.85, empty_jump_penalty: -0.12, early_swing_penalty: -0.3, hit_select_bonus: 0.6 },
    combat: { 'kit.preset': 'sword', 'combat.sprint_reset': 'wtap', 'combat.sprint_reset_ticks': 1, 'combat.crit_assist': true, 'combat.auto_axe': false },
  },
  axe_shield: {
    label: 'Axe & Shield (1.21 Duel)',
    about: 'Sword + axe + shield: 22.22-tick axe cooldown, axe swap to break a raised shield (5 s stun), then back to the sword.',
    rewards: { shield_disable_bonus: 2.0, shield_block_bonus: 0.45, hit_select_bonus: 0.7, forward_pressure_bonus: 0.85 },
    combat: { 'kit.preset': 'axe_shield', 'combat.axe_cooldown_ticks': 22.22, 'combat.auto_axe': true, 'combat.sprint_reset': 'wtap', 'combat.crit_assist': true },
  },
  uhc: {
    label: 'UHC / Diamond Classic',
    about: 'Diamond gear, sword, axe, shield, bow and 6 golden apples: rod-less UHC with healing below 12 HP and ranged pokes.',
    rewards: { bow_hit_bonus: 1.2, smart_heal_bonus: 1.0, wasted_heal_penalty: -0.6, shield_disable_bonus: 1.8, pearl_play_bonus: 1.3 },
    combat: { 'kit.preset': 'uhc', 'combat.heal_threshold_hp': 12, 'combat.auto_axe': true, 'combat.sprint_reset': 'wtap', 'combat.crit_assist': true, 'episode.max_steps': 3600, 'episode.stalemate_s': 20 },
  },
  smp: {
    label: 'SMP / Utility Chaos',
    about: 'Diamond sword / axe / shield + 8 ender pearls + 16 wind charges + golden apples: chase, escape and launch combos.',
    rewards: { pearl_play_bonus: 1.3, wind_charge_play_bonus: 0.5, smart_heal_bonus: 0.9, combo_2_bonus: 0.95 },
    combat: { 'kit.preset': 'smp', 'combat.auto_axe': true, 'combat.sprint_reset': 'wtap', 'combat.crit_assist': true, 'episode.stalemate_s': 20 },
  },
  mace: {
    label: 'Mace & Wind Charge (Experimental)',
    about: 'Mace in the axe slot + 32 wind charges: launch up, fall onto the enemy for a smash (falling crit), sword in between.',
    rewards: { falling_crit_bonus: 2.0, wind_charge_play_bonus: 0.7, empty_jump_penalty: -0.08 },
    combat: { 'kit.preset': 'mace', 'combat.auto_axe': false, 'combat.sprint_reset': 'wtap', 'combat.crit_assist': true },
  },
};

/** id -> {label, about, kit} for the dashboard. */
function proPresetList() {
  return Object.entries(PRO_PRESETS).map(([id, p]) => ({ id, label: p.label, about: p.about, kit: p.combat['kit.preset'] }));
}

/** Full values of one preset: {rewards (all keys), combat (best combat values + the preset's)}. Throws on an unknown id. */
function resolvePro(id, defaults) {
  const p = PRO_PRESETS[String(id || '')];
  if (!p) throw new Error(`unknown preset "${id}" (one of: ${Object.keys(PRO_PRESETS).join(', ')})`);
  return { label: p.label, rewards: { ...defaults.rewards, ...p.rewards }, combat: { ...defaults.combat, ...p.combat } };
}

module.exports = { PRO_PRESETS, proPresetList, resolvePro };
