'use strict';

// Plain-English "?" help for every slider in Control Hub > Tuning: the 37 reward weights (config/rewards.json) and every
// combat / Smart Swing Gate / aim / round setting (config/settings.json). Each entry has the four fields the popover shows:
//   description  What it does
//   recommended  the shipped value and why (Best Optimization / Relentless Rush)
//   tooLow       what goes wrong when the value is too low (for a penalty: too close to 0, i.e. too weak)
//   tooHigh      what goes wrong when the value is too high (for a penalty: too negative, i.e. too harsh)
// Pure data: required by bot/rewards.js (REWARD_HELP), bot/combat.js (COMBAT_HELP) and served by GET /api/rewards and /api/combat.

const h = (description, recommended, tooLow, tooHigh) => ({ description, recommended, tooLow, tooHigh });

const REWARD_HELP = {
  // ---- Aim & Crosshair -------------------------------------------------------------------------------------------------
  crosshair_lock_per_tick: h(
    'Paid every tick (20 per second) the crosshair ray is on the enemy hitbox while the fight is live. The round total is capped at 3.0 (75 locked ticks), never more than 40 % of |dying|.',
    '0.04 (Kadambi aim): teaches tight tracking of a strafing target without out-paying a hit or a win.',
    'Too low (0): the bot only aims when it is about to swing, so the first swing after a strafe misses.',
    'Too high (> 0.06): the bot stares at the enemy hitbox instead of moving, pearling or healing, and 1v1 combat can freeze.'),
  on_target_hit_bonus: h(
    'Extra reward for a landed hit whose crosshair ray was on the hitbox (a clean, centred hit, not an edge-of-cone lucky hit).',
    '0.85 (Kadambi aim): about half a hit, so centred aim is clearly worth it.',
    'Too low (0): lucky edge hits count the same as clean ones and aim stays sloppy.',
    'Too high (> hit_landed): the bot waits for the perfect centred shot and lets the enemy swing first.'),
  facing_away_per_tick: h(
    'Small cost every tick (20 per second) the bot looks more than the "looking away" angle off the enemy. Teaches it to keep the crosshair on the target.',
    '-0.04: enough to make tracking the enemy the default, capped per round so it never costs more than 40 % of dying.',
    'Too weak (near 0): the bot wanders with its crosshair, loses track of strafing enemies and swings into air.',
    'Too harsh (far below 0): the bot stares at the enemy instead of turning to escape, pearl or heal, and stops using utility.'),
  facing_away_angle_deg: h(
    'The angle (degrees off the enemy) where "looking away" starts to cost. Inside it, aiming is considered on target.',
    '40: point-blank circle-strafes swing the view 25-35 degrees off the enemy every tick, so 40 keeps close fighting free while real wandering still costs.',
    'Too low (< 30): close strafing already counts as looking away, so the bot is punished for fighting and 1v1 combat can freeze.',
    'Too high (> 90): the bot can look sideways at the enemy for free and never learns tight aim.'),
  close_engagement_bonus: h(
    'Paid every tick the bot faces the enemy AND closes the gap inside 1.8-3.2 blocks. It hunts instead of backing up. Stops after 5 s without a hit so it cannot be farmed.',
    '0.06 (Relentless Rush): strong pull into sword reach; at most 6.0 per calm window, below half a win.',
    'Too low (0): the bot is happy to hover at 4-5 blocks and trade nothing (pacifist play).',
    'Too high (> 0.1): the bot runs into the enemy blindly, eats free hits and forgets to strafe or block.'),

  // ---- Melee & Combos --------------------------------------------------------------------------------------------------
  hit_landed: h(
    'Paid for every melee hit that deals damage. The core reason to fight at all.',
    '1.6 (Relentless Rush): an even trade nets +0.8, so the bot steps in to hit instead of waiting.',
    'Too low (< 0.8): hits do not outweigh the damage you take, so the bot avoids trades and stalls.',
    'Too high (> 3): the bot trades hits at any cost, even 1-for-3, and dies to better players.'),
  combo_2_bonus: h(
    'Extra reward for the 2nd hit in a row within 1.25 s without taking damage.',
    '0.85: rewards holding the combo after the first hit.',
    'Too low: the bot is fine trading hit-for-hit and never builds a combo.',
    'Too high: it is worth more than the hit itself, so the bot fishes for combos instead of finishing.'),
  combo_3_bonus: h(
    'Extra reward for the 3rd hit of a combo (no hit taken in between).',
    '1.35: a 3-hit combo is where 1.21 PvP fights are decided.',
    'Too low (below combo x2): longer combos stop paying more, the bot settles for 2-hit trades.',
    'Too high: the bot overextends chasing the 3rd hit into the enemy\'s counter.'),
  combo_4_bonus: h(
    'Extra reward for the 4th hit of a combo and every hit after it.',
    '1.85: the bonus for keeping the enemy locked until the kill.',
    'Too low (below combo x3): long combos are not worth the risk, so the bot resets to neutral.',
    'Too high (> 3): combos dwarf winning, the bot keeps a weak enemy alive to farm hits.'),
  forward_pressure_bonus: h(
    'Paid once when the bot presses W again right after landing a hit (inside 3.2 blocks or closing in), instead of backing off with S.',
    '0.80 (Relentless Rush): keeps the bot on top of the enemy after every hit; always below the hit itself.',
    'Too low (0): the bot hits and backs off, giving the enemy free time to reset.',
    'Too high (near hit_landed): the bot walks forward even into a shield or a trap.'),
  missed_swing_penalty: h(
    'Cost of a melee swing inside reach that hits nothing (a clean miss, not spam-clicking).',
    '-0.12 (Anti-Miss): a clear cost for whiffs inside reach, still lighter than spam-clicking; the Smart Swing Gate already holds hopeless clicks.',
    'Too weak (0): the bot air-swings, every miss resets the attack cooldown and lowers its real DPS.',
    'Too harsh (< -0.3): the bot becomes afraid to swing and waits too long (passive, low HITS/MIN).'),
  early_swing_penalty: h(
    'Cost of a swing below the Min swing charge (spam-clicking). Must always cost more than a clean miss.',
    '-0.15 (Anti-Miss): always a bit more than a clean miss (-0.12), so spam never beats a timed swing.',
    'Too weak (near 0): the bot spam-clicks, its hits deal a fraction of the damage and never crit.',
    'Too harsh (< -0.5): the bot overthinks timing and lets the enemy swing first every time.'),
  sprint_crit_bonus: h(
    'Extra reward for a critical hit while sprint-jumping (falling, vy < -0.08, charge >= 0.90).',
    '2.0: a sprint crit is the strongest standard melee hit (1.5x damage plus knockback).',
    'Too low: the bot never jumps into its hits and loses damage trades.',
    'Too high (> 3.5): the bot jumps on every approach and becomes predictable (easy to hit-select).'),
  falling_crit_bonus: h(
    'Extra reward for a critical hit while falling without sprint (classic crit, vy < -0.08, charge >= 0.90).',
    '1.0 (Anti-Miss): a bonus, not a goal, so the bot never delays a swing in reach to fish for a crit.',
    'Too low: the bot ignores crits in close-range trades.',
    'Too high (way above sprint crit): the bot drops sprint to crit and loses knockback.'),
  w_tap_combo_bonus: h(
    'Extra reward for a W-tap / S-tap sprint reset between two hits, so every hit carries sprint knockback.',
    '1.1: makes sprint resets a habit.',
    'Too low: the bot holds W and its later hits lose sprint knockback, the enemy gets back in.',
    'Too high (> 2.5): the bot taps W even out of reach just to get the bonus.'),
  hit_select_bonus: h(
    'Extra reward for letting the enemy swing and miss, then hitting right after (hit-selecting).',
    '0.5: a timing skill bonus that does not slow the rush down.',
    'Too low: the bot never baits swings and trades evenly.',
    'Too high (> 1.5): the bot waits for the enemy to swing first instead of pressuring.'),

  // ---- Movement & Spacing ----------------------------------------------------------------------------------------------
  jump_reset_bonus: h(
    'Reward for jumping right as you take a hit, which cuts the knockback you receive.',
    '0.75 (Anti-Miss): jump-resets keep the bot inside reach after a trade, so the next swing lands.',
    'Too low: the bot gets comboed away and loses position after every hit taken.',
    'Too high (> 1.5): the bot jumps constantly hoping to be hit (and eats crits).'),
  strafe_switch_bonus: h(
    'Small reward for switching A/D strafe direction near the enemy (hard to aim at).',
    '0.05: a nudge toward unpredictable movement.',
    'Too low (0): the bot runs in straight lines and is easy to track.',
    'Too high (> 0.2): the bot jitters left and right instead of closing in.'),
  empty_jump_penalty: h(
    'Cost of a jump that was not a jump-reset, a falling crit setup within 0.65 s or a gap close.',
    '-0.02 (Anti-Miss): a hint only, so jump-resets and crit setups are never scared away.',
    'Too weak (0): the bot bunny-hops everywhere and gets hit-selected.',
    'Too harsh (< -0.15): the bot never jumps, losing crits and jump-resets, and 1v1 combat can freeze.'),
  optimal_spacing_per_tick: h(
    'Paid every tick the bot faces the enemy inside the ideal distance band (Ideal distance: closest / farthest). Stops after 10 s without a hit.',
    '0.03: steady pull into the band without being farmable.',
    'Too low (0): the bot has no sense of range and drifts in and out of reach.',
    'Too high (> 0.08): the bot is paid to stand still at the right distance instead of hitting.'),
  spacing_min: h(
    'Closest edge (blocks) of the ideal distance band.',
    '2.35 (Relentless Rush): inside sword reach, close enough to land every swing.',
    'Too low (< 1.5): the bot hugs the enemy, gets body-blocked and misses crits.',
    'Too high (near the farthest edge): the band becomes a thin line the bot can never stay in.'),
  spacing_max: h(
    'Farthest edge (blocks) of the ideal distance band. Must stay inside sword reach (<= 3.3).',
    '2.95 (Relentless Rush): just inside the 3.0-block reach, every swing can connect.',
    'Too low (near the closest edge): the band is too thin to hold while strafing.',
    'Too high (> 3.2): the bot is paid to hover at the edge of reach and trades nothing.'),
  passive_stall_per_s: h(
    'Cost per second of stalling: out of 3.1 blocks and not closing in after the grace time without damage. Shares the facing-away round budget.',
    '-0.15: makes hovering expensive; a full 20 s stall still costs less than dying.',
    'Too weak (0): two bots learn to circle at 5 blocks forever (pacifist stalemates).',
    'Too harsh (< -0.5): running away to heal or pearl is punished, so the bot never resets.'),
  stall_grace_s: h(
    'How many seconds without dealing or taking damage before stalling starts to cost.',
    '2.5: time to reset, heal or reposition without penalty.',
    'Too low (< 1): every short reset is punished, the bot cannot heal or pearl.',
    'Too high (> 6): the bot learns to hover for a few seconds every exchange.'),

  // ---- Shields & Utility -----------------------------------------------------------------------------------------------
  shield_disable_bonus: h(
    'Reward for an axe hit that disables a raised enemy shield for 5 s.',
    '1.8: breaking a shield opens a 5-second window of free hits.',
    'Too low: the bot keeps hitting a raised shield with the sword (no damage).',
    'Too high (> 3.5): the bot carries the axe all fight hoping for shields and loses sword DPS.'),
  shield_block_bonus: h(
    'Reward for blocking an incoming hit with your own shield.',
    '0.3: blocking is good, but not a reason to stop attacking.',
    'Too low: the bot never raises the shield against an axe-less enemy.',
    'Too high (> 1): the bot turtles behind the shield and never attacks.'),
  wind_charge_play_bonus: h(
    'Reward for a useful wind charge: gap close, escape or launching the enemy.',
    '0.5: a full stack of 16 still pays less than one win.',
    'Too low: the bot ignores its wind charges.',
    'Too high (x16 above a win): the bot spams charges instead of fighting.'),
  pearl_play_bonus: h(
    'Reward for a good ender pearl (chasing or disengaging). Always more than the 5 HP pearl damage it costs.',
    '1.3: covers the pearl damage so good pearls are net positive.',
    'Too low (below |damage taken|): every pearl looks like a loss, the bot never uses them.',
    'Too high (> 2.5): the bot throws pearls for no reason.'),
  cobweb_trap_bonus: h(
    'Reward for trapping the enemy in a cobweb.',
    '0.6: 8 cobwebs never out-pay a win.',
    'Too low: the bot never places webs.',
    'Too high: the bot web-spams and forgets to follow up with hits.'),
  bow_hit_bonus: h(
    'Reward for a bow / crossbow hit from more than 4.5 blocks.',
    '1.0: poking is useful but melee wins fights.',
    'Too low: the bot never pulls the bow at range.',
    'Too high (> 2): the bot kites with the bow and refuses to close in.'),
  smart_heal_bonus: h(
    'Reward for healing at the right time (below the Heal below HP, or while safely 6+ blocks away).',
    '0.8: 3 potions + 6 golden apples never out-pay a win.',
    'Too low: the bot dies with heals still in the hotbar.',
    'Too high: the bot runs away to heal constantly.'),
  wasted_heal_penalty: h(
    'Cost of healing while already at 18+ HP.',
    '-0.5: a wasted heal is a lost resource and a free hit for the enemy.',
    'Too weak (0): the bot eats golden apples at full health.',
    'Too harsh (< -1.5): the bot is afraid to heal even when it should.'),

  // ---- Survival & Match ------------------------------------------------------------------------------------------------
  kill_win: h(
    'Reward for winning the round (the enemy dies or falls out).',
    '15: worth more than any farmable shaping reward; the main goal.',
    'Too low (< 8): shaping rewards outweigh winning, the bot farms instead of finishing.',
    'Too high (> 30): rewards become sparse spikes, learning gets noisy and slow.'),
  death_loss: h(
    'Cost of dying. Also sets the per-round budget for the facing-away and stalling penalties (40 % of it, even while Survival & Match is frozen).',
    '-10: dying hurts but never more than a win pays.',
    'Too weak (near 0): the bot throws itself into fights with no regard for health.',
    'Too harsh (< -25): the bot becomes scared, runs and stalls instead of trading.'),
  damage_taken: h(
    'Cost for every hit the bot takes.',
    '-0.8: half a Relentless Rush hit, so even trades are positive and losing trades are not.',
    'Too weak (near 0): the bot ignores incoming damage and face-tanks everything.',
    'Too harsh (< -1.6): taking any hit outweighs landing one, the bot becomes passive.'),
  ring_out_penalty: h(
    'Cost of falling out of the arena. Always at least as bad as dying, so it is never an escape hatch.',
    '-22: worse than dying.',
    'Too weak (above death_loss): jumping off the edge becomes a cheap way out of a lost fight.',
    'Too harsh (< -28): the bot is afraid of the edge and gets cornered in the middle.'),
  outnumbered_retreat_bonus: h(
    'Team rounds only: reward for backing off when your team is outnumbered.',
    '0.1: a hint to regroup, not a reason to run.',
    'Too low: the bot dives 1v2 fights and dies.',
    'Too high (> 0.5): the bot runs from every team fight.'),
};

// Every combat / aim / round slider in Control Hub > Tuning (bot/combat.js SPEC).
const COMBAT_HELP = {
  'combat.min_attack_cooldown': h(
    'Attack charge below which a swing counts as spam-clicking (pays the early-swing penalty).',
    '0.90: vanilla crits, sprint knockback and sweeps need more than 90 % charge.',
    'Too low (< 0.7): spam-clicks go unpunished, damage per hit drops sharply.',
    'Too high (1.0): even perfectly timed swings are called early by a tick of jitter.'),
  'combat.smart_swing_gate': h(
    'When on, a click only swings when it can land: enemy inside Max swing reach, crosshair inside the aim cone, weapon charged.',
    'On: no air swings that reset the cooldown.',
    'Off: the brain can air-swing; HIT % drops and the cooldown is wasted.',
    'Always on is the recommended setting; there is no "too high".'),
  'combat.max_swing_reach': h(
    'How far (blocks, with a one-tick velocity lead) the enemy may be for the Smart Swing Gate to let a click through.',
    '3.15 (Anti-Miss): vanilla 3.0-block reach plus a one-tick (50 ms) movement lead, so moving targets are not clipped at the edge.',
    'Too low (< 3.05): the bot holds clicks while the enemy is already in reach and gets hit first.',
    'Too high (> 3.5): clicks go out before the enemy is reachable and become air swings (missed-swing penalties).'),
  'combat.min_attack_charge': h(
    'Smart Swing Gate: minimum weapon charge for a click to swing (an axe breaking a raised shield may swing early).',
    '0.90 (Anti-Miss): no under-charged swings right after a knockback trade; crits and sprint knockback still apply.',
    'Too low (< 0.7): weak, crit-less hits get through and reset the cooldown.',
    'Too high (1.0): the bot always swings a tick late and loses first-hit races.'),
  'combat.swing_aim_cone_deg': h(
    'Smart Swing Gate: how far off the enemy (degrees, sideways or up / down) the crosshair may be for a click to swing.',
    '20 (Anti-Miss): a player\'s angular hitbox width at 2.35-2.95 blocks plus a little aim jitter.',
    'Too low (< 12): the gate holds clicks the hitbox would have caught at close range.',
    'Too high (> 35): clicks swing with the crosshair beside the enemy (air swings).'),
  'combat.sprint_reset': h(
    'Sprint-reset engine after every sprint hit: wtap = release W for a tick, stap = tap S, off = only what the brain presses.',
    'wtap: the tournament standard, every hit of a combo carries sprint knockback.',
    'off: later hits of a combo lose sprint knockback.',
    'stap slows you down more than wtap; pick it only for a defensive style.'),
  'combat.sprint_reset_ticks': h(
    'How many ticks the sprint reset lasts.',
    '1 tick (50 ms): the shortest gap that still restarts the sprint.',
    'It cannot go below 1.',
    '2 ticks: the bot slows down noticeably between hits.'),
  'combat.crit_timing_assist': h(
    'Holds a swing asked for while rising (at most 6 ticks) until the jump is falling, turning jump + click into a real crit.',
    'Off (Anti-Miss): a held swing can wait past the reach window while knockback separates you; the brain times crits itself.',
    'Off: some jump-attacks land on the way up as normal hits.',
    'On: jump + click becomes a falling crit, but a held swing may come after the enemy left reach (a miss).'),
  'combat.auto_axe': h(
    'Hotbar-switch to the axe for the hit that disables a raised shield, then straight back to the sword.',
    'On for any kit with an axe.',
    'Off: the bot keeps hitting raised shields with the sword.',
    'There is no "too high": turn it off only for sword-only formats.'),
  'combat.axe_cooldown_ticks': h(
    'Axe attack cooldown in ticks (vanilla 1.21 iron axe: 20 / 0.9 = 22.22).',
    '22.22: matches the real server so charge readings are right.',
    'Too low: the bot thinks the axe is ready before it is and swings under-charged.',
    'Too high: the bot waits longer than needed between axe hits.'),
  'combat.heal_threshold_hp': h(
    'Health below which a golden apple / potion is a smart heal.',
    '12 HP: heal before a combo can finish you.',
    'Too low (< 6): the bot heals too late and dies with heals left.',
    'Too high (> 16): heals at high health look smart and get wasted.'),
  reaction_delay_ticks: h(
    'Simulated ping: the brain sees every observation this many ticks late (training and Fight Bot; not in Screen Control).',
    '1 tick (50 ms): matches a good server connection.',
    '0: the brain learns superhuman reactions it cannot use on real servers.',
    '3 (150 ms): the bot reacts like a laggy player.'),
  'combat.simulated_ping_ms': h(
    'Simulated ping: every decided control (keys, clicks, mouse) reaches the server this many milliseconds later (whole ticks of 50 ms), on top of the reaction delay. Train for laggy servers.',
    '0 ms for local training; 40-80 ms to prepare a brain for a typical public server.',
    '0: the brain only ever sees instant inputs.',
    '120 ms: two ticks of input lag, hits and jump-resets land late.'),
  humanize_aim: h(
    'Mouse acceleration plus the vanilla sensitivity grid (GCD): smooth rotations that rotation checks accept.',
    'On: smooth, human-looking rotations.',
    'Off: rotations snap in one tick (unnatural, flagged by anti-cheats).',
    'Always on is recommended; there is no "too high".'),
  'episode.max_steps': h(
    'Longest round in steps (20 per second) before it ends as a draw.',
    '2400 steps = 120 s: room for a full utility fight to end in a kill.',
    'Too low (< 800): rounds end before a kill, the bot never learns to finish.',
    'Too high (> 6000): stalled rounds waste training time.'),
  'episode.stalemate_s': h(
    'A round ends when nobody deals damage for this many seconds.',
    '15 s: time to pearl away, heal and re-engage, but stalling never pays.',
    'Too low (< 6): normal resets end the round early.',
    'Too high (> 40): pacifist stalemates eat training time.'),
  'kit.preset': h(
    'What both teams get every round.',
    'Full Utility trains every skill (sword, axe, shield, bow, pearls, wind charges, cobwebs, potions, golden apples).',
    'A narrow kit (sword only) trains fewer skills.',
    'A huge kit slows early learning: start simple if the brain is new.'),
  'aim.sensitivity': h(
    'Sets the rotation grid (GCD) like the in-game mouse sensitivity.',
    '0.65: steps of about 0.25 degrees, fine enough for a strafing target at 3 blocks.',
    'Too low: coarse-feeling, slow turns.',
    'Too high: large rotation steps that overshoot small corrections.'),
  'aim.acceleration': h(
    'How fast the turn speed eases toward what the brain asks for (1 = instant).',
    '0.8: snappy but never a one-tick teleport.',
    'Too low (< 0.4): the crosshair lags behind a strafing enemy.',
    'Too high (1.0): instant snaps that look robotic.'),
  'aim.max_yaw_snap_deg': h(
    'Largest sideways turn in one tick.',
    '50: never cuts the largest 30 degree step the brain can ask for.',
    'Too low (< 30): fast flicks are cut and the bot loses targets that strafe around it.',
    'Too high (> 70): unnatural 180s in one tick.'),
  'aim.max_pitch_snap_deg': h(
    'Largest up / down turn in one tick.',
    '35: the brain asks for at most 12 degrees per tick.',
    'Too low (< 12): the bot cannot follow a jumping enemy.',
    'Too high: no practical effect beyond 35.'),
};

module.exports = { REWARD_HELP, COMBAT_HELP };
