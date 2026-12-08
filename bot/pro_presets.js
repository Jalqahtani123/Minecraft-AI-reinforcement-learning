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
    combat: { 'kit.preset': 'sword', 'combat.sprint_reset': 'wtap', 'combat.sprint_reset_ticks': 1, 'combat.auto_axe': false },
  },
  axe_shield: {
    label: 'Axe & Shield (1.21 Duel)',
    about: 'Sword + axe + shield: 22.22-tick axe cooldown, axe swap to break a raised shield (5 s stun), then back to the sword.',
    rewards: { shield_disable_bonus: 2.0, shield_block_bonus: 0.45, hit_select_bonus: 0.7, forward_pressure_bonus: 0.85, on_target_hit_bonus: 1.0 },
    combat: { 'kit.preset': 'axe_shield', 'combat.axe_cooldown_ticks': 22.22, 'combat.auto_axe': true, 'combat.sprint_reset': 'wtap' },
  },
  uhc: {
    label: 'UHC / Diamond Classic',
    about: 'Diamond gear, sword, axe, shield, bow and 6 golden apples: rod-less UHC with healing below 12 HP and ranged pokes.',
    rewards: { bow_hit_bonus: 1.2, smart_heal_bonus: 1.0, wasted_heal_penalty: -0.6, shield_disable_bonus: 1.8, pearl_play_bonus: 1.3 },
    combat: { 'kit.preset': 'uhc', 'combat.heal_threshold_hp': 12, 'combat.auto_axe': true, 'combat.sprint_reset': 'wtap', 'episode.max_steps': 3600, 'episode.stalemate_s': 20 },
  },
  smp: {
    label: 'SMP / Utility Chaos',
    about: 'Diamond sword / axe / shield + 8 ender pearls + 16 wind charges + golden apples: chase, escape and launch combos.',
    rewards: { pearl_play_bonus: 1.3, wind_charge_play_bonus: 0.5, smart_heal_bonus: 0.9, combo_2_bonus: 0.95 },
    combat: { 'kit.preset': 'smp', 'combat.auto_axe': true, 'combat.sprint_reset': 'wtap', 'episode.stalemate_s': 20 },
  },
  mace: {
    label: 'Mace & Wind Charge (Experimental)',
    about: 'Mace in the axe slot + 32 wind charges: launch up, fall onto the enemy for a smash (falling crit), sword in between.',
    rewards: { falling_crit_bonus: 2.0, wind_charge_play_bonus: 0.7, empty_jump_penalty: -0.08, crosshair_lock_per_tick: 0.06 },
    combat: { 'kit.preset': 'mace', 'combat.auto_axe': false, 'combat.sprint_reset': 'wtap' },
  },
  potpvp: {
    label: 'PotPvP (Pots & Gapples)',
    about: 'Diamond sword + golden apples + splash healing: constant forward / strafe pressure, heal below 10 HP (never when healthy), trade long combos.',
    rewards: { forward_pressure_bonus: 0.9, strafe_switch_bonus: 0.12, smart_heal_bonus: 1.2, wasted_heal_penalty: -0.6, combo_2_bonus: 0.95, combo_3_bonus: 1.4, hit_select_bonus: 0.5 },
    combat: { 'kit.preset': 'potpvp', 'combat.heal_threshold_hp': 10, 'combat.auto_axe': false, 'combat.sprint_reset': 'wtap', 'episode.stalemate_s': 20 },
  },
};

/**
 * The four 1.21.11 combat styles of the top-bar KIT selector (1-click: kit + hotbar loadout + reward weights + combat values,
 * i.e. the Pro preset of the same name below). `value` is what the <select> option carries.
 */
const KIT_STYLES = [
  { id: 'sword_classic', label: 'Sword Classic', preset: 'sword_pure', about: 'Standard sword spacing, W-tap combos and falling crits.' },
  { id: 'axe_shield', label: 'Axe & Shield', preset: 'axe_shield', about: 'Shield-stun timing, axe cooldown discipline and counter-swing (on-target hit) rewards.' },
  { id: 'mace_wind', label: 'Mace + Wind Charge', preset: 'mace', about: 'Vertical fall-velocity smash bonus (falling crit), wind-charge launch spacing and air-tracking (crosshair lock) rewards.' },
  { id: 'potpvp', label: 'PotPvP', preset: 'potpvp', about: 'Aggression and strafe pressure, heal-threshold discipline (pots / golden apples) and sustained combo trading.' },
];

/** id -> {label, about, kit} for the dashboard. */
function proPresetList() {
  return Object.entries(PRO_PRESETS).map(([id, p]) => ({ id, label: p.label, about: p.about, kit: p.combat['kit.preset'] }));
}

/** Full values of one preset: {rewards (all keys), combat (best combat values + the preset's)}. Throws on an unknown id. */
function resolvePro(id, defaults) {
  const style = KIT_STYLES.find((k) => k.id === String(id || ''));
  const p = PRO_PRESETS[String(id || '')] || (style && PRO_PRESETS[style.preset]); // a KIT style id resolves to its Pro preset
  if (!p) throw new Error(`unknown preset "${id}" (one of: ${Object.keys(PRO_PRESETS).join(', ')})`);
  return { label: p.label, rewards: { ...defaults.rewards, ...p.rewards }, combat: { ...defaults.combat, ...p.combat } };
}

/** KIT_STYLES with the kit each one loads, for the dashboard. */
function kitStyleList() {
  return KIT_STYLES.map((k) => ({ ...k, kit: PRO_PRESETS[k.preset].combat['kit.preset'] }));
}

/**
 * The ONE source of truth for "which KIT style is active": the style whose kit, reward weights and combat values the saved
 * config/rewards.json + config/settings.json still carry exactly (|a - b| < 1e-6 for numbers). Both the top-bar KIT selector
 * and the Tuning panel's active kit badge show this, so applying a style from either place lights up the other; editing any of
 * its values afterwards makes it a custom tuning (null). `current` / `best` = {rewards, combat} (combat keyed 'kit.preset', ...).
 */
function activeKitStyle(current, best) {
  if (!current || !best) return null;
  const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6 : a === b);
  const cr = current.rewards || {};
  const cc = current.combat || {};
  for (const k of KIT_STYLES) {
    const want = resolvePro(k.id, best);
    const rewardsOk = Object.entries(want.rewards).every(([key, v]) => v === undefined || same(Number(cr[key]), Number(v)));
    const combatOk = Object.entries(want.combat).every(([key, v]) => v === undefined || v === null || same(cc[key], v));
    if (rewardsOk && combatOk) return k.id;
  }
  return null;
}

/** The Pro preset id a KIT style applies ('sword_classic' -> 'sword_pure'); null for anything else. */
const stylePreset = (id) => (KIT_STYLES.find((k) => k.id === id) || {}).preset || null;

module.exports = { PRO_PRESETS, KIT_STYLES, proPresetList, kitStyleList, resolvePro, activeKitStyle, stylePreset };
