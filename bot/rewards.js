'use strict';

// Reward weights shared with the dashboard: defaults, slider ranges, HUD flash labels and the
// atomic writer behind POST /api/rewards. Pure Node (fs/path only) so it is unit-testable.
// rl/rewards.py holds the same keys and reloads config/rewards.json between rollouts.

const fs = require('fs');
const path = require('path');

const DEFAULTS_FILE = path.join(__dirname, '..', 'config', 'rewards.default.json');
const { CANONICAL_REWARDS, readObject, writeJsonAtomic, backupBroken } = require('./defaults');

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
  { id: 'Spacing & Aim', about: 'Per-tick shaping: the ideal distance band, facing the enemy and no passive stalling.' },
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
  facing_away_per_tick: 'Looking away from the enemy (every tick)',
  spacing_min: 'Ideal distance: closest (blocks)',
  spacing_max: 'Ideal distance: farthest (blocks)',
  facing_away_angle_deg: '"Looking away" starts at this angle (degrees)',
};

// "?" help for every reward slider (Control Hub > Tuning): what the reward does, the healthy range around the shipped default and
// the failure mode on either side. [description, healthy range, if too low, if too high]; `recommended` adds the default itself.
const HELP = {
  hit_landed: ['Paid for every melee hit that connects (sword or axe). The backbone of every fight: the bot learns that touching the enemy is what counts.',
    '1.3 - 2.0', 'Hits feel worthless next to the shaping terms: the bot dances at range, chases spacing points and never commits.',
    'Trades at any price: it eats two hits to land one and face-tanks crits, because any hit is worth the damage.'],
  sprint_crit_bonus: ['Extra for a sprint-jump critical hit (falling, vy < -0.08, full charge): the 1.5x damage burst that wins trades.',
    '1.5 - 2.6', 'It stops jumping into hits: plain swings only, no burst damage, it loses every even trade to a critting player.',
    'It jumps before every hit, even when grounded swings would land faster, and loses tempo to W-tap players.'],
  falling_crit_bonus: ['Extra for a falling crit without sprint (standing jump, off the ground, charge >= 0.90).',
    '1.2 - 2.2', 'Never times a crit off a jump-reset or a ledge: free 1.5x damage left on the table.',
    'Hops in place waiting for crits instead of pressing forward; it out-values the sprint crit and kills momentum.'],
  w_tap_combo_bonus: ['Paid for a hit landed right after a W-tap / S-tap sprint reset: the next hit carries sprint knockback, which keeps a combo going.',
    '1.0 - 1.6', 'Hits without resetting sprint: weak knockback, the enemy turns around and trades back after every hit.',
    'Taps W so often it loses forward speed and lets the enemy walk out of reach between hits.'],
  combo_2_bonus: ['Extra for the 2nd hit in a row (within 1.25 s, without taking a hit back).',
    '0.85 - 1.3', 'One hit and out: the bot backs off after every hit instead of following up.',
    'Gets greedy for the 2nd hit and walks into the enemy\'s counter-swing.'],
  combo_3_bonus: ['Extra for the 3rd hit in a row: rewards keeping the enemy stunned in knockback.',
    '1.35 - 1.9', 'Chains stop at two hits: the enemy always gets a free swing back.',
    'Over-commits into a cornered enemy and ignores its own health.'],
  combo_4_bonus: ['Extra for the 4th hit in a row and every one after: a full true combo.',
    '1.85 - 2.6', 'Never learns long combos; fights become 1-for-1 trades.',
    'Chases combos off the edge of the arena and into ring-outs.'],
  forward_pressure_bonus: ['Paid for pressing W again right after landing a hit (instead of backing off with S).',
    '0.45 - 1.0 (always below Landing a hit)', 'Hits and retreats: the enemy recovers between every hit and the bot stalls at the edge of reach.',
    'Suicidal rushing: walks forward through crits and shields because pressure pays more than not getting hit.'],
  jump_reset_bonus: ['Paid for jumping on the tick a hit lands on you: vanilla knockback is reduced when you are off the ground.',
    '0.3 - 0.9', 'Takes full knockback every time and gets comboed into the wall.',
    'Jumps constantly hoping to be hit, wasting crits and showing empty-jump penalties.'],
  hit_select_bonus: ['Paid for letting the enemy swing first and miss, then hitting back inside their cooldown.',
    '0.25 - 0.7', 'Always swings first, even into a full-charge enemy who wins the trade.',
    'Waits for the enemy to swing: hesitation, hovering just outside 3.0-block reach and passive stalemates.'],
  strafe_switch_bonus: ['Small per-switch reward for changing A/D strafe direction near the enemy (harder to aim at).',
    '0.02 - 0.1', 'Runs in straight lines and is easy to track.',
    'Jitters left-right instead of closing in: reward farming with no hits.'],
  shield_disable_bonus: ['Paid for a full-charge axe hit that disables a raised enemy shield for 5 s.',
    '1.4 - 2.4', 'Keeps hitting a raised shield with the sword for zero damage.',
    'Swaps to the axe even against an unshielded enemy and loses sword DPS.'],
  shield_block_bonus: ['Paid for blocking an incoming hit with your own raised shield.',
    '0.2 - 0.6', 'Never raises the shield: eats every axe and sword hit.',
    'Turtles behind the shield all round, never attacks, and gets shield-broken by an axe.'],
  wind_charge_play_bonus: ['Paid for a useful wind charge: a gap close, an escape or a launch into a falling crit.',
    '0.3 - 0.8 (x16 stays below a win)', 'Ignores wind charges: no gap closes or escapes in Mace / SMP kits.',
    'Spams the whole stack for the bonus instead of fighting (reward farming).'],
  pearl_play_bonus: ['Paid for a good ender pearl: chasing a fleeing enemy or disengaging at low health. Must beat the 5 HP pearl damage.',
    '0.9 - 1.6 (more than |Taking damage|)', 'Never pearls: enemies escape and low-HP fights are always lost.',
    'Throws pearls for the reward even when standing in reach of the enemy.'],
  cobweb_trap_bonus: ['Paid when the enemy gets stuck in a cobweb you placed.',
    '0.4 - 0.9 (x8 stays below a win)', 'Never uses cobwebs in UHC / SMP kits.',
    'Places webs all round instead of hitting (reward farming).'],
  bow_hit_bonus: ['Paid for a bow / crossbow hit from more than 4.5 blocks.',
    '0.7 - 1.3', 'Never shoots a running enemy; ranged kits play like sword-only.',
    'Stands back and kites with the bow even when a melee rush would win.'],
  smart_heal_bonus: ['Paid for healing (golden apple / potion) below 12 HP, or safely away from the enemy.',
    '0.6 - 1.4 (x9 stays below a win)', 'Ignores healing and dies with potions in the hotbar.',
    'Disengages to heal at every chance and loses tempo (heal farming).'],
  wasted_heal_penalty: ['Charged for healing when already at 18+ HP.',
    '-0.3 to -1.0', 'Burns all gaps and potions at full health early in the round.',
    'Afraid to heal at all, even when it should.'],
  outnumbered_retreat_bonus: ['Team rounds: paid for backing off while outnumbered.',
    '0.05 - 0.5', 'Fights 1v2 to the death in team modes.',
    'Runs from every team fight instead of helping its teammate.'],
  kill_win: ['Paid once for winning the round: the main goal every other reward serves.',
    '12 - 20', 'Shaping rewards matter more than winning: the bot farms hits and never finishes.',
    'Shaping becomes noise: the bot learns slowly and takes desperate risks.'],
  death_loss: ['Charged once for dying.',
    '-8 to -14', 'Dying costs nothing: reckless trades at low HP.',
    'Fear of dying: passive play and running away instead of fighting back.'],
  damage_taken: ['Charged for every hit you take. Pairs with Landing a hit: a fair trade should stay at or above zero.',
    '-0.4 to -0.8 (|value| <= Landing a hit)', 'Face-tanks every hit and ignores the enemy\'s crits.',
    'Fear of swinging: backs away instead of trading, hovers outside reach and loses on stalemates.'],
  ring_out_penalty: ['Charged for falling out of the arena; always at least as bad as dying, so the edge is never an escape hatch.',
    '-18 to -26 (<= Dying)', 'Walks off the edge to end a losing round early.',
    'Hugs the arena centre and gives up space under pressure.'],
  missed_swing_penalty: ['Charged for a swing with the enemy in reach that does not hit (the Smart Swing Gate already blocks air swings).',
    '-0.03 to -0.12', 'Wild air-clicking: swings at anything and resets its own cooldown.',
    'Hesitation: fear of swinging, waits for a perfect angle and lets the enemy hit first.'],
  early_swing_penalty: ['Charged for a swing below the Min swing charge (spam-clicking). Always a bit more than a clean miss.',
    '-0.08 to -0.2 (below the missed-swing penalty)', 'Spam-clicks: weak partial-charge hits with no crits or knockback.',
    'Waits too long after the cooldown is full and gives the enemy the first hit.'],
  empty_jump_penalty: ['Charged for a jump with no jump-reset, no falling crit within 0.65 s and no gap close.',
    '-0.05 to -0.2', 'Bunny-hops all round and loses speed and aim.',
    'Never jumps, so no crits and no jump-resets.'],
  passive_stall_per_s: ['Charged per second when nobody dealt damage for the grace time and the bot is out of reach and not closing in.',
    '-0.2 to -0.45 (a full stall stays cheaper than dying)', 'Passive waiting: stalemates and circling at 5+ blocks.',
    'Suicidal rushing into a shield or a cobweb just to stop the drain.'],
  optimal_spacing_per_tick: ['Paid every tick the bot faces the enemy inside the ideal distance band (stops after 10 s with no hits).',
    '0.02 - 0.05', 'Ignores spacing: either face-hugs or drifts out of reach.',
    'Hovers in the band farming points instead of swinging (reward farming).'],
  close_engagement_bonus: ['Paid every tick the bot faces the enemy and closes in at 1.8-3.2 blocks: it hunts instead of backing up (stops after 10 s with no hits).',
    '0.03 - 0.08', 'Fails to close distance: waits for the enemy to come.',
    'Runs in and out of reach to farm the bonus instead of hitting.'],
  facing_away_per_tick: ['Charged every tick the crosshair is more than the "looking away" angle off the enemy (capped per round).',
    '-0.04 to -0.1', 'Turns its back and runs, loses track of a strafing enemy.',
    'Locks on so hard it never turns to pearl, heal or escape.'],
  spacing_min: ['Closest edge of the ideal distance band (blocks).',
    '2.2 - 2.6', 'Face-hugs: easy to crit and to combo.',
    'Pushes the band toward the edge of reach and the bot stops getting in range.'],
  spacing_max: ['Farthest edge of the ideal distance band (blocks). Keep it strictly inside the 3.0-block reach.',
    '2.8 - 3.0', 'The band gets too narrow to reach; spacing barely pays.',
    'Hovers just outside 3.0-block reach where it can never land a hit.'],
  facing_away_angle_deg: ['How far off the enemy (degrees) the crosshair may drift before "Looking away" is charged.',
    '35 - 60', 'Strict: normal strafing and flicks are punished, aim gets jittery.',
    'Loose: the bot can look half away and still count as facing.'],
  stall_grace_s: ['Seconds without damage before passive stalling starts to cost.',
    '1.0 - 2.5', 'Punished while still repositioning after a hit; panicky rushes.',
    'Long passive waits before the stall penalty kicks in.'],
};
const fmtNum = (v) => (Number.isInteger(v) ? String(v) : String(Number(Number(v).toFixed(4))));
const REWARD_HELP = Object.fromEntries(Object.entries(HELP).map(([k, [description, range, tooLow, tooHigh]]) =>
  [k, { description, recommended: `${fmtNum(DEFAULT_REWARDS[k])} (Best Optimization; healthy range ${range})`, tooLow, tooHigh }]));

const REWARD_META = Object.fromEntries(
  Object.entries(SPEC).map(([k, [min, max, step, flash, group]]) => [k, { default: DEFAULT_REWARDS[k], min, max, step, flash, group, label: LABELS[k] || k, help: REWARD_HELP[k] }])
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
      hit_landed: 1.8, sprint_crit_bonus: 2.6, falling_crit_bonus: 2.0, w_tap_combo_bonus: 1.5, combo_3_bonus: 1.8, combo_4_bonus: 2.4,
      forward_pressure_bonus: 0.9, kill_win: 18, death_loss: -8, damage_taken: -0.5, missed_swing_penalty: -0.04, early_swing_penalty: -0.08,
      passive_stall_per_s: -0.38, outnumbered_retreat_bonus: 0.05,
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
// "Relentless Rush" (Control Hub > Tuning): the inside-reach rush rewards plus the 3.65 / 52 deg / 0.85 Smart Swing Gate, applied
// and saved together by POST /api/tuning/relentless. These ARE the shipped defaults for these keys; the button puts them back
// after hand-tuning without touching any other reward, the kit or the aim.
const RELENTLESS_RUSH = Object.freeze({
  label: 'Relentless Rush',
  about: 'Attack on cooldown inside reach: bigger hits, W-tap and combo chain, forward pressure, a 2.35-2.95 block spacing band strictly inside the 3.0-block reach, a light missed-swing cost, a 1.5 s stall grace, and the 3.65 block / 52 degree / 0.85 charge swing gate.',
  rewards: Object.freeze({
    hit_landed: 1.6, w_tap_combo_bonus: 1.35, combo_2_bonus: 1.1, combo_3_bonus: 1.65, combo_4_bonus: 2.2, forward_pressure_bonus: 0.8,
    close_engagement_bonus: 0.06, spacing_min: 2.35, spacing_max: 2.95, missed_swing_penalty: -0.05, early_swing_penalty: -0.1, damage_taken: -0.55,
    hit_select_bonus: 0.35, passive_stall_per_s: -0.35, stall_grace_s: 1.5, facing_away_per_tick: -0.08,
  }),
  combat: Object.freeze({ 'combat.smart_swing_gate': true, 'combat.max_swing_reach': 3.65, 'combat.swing_aim_cone_deg': 52, 'combat.min_attack_charge': 0.85 }),
});

const REWARD_PRESETS = Object.fromEntries(
  Object.entries(PRESET_OVERRIDES).map(([id, p]) => [id, { label: p.label, about: p.about, values: { ...DEFAULT_REWARDS, ...p.values } }])
);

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

/** Flashes ("+1.0 HIT", "-0.8 HURT"...) from one bot's step events. `blocked` = reward keys switched off by skills. */
function rewardFlashes(ev, r, blocked) {
  const rw = { ...DEFAULT_REWARDS, ...(r || {}) };
  const out = [];
  if (!ev) return out;
  for (const [event, key] of Object.entries(EVENT_REWARD)) {
    const label = REWARD_META[key].flash;
    if (ev[event] && label && !(blocked && blocked.has(key))) out.push({ label, delta: rw[key] });
  }
  if (ev.hit && ev.combo >= 2) {
    const key = COMBO_KEYS[Math.min(ev.combo, 4)];
    if (!(blocked && blocked.has(key))) out.push({ label: REWARD_META[key].flash, delta: rw[key] });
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
  writeJsonAtomic(file, ordered);
  return ordered;
}

module.exports = { CANONICAL_REWARDS, loadDefaultRewards, DEFAULT_REWARDS, REWARD_META, REWARD_HELP, RELENTLESS_RUSH, REWARD_GROUPS, REWARD_PRESETS, EVENT_REWARD, COMBO_KEYS, rewardFlashes, mergeRewards, readRewards, writeRewardsAtomic };
