'use strict';

// The ONE place that knows the shipped defaults in code. config/settings.default.json and config/rewards.default.json
// are tracked files, but they can be deleted (OneDrive sync, a bad update, a tidy-up): every entry point (START.bat / start.sh, UPDATE_REPAIR.bat / update-repair.sh,
// the bot server, setup_local_server.js, the updater, Python through `node bot/defaults.js`) calls ensureConfig() first, which
//   - recreates a missing / corrupted *.default.json from the objects below (a corrupted one is kept as <file>.broken),
//   - creates config/settings.json / rewards.json from the defaults when missing (a corrupted one is kept as <file>.broken),
//   - merges keys that a newer version added into your local files without touching your values.
// A test keeps these objects identical to the tracked files.

const fs = require('fs');
const path = require('path');

const deepFreeze = (o) => {
  Object.values(o).forEach((v) => v && typeof v === 'object' && deepFreeze(v));
  return Object.freeze(o);
};

const CANONICAL_SETTINGS = deepFreeze({
  "parallel_arenas": 20,
  "team_size": 1,
  "humanize_aim": true,
  "reaction_delay_ticks": 1,
  "compute_device": "auto",
  "custom_device": "",
  "rewards_enabled": {
    "aim_crosshair": true,
    "melee_combos": true,
    "movement_spacing": true,
    "shields_utility": true,
    "survival_match": true
  },
  "server": {
    "host": "127.0.0.1",
    "port": 25565,
    "version": null,
    "auth": "offline",
    "referee_name": "Referee",
    "play_name": "PvpBot",
    "join_stagger_ms": 250,
    "command_interval_ms": 20
  },
  "local_server": {
    "dir": "local_server",
    "jar": "paper.jar",
    "minecraft_version": "1.21.11",
    "max_ram": "8G",
    "min_ram": "2G",
    "java_args": [
      "-XX:+UseG1GC",
      "-XX:+AlwaysPreTouch",
      "-XX:+PerfDisableSharedMem",
      "-XX:+ParallelRefProcEnabled",
      "-XX:MaxGCPauseMillis=15",
      "-XX:+UnlockExperimentalVMOptions",
      "-XX:+DisableExplicitGC",
      "-XX:G1NewSizePercent=30",
      "-XX:G1MaxNewSizePercent=40",
      "-XX:G1HeapRegionSize=8M",
      "-XX:G1ReservePercent=15",
      "-XX:InitiatingHeapOccupancyPercent=20",
      "-Dio.netty.eventLoopThreads=4"
    ],
    "ready_timeout_s": 240
  },
  "bridge": {
    "host": "127.0.0.1",
    "port": 8765
  },
  "viewer": {
    "enabled": true,
    "host": "0.0.0.0",
    "port": 3001,
    "ws_port": 3002,
    "interval_ms": 50,
    "duel_interval_ms": 33,
    "turbo_interval_ms": 200,
    "takeover_interval_ms": 20,
    "hud_interval_ms": 250,
    "default_arena": 1,
    "open_browser": true
  },
  "arenas": {
    "spacing": 0,
    "origin": {
      "x": 0,
      "y": 100,
      "z": 0
    },
    "width": 33,
    "height": 20,
    "layout": "flat",
    "radius": 16,
    "spawn_distance": 5,
    "ring_out_drop": 2.5,
    "build_on_start": true
  },
  "episode": {
    "step_ms": 50,
    "max_steps": 2400,
    "stalemate_s": 15,
    "settle_ms": 250
  },
  "combat": {
    "reach": 3.0,
    "hitbox_margin": 0.1,
    "min_attack_cooldown": 0.9,
    "smart_swing_gate": true,
    "max_swing_reach": 3.15,
    "min_attack_charge": 0.9,
    "swing_aim_cone_deg": 20,
    "simulated_ping_ms": 0,
    "crit_fall_vy": -0.08,
    "place_reach": 4.5,
    "sword_cooldown_ticks": 12.5,
    "axe_cooldown_ticks": 22.22,
    "auto_axe": true,
    "shield_disable_ms": 5000,
    "wind_charge_cooldown_ms": 500,
    "pearl_cooldown_ms": 1000,
    "eat_ms": 1650,
    "potion_intent_ms": 700,
    "bow_draw_ms": 1000,
    "bow_min_range": 4.5,
    "heal_threshold_hp": 12.0,
    "wasted_heal_hp": 18.0,
    "safe_heal_dist": 6.0,
    "mace_cooldown_ticks": 33.33,
    "sprint_reset": "wtap",
    "sprint_reset_ticks": 1,
    "crit_timing_assist": false,
    "cooldown_sync": true
  },
  "aim": {
    "sensitivity": 0.65,
    "acceleration": 0.8,
    "max_yaw_snap_deg": 50,
    "max_pitch_snap_deg": 35
  },
  "mechanics": {
    "tap_window_ms": 300,
    "combo_window_ms": 1200,
    "sprint_memory_ms": 600,
    "jump_reset_ms": 100,
    "bait_ms": 250,
    "counter_ms": 600,
    "strafe_min_hold_ms": 150,
    "strafe_reward_cooldown_ms": 500,
    "strafe_near_blocks": 4.5,
    "combo_chain_ms": 1250,
    "pressure_window_ms": 600,
    "retreat_ticks": 3,
    "crit_jump_window_ms": 650,
    "engage_blocks": 4.5
  },
  "kit": {
    "preset": "utility"
  },
  "env": {
    "obs_dim": 43,
    "frame_stack": 4,
    "action_dims": [
      3,
      3,
      2,
      2,
      2,
      9,
      7,
      2,
      10
    ],
    "yaw_bins_deg": [
      -30,
      -12,
      -5,
      -1.5,
      0,
      1.5,
      5,
      12,
      30
    ],
    "pitch_bins_deg": [
      -12,
      -4,
      -1,
      0,
      1,
      4,
      12
    ]
  },
  "play": {
    "skill": 10
  },
  "match": {
    "target": "local",
    "host": "",
    "port": 25565,
    "team_size": 1,
    "red_brain": "",
    "blue_brain": "standing_dummy",
    "reaction_delay_ticks": 0
  },
  "screen": {
    "fps": 120,
    "capture": "auto",
    "tracking": "kalman",
    "mouse_interp": true,
    "kit": "",
    "detect_width": 320,
    "mc_sensitivity": 0.5,
    "use_options_txt": true,
    "options_path": "",
    "countdown_s": 0,
    "require_nameplate": false,
    "window_title": "Minecraft",
    "profile": "tournament",
    "auto_search": true,
    "search_sweep_deg": 85,
    "search_speed_deg_s": 140,
    "search_jump_every_s": 1.6,
    "search_stall_s": 0.45,
    "search_turn_deg": 110,
    "lock_hysteresis_ms": 350,
    "max_turn_deg_per_frame": 6.5,
    "aim_smoothing": 0.38,
    "static_filter": true,
    "creator_hud": true,
    "overlay": {
      "enabled": true,
      "mode": "full",
      "corner": "top-right",
      "opacity": 0.88
    }
  },
  "curriculum": {
    "enabled": true,
    "stages": [
      "standing_dummy",
      "strafing_dummy",
      "jump_dummy",
      "scripted_pvp_bot",
      "parallel_selfplay",
      "team_selfplay"
    ],
    "team_stage_size": 2,
    "sparring_noise": true,
    "promote_win_rate": 0.75,
    "min_episodes": 100,
    "window": 100
  },
  "drills": {
    "active": "",
    "ladder": {
      "enabled": false
    },
    "locks": {
      "move": false,
      "jump": false,
      "sprint": false,
      "attack": false,
      "look": false,
      "shield": false,
      "hotbar": false
    }
  },
  "elo": {
    "start": 1000,
    "k": 16,
    "opponent_ratings": {
      "standing_dummy": 600,
      "strafing_dummy": 800,
      "jump_dummy": 900,
      "scripted_pvp_bot": 1000
    }
  },
  "opponent_pool": {
    "size": 2,
    "arena_fraction": 0.2,
    "update_steps": 51200
  },
  "inference": {
    "temperature": 0,
    "compile": false
  },
  "league": {
    "enabled": true,
    "mix": false,
    "stages": [
      "team_selfplay"
    ],
    "self_play_share": 0.35,
    "archetype_share": 0.35,
    "snapshot_every_steps": 204800,
    "max_snapshots": 6,
    "snapshot_elos": [
      2000,
      2500,
      2800,
      3100
    ],
    "prior_games": 5
  },
  "pacer": {
    "adaptive": true,
    "min_tps": 20,
    "max_tps": 200,
    "turbo_tps": 400,
    "lockstep": true,
    "lockstep_tolerance": 1.25,
    "target_ack_pct": 99,
    "max_lag_ms": 60,
    "arena_stall_s": 3,
    "window_ms": 2000,
    "gap_ms": 250,
    "mspt_ramp_ms": 2.2,
    "mspt_throttle_ms": 3.5,
    "mspt_poll_ms": 2000
  },
  "auto_optimize": {
    "enabled": false,
    "min_arenas": 2,
    "max_arenas": 60,
    "window_s": 15,
    "mspt_target_ms": 2.2,
    "mspt_up_ms": 1.8,
    "mspt_down_ms": 2.8
  },
  "gauntlet": {
    "matches_per_archetype": 10,
    "archetypes": [
      "Pro_WTap_Rusher",
      "Pro_HitSelect_Baiter",
      "Pro_Crit_JumpReset",
      "Pro_Strafe_Mixup",
      "Pro_Shield_Axe_Breaker"
    ],
    "auto_interval_steps": 250000,
    "auto_matches_per_archetype": 3
  },
  "tournament": {
    "rounds_per_pair": 2,
    "arenas": 4,
    "max_participants": 8
  },
  "replay": {
    "keep": 25,
    "max_frames": 2400,
    "persist": true,
    "dir": "replays"
  },
  "demos": {
    "learn_from_duels": false,
    "dir": "replays/human_demos",
    "max_frames": 2400,
    "min_frames": 40,
    "finetune_epochs": 4,
    "finetune_lr": 0.0001,
    "finetune_kl_coef": 0.5
  },
  "takeover": {
    "record": false,
    "mouse_deg_per_px": 0.15,
    "username": "",
    "auth": "offline",
    "auto_hunt": false,
    "auto_requeue": false,
    "hunt_radius": 64,
    "engage_distance": 6,
    "requeue_command": "",
    "requeue_macro": [],
    "requeue_delay_s": 3,
    "requeue_step_gap_s": 0.6,
    "reconnect_delay_s": 10
  },
  "controllers": [],
  "training": {
    "n_steps": 512,
    "batch_size": 1024,
    "n_epochs": 4,
    "learning_rate": 0.0003,
    "gamma": 0.99,
    "gae_lambda": 0.95,
    "clip_range": 0.2,
    "ent_coef": 0.01,
    "net_arch": [
      256,
      256
    ],
    "seed": 0,
    "dashboard_interval_s": 1.0,
    "frozen_kl_coef": 1.0,
    "frozen_kl_steps": 16,
    "ent_anneal": true,
    "ent_schedule": [
      [
        0,
        0.01
      ],
      [
        1500,
        0.01
      ],
      [
        2500,
        0.006
      ],
      [
        3000,
        0.004
      ]
    ],
    "target_kl": 0.03,
    "lr_end": 8e-05,
    "lr_decay_steps": 20000000,
    "min_lr": 5e-05
  },
  "rl": {
    "min_ent_coef": 0.008,
    "cpu_threads": 4,
    "matmul_precision": "high"
  },
  "stability": {
    "enabled": true,
    "benchmark_every_steps": 125000,
    "matches_per_archetype": 6,
    "seed": 1234,
    "max_drop": 0.12,
    "early_swing_jump": 12,
    "stall_jump": 12,
    "lr_backoff": 0.75,
    "archetype_share": 0.25,
    "blend_share": 0.2,
    "blend_steps": 100000
  },
  "storage": {
    "model_dir": "models",
    "checkpoint_every_steps": 102400
  }
});

const CANONICAL_REWARDS = deepFreeze({
  "hit_landed": 1.6,
  "sprint_crit_bonus": 2,
  "falling_crit_bonus": 1,
  "w_tap_combo_bonus": 1.1,
  "combo_2_bonus": 0.85,
  "combo_3_bonus": 1.35,
  "combo_4_bonus": 1.85,
  "forward_pressure_bonus": 0.8,
  "jump_reset_bonus": 0.75,
  "hit_select_bonus": 0.5,
  "strafe_switch_bonus": 0.05,
  "shield_disable_bonus": 1.8,
  "shield_block_bonus": 0.3,
  "wind_charge_play_bonus": 0.5,
  "pearl_play_bonus": 1.3,
  "cobweb_trap_bonus": 0.6,
  "bow_hit_bonus": 1,
  "smart_heal_bonus": 0.8,
  "wasted_heal_penalty": -0.5,
  "outnumbered_retreat_bonus": 0.1,
  "kill_win": 15,
  "death_loss": -10,
  "damage_taken": -0.8,
  "ring_out_penalty": -22,
  "missed_swing_penalty": -0.12,
  "early_swing_penalty": -0.15,
  "empty_jump_penalty": -0.02,
  "passive_stall_per_s": -0.15,
  "optimal_spacing_per_tick": 0.03,
  "close_engagement_bonus": 0.06,
  "crosshair_lock_per_tick": 0.04,
  "on_target_hit_bonus": 0.85,
  "facing_away_per_tick": -0.04,
  "spacing_min": 2.35,
  "spacing_max": 2.95,
  "facing_away_angle_deg": 40,
  "stall_grace_s": 2.5
});

const CANONICAL = { settings: CANONICAL_SETTINGS, rewards: CANONICAL_REWARDS };
const NAMES = ['settings', 'rewards'];

const ROOT = process.env.VEXBOT_ROOT ? path.resolve(process.env.VEXBOT_ROOT) : path.resolve(__dirname, '..');
const CONFIG_DIR = path.join(ROOT, 'config');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));

/** Add keys of `defaults` that `local` lacks (recursively). Values already in `local` always win. Returns the number added. */
function mergeMissing(local, defaults) {
  let added = 0;
  for (const [k, v] of Object.entries(defaults)) {
    if (!(k in local) || (isObj(v) && !isObj(local[k]))) {
      local[k] = clone(v); // missing, or a whole section replaced by null / a number / a string / a list: back to its defaults
      added += 1;
    } else if (isObj(v)) added += mergeMissing(local[k], v);
  }
  return added;
}

// Renamed reward keys: old name -> [new name, the old shipped default]. A value you tuned yourself moves to the new key; the old
// shipped default is replaced by the new default (missed_swing -0.05 -> missed_swing_penalty). The old key is removed.
const LEGACY_REWARD_KEYS = { missed_swing: ['missed_swing_penalty', -0.05] };

// Changed reward defaults: key -> every old shipped default (a list). A user's rewards.json that still holds exactly an old
// default gets the current one (Relentless Rush, see RELENTLESS_RUSH in bot/rewards.js); a value tuned by hand is kept. The
// second value of a list is the short-lived rebalance that was briefly shipped on main (commit 2299642, merged into these
// defaults). Pairs that must stay ordered (spacing_min <= spacing_max, early_swing_penalty < missed_swing_penalty) are only
// moved when the result still is.
const LEGACY_REWARD_DEFAULTS = {
  hit_landed: [1.3], forward_pressure_bonus: [0.45], close_engagement_bonus: [0.03], missed_swing_penalty: [-0.18, -0.05], early_swing_penalty: [-0.28, -0.1],
  spacing_min: [2.75], spacing_max: [3.15],
  combo_2_bonus: [1.1], combo_3_bonus: [1.65], combo_4_bonus: [2.2], w_tap_combo_bonus: [1.35], hit_select_bonus: [0.35],
  facing_away_per_tick: [-0.08, -0.05], passive_stall_per_s: [-0.35], stall_grace_s: [1.5], damage_taken: [-0.55],
  // Anti-Miss Calibration (Kadambi aim): the Relentless Rush light touch (-0.05 miss, -0.10 spam, 45 degrees, -0.10 empty jump,
  // 1.8 falling crit, 0.5 jump-reset) -> -0.12 / -0.15 / 25 / -0.02 / 1.0 / 0.75. Close-range fix: looking away -0.05 / 25 degrees
  // -> -0.04 / 40 degrees (point-blank strafes swing the view past 25 degrees every tick: the old cone punished fighting)
  facing_away_angle_deg: [45, 25], empty_jump_penalty: [-0.1], falling_crit_bonus: [1.8], jump_reset_bonus: [0.5],
};
const ORDERED_REWARD_PAIRS = [['spacing_min', 'spacing_max', (a, b) => a <= b], ['early_swing_penalty', 'missed_swing_penalty', (a, b) => a < b]];

// A value the Live AI Combat Coach applied (POST /api/coach/fix) is recorded in settings.json `coach_pins` ({rewards: {key: value},
// settings: {'section.key': value}}) so a later start never "migrates" it back: e.g. missed_swing_penalty -0.18 or
// early_swing_penalty -0.28 are also old shipped defaults, but once the coach set them on purpose they stay.
const pinned = (pins, key, value) => !!pins && Object.prototype.hasOwnProperty.call(pins, key) && sameValue(pins[key], value);

/** settings.json coach_pins of a config folder (never throws). */
function coachPins(dir = CONFIG_DIR) {
  const s = readObject(path.join(dir, 'settings.json'));
  const p = s && isObj(s.coach_pins) ? s.coach_pins : {};
  return { rewards: isObj(p.rewards) ? p.rewards : {}, settings: isObj(p.settings) ? p.settings : {} };
}

/** Records Coach-applied values in settings `coach_pins` (in place; a rewards / settings patch as POST /api/coach/fix applies it). */
function pinCoachValues(settings, fix = {}) {
  const pins = isObj(settings.coach_pins) ? settings.coach_pins : {};
  pins.rewards = { ...(isObj(pins.rewards) ? pins.rewards : {}), ...(fix.rewards || {}) };
  const flat = isObj(pins.settings) ? { ...pins.settings } : {};
  for (const [sec, vals] of Object.entries(fix.settings || {})) for (const [k, v] of Object.entries(vals || {})) flat[`${sec}.${k}`] = v;
  pins.settings = flat;
  settings.coach_pins = pins;
  return pins;
}

/** Moves renamed reward keys and old shipped default values in a user's rewards.json in place. Returns the number of keys changed.
 *  pins: coach-applied {key: value} that are kept even when they equal an old shipped default. */
function migrateLegacyRewards(local, defaults = CANONICAL_REWARDS, pins = null) {
  let n = 0;
  for (const [old, [key, oldDefault]] of Object.entries(LEGACY_REWARD_KEYS)) {
    if (!(old in local)) continue;
    const v = Number(local[old]);
    if (!(key in local) && Number.isFinite(v) && v !== oldDefault) local[key] = v;
    delete local[old];
    n += 1;
  }
  const before = {};
  for (const [key, olds] of Object.entries(LEGACY_REWARD_DEFAULTS)) {
    if (!olds.includes(local[key]) || defaults[key] === undefined || olds.includes(defaults[key]) || pinned(pins, key, local[key])) continue;
    before[key] = local[key];
    local[key] = defaults[key];
  }
  for (const [a, b, ok] of ORDERED_REWARD_PAIRS) {
    if (!(a in before) && !(b in before)) continue;
    if (Number.isFinite(local[a]) && Number.isFinite(local[b]) && !ok(local[a], local[b])) {
      for (const k of [a, b]) if (k in before) { local[k] = before[k]; delete before[k]; }
    }
  }
  return n + Object.keys(before).length;
}

// Changed setting defaults: [section, key, the old shipped default]. A user's settings.json that still holds exactly the old
// shipped default gets the new one; a value tuned by hand is kept. Auto Arena Optimizer ceiling 16 -> 60; arenas 500 blocks
// apart in a line -> 0 = the compact 8-column grid (bot/arena_layout.js); the old PaperMC JVM flags -> PAPER_JVM_FLAGS.
const LEGACY_SETTING_DEFAULTS = [
  ['auto_optimize', 'max_arenas', 16],
  // Relentless Rush Smart Swing Gate: reach 3.35 -> 3.65, aim cone 38 -> 52 degrees, min charge 0.90 -> 0.85
  ['combat', 'max_swing_reach', 3.35],
  ['combat', 'swing_aim_cone_deg', 38],
  ['combat', 'min_attack_charge', 0.9],
  // Anti-Miss Calibration: reach 3.65 -> 3.15 (3.0 + a one-tick / 50 ms lead), cone 52 -> 20 degrees (a player's hitbox width
  // at 2.35-2.95 blocks), charge 0.85 -> 0.90 (no under-charged swings right after a knockback trade)
  ['combat', 'max_swing_reach', 3.65],
  ['combat', 'swing_aim_cone_deg', 52],
  ['combat', 'min_attack_charge', 0.85],
  ['arenas', 'spacing', 500],
  ['screen', 'fps', 30], // Screen Control capture: 30 FPS -> 120 FPS (sub-tick mouse interpolation)
  ['local_server', 'java_args', ['-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=35', '-XX:+UnlockExperimentalVMOptions',
    '-XX:+DisableExplicitGC', '-XX:G1NewSizePercent=30', '-XX:G1MaxNewSizePercent=40', '-XX:G1HeapRegionSize=8M']],
];
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Renamed setting keys: [section, old key, new key, the old shipped default]. combat.crit_assist (shipped true) became
// combat.crit_timing_assist (shipped false: holding a swing for the falling crit let knockback carry the enemy out of reach).
// The old shipped default is dropped (the new default fills in); a value you tuned yourself moves to the new key.
const LEGACY_SETTING_KEYS = [['combat', 'crit_assist', 'crit_timing_assist', true]];

/** Moves old shipped defaults in a user's settings.json to the current defaults in place. Returns the number of keys changed. */
function migrateLegacySettings(local, defaults = CANONICAL_SETTINGS, pins = null) {
  let n = 0;
  for (const [section, old, key, oldDefault] of LEGACY_SETTING_KEYS) {
    const s = local[section];
    if (!isObj(s) || !(old in s)) continue;
    if (!(key in s) && !sameValue(s[old], oldDefault)) s[key] = clone(s[old]);
    delete s[old];
    n += 1;
  }
  for (const [section, key, oldDefault] of LEGACY_SETTING_DEFAULTS) {
    const s = local[section];
    if (!isObj(s) || !sameValue(s[key], oldDefault) || !isObj(defaults[section]) || defaults[section][key] === undefined) continue;
    if (sameValue(defaults[section][key], oldDefault) || pinned(pins, `${section}.${key}`, s[key])) continue;
    s[key] = clone(defaults[section][key]);
    n += 1;
  }
  return n;
}

/** 2-space JSON, written to a temp file, flushed to disk (fsync) and renamed so a crash never leaves a half-written file. */
function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, `${JSON.stringify(data, null, 2)}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** Parsed JSON object or null (missing, unreadable or not an object). */
function readObject(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isObj(data) ? data : null;
  } catch (_) {
    return null;
  }
}

/** Keep a corrupted file next to itself as <file>.broken (a hand-edited but broken file is never destroyed). */
function backupBroken(file) {
  if (!fs.existsSync(file)) return false;
  try {
    fs.copyFileSync(file, `${file}.broken`);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Make config/ complete. Never throws for a missing or corrupted file (a read-only checkout just keeps working in memory).
 * Returns { '<file name>': 'created' | 'restored' | <keys added> } for everything it had to do.
 */
function ensureConfig(dir = CONFIG_DIR) {
  const report = {};
  for (const name of NAMES) {
    try {
      const defFile = path.join(dir, `${name}.default.json`);
      let def = readObject(defFile);
      if (!def) {
        const had = fs.existsSync(defFile);
        if (had) backupBroken(defFile);
        def = clone(CANONICAL[name]);
        writeJsonAtomic(defFile, def);
        report[`${name}.default.json`] = had ? 'restored' : 'created';
      }
      const file = path.join(dir, `${name}.json`);
      const local = readObject(file);
      if (!local) {
        const had = fs.existsSync(file);
        if (had) backupBroken(file);
        writeJsonAtomic(file, def);
        report[`${name}.json`] = had ? 'restored' : 'created';
      } else {
        const pins = coachPins(dir); // Coach-applied values are never migrated back
        const moved = name === 'rewards' ? migrateLegacyRewards(local, def, pins.rewards) : migrateLegacySettings(local, def, pins.settings);
        const added = mergeMissing(local, def) + moved;
        if (added) {
          writeJsonAtomic(file, local);
          report[`${name}.json`] = added;
        }
      }
    } catch (_) {
      /* read-only / locked folder: callers fall back to the in-memory defaults */
    }
  }
  return report;
}

/** The default settings / rewards: the tracked file when it is valid, else the built-in object (after ensureConfig repaired it). */
function loadDefaults(name, dir = CONFIG_DIR) {
  return readObject(path.join(dir, `${name}.default.json`)) || clone(CANONICAL[name]);
}

/** Human-readable lines for an ensureConfig() report. */
function describe(report) {
  return Object.entries(report).map(([file, v]) =>
    v === 'created' ? `config/${file} was missing: recreated from the built-in defaults`
      : v === 'restored' ? `config/${file} was unreadable: kept as config/${file}.broken and restored from the defaults`
        : `config/${file}: ${v} new default key(s) merged (your values kept)`);
}

/** A settings-style file as an object. Missing / corrupted settings.json or rewards.json -> the defaults (a corrupted file is kept
 *  as <file>.broken first); any other missing file -> {}. Never throws. */
function readSettings(file) {
  const data = readObject(file);
  if (data) return data;
  if (fs.existsSync(file)) backupBroken(file);
  const name = path.basename(file, '.json');
  return CANONICAL[name] ? loadDefaults(name, path.dirname(file)) : {};
}

/** Read-modify-write of a settings file (atomic): every runtime writer (arena count, skills, combat, nameplate, hardware) uses
 *  this, so a file deleted while the bot runs is rebuilt from the defaults instead of being replaced by a one-key object. */
function updateSettings(file, mutate) {
  const data = readSettings(file);
  mutate(data);
  writeJsonAtomic(file, data);
  return data;
}

module.exports = {
  CANONICAL_SETTINGS, CANONICAL_REWARDS, ensureConfig, loadDefaults, describe, readSettings, updateSettings,
  mergeMissing, coachPins, pinCoachValues, migrateLegacyRewards, LEGACY_REWARD_KEYS, LEGACY_REWARD_DEFAULTS, migrateLegacySettings, LEGACY_SETTING_DEFAULTS, LEGACY_SETTING_KEYS, writeJsonAtomic, readObject, backupBroken, CONFIG_DIR, ROOT,
};

// `node bot/defaults.js [config dir]` (used by Python, the setup scripts, the updater and the tests): repairs the folder and
// prints what it did.
if (require.main === module) {
  for (const line of describe(ensureConfig(process.argv[2] ? path.resolve(process.argv[2]) : CONFIG_DIR))) console.log(`[config] ${line}`);
}
