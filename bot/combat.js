'use strict';

// "Live Reward & Combat Tuning" backend: the combat / episode / aim keys of config/settings.json that are safe to
// change while training. Validated here, written atomically (2-space JSON, every other key untouched) and applied
// to the running Node process in place; Python reloads the file at the start of the next rollout.

const path = require('path');
const { CONFIG_DIR, readSettings, updateSettings } = require('./config');
const { loadDefaults } = require('./defaults');
const { PRESETS, presetName } = require('./kit');
const { COMBAT_HELP } = require('./reward_help');

const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');

// key (dot path in settings.json) -> {type, min, max, step, label, group, options, about}. `about` is the slider tooltip: why the
// shipped default (config/settings.default.json, the "Best Optimization (Recommended)" value) is the right one for 1.21.11 PvP.
const SPEC = {
  'combat.min_attack_cooldown': { type: 'number', min: 0.5, max: 1, step: 0.01, label: 'Min swing charge (anti spam-click)', group: 'Combat',
    about: 'Swings below this attack charge pay the spam-click penalty. 0.90: vanilla crits, sprint knockback and sweeps need more than 90 % charge, and a full-charge sword hit every 12 ticks out-damages faster partial swings.' },
  'combat.smart_swing_gate': { type: 'bool', label: 'Smart Swing Gate (no air swings out of reach / off aim / under-charged)', group: 'Combat',
    about: 'A click only swings when it can land: the enemy within Max swing reach, the crosshair within the aim cone and the weapon at Min attack charge (an axe breaking a raised shield may swing early). The weapon stays at 1.00 charge for the tick the enemy steps into 3-block reach, then every charged click swings at once with the W-tap reset.' },
  'combat.max_swing_reach': { type: 'number', min: 3, max: 4.5, step: 0.05, label: 'Max swing reach (blocks, with velocity lead)', group: 'Combat',
    about: '3.15 (Anti-Miss): vanilla reach is 3.0 blocks from the eye to the hitbox; the extra 0.15 plus a one-tick (50 ms) velocity lead lets a moving target be hit at the edge without clipping it. Anything farther is an air swing that resets the cooldown.' },
  'combat.min_attack_charge': { type: 'number', min: 0.5, max: 1, step: 0.01, label: 'Min attack charge (swing gate)', group: 'Combat',
    about: '0.90 (Anti-Miss): below it the Smart Swing Gate holds the click, so a swing right after a knockback trade is never under-charged; 90 % keeps crits, sprint knockback and sweeps. Full-charge sword hits come every ~0.625 s.' },
  'combat.swing_aim_cone_deg': { type: 'number', min: 10, max: 90, step: 1, label: 'Swing aim cone (degrees off target)', group: 'Combat',
    about: '20 (Anti-Miss): a player hitbox (0.6 wide, 1.8 high) is about 12-15 degrees wide at 2.35-2.95 blocks; 20 degrees covers it plus aim jitter. A click farther off the enemy cannot hit and is held.' },
  'combat.sprint_reset': { type: 'enum', options: ['wtap', 'stap', 'off'], label: 'Sprint-reset engine (after every sprint hit)', group: 'Combat',
    about: 'wtap: let go of W for 1 tick right after a sprint hit, stap: tap S instead, off: only what the brain presses. The next press re-sends sprint, so every hit of a combo carries sprint knockback.' },
  'combat.sprint_reset_ticks': { type: 'int', min: 1, max: 2, step: 1, label: 'Sprint-reset length (ticks)', group: 'Combat',
    about: '1 tick (50 ms) is the tournament W-tap: shortest gap that still restarts the sprint.' },
  'combat.crit_timing_assist': { type: 'bool', label: 'Crit timing assist (hold a swing until the jump is falling)', group: 'Combat',
    about: 'Off (Anti-Miss): a held swing could wait past the reach window while knockback separates the players. When on, a swing asked for while still rising waits (at most 6 ticks) for vy < -0.08, so jump + click becomes a falling crit.' },
  'combat.auto_axe': { type: 'bool', label: 'Auto axe vs a raised shield (then back to the sword)', group: 'Combat',
    about: 'Hotbar-switch to the axe for the hit that disables a raised shield for 5 s, then straight back to the sword.' },
  'combat.axe_cooldown_ticks': { type: 'number', min: 10, max: 40, step: 0.01, label: 'Axe cooldown (ticks)', group: 'Combat',
    about: '22.22 ticks = vanilla 1.21 axe attack speed 0.9 (20 / 0.9). A full-charge axe hit is what breaks a shield.' },
  'combat.heal_threshold_hp': { type: 'number', min: 4, max: 20, step: 0.5, label: 'Heal below (HP)', group: 'Combat',
    about: 'Golden apples / potions below this health are smart heals (or when the enemy is more than 6 blocks away).' },
  reaction_delay_ticks: { type: 'int', min: 0, max: 3, step: 1, label: 'Reaction delay (ticks, 1 = 50 ms)', group: 'Combat',
    about: 'Simulated ping: the brain sees every observation this many ticks late. 1 tick (50 ms) matches a good server connection and keeps reactions human.' },
  'combat.simulated_ping_ms': { type: 'int', min: 0, max: 120, step: 10, label: 'Simulated ping (ms, 0-120)', group: 'Combat',
    about: 'Input lag: the brain\'s controls reach the server this many ms later (rounded to 50 ms ticks). 0 = off (Best Optimization); 40-80 ms trains for public servers.' },
  humanize_aim: { type: 'bool', label: 'Humanize aim (mouse acceleration + sensitivity GCD)', group: 'Combat',
    about: 'Mouse acceleration plus the vanilla sensitivity grid (f^3 x 1.2 degree steps): smooth rotations that rotation checks accept.' },
  'episode.max_steps': { type: 'int', min: 200, max: 20000, step: 100, label: 'Max steps per round', group: 'Rounds',
    about: '2400 steps = 120 s: long enough for a Full Utility fight (3 Healing II potions, 6 golden apples each) to end in a kill.' },
  'episode.stalemate_s': { type: 'int', min: 5, max: 120, step: 1, label: 'Stalemate timeout (s without damage)', group: 'Rounds',
    about: 'A round where nobody deals damage for this long ends. 15 s leaves time to pearl away, heal and re-engage, but stalling never pays.' },
  'kit.preset': { type: 'enum', options: Object.keys(PRESETS), label: 'Kit preset', group: 'Rounds',
    about: 'What both teams get every round. Full Utility trains every skill (sword, axe, shield, bow, pearls, wind charges, cobwebs, potions, golden apples).' },
  'aim.sensitivity': { type: 'number', min: 0, max: 1, step: 0.01, label: 'Aim sensitivity', group: 'Aim',
    about: 'Sets the rotation grid (GCD). 0.65 = steps of about 0.25 degrees: fine enough to track a strafing target at 3 blocks.' },
  'aim.acceleration': { type: 'number', min: 0.05, max: 1, step: 0.01, label: 'Aim acceleration', group: 'Aim',
    about: 'How fast the turn speed eases toward what the brain asks for (1 = instant). 0.8 = snappy but never a 1-tick teleport.' },
  'aim.max_yaw_snap_deg': { type: 'number', min: 5, max: 90, step: 1, label: 'Max yaw snap (deg/tick)', group: 'Aim',
    about: 'Largest sideways turn in one tick. 50 never cuts the largest 30 degree step the brain can ask for, so fast flicks stay possible.' },
  'aim.max_pitch_snap_deg': { type: 'number', min: 5, max: 60, step: 1, label: 'Max pitch snap (deg/tick)', group: 'Aim',
    about: 'Largest up / down turn in one tick (the brain asks for at most 12 degrees).' },
};

// The four-field "?" help (What it does / Recommended / If too low / If too high) of every slider, from bot/reward_help.js.
for (const [k, spec] of Object.entries(SPEC)) spec.help = COMBAT_HELP[k] || null;

// Control Hub > Tuning shows 5 accordion category cards (the Reward Category Freeze Switch ids of bot/rewards.js); every
// combat tunable sits in the card of the behaviour it shapes, next to the rewards / penalties for it.
const TUNING_CATEGORY = {
  'combat.smart_swing_gate': 'aim_crosshair',
  'combat.max_swing_reach': 'aim_crosshair',
  'combat.min_attack_charge': 'aim_crosshair',
  'combat.swing_aim_cone_deg': 'aim_crosshair',
  reaction_delay_ticks: 'aim_crosshair',
  'combat.simulated_ping_ms': 'aim_crosshair',
  humanize_aim: 'aim_crosshair',
  'aim.sensitivity': 'aim_crosshair',
  'aim.acceleration': 'aim_crosshair',
  'aim.max_yaw_snap_deg': 'aim_crosshair',
  'aim.max_pitch_snap_deg': 'aim_crosshair',
  'combat.min_attack_cooldown': 'melee_combos',
  'combat.crit_timing_assist': 'melee_combos',
  'combat.sprint_reset': 'movement_spacing',
  'combat.sprint_reset_ticks': 'movement_spacing',
  'combat.auto_axe': 'shields_utility',
  'combat.axe_cooldown_ticks': 'shields_utility',
  'combat.heal_threshold_hp': 'shields_utility',
  'episode.max_steps': 'survival_match',
  'episode.stalemate_s': 'survival_match',
  'kit.preset': 'survival_match',
};
for (const [k, spec] of Object.entries(SPEC)) spec.category = TUNING_CATEGORY[k];

const AIM_PRESETS = {
  smooth: { label: 'Smooth', about: 'Gentle, slow-turning mouse.', values: { 'aim.sensitivity': 0.35, 'aim.acceleration': 0.35, 'aim.max_yaw_snap_deg': 25, 'aim.max_pitch_snap_deg': 18 } },
  human: { label: 'Human', about: 'The mouse of an average player.', values: { 'aim.sensitivity': 0.5, 'aim.acceleration': 0.55, 'aim.max_yaw_snap_deg': 35, 'aim.max_pitch_snap_deg': 25 } },
  snappy: { label: 'Snappy (Recommended)', about: 'Fast, GCD-aligned flicks that keep the crosshair on a strafing target: the Best Optimization default.', values: { 'aim.sensitivity': 0.65, 'aim.acceleration': 0.8, 'aim.max_yaw_snap_deg': 50, 'aim.max_pitch_snap_deg': 35 } },
};

// "Best Optimization (Recommended)": every tunable above at its shipped default, except the kit (what you train with is your choice).
const BEST_KEYS = Object.keys(SPEC).filter((k) => k !== 'kit.preset');

const getPath = (obj, key) => key.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);
function setPath(obj, key, value) {
  const parts = key.split('.');
  const last = parts.pop();
  const target = parts.reduce((o, k) => (o[k] = o[k] && typeof o[k] === 'object' ? o[k] : {}), obj);
  target[last] = value;
}

/** Current values of every tunable key (defaults from SPEC bounds are not invented: a missing key reads as null). */
function readCombat(file = SETTINGS_FILE) {
  const s = readSettings(file);
  return Object.fromEntries(Object.keys(SPEC).map((k) => [k, getPath(s, k) === undefined ? null : getPath(s, k)]));
}

/** The Best Optimization combat / aim / round values: config/settings.default.json in `dir` (the built-in copy when it is missing). */
function bestCombat(dir = CONFIG_DIR) {
  const d = loadDefaults('settings', dir);
  return Object.fromEntries(BEST_KEYS.map((k) => [k, getPath(d, k)]));
}

/** Validate a partial update. Throws a readable error; returns the cleaned {key: value}. */
function validateCombat(update) {
  if (!update || typeof update !== 'object' || Array.isArray(update)) throw new Error('expected a JSON object');
  const out = {};
  for (const [k, raw] of Object.entries(update)) {
    const spec = SPEC[k];
    if (!spec) throw new Error(`unknown setting "${k}"`);
    if (spec.type === 'bool') {
      if (typeof raw !== 'boolean') throw new Error(`"${k}" must be true or false`);
      out[k] = raw;
    } else if (spec.type === 'enum') {
      let v = raw;
      if (k === 'kit.preset') {
        try {
          v = presetName(raw); // accepts the aliases (axe, uhc, ...)
        } catch (_) {
          v = null;
        }
      }
      if (!spec.options.includes(v)) throw new Error(`"${k}" must be one of: ${spec.options.join(', ')}`);
      out[k] = v;
    } else {
      const v = typeof raw === 'string' && raw.trim() === '' ? NaN : Number(raw);
      if (!Number.isFinite(v)) throw new Error(`"${k}" must be a number`);
      if (v < spec.min || v > spec.max) throw new Error(`"${k}" must be between ${spec.min} and ${spec.max}`);
      if (spec.type === 'int' && !Number.isInteger(v)) throw new Error(`"${k}" must be a whole number`);
      out[k] = spec.type === 'int' ? v : Math.round(v * 1000) / 1000;
    }
  }
  return out;
}

/** Merge into config/settings.json (temp file + rename; keys that are not tunable stay byte-for-byte equal in value). */
function writeCombatAtomic(file, values) {
  updateSettings(file, (s) => {
    for (const [k, v] of Object.entries(values)) setPath(s, k, v);
  });
  return readCombat(file);
}

/** Apply to the live config object (shared by arenas / agents) and to existing agents' aim model. */
function applyLive(cfg, values, manager) {
  for (const [k, v] of Object.entries(values)) setPath(cfg, k, v);
  const agents = [...(manager.arenas || []).flatMap((a) => a.agents()), ...((manager.play && manager.play.agents) || [])];
  for (const a of agents) if (a && a.aim && a.aim.configure) a.aim.configure(cfg.aim || {}, cfg.humanize_aim !== false);
  if (values['kit.preset'] && manager.kit !== values['kit.preset']) manager.setKit(values['kit.preset']);
}

module.exports = { SETTINGS_FILE, SPEC, TUNING_CATEGORY, AIM_PRESETS, BEST_KEYS, bestCombat, readCombat, validateCombat, writeCombatAtomic, applyLive };
