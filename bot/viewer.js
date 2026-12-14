'use strict';

// RLViser-style dashboard backend. No prismarine-viewer, no native `canvas`: the browser draws a
// line-only Three.js scene from telemetry, so it runs on any Node version and on mobile Safari.
//   http://<host>:3001        the whole dashboard, served from bot/ui/ (page.js + style.js in memory, app.js, errors.js, vendor/three.*) + JSON API
//   ws://<host>:3001/ws       telemetry frames for the watched arena (same origin: works through the
//                             public Share Online link too); ws://<host>:3002 serves the same frames
// API (GET = everyone, POST = host / PIN holders only):
//   GET  /api/ping, /api/state, /api/rewards, /api/settings
//   POST /api/rewards (atomic write of config/rewards.json), /api/command {cmd, arg}, /api/watch {arena}
//   POST /api/settings {compute_device, custom_device}  (Compute Hardware Selector -> config/settings.json)
//   GET  /api/models (alias /api/brains)                   POST /api/models/select {name?, opponent?}, /api/models/delete {name}, /api/models/restore {id}
//   GET  /api/combat, /api/telemetry     POST /api/combat {key: value}, /api/tuning {rewards?, combat?}, /api/arenas {n}, /api/speed {preset}
//   POST /api/models/create {name}, /api/models/rename {name, to}, /api/models/duplicate {name, to?}, /api/models/purge {id}
//   GET  /api/skills                     POST /api/skills {id, mode: active|frozen|off} | {modes: {id: mode}}, /api/skills/reset {id}       (skills/<id>/skill.json)
//   POST /api/tuning/best                "Best Optimization (Recommended)": config/rewards.json + every tunable combat / aim / round value back to
//                                        the tuned *.default.json values in one save (your kit is kept); /api/tuning/reset is an alias
//   POST /api/start {mode: train | fight | screen, ...}, /api/stop       (the top-bar mode switch)
//   POST /api/share/start, /api/share/stop                               (this PC only)
//   POST /api/gauntlet/start {brain?}    GET /api/gauntlet?brain=          (50-Match Pro Gauntlet, rl/gauntlet.py)
//   POST /api/tournament/start {participants, rounds_per_pair?}   GET /api/tournament   (8-Brain Round-Robin, rl/tournament.py)
//   GET  /api/arena                      POST /api/arena/layout {layout?, width?, height?}   (arena size + layout, bot/arena_layout.js)
//   GET  /api/coach                      POST /api/coach/fix {id}          (Live AI Combat Coach, bot/coach.js)
//   GET  /api/replays, /api/replays/<id>                                   (Replay Studio: last 25 1v1 Match / Fight Bot duels, replays/, bot/replays.js)
//   GET  /api/history?brain=             POST /api/models/clone {name}     (training_history charts, Clone Brain -> <name>_pro)
//   POST /api/models/export {name}       POST /api/models/import {id, name?}   (portable exports/<brain>-<time>/ sharing, never in models/)
//   POST /api/screen/roam {auto_search?, creator_hud?}                    (Roam / Hunter search + Creator HUD, live)
//   GET  /api/models/tuning-diff?a=&b=   POST /api/models/warmstart {name}  (Compare Brains > Tuning Diff, warm-start from replays)
//   POST /api/screen/rawinput/fix                                          (rawMouseInput:false in options.txt, this PC only)
//   POST /api/auth {pin}                                                  (remote visitors)

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { WebSocketServer } = require('ws');
const { Access } = require('./access');
const { ROOT, persistRequireNameplate, updateSettings, readSettings } = require('./config');
const { pinCoachValues } = require('./defaults');
const { validateCount, validateTeamSize, MAX_ARENAS } = require('./counts');
const { presetName } = require('./kit');
const { proPresetList, kitStyleList, resolvePro, activeKitStyle, stylePreset } = require('./pro_presets');
const { TapeTracker } = require('./tape');
const { runPython } = require('./python');
const { arenaGeometry, LAYOUTS, LAYOUT_IDS, ARENA_WIDTH, ARENA_HEIGHT } = require('./arena_layout');
const { tournamentOptions, validateParticipants, TOURNAMENT_MAX } = require('./tournament');
const { parseCurriculumRequest, stageList, STAGE_IDS } = require('./curriculum');
const { LOCK_ORDER, LOCK_LABELS, parseDrillRequest, cleanDrills, applyPatch, drillList } = require('./drills');
const { Share } = require('./share');
const { Models, tuningSnapshot, tuningDiff } = require('./models');
const { SkillStore } = require('./skills');
const vault = require('./vault');
const combat = require('./combat');
const { tapeDiagnosis } = require('./coach');
const { COMPUTE_OPTIONS, SETTINGS_FILE, validateHardware, readHardware, writeHardwareAtomic } = require('./hardware');
const { REWARD_META, REWARD_GROUPS, REWARD_PRESETS, REWARD_CATEGORIES, RELENTLESS_RUSH, POISON_RULES, poisonedRewards, normalizeCategories, mergeCategories, rewardFlashes, rewardFeedEntries, mergeRewards, readRewards, writeRewardsAtomic } = require('./rewards');
const { RewardFeed } = require('./reward_feed');
const { suggestions: adviseFindings } = require('./advisor');
const log = require('./log');
const { SWING_GATE_DEFAULTS } = require('./mechanics');

/** The Smart Swing Gate config of a frame: the page computes the POV HUD from the frame's own positions with it. */
function gateOf(c = {}) {
  const n = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
  return {
    on: c.smart_swing_gate !== false,
    reach: n(c.max_swing_reach, SWING_GATE_DEFAULTS.max_swing_reach),
    cone: n(c.swing_aim_cone_deg, SWING_GATE_DEFAULTS.swing_aim_cone_deg),
    min_charge: n(c.min_attack_charge, SWING_GATE_DEFAULTS.min_attack_charge),
    margin: n(c.hitbox_margin, 0.1),
  };
}

const SCREEN_PROFILES = { tournament: 'Tournament Pro (50ms / 1-tick)', human: 'Human-Like Pro (65-85ms + GCD mouse curve)' }; // rl/screen_control.py PROFILES
const SCREEN_FPS = [30, 60, 120, 144, 240]; // rl/screen_vision.py FPS_CHOICES (screen.fps)
const DEBUG_WANTED_MS = 1000;
const NO_CLIENT_POLL_MS = 250; // no dashboard connected: the broadcast loop only checks for one (no frame is built)
const LIVE_MIN_MS = 1000 / 60; // duels / takeover stay within 20-60 Hz
const LIVE_MAX_MS = 50;
const STARTER_BRAIN = 'starter_brain'; // Initialize Starter Brain (POST /api/models/starter) while models/ has no brain
const screenFps = (v) => SCREEN_FPS.reduce((best, c) => (Math.abs(c - Number(v)) < Math.abs(best - Number(v)) ? c : best), 120); // the preview poll tells Python at most once a second that someone is watching (it encodes for 2 s)
const PAGE = require('./ui/page'); // the dashboard HTML lives in JS: there is no .html file in the repository
const STYLE = require('./ui/style');
const UI = path.join(__dirname, 'ui');
const ASSETS = { '/app.js': 'app.js', '/errors.js': 'errors.js', '/pov.js': 'pov.js', '/dvr.js': 'dvr.js', '/match.js': 'match.js' };
const VENDOR = path.join(UI, 'vendor'); // three@0.187.0 bundled locally: works 100% offline
const MIME = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8' };
const REWARDS_FILE = path.join(ROOT, 'config', 'rewards.json');
const NO_REPLAYS = new (require('./replays').ReplayRecorder)(); // stays empty: stands in when the manager has no recorder

/** Non-internal IPv4 addresses of this machine (for the phone URL). */
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal) out.push(a.address);
    }
  }
  return out;
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('request body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        const parsed = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('body must be a JSON object');
        resolve(parsed);
      } catch (_) {
        reject(new Error('body must be a JSON object'));
      }
    });
    req.on('error', reject);
  });
}

const send = (res, code, obj, headers = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
};

const NO_TRAINER = 'The AI brain is not running yet. Start it with START.bat and keep that window open.';

/** "host[:port]" -> {host, port}. Defaults to the local server 127.0.0.1:25565. */
function parseServer(text) {
  const raw = String(text === undefined || text === null ? '' : text).trim() || '127.0.0.1:25565';
  let host = raw;
  let port = 25565;
  const i = raw.lastIndexOf(':');
  if (i > 0 && raw.indexOf(':') === i) {
    host = raw.slice(0, i);
    port = /^\d{1,5}$/.test(raw.slice(i + 1)) ? Number(raw.slice(i + 1)) : NaN;
  }
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host)) throw new Error(`"${raw}" is not a server address (example: 127.0.0.1:25565 or play.example.net)`);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`the port in "${raw}" must be a number from 1 to 65535`);
  return { host, port };
}

/** Built-in sparring baselines a match team can use instead of a brain folder (they never load or change anything on disk). */
const BASELINES = ['standing_dummy', 'random'];
/** "Me (Human Player)" in the 1v1 Match Red / Blue Team Brain dropdowns (bot/ui/match.js HUMAN): that side is you in Minecraft. */
const HUMAN = 'human';

/** 1v1 Match form -> validated settings: {target, host, port, team_size, red_brain, blue_brain}. `brains` = folders in models/. */
function parseMatch(body = {}, brains = []) {
  const target = String(body.target || 'local').toLowerCase();
  if (target !== 'local' && target !== 'server') throw new Error('target must be local (Localhost Only) or server (Connect to Server)');
  let host = String(body.host || '').trim();
  let port = 25565;
  if (target === 'server' && !host) throw new Error('enter the Server Host / IP to connect to (or pick Localhost Only)');
  if (host) ({ host, port } = parseServer(`${host}:${body.port === undefined || body.port === '' ? 25565 : body.port}`)); // kept for next time
  const teamSize = validateTeamSize(parseInt(String(body.team_size || body.team || 1).split('v')[0], 10));
  const pick = (v, side) => {
    const name = String(v === undefined || v === null ? '' : v).trim();
    if (name === HUMAN) return name; // you, in Minecraft
    if (name && !BASELINES.includes(name) && !brains.includes(name)) throw new Error(`${side} Team Brain "${name}" is not in models/ (and not a built-in baseline: ${BASELINES.join(', ')})`);
    return name; // "" = the active brain
  };
  const out = { target, host, port, team_size: teamSize, red_brain: pick(body.red_brain, 'Red'), blue_brain: pick(body.blue_brain, 'Blue') };
  if (out.red_brain === HUMAN && out.blue_brain === HUMAN) throw new Error('only one side can be Me (Human Player): pick an AI brain for the other team');
  const ai = out.red_brain === HUMAN ? out.blue_brain : out.blue_brain === HUMAN ? out.red_brain : null;
  if (ai !== null && BASELINES.includes(ai)) throw new Error(`${ai} cannot join a server to fight you: pick a brain from models/ (or the active brain) for the other team`);
  // 1v1 Match reacts at native tick speed (0 ticks) unless a reaction delay is explicitly asked for (0-3)
  if (body.reaction_delay_ticks !== undefined && body.reaction_delay_ticks !== null && body.reaction_delay_ticks !== '') {
    const d = Number(body.reaction_delay_ticks);
    if (!Number.isInteger(d) || d < 0 || d > 3) throw new Error('reaction_delay_ticks must be 0-3 ticks');
    out.reaction_delay_ticks = d;
  }
  return out;
}

/** League Mix auto-activation rule (pure): 'stage' when Stage Auto is at LEARN 4/6 or later, 'steps' past 100,000 steps,
 *  null while League Mix is already on or you switched it off yourself this session. */
const LEAGUE_MIX_AUTO = { stage: 4, steps: 100000 };
function leagueMixAutoReason({ mix = false, userOff = false, curriculum = null, timesteps = null } = {}) {
  if (mix || userOff) return null;
  if (curriculum && curriculum.auto && Number(curriculum.index) >= LEAGUE_MIX_AUTO.stage) return 'stage';
  const steps = Number(timesteps);
  if (timesteps !== null && timesteps !== undefined && Number.isFinite(steps) && steps > LEAGUE_MIX_AUTO.steps) return 'steps';
  return null;
}

/**
 * Valid preselections for the 1v1 Match Red / Blue Team Brain selectors, so neither is ever blank or names a brain that is gone.
 * `list` = Models.list(), `saved` = config/settings.json "match". "" means the active brain and is only valid once it has saved
 * weights; a saved pick is kept while it is still valid, otherwise Red falls back to the active brain, the newest brain or the
 * `random` baseline and Blue to `standing_dummy`.
 */
function matchPicks(list, saved = {}) {
  const names = (list.models || []).map((m) => m.name);
  const activeSaved = names.includes(list.active);
  const valid = (v) => (v === '' ? activeSaved : v === HUMAN || BASELINES.includes(v) || names.includes(v));
  const fallback = { red: activeSaved ? '' : names[0] || 'random', blue: 'standing_dummy' };
  const out = {};
  for (const side of ['red', 'blue']) {
    const want = typeof (saved || {})[`${side}_brain`] === 'string' ? saved[`${side}_brain`].trim() : null;
    out[side] = want !== null && valid(want) ? want : fallback[side];
  }
  return out;
}

/** Wizard card -> mode request for Python (pushed over the bridge). Throws on bad input. */
function buildStartRequest(body = {}, brains = []) {
  const mode = String(body.mode || '').toLowerCase();
  if (mode === 'train') {
    // No stage: resume the 6-stage learning cycle where the saved brain left off (stage 1 on a fresh install).
    const req = { type: 'mode', mode: 'train', source: 'dashboard' };
    if (body.arenas !== undefined && body.arenas !== null && body.arenas !== '') req.arenas = validateCount(body.arenas);
    return req;
  }
  if (mode === 'fight') {
    const { host, port } = parseServer(body.server);
    const bots = validateTeamSize(parseInt(String(body.team || 1).split('v')[0], 10));
    const kit = String(body.kit || 'sword').toLowerCase();
    presetName(kit); // throws "kit must be one of: sword, axe, utility"
    const req = { type: 'mode', mode: 'play', bots, kit, host, port, source: 'dashboard' };
    if (body.microsoft === true || body.microsoft === 'true' || body.microsoft === 'on') {
      // Vanilla "Open to LAN" worlds and online-mode servers verify accounts: one Microsoft account = one bot.
      if (bots !== 1) throw new Error('Microsoft login works with 1 bot (one Minecraft account per bot) - pick 1v1');
      req.microsoft = true;
    }
    return req;
  }
  if (mode === 'takeover') {
    // Bot Takeover: one bot joins the server and YOU drive it from the dashboard; F7 hands it to the active brain (argmax).
    const { host, port } = parseServer(body.server);
    const kit = String(body.kit || 'sword').toLowerCase();
    presetName(kit);
    const req = { type: 'mode', mode: 'play', bots: 1, kit, host, port, takeover: true, source: 'dashboard' };
    // Standalone Server Bot: login (offline / Microsoft), its own username, Auto-Hunt and the Auto-Queue macro loop
    const auth = String(body.auth || (body.microsoft === true || body.microsoft === 'true' || body.microsoft === 'on' ? 'microsoft' : 'offline')).toLowerCase();
    if (auth !== 'offline' && auth !== 'microsoft') throw new Error('login must be offline or microsoft');
    if (auth === 'microsoft') req.microsoft = true;
    const username = String(body.username || '').trim();
    if (username && !/^[A-Za-z0-9_]{3,16}$/.test(username)) throw new Error('the bot username must be 3-16 letters, digits or _');
    if (username) req.username = username;
    for (const k of ['auto_hunt', 'auto_requeue']) if (body[k] !== undefined) req[k] = body[k] === true || body[k] === 'true' || body[k] === 'on';
    return req;
  }
  if (mode === 'match') {
    // 1v1 Match (no training): inference only, deterministic; each team runs its own brain (or a baseline).
    const kit = String(body.kit || 'sword').toLowerCase();
    presetName(kit);
    const match = parseMatch(body, brains);
    if (match.red_brain === HUMAN || match.blue_brain === HUMAN) return humanMatchRequest(match, body, kit);
    return { type: 'mode', mode: 'match', ...match, kit, source: 'dashboard' };
  }
  if (mode === 'screen') {
    // Client-side screen capture: no server, no host / port and no player name (the opponent is found on screen).
    return { type: 'mode', mode: 'screen', source: 'dashboard' };
  }
  throw new Error('mode must be train, match, fight or screen');
}

/** 1v1 Match with "Me (Human Player)" on one side: only the AI team joins (the local PaperMC or host:port), with the KIT and
 *  TEAM SIZE of the form, and hunts you there. 1v1 = one Bot Takeover bot (Auto-Hunt on by default; F7 switches AI Brain /
 *  Drive It Yourself), 2v2 = two Fight Bot bots that both hunt. `brain` = the AI side's brain ("" = the active one). */
function humanMatchRequest(match, body, kit) {
  const human = match.red_brain === HUMAN ? 'red' : 'blue';
  const brain = human === 'red' ? match.blue_brain : match.red_brain;
  const { host, port } = match.target === 'server' ? { host: match.host, port: match.port } : { host: '127.0.0.1', port: 25565 };
  const on = (v, dflt) => (v === undefined || v === null || v === '' ? dflt : v === true || v === 'true' || v === 'on');
  const auth = String(body.auth || 'offline').toLowerCase();
  if (auth !== 'offline' && auth !== 'microsoft') throw new Error('login must be offline or microsoft');
  const req = { type: 'mode', mode: 'play', bots: match.team_size, kit, host, port, brain, auto_hunt: on(body.auto_hunt, true), source: 'dashboard',
    vs_human: { side: human, brain, target: match.target, team_size: match.team_size }, match };
  if (auth === 'microsoft') {
    if (match.team_size !== 1) throw new Error('Microsoft login works with 1 bot (one Minecraft account per bot) - pick 1v1');
    req.microsoft = true;
  }
  if (match.team_size === 1) {
    req.takeover = true; // [F7] AI Brain / Drive It Yourself
    req.auto_requeue = on(body.auto_requeue, false);
    const controller = String(body.controller || 'brain').toLowerCase();
    if (controller !== 'brain' && controller !== 'human') throw new Error('Bot Takeover must start with the AI brain or with you driving');
    req.controller = req.auto_hunt ? 'brain' : controller; // Auto-Hunt always hands the bot to the AI brain
    const username = String(body.username || '').trim();
    if (username && !/^[A-Za-z0-9_]{3,16}$/.test(username)) throw new Error('the bot username must be 3-16 letters, digits or _');
    if (username) req.username = username;
  }
  return req;
}

class Viewer {
  constructor(cfg, manager, opts = {}) {
    this.cfg = cfg;
    this.manager = manager;
    this.v = cfg.viewer;
    this.rewardsFile = opts.rewardsFile || REWARDS_FILE;
    this.settingsFile = opts.settingsFile || SETTINGS_FILE;
    this.models = opts.models || new Models(cfg);
    this.skills = opts.skills || new SkillStore({ settingsFile: this.settingsFile, models: this.models });
    this.access = opts.access || new Access({ pin: opts.pin });
    this.share = opts.share || new Share({ port: this.v.port });
    this.share.pinHint = this.access.pin;
    this.wsSame = null;
    this._rw = { mtime: -1, values: null };
    this.screenDebug = null;
    this.screenDebugAt = 0;
    this.info = { elo: null, stage: '', win_rate: null, skill: cfg.play.skill, deterministic: false, sps: null };
    this.xray = null; // Brain X-Ray (setXray)
    this.tape = new TapeTracker(); // Tale of the Tape: the post-match scorecard (bot/tape.js)
    this.flashes = [];
    this.feed = new RewardFeed(); // 2-column Live Reward & Penalty Feed (TEAM A / TEAM B of the watched arena)
    this.broadcastStats = { full: 0, hud: 0, skipped: 0, bytes: 0 }; // frames sent per kind (broadcastPlan); `skipped` = no dashboard
    this.hitBuckets = []; // [{t (second), swings, hits, ticks, redHits}] over the last 60 s, all arenas
    this.arenaSeen = new Map(); // arena index -> last batched step (ms)
    this._sys = { t: 0, value: null, tpsAge: null, tpsT: 0, tps: null };
    this.server = null;
    this.wss = null;
    this.timer = null;
    this.runPython = opts.runPython || runPython; // Fine-Tune on My Duels (tests pass a stub)
    this._finetuning = false;
    this.pendingStage = null; // Curriculum Stage Selector pick made while no trainer runs: applied at the next Start Training
  }

  /** Curriculum Stage Selector state: the live stage while training (HUD), else the pick waiting for Start Training. */
  curriculumState() {
    const live = this.info && this.info.curriculum && typeof this.info.curriculum === 'object' ? this.info.curriculum : null;
    const saved = (readSettings(this.settingsFile) || {}).curriculum || {};
    const auto = live ? !!live.auto : saved.enabled !== false;
    return { stages: stageList(), stage: live ? live.index : this.pendingStage, live: !!live, auto, pending: this.pendingStage };
  }

  /** Micro-skill drills + the action-head lock matrix: the catalogue, the saved section and the live trainer state (HUD `drills`). */
  drillsState() {
    const saved = cleanDrills((readSettings(this.settingsFile) || {}).drills);
    const live = this.info && this.info.drills && typeof this.info.drills === 'object' ? this.info.drills : null;
    return { drills: drillList(), lock_order: LOCK_ORDER, lock_labels: LOCK_LABELS, saved, live };
  }

  /** Learn From My Duels: the toggle, the duel being recorded and the files in replays/human_demos/. */
  demosState() {
    const m = this.manager || {};
    const st = m.demos ? m.demos.state() : { enabled: false, recording: [], saved: 0 };
    const dir = path.resolve(ROOT, String(((this.cfg.demos || {}).dir) || 'replays/human_demos'));
    let files = 0;
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length;
    } catch (_) {
      files = 0;
    }
    return { ...st, files, dir: path.relative(ROOT, dir).split(path.sep).join('/') };
  }

  /** Called after every batched tick with every arena's result: rolling hit % and per-arena (worker) health. */
  recordStats(arenas, results) {
    const now = Date.now();
    const sec = Math.floor(now / 1000);
    let b = this.hitBuckets[this.hitBuckets.length - 1];
    if (!b || b.t !== sec) {
      b = { t: sec, swings: 0, hits: 0, ticks: 0, redHits: 0 };
      this.hitBuckets.push(b);
      while (this.hitBuckets.length > 60) this.hitBuckets.shift();
    }
    arenas.forEach((a, i) => {
      const r = results[i];
      if (!r || !r.ready) return;
      this.arenaSeen.set(a.index, now);
      if (r.reason !== 'parked') b.ticks += 1; // one arena step = one game tick (50 ms of game time)
      for (const bot of r.red || []) if (bot.ready && bot.events && bot.events.hit) b.redHits += 1;
      for (const bot of [...(r.red || []), ...(r.blue || [])]) {
        if (!bot.ready || !bot.events) continue;
        if (bot.events.swing) b.swings += 1;
        if (bot.events.hit) b.hits += 1;
      }
    });
  }

  hitStats() {
    const cutoff = Math.floor(Date.now() / 1000) - 60;
    const t = this.hitBuckets.filter((b) => b.t >= cutoff).reduce(
      (s, b) => ({ swings: s.swings + b.swings, hits: s.hits + b.hits, ticks: s.ticks + (b.ticks || 0), redHits: s.redHits + (b.redHits || 0) }),
      { swings: 0, hits: 0, ticks: 0, redHits: 0 },
    );
    // HITS/MIN: the learner's (Team A) landed hits per minute of game time per arena: 20x training does not inflate it
    const gameMin = (t.ticks * 0.05) / 60;
    const perMin = gameMin > 0 ? Math.round((10 * t.redHits) / gameMin) / 10 : null;
    return { swings: t.swings, hits: t.hits, pct: t.swings ? t.hits / t.swings : null, per_min: perMin };
  }

  /** RAM, PaperMC TPS (from the referee's world-age packets) and per-arena worker health; refreshed once a second. */
  sys() {
    const now = Date.now();
    const c = this._sys;
    if (c.value && now - c.t < 1000) return c.value;
    const m = this.manager;
    const bot = m.referee && m.referee.bot;
    const age = bot && bot.time && bot.time.age !== undefined ? Number(bot.time.age) : null;
    if (age !== null && c.tpsAge !== null && now - c.tpsT >= 900) {
      c.tps = Math.min(1000, Math.max(0, ((age - c.tpsAge) / (now - c.tpsT)) * 1000)); // up to the pacer's 200 TPS and beyond
      c.tpsAge = age;
      c.tpsT = now;
    } else if (age !== null && c.tpsAge === null) {
      c.tpsAge = age;
      c.tpsT = now;
    } else if (age === null) c.tps = null;
    const mb = (n) => Math.round(n / 1048576);
    const workers = (m.arenas || []).map((a) => {
      const seen = this.arenaSeen.get(a.index);
      const age_ms = seen ? now - seen : null;
      const state = a.parked ? 'parked' : !a.isReady() ? 'starting' : age_ms !== null && age_ms > 3000 && !m.paused ? 'stalled' : 'ok';
      return { arena: a.index, state, age_ms };
    });
    c.t = now;
    c.value = {
      ram_used_mb: mb(os.totalmem() - os.freemem()),
      ram_total_mb: mb(os.totalmem()),
      node_rss_mb: mb(process.memoryUsage().rss),
      tps: c.tps === null ? null : Math.round(c.tps * 10) / 10,
      workers,
    };
    return c.value;
  }

  /** Measured server ticks per second (null when unknown); the adaptive pacer compares it to the rate it asked for. */
  serverTps() {
    return this.sys().tps;
  }

  /** Current reward weights, re-read only when the file changed (onStep runs 20x per second). */
  rewards() {
    let mtime = 0;
    try {
      mtime = fs.statSync(this.rewardsFile).mtimeMs;
    } catch (_) {
      /* missing file -> defaults */
    }
    if (mtime !== this._rw.mtime || !this._rw.values) this._rw = { mtime, values: readRewards(this.rewardsFile) };
    return this._rw.values;
  }

  /** The active KIT style (bot/pro_presets.js activeKitStyle) of the saved rewards + settings: re-checked only when either file
   *  changed, at most every 2 s, so a frame never pays for it. {id, preset} or null (a custom tuning). */
  kitStyle(force = false) {
    const now = Date.now();
    if (!force && this._ks && now - this._ks.at < 2000) return this._ks.value;
    let sig = '';
    try {
      sig = `${fs.statSync(this.rewardsFile).mtimeMs}|${fs.statSync(this.settingsFile).mtimeMs}`;
    } catch (_) {
      /* a missing file = the defaults */
    }
    if (!force && this._ks && this._ks.sig === sig) {
      this._ks.at = now;
      return this._ks.value;
    }
    let value = null;
    try {
      const id = activeKitStyle({ rewards: readRewards(this.rewardsFile), combat: combat.readCombat(this.settingsFile) }, this.bestTuning());
      value = id ? { id, preset: stylePreset(id) } : null;
    } catch (_) {
      value = null; // the badge never breaks a frame
    }
    this._ks = { at: now, sig, value };
    return value;
  }

  /** Resolves once both listeners are up (ports: viewer.port / viewer.ws_port; 0 = any free port). */
  start() {
    if (!this.v.enabled || this.server) return Promise.resolve();
    this._stopped = false;
    this.server = http.createServer((req, res) => this._handle(req, res).catch((e) => send(res, 500, { error: e.message })));
    this.server.on('error', (e) => log.warn(`dashboard http: ${e.message}`));
    const httpUp = new Promise((resolve) => {
      this.server.listen(this.v.port, this.v.host, () => {
        const port = this.server.address().port;
        const lan = lanAddresses().map((ip) => `http://${ip}:${port}`);
        this.share.port = port;
        log.info(`Dashboard: http://localhost:${port}${lan.length ? `  | phone (same Wi-Fi): ${lan.join(', ')}` : ''}`);
        log.info(`Host PIN: ${this.access.pin}  (give it only to people you want to control the bot through your Share Online link)`);
        resolve();
      });
      this.server.once('error', resolve);
    });
    this.wss = new WebSocketServer({ host: this.v.host, port: this.v.ws_port, maxPayload: 1024 }); // telemetry is send-only: tiny inbound limit (the default is 100 MiB)
    const wsUp = new Promise((resolve) => {
      this.wss.once('listening', resolve);
      this.wss.once('error', resolve);
    });
    this.wss.on('error', (e) => log.warn(`dashboard telemetry: ${e.message}`));
    const onConnect = (ws) => {
      ws.on('error', () => {}); // an oversize / malformed inbound frame closes that socket; it must never be an uncaught exception
      ws.view3d = true; // until the dashboard says otherwise ({"view": "hidden"}): older pages keep full frames
      ws.on('message', (data) => this._clientMessage(ws, data));
      ws.send(JSON.stringify(this.frame(false)));
    };
    this.wss.on('connection', onConnect);
    // Same-origin telemetry at /ws (the only one that works through the public tunnel).
    this.wsSame = new WebSocketServer({ noServer: true, maxPayload: 1024 });
    this.wsSame.on('connection', onConnect);
    this.server.on('upgrade', (req, socket, head) => {
      if (new URL(req.url, 'http://localhost').pathname !== '/ws') return socket.destroy();
      this.wsSame.handleUpgrade(req, socket, head, (ws) => this.wsSame.emit('connection', ws, req));
    });
    this._scheduleBroadcast();
    return Promise.all([httpUp, wsUp]);
  }

  /** Actual {http, ws} ports (useful when started on port 0). */
  ports() {
    return {
      http: this.server && this.server.address() ? this.server.address().port : null,
      ws: this.wss && this.wss.address() ? this.wss.address().port : null,
    };
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this._stopped = true;
    this.share.stop();
    try {
      if (this.wsSame) {
        for (const ws of this.wsSame.clients) ws.terminate();
        this.wsSame.close();
      }
      if (this.wss) this.wss.close();
      if (this.server) {
        this.server.close();
        if (this.server.closeAllConnections) this.server.closeAllConnections();
      }
    } catch (_) {
      /* ignore */
    }
    this.wsSame = null;
    this.wss = null;
    this.server = null;
  }

  /** Latest Screen Control debug frame (base64 JPEG from Python); bounded to 2 MB and dropped when it is not valid base64. */
  setScreenDebug(b64) {
    if (typeof b64 !== 'string' || b64.length > 2800000) return;
    const buf = Buffer.from(b64, 'base64');
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return;
    this.screenDebug = buf;
    this.screenDebugAt = Date.now();
  }

  setInfo(partial) {
    for (const [k, v] of Object.entries(partial)) if (k !== 'type' && v !== undefined) this.info[k] = v;
    try {
      this.autoLeagueMix(partial);
    } catch (_) {
      /* never breaks the HUD */
    }
    try {
      this.persistDrillStep(partial);
    } catch (_) {
      /* the ladder bookkeeping never breaks the HUD */
    }
    try {
      this.tapeInfo(partial);
    } catch (_) {
      /* the scorecard never breaks the HUD */
    }
  }

  /**
   * Drill Ladder: the trainer reports the drill it moved to in the HUD; the dashboard server (the settings writer) saves it as
   * `drills.active`. A user pick is never overwritten: it is saved before the trainer reports it, so live and saved already agree.
   */
  persistDrillStep(partial) {
    const live = partial && partial.drills;
    if (!live || typeof live !== 'object' || typeof live.active !== 'string') return;
    const prev = this._drillLive;
    this._drillLive = live.active;
    if (prev === undefined || prev === live.active || live.ladder !== true) return;
    const saved = cleanDrills((readSettings(this.settingsFile) || {}).drills);
    if (saved.active === live.active || !saved.ladder.enabled) return;
    updateSettings(this.settingsFile, (st) => {
      st.drills = { ...cleanDrills(st.drills), active: live.active };
    });
    this.cfg.drills = { ...cleanDrills(this.cfg.drills), active: live.active };
  }

  /**
   * League Mix auto-activation: once Stage Auto reaches LEARN 4/6 or the brain passes 100,000 steps, League Mix is switched on
   * (saved, pushed to the trainer) unless you turned it off yourself in this session. Returns the reason or null.
   */
  autoLeagueMix(partial) {
    const reason = leagueMixAutoReason({
      mix: !!(this.cfg.league || {}).mix, userOff: !!this.leagueMixUserOff, curriculum: partial.curriculum, timesteps: partial.timesteps,
    });
    if (!reason) return null;
    updateSettings(this.settingsFile, (s) => {
      s.league = { ...(s.league || {}), mix: true };
    });
    this.cfg.league = { ...(this.cfg.league || {}), mix: true };
    this.info.league_mix_auto = reason;
    const m = this.manager;
    if (m && typeof m.push === 'function') m.push({ type: 'settings', source: 'league_mix_auto' });
    if (m && typeof m.report === 'function') m.report(`League Mix switched on automatically (${reason === 'stage' ? 'Stage Auto reached LEARN 4/6' : 'brain passed 100,000 steps'}): >= 35 % of the arenas now spar against last_good / milestone brains with 0-60 ms latency. Turn it off on the training bar to keep it off.`, 'ok');
    return reason;
  }

  /** Tale of the Tape bookkeeping from the trainer's HUD messages: who plays (Elo), and when the match / gauntlet is over. */
  tapeInfo(partial) {
    const t = this.tape;
    if ('match' in partial) {
      const mt = partial.match;
      if (!mt) {
        if (t.running && t.cur.kind === 'match') t.finish();
      } else if (t.running && t.cur.kind === 'match') {
        const who = (x) => (x ? { brain: x.brain || null, label: x.brain || null, elo: x.elo } : {});
        t.setMeta({ red: who(mt.red), blue: who(mt.blue) });
      }
    }
    const g = partial.gauntlet;
    if (g && g.state === 'done' && t.running && t.cur.kind === 'gauntlet') {
      t.finish({ red: { brain: g.brain || null, label: g.brain || 'Your brain', elo: this.info.elo }, blue: { label: 'Pro archetypes' }, note: `${(g.done | 0) || ''} matches` });
    }
  }

  /** Manager._record hook: feed the Tale of the Tape from the per-step arena results of a 1v1 Match / the Pro Gauntlet. */
  tapeFeed(mode, evaluating, results) {
    const t = this.tape;
    const gauntlet = evaluating && this.info.gauntlet && this.info.gauntlet.state === 'running';
    const kind = gauntlet ? 'gauntlet' : mode === 'match' && !evaluating ? 'match' : null;
    if (!kind) {
      if (t.running && !evaluating) t.finish();
      return;
    }
    if (t.running && t.cur.kind !== kind) t.finish();
    if (!t.running) {
      const mt = this.info.match;
      t.start(kind, kind === 'match' && mt ? { red: { brain: mt.red && mt.red.brain, label: mt.red && mt.red.brain, elo: mt.red && mt.red.elo }, blue: { brain: mt.blue && mt.blue.brain, label: mt.blue && mt.blue.brain, elo: mt.blue && mt.blue.elo } } : {});
    }
    t.feed(results);
  }

  /** Brain X-Ray from Python (rl/xray.py): {arena, brain, sides: {red|blue: {win, value, heads}}}; shown while fresh (< 1.5 s). */
  setXray(msg) {
    if (!msg || typeof msg.sides !== 'object') return;
    this.xray = { arena: msg.arena | 0, brain: String(msg.brain || ''), sides: msg.sides, at: Date.now() };
  }

  xrayNow() {
    const x = this.xray;
    return x && Date.now() - x.at < 1500 ? { arena: x.arena, brain: x.brain, sides: x.sides, age_ms: Date.now() - x.at } : null;
  }

  /** Called after every batched tick; only the watched arena produces reward flashes. */
  onStep(arena, result) {
    if (!arena || arena.index !== this.manager.watchIndex || !result.ready) return;
    const rewards = this.rewards();
    const blocked = this.skills.blocked();
    const now = Date.now();
    for (const [side, list] of [['red', arena.red], ['blue', arena.blue]]) {
      result[side].forEach((bot, k) => {
        for (const f of rewardFlashes(bot.events, rewards, blocked)) this.flashes.push({ name: list[k].username, side, ...f });
        if (k === 0 && bot.ready !== false) this.feed.push(side, list[k].username, rewardFeedEntries(bot.events, rewards, blocked), now); // the first bot of each team
      });
    }
    if (this.flashes.length > 60) this.flashes.splice(0, this.flashes.length - 60);
  }

  /** Live AI Combat Coach card: metrics of the last 100 training engagements and the findings with their 1-click fixes. */
  coachState() {
    const m = this.manager;
    const n = (m.arenas || []).length;
    let gauntlet = [];
    try {
      const active = this.models && this.models.selection ? this.models.selection().active : null;
      gauntlet = active && this.models.gauntlet ? this.models.gauntlet(active) : [];
    } catch (_) {
      gauntlet = [];
    }
    let stability = null;
    try {
      const active = this.models && this.models.selection ? this.models.selection().active : null;
      stability = active && this.models.stability ? this.models.stability(active) : null;
    } catch (_) {
      stability = null;
    }
    const ctx = { rewards: this.rewards(), arenas: n, pacer: this.info.pacer || null, optimizer: m.optimizer ? m.optimizer.state(n) : null,
      gauntlet, stability, stability_cfg: this.cfg.stability || {}, league: this.cfg.league || {}, combat: this.cfg.combat || {} };
    const sum = m.coach ? m.coach.summary(ctx) : { window: 100, metrics: { engagements: 0 }, findings: [] };
    return { ...sum, suggestions: adviseFindings(sum.findings, { ...ctx, optimizer: ctx.optimizer }) }; // Smart Fix Suggestion Advisor
  }

  /** Reward flashes of one arena step as replay tags: [{name, label, delta}] for both teams. */
  stepTags(arena, result) {
    const rewards = this.rewards();
    const blocked = this.skills.blocked();
    const out = [];
    for (const [side, list] of [['red', arena.red], ['blue', arena.blue]]) {
      (result[side] || []).forEach((bot, k) => {
        if (!list[k]) return;
        for (const f of rewardFlashes(bot.events, rewards, blocked)) out.push({ name: list[k].username, label: f.label, delta: f.delta });
      });
    }
    return out;
  }

  /** One telemetry frame. `opts.hud`: HUD-only (no fighters / flashes: nothing for a hidden 3D view to draw, and the arena
   *  telemetry is not even collected); `opts.hz`: the rate this frame is sent at (view_hz). */
  frame(consume = true, opts = {}) {
    const m = this.manager;
    const arena = opts.hud ? null : m.currentArena();
    let fighters = [];
    let center = null;
    if (opts.hud) {
      /* HUD-only: the arena's last center is kept by the page */
    } else if (arena) {
      fighters = arena.telemetry();
      center = arena.center;
    } else {
      const solo = m.mode === 'play' || m.mode === 'match' ? m.play : null;
      if (solo && solo.active) {
        fighters = solo.telemetry();
        const first = fighters[0];
        center = first ? { x: Math.round(first.x), y: Math.round(first.y), z: Math.round(first.z) } : null;
      }
    }
    const flashes = opts.hud ? [] : this.flashes;
    if (consume) this.flashes = [];
    return {
      type: 'frame',
      hud: !!opts.hud,
      t: Date.now(),
      mode: m.mode,
      paused: m.paused,
      arena: m.watchIndex,
      arenas: m.arenaCount(),
      arenas_setting: m.arenaSetting || m.arenaCount() || null, // the Arenas dropdown value (parallel_arenas)
      max_arenas: MAX_ARENAS,
      active_arenas: (m.arenas || []).filter((a) => a.isReady()).length,
      speed: m.speed,
      view_hz: opts.hz !== undefined ? opts.hz : Math.round(1000 / this.broadcastInterval()),
      hit: this.hitStats(),
      sys: this.sys(),
      team_size: m.teamSize,
      kit: m.kit,
      kit_style: this.kitStyle(), // the active KIT style (top-bar KIT selector + Tuning badge), null = custom tuning
      radius: arena ? arena.radius : arenaGeometry(this.cfg.arenas).radius,
      arena_geo: arena && arena.geo ? arena.geo : arenaGeometry(this.cfg.arenas),
      reach: this.cfg.combat.reach,
      gate: gateOf(this.cfg.combat), // the Smart Swing Gate config the page's frame-accurate POV HUD uses (bot/ui/pov.js frameSee)
      center,
      info: this.info,
      xray: this.xrayNow(),
      league_mix: !!(this.cfg.league && this.cfg.league.mix),
      tape: this.tapeCard(),
      takeover: this.takeoverState(),
      server_ready: m.serverReady !== false || m.localServer === 'off', // standalone: PaperMC starts when Training / Fight Bot is clicked
      local_server: m.localServer,
      launch: m.launch || 'idle',
      trainer: !!(m.bridge && m.bridge.control),
      notice: m.notice || null,
      fighters,
      flashes,
      reward_feed: opts.hud ? null : this.feed.snapshot(),
    };
  }

  /** Bot Takeover state for the dashboard (who drives, target, keys); null outside a takeover. Never breaks a frame. */
  takeoverState() {
    try {
      const m = this.manager;
      return m && typeof m.takeoverState === 'function' ? m.takeoverState() : null;
    } catch (_) {
      return null;
    }
  }

  /**
   * How often the 3D view is serialised and sent (ms) while a dashboard shows it. Training at Speed 20x / Max:
   * viewer.turbo_interval_ms (200 ms = 5 Hz), so Node's single event loop spends its time on the lockstep physics ticks and the
   * step loop, not on JSON. 1v1 Match, Fight Bot, Pro Gauntlet and tournaments: viewer.duel_interval_ms (33 ms = 30 Hz); Bot
   * Takeover: viewer.takeover_interval_ms (20 ms = 50 Hz: the Virtual Controller feels direct). Both are kept within 20-60 Hz.
   * Everything else (Training at 1x / 5x): viewer.interval_ms (50 ms = 20 Hz). Replay Studio plays recorded frames in the
   * browser (requestAnimationFrame, interpolated) and needs no broadcast.
   */
  broadcastInterval() {
    const m = this.manager || {};
    const v = this.v || {};
    const pick = (x, d) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : d);
    const live = (x) => Math.min(LIVE_MAX_MS, Math.max(LIVE_MIN_MS, x)); // 20-60 Hz
    const base = pick(v.interval_ms, 50);
    if (m.mode === 'play' && m.takeover) return live(pick(v.takeover_interval_ms, 20));
    if (m.mode === 'play' || m.mode === 'match' || m.mode === 'gauntlet' || m.mode === 'tournament') return live(pick(v.duel_interval_ms, 33));
    const training = m.mode && !['idle', 'screen'].includes(m.mode);
    if (training && (m.speed === 'max' || Number(m.speed) >= 20)) return Math.max(base, pick(v.turbo_interval_ms, 200));
    return base;
  }

  /** Every connected dashboard socket. */
  _clients() {
    return [...(this.wss ? this.wss.clients : []), ...(this.wsSame ? this.wsSame.clients : [])].filter((ws) => ws.readyState === 1);
  }

  /**
   * What the broadcast loop sends now:
   *   none  no dashboard connected: 0 Hz, no frame is even built (the loop only looks for a new client every 250 ms)
   *   hud   every dashboard has its 3D view hidden (a stage panel such as Screen Control / the Mode Guide is open, or the tab
   *         is in the background), or nothing is running (idle): 0 Hz 3D, HUD-only frames at viewer.hud_interval_ms (250 ms =
   *         4 Hz; at the takeover rate during a Bot Takeover, whose panel shows live state)
   *   full  broadcastInterval()
   */
  broadcastPlan(clients = this._clients()) {
    if (!clients.length) return { kind: 'none', interval: NO_CLIENT_POLL_MS, hz: 0 };
    const m = this.manager || {};
    const full = this.broadcastInterval();
    const hz = (ms) => Math.round(1000 / ms);
    const seen = clients.some((ws) => ws.view3d !== false);
    if (seen && m.mode !== 'idle') return { kind: 'full', interval: full, hz: hz(full) };
    const v = this.v || {};
    const hud = m.mode === 'play' && m.takeover ? full : Math.max(full, Number(v.hud_interval_ms) > 0 ? Number(v.hud_interval_ms) : 250);
    return { kind: 'hud', interval: hud, hz: hz(hud) };
  }

  /** A dashboard's own message: {"view": "3d" | "hidden"} (whether it shows the 3D arena). Anything else is ignored. */
  _clientMessage(ws, data) {
    try {
      const msg = JSON.parse(String(data));
      if (msg && (msg.view === '3d' || msg.view === 'hidden')) {
        const was = ws.view3d !== false;
        ws.view3d = msg.view === '3d';
        if (!was && ws.view3d && ws.readyState === 1) ws.send(JSON.stringify(this.frame(false))); // the arena shows up at once
      }
    } catch (_) {
      /* not JSON: ignored */
    }
  }

  _scheduleBroadcast() {
    if (this._stopped) return;
    let wait = NO_CLIENT_POLL_MS;
    try {
      wait = this.broadcast().interval;
    } catch (e) {
      log.warn(`dashboard telemetry: ${e.message}`);
    }
    this.timer = setTimeout(() => this._scheduleBroadcast(), wait);
    if (this.timer.unref) this.timer.unref();
  }

  /** One broadcast tick (see broadcastPlan); returns the plan, whose interval schedules the next one. */
  broadcast() {
    const clients = this._clients();
    const plan = this.broadcastPlan(clients);
    const st = this.broadcastStats;
    if (plan.kind === 'none') {
      this.flashes = [];
      st.skipped += 1;
      return plan;
    }
    const msg = JSON.stringify(this.frame(true, { hud: plan.kind === 'hud', hz: plan.hz }));
    for (const ws of clients) ws.send(msg);
    st[plan.kind] += 1;
    st.bytes += msg.length * clients.length;
    return plan;
  }

  /** What this visitor may do (sent with /api/state). The PIN is only ever shown to the host. */
  accessInfo(req) {
    const role = this.access.role(req);
    const out = { role, can_control: role !== 'spectator', this_pc: this._isThisPc(req) };
    if (role === 'host') out.pin = this.access.pin;
    return out;
  }

  /** Detected Minecraft keybinds (python -m rl.keybinds reads options.txt); cached for a few seconds. */
  async screenKeybinds() {
    const now = Date.now();
    if (this._binds && now - this._binds.at < 5000) return this._binds.value;
    const r = await runPython(['-m', 'rl.keybinds'], { timeoutMs: 15000 });
    let value;
    try {
      value = JSON.parse(r.stdout.trim().split('\n').pop());
    } catch (_) {
      value = { found: false, path: null, sensitivity: 0.5, raw_mouse_input: false, keys: [], error: 'could not read the Minecraft keybinds' };
    }
    this._binds = { at: now, value };
    return value;
  }

  _isThisPc(req) {
    const ip = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
    return (ip === '127.0.0.1' || ip === '::1') && !this.access.isRemote(req);
  }

  /** Tunable combat / episode / aim settings with their bounds, for the Live Reward & Combat Tuning panel (`best` = the
   *  Best Optimization values the panel compares against). */
  combatState() {
    return { values: combat.readCombat(this.settingsFile), meta: combat.SPEC, presets: combat.AIM_PRESETS, best: combat.bestCombat(path.dirname(this.settingsFile)), pro: proPresetList(), kit_styles: kitStyleList(), kit_style: this.kitStyle(true) };
  }

  /** The Tale of the Tape card with a one-line root-cause diagnosis per fighter once a 1v1 Match is over (bot/coach.js
   *  tapeDiagnosis). Computed once per finished card and tuning state (memoised), never for a running card. */
  tapeCard() {
    const card = this.tape.snapshot();
    if (!card || !card.final || card.kind !== 'match') return card;
    let stamp = '';
    try {
      stamp = `${fs.statSync(this.rewardsFile).mtimeMs}:${fs.statSync(this.settingsFile).mtimeMs}`;
    } catch (_) {
      stamp = 'none';
    }
    const key = `${card.id}:${stamp}`;
    if (!this._tapeDiag || this._tapeDiag.key !== key) {
      let diag = [null, null];
      try {
        const ctx = this.tapeContext();
        diag = card.sides.map((row) => tapeDiagnosis(row, ctx));
      } catch (_) {
        /* the scorecard never breaks a frame */
      }
      this._tapeDiag = { key, diag };
    }
    return { ...card, sides: card.sides.map((row, i) => ({ ...row, diag: this._tapeDiag.diag[i] || null })) };
  }

  tapeContext() {
    const rewards = this.rewards();
    return { rewards, combat: combat.readCombat(this.settingsFile), best: this.bestTuning(), poisoned: poisonedRewards(rewards) };
  }

  /** "Best Optimization (Recommended)": the shipped, tuned config/rewards.default.json + combat / aim / round values of
   *  config/settings.default.json (next to the files this dashboard writes; the built-in copies when they are missing). */
  bestTuning() {
    return { rewards: readRewards(path.join(path.dirname(this.rewardsFile), 'rewards.default.json')), combat: combat.bestCombat(path.dirname(this.settingsFile)) };
  }

  /** Category Reward Freeze Switches: {meta: REWARD_CATEGORIES, enabled: {id: bool}, frozen: [ids], survival_off}. */
  rewardCategories() {
    const enabled = normalizeCategories((readSettings(this.settingsFile) || {}).rewards_enabled);
    const frozen = Object.keys(enabled).filter((id) => !enabled[id]);
    return { meta: REWARD_CATEGORIES, enabled, frozen, survival_off: !enabled.survival_match };
  }

  /** Validate + persist + apply combat settings (and tell the trainer to reload them at the next rollout). */
  applyCombat(update) {
    const clean = combat.validateCombat(update);
    if (!Object.keys(clean).length) return this.combatState();
    const values = combat.writeCombatAtomic(this.settingsFile, clean);
    combat.applyLive(this.cfg, clean, this.manager);
    if (clean['kit.preset']) this.manager.push({ type: 'command', cmd: 'kit', arg: clean['kit.preset'], source: 'dashboard' });
    this.manager.push({ type: 'settings', source: 'dashboard' });
    return { ...this.combatState(), values };
  }

  /** Compute Hardware Selector state: saved choice + what the Python side really uses. */
  hardware() {
    let saved = { compute_device: 'auto', custom_device: '' };
    try {
      saved = readHardware(this.settingsFile);
    } catch (_) {
      /* keep defaults */
    }
    const i = this.info;
    return { ...saved, options: COMPUTE_OPTIONS, active: i.gpu || null, device: i.gpu_device || null, warning: i.gpu_warning || null };
  }

  async _handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      return res.end(PAGE);
    }
    if (req.method === 'GET' && p === '/style.css') {
      res.writeHead(200, { 'Content-Type': MIME['.css'], 'Cache-Control': 'no-store' });
      return res.end(STYLE);
    }
    if (req.method === 'GET' && ASSETS[p]) {
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(UI, ASSETS[p])));
    }
    if (req.method === 'GET' && p.startsWith('/vendor/')) {
      const name = path.basename(p);
      const file = path.join(VENDOR, name);
      if (!/^[\w.-]+\.js$/.test(name) || !fs.existsSync(file)) return res.writeHead(404).end();
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'public, max-age=86400' });
      return res.end(fs.readFileSync(file));
    }
    if (req.method === 'GET') {
      const m0 = () => this.manager;
      if (p === '/api/ping') return send(res, 200, { ok: true });
      if (p === '/api/state') {
        return send(res, 200, { ...this.frame(false), ws_port: this.ports().ws || this.v.ws_port, access: this.accessInfo(req), share: this.share.status() });
      }
      if (p === '/api/rewards') {
        const values = this.rewards();
        return send(res, 200, { values, meta: REWARD_META, groups: REWARD_GROUPS, presets: REWARD_PRESETS, categories: this.rewardCategories(), rush: RELENTLESS_RUSH, poison_rules: POISON_RULES, poisoned: poisonedRewards(values) });
      }
      if (p === '/api/rewards/categories') return send(res, 200, this.rewardCategories());
      if (p === '/api/settings') return send(res, 200, this.hardware());
      if (p === '/api/combat') return send(res, 200, this.combatState());
      if (p === '/api/skills') return send(res, 200, this.skills.list());
      if (p === '/api/telemetry') return send(res, 200, { sys: this.sys(), hit: this.hitStats(), info: this.info });
      if (p === '/api/screen/debug.jpg') {
        if (!this._isThisPc(req)) return send(res, 403, { error: 'The Screen Control preview shows this PC\'s screen, so it is only served to this PC (http://localhost:3001).' });
        const mgr = this.manager;
        if (mgr && mgr.mode === 'screen' && Date.now() - (this._debugWantedAt || 0) >= DEBUG_WANTED_MS) {
          this._debugWantedAt = Date.now(); // Python encodes JPEG previews only while this is polled (no viewer = no encoding)
          mgr.push({ type: 'screen_debug_wanted', source: 'dashboard' });
        }
        const img = this.screenDebug;
        if (!img || Date.now() - this.screenDebugAt > 5000) return send(res, 404, { error: 'No Screen Control preview yet: start Screen Control and focus Minecraft.' });
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'Content-Length': img.length });
        return res.end(img);
      }
      if (p === '/api/takeover') {
        const t = this.cfg.takeover || {};
        return send(res, 200, { takeover: this.takeoverState(), record: !!(this.manager && this.manager.takeoverRecord), mouse_deg_per_px: Number(t.mouse_deg_per_px) > 0 ? Number(t.mouse_deg_per_px) : 0.15,
          username: t.username || '', auth: t.auth === 'microsoft' ? 'microsoft' : 'offline', auto_hunt: !!t.auto_hunt, auto_requeue: !!t.auto_requeue });
      }
      if (p === '/api/takeover/world') { // Bot Eye View: the nearby solid / hazard blocks of the standalone server bot
        const since = url.searchParams.get('seq');
        const m = this.manager;
        const world = m && typeof m.takeoverWorld === 'function' ? m.takeoverWorld(since === null || since === '' ? null : Number(since)) : null;
        return send(res, 200, { world });
      }
      if (p === '/api/screen/keybinds') {
        const sc = this.cfg.screen || {};
        return send(res, 200, { ...(await this.screenKeybinds()), require_nameplate: !!sc.require_nameplate, profile: sc.profile || 'tournament', fps: screenFps(sc.fps), fps_choices: SCREEN_FPS,
          auto_search: sc.auto_search !== false, creator_hud: sc.creator_hud !== false });
      }
      if (p === '/api/models' || p === '/api/brains') { // /api/brains: read-only alias
        if (!this.access.canControl(req)) return send(res, 403, { error: 'Only the host (or someone with the Host PIN) can manage brains.' });
        // the 1v1 Match selectors list every brain, the active one (saved or not yet), the baselines and valid preselections
        const list = this.models.list();
        const activeSaved = list.models.some((b) => b.name === list.active);
        const shared = typeof this.models.exports === 'function' ? this.models.exports() : [];
        return send(res, 200, { ...list, active_saved: activeSaved, baselines: BASELINES, match: this.cfg.match || null, match_picks: matchPicks(list, this.cfg.match || {}), vault: vault.status(this.vaultScope()), exports: shared });
      }
      if (p === '/api/models/tuning-diff') {
        // Compare Brains > Tuning Diff: the rewards / combat values that differ between two brains' tuning snapshots
        const names = ['a', 'b'].map((k) => String(url.searchParams.get(k) || ''));
        const list = this.models.brains();
        const pick = names.map((n) => list.find((b) => b.name === n));
        if (pick.some((b) => !b)) return send(res, 404, { error: 'Pick two brains that exist in models/.' });
        return send(res, 200, { a: names[0], b: names[1], sources: pick.map((b) => (b.tuning ? b.tuning.source : null)), rows: tuningDiff(pick[0].tuning, pick[1].tuning) });
      }
      if (p === '/api/coach') return send(res, 200, this.coachState());
      if (p === '/api/curriculum') return send(res, 200, this.curriculumState());
      if (p === '/api/drills') return send(res, 200, this.drillsState());
      const rec = () => m0().replays || NO_REPLAYS; // a bare manager (tests, older builds) has no recorder
      if (p === '/api/replays') return send(res, 200, { replays: rec().list(), recording: rec().recording(), keep: rec().cfg.keep });
      if (p === '/api/demos') return send(res, 200, this.demosState());
      if (p === '/api/arena') return send(res, 200, { arena: arenaGeometry(this.cfg.arenas), layouts: LAYOUT_IDS.map((id) => ({ id, ...LAYOUTS[id] })), width: ARENA_WIDTH, height: ARENA_HEIGHT });
      if (p.startsWith('/api/replays/')) {
        const rep = rec().get(decodeURIComponent(p.slice('/api/replays/'.length)));
        return rep ? send(res, 200, rep) : send(res, 404, { error: `That replay is no longer kept (only the last ${rec().cfg.keep} duels are).` });
      }
      if (p === '/api/history') {
        // training_history of one brain (one point per autosave): the Charts tab's Elo / Win % / Hit % / Early-Swing % / Avg Combo
        const name = url.searchParams.get('brain') || this.models.selection().active;
        let points = [];
        try {
          points = this.models.history(name);
        } catch (_) {
          /* a brain that is not saved yet has no history */
        }
        return send(res, 200, { brain: name, points });
      }
      if (p === '/api/tournament') {
        // 8-Brain Round-Robin Tournament Bracket: who can enter and the live / last leaderboard (info.tournament)
        let options = [];
        try {
          options = tournamentOptions(this.models);
        } catch (_) {
          /* no models/ yet */
        }
        return send(res, 200, { live: this.info.tournament || null, options, max: TOURNAMENT_MAX, rounds_per_pair: (this.cfg.tournament && this.cfg.tournament.rounds_per_pair) || 2 });
      }
      if (p === '/api/gauntlet') {
        // 50-Match Pro Gauntlet: the live run (info.gauntlet) and one brain's saved scorecards (metadata.json gauntlet_history)
        const name = url.searchParams.get('brain') || this.models.selection().active;
        let history = [];
        try {
          history = this.models.gauntlet(name);
        } catch (_) {
          /* a brain that is not saved yet has no history */
        }
        return send(res, 200, { brain: name, live: this.info.gauntlet || null, history, archetypes: (this.cfg.gauntlet && this.cfg.gauntlet.archetypes) || [] });
      }
      return res.writeHead(404).end();
    }
    if (req.method !== 'POST' || !p.startsWith('/api/')) return res.writeHead(404).end();
    if (!Access.sameOrigin(req)) return send(res, 403, { error: 'cross-site request blocked' });

    if (p === '/api/auth') {
      const body = await readBody(req, 1024).catch(() => ({}));
      const r = this.access.login(req, body.pin);
      if (!r.ok) return send(res, 403, { error: r.error });
      const secure = String(req.headers['x-forwarded-proto'] || '').includes('https') || String(req.headers['cf-visitor'] || '').includes('https');
      return send(res, 200, { ok: true, role: 'pin' }, { 'Set-Cookie': this.access.cookieFor(r.token, secure) });
    }
    if (!this.access.canControl(req)) {
      return send(res, 403, { error: 'Spectator mode: you can watch, but only the host (or someone with the 4-digit Host PIN) can control the bot.' });
    }
    try {
      const body = await readBody(req);
      const out = await this._post(p, body, req);
      this._ks = null; // a POST may have changed rewards / settings: the next frame re-checks the active KIT style
      return send(res, 200, { ok: true, ...out });
    } catch (e) {
      return send(res, e.status || 400, { error: e.message });
    }
  }

  /** The folders this dashboard really uses (they differ from the repository's in tests), for bot/vault.js. */
  vaultScope() {
    return { models: this.models.dir, configDir: path.dirname(this.settingsFile), skillsDir: this.skills.dir || path.join(ROOT, 'skills') };
  }

  async _post(p, body, req) {
    const m = this.manager;
    const fail = (status, message) => Object.assign(new Error(message), { status });
    switch (p) {
      case '/api/rewards':
        return { values: writeRewardsAtomic(this.rewardsFile, mergeRewards(readRewards(this.rewardsFile), body)) };
      case '/api/combat':
        return this.applyCombat(body);
      case '/api/tuning': {
        // One Save for the whole panel: rewards (config/rewards.json) + combat (config/settings.json).
        const rewardUpdate = body.rewards || {};
        const combatUpdate = combat.validateCombat(body.combat || {}); // validate everything before writing anything
        const merged = mergeRewards(readRewards(this.rewardsFile), rewardUpdate);
        const rewards = writeRewardsAtomic(this.rewardsFile, merged);
        const state = this.applyCombat(combatUpdate);
        return { rewards, ...state, message: 'Saved to config/rewards.json and config/settings.json - used from the next rollout' };
      }
      case '/api/tuning/best':
      case '/api/tuning/reset': {
        // "Best Optimization (Recommended)": all 26 rewards and every tunable combat / aim / round value back to the tuned
        // defaults in one save (validated before anything is written); the kit you train with is kept.
        const best = this.bestTuning();
        const clean = combat.validateCombat(best.combat);
        const rewards = writeRewardsAtomic(this.rewardsFile, mergeRewards({}, best.rewards));
        const state = this.applyCombat(clean);
        return { rewards, ...state, message: 'Best Optimization applied and saved to config/rewards.json and config/settings.json - used from the next rollout' };
      }
      case '/api/rewards/categories': {
        // Category Reward Freeze Switches: {survival_match: false, ...}. Saved to config/settings.json rewards_enabled; the trainer
        // unions the frozen keys into SkillSet.blocked_rewards at the next rollout boundary. Slider values in rewards.json are kept.
        const next = mergeCategories((readSettings(this.settingsFile) || {}).rewards_enabled, body);
        updateSettings(this.settingsFile, (st) => {
          st.rewards_enabled = next;
        });
        this.cfg.rewards_enabled = next;
        if (this.skills && this.skills._blocked) this.skills._blocked.at = 0; // flashes follow at once
        this.manager.push({ type: 'settings', source: 'dashboard' });
        const state = this.rewardCategories();
        const off = state.frozen.map((id) => REWARD_CATEGORIES[id].label);
        return { ...state, message: off.length ? `Frozen (paid 0 from the next rollout): ${off.join(', ')}. Your slider values are kept.` : 'Every reward category is on.' };
      }
      case '/api/tuning/rush': {
        // "Relentless Rush": the calibrated inside-reach rewards + Smart Swing Gate values laid over the current tuning (validated, then saved).
        const clean = combat.validateCombat(RELENTLESS_RUSH.combat);
        const rewards = writeRewardsAtomic(this.rewardsFile, mergeRewards(readRewards(this.rewardsFile), RELENTLESS_RUSH.rewards));
        const state = this.applyCombat(clean);
        return { rewards, ...state, preset: 'relentless_rush', message: 'Relentless Rush applied and saved to config/rewards.json and config/settings.json - used from the next rollout' };
      }
      case '/api/tuning/pro': {
        // "Pro Kit & Balance Presets": kit + reward balance + combat values of one format, validated, then saved atomically.
        const pro = resolvePro(body.id, this.bestTuning());
        const clean = combat.validateCombat(pro.combat);
        const rewards = writeRewardsAtomic(this.rewardsFile, mergeRewards({}, pro.rewards));
        const state = this.applyCombat(clean);
        return { rewards, ...state, preset: String(body.id), message: `${pro.label} applied: kit, rewards and combat saved to config/rewards.json and config/settings.json - used from the next round` };
      }
      case '/api/skills': {
        const list = this.skills.set(body);
        const mode = body.mode || (list.modes && body.id ? list.modes[body.id] : null);
        const what = mode === 'frozen' ? 'Frozen: the skill keeps being used and its snapshot is protected' : mode === 'off' ? 'Off: any saved snapshot stays on disk' : 'Train (editable)';
        vault.quietSync(this.vaultScope()); // settings.json (and the brain's skill modes) also go to the external backup vault
        return { ...list, message: `${what} - saved to config/settings.json and the active brain, applied within about 20 seconds` };
      }
      case '/api/skills/save': {
        // Skill Selector Modal: create a custom skill (skills/<id>/ from skills/_template/) or edit a custom skill's skill.json
        const list = this.skills.save(body || {});
        vault.quietSync(this.vaultScope()); // custom skills are backed up outside the repository
        return { ...list, message: list.created ? `Created skills/${list.saved}/ (off until you set it to Train; add Python hooks in its hooks.py)` : `Saved skills/${list.saved}/skill.json` };
      }
      case '/api/skills/reset': {
        const list = this.skills.reset(String(body.id || ''));
        vault.quietSync(this.vaultScope());
        return { ...list, message: `Reset ${body.id}: its saved snapshot was removed (the skill trains from the current policy again)` };
      }
      case '/api/arenas': {
        // Arenas dropdown (1-60) and - / + steppers. One flow, never refused for a valid count: the Auto Arena Optimizer is
        // switched off (auto_optimize.enabled false), the count is saved as parallel_arenas (one atomic write, every other
        // setting kept), and a running trainer resizes its arenas (more arenas join the PaperMC grid, fewer are closed).
        const n = validateCount(body.n);
        const liveAuto = !!(m.optimizer && m.optimizer.enabled);
        let savedAuto = false;
        updateSettings(this.settingsFile, (s) => {
          s.parallel_arenas = n; // remembered in config/settings.json even when no trainer is running yet
          savedAuto = !!(s.auto_optimize && s.auto_optimize.enabled);
          if (savedAuto || liveAuto) s.auto_optimize = { ...(s.auto_optimize || {}), enabled: false };
        });
        this.cfg.parallel_arenas = n;
        const set = typeof m.setArenaCount === 'function' ? m.setArenaCount(n) : { optimizer: null };
        const autoNote = savedAuto || liveAuto ? ' - Auto Arena Optimizer off (click Auto to turn it back on)' : '';
        const out = { arenas: n, auto: false, optimizer: set.optimizer || { enabled: false } };
        const live = (m.arenas || []).filter((a) => a.started).length;
        const trainer = typeof m.hasTrainer === 'function' ? m.hasTrainer() : true;
        if (trainer && live === n && !['idle', 'screen', 'play'].includes(m.mode)) {
          // already n arenas running (e.g. Auto had parked some): every one is active again, no restart needed
          return { ...out, message: `Arenas set to ${n}: all ${n} arenas active (saved to config/settings.json)${autoNote}` };
        }
        if (!trainer || !m.push({ type: 'resize', n, source: 'dashboard' })) {
          return { ...out, message: `Arenas set to ${n} (saved to config/settings.json; used when training starts)${autoNote}` };
        }
        return { ...out, message: `Arenas set to ${n}: resizing to ${n} parallel arenas (saved to config/settings.json)${autoNote}` };
      }
      case '/api/curriculum/stage': {
        // Manual Curriculum Stage Selector: jump to 1/6-6/6 now (no 100 rounds at > 75 % first) and / or switch Auto promotion.
        // Auto is saved (curriculum.enabled); a running trainer gets the jump live, else it is used at the next Start Training.
        const { stage, auto } = parseCurriculumRequest(body);
        if (auto !== null) {
          updateSettings(this.settingsFile, (st) => {
            st.curriculum = { ...(st.curriculum || {}), enabled: auto };
          });
          this.cfg.curriculum = { ...(this.cfg.curriculum || {}), enabled: auto };
        }
        const name = stage ? STAGE_IDS[stage - 1] : null;
        const label = stage ? `LEARN ${stage}/${STAGE_IDS.length} (${name})` : null;
        const autoText = auto === null ? '' : auto ? ' - Auto promotion on' : ' - Auto promotion off (stage pinned)';
        const training = typeof m.hasTrainer === 'function' && m.hasTrainer() && !['idle', 'play', 'match', 'screen', 'gauntlet', 'tournament'].includes(m.mode);
        if (training && m.push({ type: 'curriculum', stage: name, auto, source: 'dashboard' })) {
          if (stage && this.info.curriculum) this.info.curriculum = { ...this.info.curriculum, index: stage, stage: name, ...(auto === null ? {} : { auto }) };
          this.pendingStage = null;
          return { ...this.curriculumState(), message: stage ? `Jumping to ${label} now${autoText}` : `Curriculum${autoText}` };
        }
        if (stage) this.pendingStage = stage;
        return { ...this.curriculumState(), message: stage ? `${label} picked: used when training starts${autoText}` : `Curriculum${autoText} (saved to config/settings.json)` };
      }
      case '/api/drills': {
        // Micro-skill drills (Phase 1) + custom action-head lock matrix. Saved in config/settings.json `drills`; a running trainer
        // applies it at once ({type: 'drills'} -> Session.reload_drills), else it is used at the next Start Training.
        const patch = parseDrillRequest(body);
        let saved = null;
        updateSettings(this.settingsFile, (st) => {
          saved = applyPatch(st.drills, patch);
          st.drills = saved;
        });
        this.cfg.drills = saved;
        const training = typeof m.hasTrainer === 'function' && m.hasTrainer() && !['idle', 'play', 'match', 'screen', 'gauntlet', 'tournament'].includes(m.mode);
        const live = training && m.push({ type: 'drills', source: 'dashboard' });
        const what = saved.active ? `Drill ${saved.active}${saved.ladder.enabled ? ' (ladder on)' : ''}` : 'No drill';
        return { ...this.drillsState(), message: `${what} saved${live ? ': applied to the running trainer' : ': used when training starts'}` };
      }
      case '/api/speed': {
        const r = m.setSpeed(body.preset);
        const message = r.preset === 'max'
          ? `speed Max: adaptive Step-Ack pacing from ${r.tps} TPS (up to ${m.pacer.cfg.max_tps}, backs off when an arena lags)`
          : r.preset === 20
            ? `speed 20x: lockstep turbo from ${r.tps} toward ${r.target} TPS (throttles to the highest rate every arena keeps up with)${r.lockstep ? '' : ' - pacer.lockstep is off: the bots still step at 20 Hz'}`
            : `speed ${r.preset}x (local server tick rate ${r.tps} TPS)`;
        return { speed: r.preset, tps: r.tps, target_tps: r.target, lockstep: !!r.lockstep, message };
      }
      case '/api/takeover/input': {
        // Virtual Controller: keys, mouse look (degrees, +yaw = left), LMB click, RMB hold, hotbar 1-9, chat
        if (typeof m.takeoverInput !== 'function') throw fail(409, 'Bot Takeover is not available here');
        try {
          return m.takeoverInput(body);
        } catch (e) {
          throw fail(e.status || 400, e.message);
        }
      }
      case '/api/takeover/control': {
        // F7: Turn On AI Brain / Take Back Control
        const to = String(body.to || 'toggle');
        if (!['brain', 'human', 'toggle'].includes(to)) throw fail(400, 'to must be brain, human or toggle');
        let st;
        try {
          st = m.takeoverControl(to);
        } catch (e) {
          throw fail(e.status || 400, e.message);
        }
        return {
          takeover: st,
          message: st.controller === 'brain'
            ? `AI brain in control of ${st.bot} (deterministic, Smart Swing Gate on). Press F7 to take back control.`
            : `You drive ${st.bot} again: every key the brain held was released. Press F7 to hand it to the AI brain.`,
        };
      }
      case '/api/takeover/hunt':
      case '/api/takeover/requeue': {
        // Auto-Hunt Nearest Player / Auto-Queue & Re-Match Macro Loop: saved (takeover.auto_hunt / auto_requeue), live on a takeover
        const on = body.enabled === true || body.enabled === 'true';
        const key = p.endsWith('/hunt') ? 'auto_hunt' : 'auto_requeue';
        updateSettings(this.settingsFile, (s) => {
          s.takeover = { ...(s.takeover || {}), [key]: on };
        });
        this.cfg.takeover = { ...(this.cfg.takeover || {}), [key]: on };
        const live = key === 'auto_hunt' ? (typeof m.takeoverHunt === 'function' ? m.takeoverHunt(on) : on) : typeof m.takeoverRequeue === 'function' ? m.takeoverRequeue(on) : on;
        const what = key === 'auto_hunt'
          ? on ? 'Auto-Hunt on: the AI brain drives and walks to the nearest player before it fights' : 'Auto-Hunt off'
          : on ? 'Auto-Queue & Re-Match on: after a death the re-queue macro runs, a kick reconnects' : 'Auto-Queue & Re-Match off';
        return { [key]: !!live, takeover: this.takeoverState(), message: `${what} (saved)` };
      }
      case '/api/takeover/record': {
        // Record Takeover Into My Duels: the bot's own observation + your action -> replays/human_demos/ (saved, live)
        const on = body.enabled === true || body.enabled === 'true';
        updateSettings(this.settingsFile, (s) => {
          s.takeover = { ...(s.takeover || {}), record: on };
        });
        if (this.cfg.takeover) this.cfg.takeover.record = on;
        if (typeof m.setTakeoverRecord === 'function') m.setTakeoverRecord(on);
        return {
          record: on,
          message: on
            ? 'Record Takeover Into My Duels on: every step you drive is saved to replays/human_demos/ for Fine-Tune on My Duels (saved)'
            : 'Takeover recording off (saved)',
        };
      }
      case '/api/demos/learn': {
        // Learn From My Duels (Fight Bot): record the human's moves into replays/human_demos/ (off by default)
        const on = body.enabled === true || body.enabled === 'true';
        updateSettings(this.settingsFile, (s) => {
          s.demos = { ...(s.demos || {}), learn_from_duels: on };
        });
        if (m.demos) m.demos.setEnabled(on);
        return {
          demos: this.demosState(),
          message: on
            ? 'Learn From My Duels on: your duels against the bot (1v1 Match > Me (Human Player)) are recorded to replays/human_demos/ (saved). Use Brains > Fine-Tune on My Duels afterwards.'
            : 'Learn From My Duels off: fighting the bot is a pure test again (saved)',
        };
      }
      case '/api/models/warmstart': {
        // Warm-Start Fresh Brain from Replays: a new 0-step brain (with its tuning_snapshot) behaviour-cloned on the recorded duels
        // in replays/human_demos/ (python -m rl.demos finetune). Never touches an existing brain; a failed warm-start moves the
        // just-created brain to the trash (restorable) so no half-made brain is left behind.
        const name = String(body.name || '').trim();
        if (!name) throw fail(400, 'Give the warm-started brain a name.');
        if (['selfplay', 'scripted', 'mannequin', 'gauntlet', 'tournament'].includes(m.mode)) throw fail(409, 'Stop Training (or the running gauntlet / tournament) first.');
        if (this._finetuning) throw fail(409, 'A fine-tune is already running.');
        const demos = this.demosState();
        if (demos && Number.isFinite(Number(demos.files)) && Number(demos.files) < 1) {
          throw fail(409, 'No recorded duels yet: turn on Learn From My Duels in 1v1 Match > Server Bot (or Record Takeover), fight the bot, then warm-start.');
        }
        this._finetuning = true;
        let out = null;
        let r;
        try {
          await this.models.create(name, this.runPython, { tuning: tuningSnapshot(this.rewards(), readSettings(this.settingsFile)) });
          r = await this.runPython(['-m', 'rl.demos', 'finetune', name, '--json'], { timeoutMs: 30 * 60000 });
          const line = String(r.stdout || '').trim().split(/\r?\n/).reverse().find((l) => l.startsWith('{'));
          try {
            out = line ? JSON.parse(line) : null;
          } catch (_) {
            out = null;
          }
        } finally {
          this._finetuning = false;
        }
        if (!out || !out.ok) {
          try {
            this.models.softDelete(name);
          } catch (_) { /* nothing to clean up */ }
          throw fail(409, `Warm-start failed: ${(out && out.error) || String((r && (r.stderr || r.stdout)) || 'no output').trim().split(/\r?\n/).slice(-1)[0]}`);
        }
        this.models.setMeta(name, { warm_start: { t: out.t || new Date().toISOString(), files: out.files, samples: out.samples, agreement: out.agreement_after } });
        const pct = (v) => `${Math.round(Number(v) * 1000) / 10}%`;
        return {
          ...this.models.list(),
          warmstart: out,
          message: `Warm-started ${name} from ${out.samples} steps of ${out.files} recorded duel(s): it matches your moves ${pct(out.agreement_after)} of the time. 0 training steps, tuning snapshot saved. Select it and start Training to polish it.`,
        };
      }
      case '/api/screen/rawinput/fix': {
        // Fix Raw Input in options.txt: rawMouseInput:true -> false (rl/keybinds.py fix_raw_input; atomic, original backed up once)
        if (!this._isThisPc(req)) throw fail(403, 'Minecraft options.txt is on the host PC: fix Raw Input from http://localhost:3001 on that PC.');
        const r = await this.runPython(['-m', 'rl.keybinds', '--fix-raw-input'], { timeoutMs: 15000 });
        let out = null;
        try {
          out = JSON.parse(String(r.stdout || '').trim().split(/\r?\n/).pop());
        } catch (_) {
          out = null;
        }
        if (!out || !out.ok) throw fail(409, (out && out.error) || 'Could not read Minecraft options.txt.');
        this._binds = null; // re-read the keybinds (the Raw Input banner goes away)
        return {
          ...out,
          raw_mouse_input: false,
          message: out.changed
            ? `Raw Input set to OFF in ${out.path} (original kept as ${out.backup}). Close and reopen Minecraft if it is running: it re-saves options.txt when it closes.`
            : 'Raw Input is already OFF in options.txt.',
        };
      }
      case '/api/models/finetune': {
        // Fine-Tune on My Duels: behaviour cloning on replays/human_demos/ (python -m rl.demos finetune), then optional self-play polish
        const name = String(body.name || '').trim() || this.models.selection().active;
        if (!this.models.names().includes(name)) throw fail(404, `Brain "${name}" is not in models/.`);
        const confirm = body.confirm === true || body.confirm === 'true';
        if (name === 'default_brain' && !confirm) {
          throw fail(409, 'default_brain is your main brain: use Clone Brain first and fine-tune the clone (or confirm to fine-tune default_brain itself; its current weights are kept in best_peak/).');
        }
        if (['selfplay', 'scripted', 'mannequin', 'gauntlet', 'tournament'].includes(m.mode)) {
          throw fail(409, 'Stop Training (or the running gauntlet / tournament) first: the trainer would save over the fine-tuned weights.');
        }
        if (this._finetuning) throw fail(409, 'A fine-tune is already running.');
        this._finetuning = true;
        let r;
        try {
          r = await this.runPython(['-m', 'rl.demos', 'finetune', name, '--json', ...(confirm ? ['--confirm'] : [])], { timeoutMs: 30 * 60000 });
        } finally {
          this._finetuning = false;
        }
        const line = String(r.stdout || '').trim().split(/\r?\n/).reverse().find((l) => l.startsWith('{'));
        let out = null;
        try {
          out = line ? JSON.parse(line) : null;
        } catch (_) {
          out = null;
        }
        if (!out || !out.ok) throw fail(409, (out && out.error) || `Fine-tune failed: ${String(r.stderr || r.stdout || 'no output').trim().split(/\r?\n/).slice(-1)[0]}`);
        m.push({ type: 'brain', source: 'finetune' }); // a running trainer reloads the brain from disk
        let polish = '';
        if (body.polish === true || body.polish === 'true') {
          this.models.select({ active: name });
          this.skills.syncFromBrain(name);
          polish = m.push(buildStartRequest({ mode: 'train' }, this.models.names()))
            ? ` ${name} is now the active brain and Training starts for the self-play polish.`
            : ` Select ${name} and start Training for the self-play polish.`;
        }
        const pct = (v) => `${Math.round(Number(v) * 1000) / 10}%`;
        return {
          ...this.models.list(),
          finetune: out,
          message: `Fine-tuned ${name} on ${out.samples} steps from ${out.files} recorded duel(s): it now matches your moves ${pct(out.agreement_after)} of the time (was ${pct(out.agreement_before)}). Elo, steps and best_peak/ are unchanged.${polish}`,
        };
      }
      case '/api/arena/layout': {
        // Wider & higher arenas and the 4 terrain layouts (bot/arena_layout.js); saved, then running arenas are rebuilt
        const patch = {};
        if (body.layout !== undefined) {
          if (!LAYOUT_IDS.includes(String(body.layout))) throw fail(400, `layout must be one of ${LAYOUT_IDS.join(', ')}`);
          patch.layout = String(body.layout);
        }
        for (const k of ['width', 'height']) {
          if (body[k] === undefined || body[k] === '') continue;
          const n = Number(body[k]);
          const lim = k === 'width' ? ARENA_WIDTH : ARENA_HEIGHT;
          if (!Number.isFinite(n) || n < lim.min || n > lim.max) throw fail(400, `arena ${k} must be ${lim.min}-${lim.max} blocks`);
          patch[k] = Math.round(n);
        }
        const geo = arenaGeometry({ ...this.cfg.arenas, ...patch });
        updateSettings(this.settingsFile, (s) => {
          s.arenas = { ...(s.arenas || {}), width: geo.width, height: geo.height, layout: geo.layout, radius: geo.radius };
        });
        const r = m.setArenaGeometry ? await m.setArenaGeometry(patch) : geo;
        this.cfg.arenas = { ...this.cfg.arenas, width: geo.width, height: geo.height, layout: geo.layout, radius: geo.radius };
        return {
          arena: geo,
          message: `Arena: ${geo.label}, ${geo.width}x${geo.width} floor, ${geo.height} blocks of headroom (saved)` +
            (r.rebuilt ? ` - ${r.rebuilt} running arena(s) rebuilt, a fresh round starts` : ' - used from the next start'),
        };
      }
      case '/api/tape/fix': {
        // Tale of the Tape > Apply Fix: restores the Best Optimization values behind one fighter's diagnosis (a tuning mismatch);
        // only config/rewards.json / config/settings.json change, never a brain file
        const card = this.tape.snapshot();
        const side = String(body.side || '');
        const row = card && card.final ? card.sides.find((r) => r.side === side) : null;
        if (!row) throw fail(409, 'No finished 1v1 Match scorecard for that fighter: nothing was changed.');
        const diag = tapeDiagnosis(row, this.tapeContext());
        if (!diag || !diag.fix) throw fail(409, 'No tuning mismatch behind this result: nothing to apply.');
        const files = [];
        if (diag.fix.rewards) {
          writeRewardsAtomic(this.rewardsFile, mergeRewards(readRewards(this.rewardsFile), diag.fix.rewards));
          files.push('config/rewards.json');
        }
        if (diag.fix.settings) {
          updateSettings(this.settingsFile, (s) => {
            for (const [k, v] of Object.entries(diag.fix.settings)) s[k] = { ...(s[k] || {}), ...v };
          });
          for (const [k, v] of Object.entries(diag.fix.settings)) {
            if (this.cfg[k] && typeof this.cfg[k] === 'object') Object.assign(this.cfg[k], v); // in place: agents share cfg
            else this.cfg[k] = { ...v };
          }
          files.push('config/settings.json');
        }
        m.push({ type: 'settings', source: 'tape' });
        this._tapeDiag = null;
        return { side, code: diag.code, fix: diag.fix, message: `${diag.text}: Best Optimization values restored in ${files.join(' and ')}.` };
      }
      case '/api/league/mix': {
        // League Mix (training bar): saved milestone checkpoints (last_good + prior league snapshots) join the arena opponents
        // next to the scripted pro archetypes in every self-play stage. Saved (league.mix); a running trainer re-reads it
        // between rollouts and turns the league on / off for the stage it is in.
        const on = body.enabled === true || body.enabled === 'true';
        this.leagueMixUserOff = !on; // an explicit Off stays off for this session (no auto-activation)
        updateSettings(this.settingsFile, (s) => {
          s.league = { ...(s.league || {}), mix: on };
        });
        this.cfg.league = { ...(this.cfg.league || {}), mix: on };
        const live = m.push({ type: 'settings', source: 'dashboard' });
        return {
          league_mix: on,
          message: on
            ? `League Mix on (saved): last_good + prior snapshots join the arena opponents with the pro archetypes${live ? ', from the next rollout' : ' at the next Start Training'}`
            : 'League Mix off (saved): the league runs only in LEARN 6/6 again',
        };
      }
      case '/api/arenas/auto': {
        const on = body.enabled === true || body.enabled === 'true';
        const start = body.start === undefined ? null : validateCount(body.start);
        updateSettings(this.settingsFile, (s) => {
          s.auto_optimize = { ...(s.auto_optimize || {}), enabled: on };
        });
        const st = m.setAutoOptimize(on, start);
        return {
          optimizer: st,
          message: on
            ? `Auto Arena Optimizer on: ${st.active} of ${st.connected} arenas active, re-tuned every ${st.window_s} s (saved)`
            : 'Auto Arena Optimizer off: every arena active again (saved)',
        };
      }
      case '/api/command':
        return { message: await m.handleCommand(String(body.cmd || ''), body.arg, 'dashboard') };
      case '/api/settings': {
        const hw = writeHardwareAtomic(this.settingsFile, validateHardware(body));
        const label = COMPUTE_OPTIONS.find((o) => o.id === hw.compute_device).label;
        const live = m.push({ type: 'device', ...hw, source: 'dashboard' });
        return {
          ...this.hardware(),
          message: live
            ? `Compute Hardware: ${label} - switching between training rounds (no restart needed)`
            : `Compute Hardware: ${label} saved - used when the AI brain starts`,
        };
      }
      case '/api/models/select': {
        const pick = {};
        if (body.name !== undefined) pick.active = String(body.name);
        if (body.opponent !== undefined) pick.opponent = body.opponent === null || body.opponent === '' ? null : String(body.opponent);
        const list = this.models.select(pick);
        if (pick.active) this.skills.syncFromBrain(pick.active); // the brain's own skill set becomes the session's
        const live = m.push({ type: 'brain', source: 'dashboard' });
        const what = pick.active ? `Now using ${pick.active}` : pick.opponent ? `Sparring against ${pick.opponent}` : 'No sparring brain';
        return { ...list, message: live ? `${what} - applied to the running brain` : `${what} - applied when the AI brain starts` };
      }
      case '/api/models/delete': {
        if (m.hasTrainer && m.hasTrainer() && this.models.selection().active === String(body.name || '')) {
          throw fail(409, 'This brain is being trained right now: set another brain active first (training would just re-create it).');
        }
        const id = this.models.softDelete(String(body.name || ''));
        m.push({ type: 'brain', source: 'dashboard' });
        return { ...this.models.list(), message: `Moved ${body.name} to models/trash_backups/${id} - you can restore it` };
      }
      case '/api/models/create': {
        // + Fresh Brain (0 Steps): random weights, 0 steps, and the tuning it starts with in metadata.json tuning_snapshot
        const name = await this.models.create(String(body.name || ''), undefined, { tuning: tuningSnapshot(this.rewards(), readSettings(this.settingsFile)) });
        const list = this.models.select({ active: name });
        this.skills.syncFromBrain(name);
        const live = m.push({ type: 'brain', source: 'dashboard' });
        return { ...list, message: `Created a fresh, untrained brain "${name}" and made it active${live ? '' : ' - used when the AI brain starts'}` };
      }
      case '/api/models/starter': {
        // Initialize Starter Brain (shown while models/ has no brain): the external backup's brains come back first when it has
        // any; otherwise a fresh, untrained "starter_brain" is created and made active (never named default_brain, so a
        // backed-up default_brain of yours can never be refreshed with a blank one). Refused while any brain exists.
        const had = this.models.names();
        if (had.length) throw fail(409, `models/ already has ${had.length === 1 ? `a brain (${had[0]})` : `${had.length} brains`}: pick one in Brains.`);
        if (m.hasTrainer && m.hasTrainer()) throw fail(409, 'Training is running: stop it first.');
        const st = vault.status(this.vaultScope());
        if (st.enabled && st.brains.length) {
          const r = vault.restore(this.vaultScope());
          const back = this.models.names();
          if (back.length) {
            const keep = back.includes(this.models.selection().active) ? this.models.selection().active : back[0];
            const list = this.models.select({ active: keep });
            this.skills.syncFromBrain(keep);
            m.push({ type: 'brain', source: 'dashboard' });
            return { ...list, restored: r, starter: keep, message: `Restored ${back.length} brain(s) from your external backup ${st.path} - ${keep} is active` };
          }
        }
        const name = [STARTER_BRAIN, ...[2, 3, 4, 5].map((n) => `${STARTER_BRAIN}_${n}`)].find((n) => !fs.existsSync(path.join(this.models.dir, n)));
        if (!name) throw fail(409, `models/ has leftover ${STARTER_BRAIN} folders without weights: remove them or use Brains > New Brain.`);
        await this.models.create(name);
        const list = this.models.select({ active: name });
        this.skills.syncFromBrain(name);
        m.push({ type: 'brain', source: 'dashboard' });
        return { ...list, starter: name, message: `Starter brain "${name}" is ready and active (untrained: pick Training at the top to teach it)` };
      }
      case '/api/models/rename': {
        if (m.hasTrainer && m.hasTrainer() && this.models.selection().active === String(body.name || '')) {
          throw fail(409, 'This brain is being trained right now: set another brain active first (its live progress would be saved under the old name).');
        }
        const to = this.models.rename(String(body.name || ''), String(body.to || ''));
        m.push({ type: 'brain', source: 'dashboard' });
        return { ...this.models.list(), message: `Renamed ${body.name} to ${to}` };
      }
      case '/api/models/duplicate': {
        const copy = this.models.duplicate(String(body.name || ''), body.to ? String(body.to) : undefined);
        return { ...this.models.list(), message: `Duplicated ${body.name} to ${copy}` };
      }
      case '/api/models/clone': {
        // Clone Brain: default_brain -> default_brain_pro, an independent copy to experiment on (the original is only read)
        const src = String(body.name || '').trim() || this.models.selection().active;
        const copy = this.models.duplicate(src, this.models.cloneName(src));
        return { ...this.models.list(), clone: copy, message: `Cloned ${src} to ${copy} (an independent copy: weights, metadata, skills and history). ${src} is unchanged.` };
      }
      case '/api/models/export': {
        // Portable sharing: a copy of the brain (+ brain.json manifest with sha256 hashes) in exports/, next to models/, no .zip
        const name = String(body.name || '').trim() || this.models.selection().active;
        const r = this.models.exportBrain(name);
        return { ...this.models.list(), exports: this.models.exports(), export: { id: r.id, files: r.files }, message: `Exported ${name} to exports/${r.id}/ (${r.files} file(s) + brain.json). Send that folder to a friend: they drop it into their exports/ folder and press Import.` };
      }
      case '/api/models/import': {
        const id = String(body.id || '');
        const to = body.name ? String(body.name).trim() : undefined;
        const name = this.models.importBrain(id, to);
        return { ...this.models.list(), exports: this.models.exports(), imported: name, message: `Imported exports/${id}/ as the new brain ${name} (every file matched its checksum; no brain was overwritten).` };
      }
      case '/api/coach/fix': {
        // Combat Coach 1-click fix: only config/rewards.json or config/settings.json change, never a brain file
        const st = this.coachState();
        const f = st.findings.find((x) => x.id === String(body.id || ''));
        if (!f) throw fail(409, 'That coach finding is no longer active: nothing was changed.');
        if (!f.fix) throw fail(409, f.applied || 'Nothing to apply for this finding.');
        if (f.fix.rewards || f.fix.settings) {
          // rewards (config/rewards.json) and / or settings (config/settings.json, e.g. combat.smart_swing_gate or the Anti-Overfit
          // league.archetype_share) in one click; both atomic, the trainer re-reads them at the next rollout
          const out = { id: f.id, files: [] };
          if (f.fix.rewards) {
            out.values = writeRewardsAtomic(this.rewardsFile, mergeRewards(readRewards(this.rewardsFile), f.fix.rewards));
            out.files.push('config/rewards.json');
          }
          // Coach-applied values survive restarts: startup migration (bot/defaults.js) never resets a pinned value
          updateSettings(this.settingsFile, (s) => pinCoachValues(s, f.fix));
          if (f.fix.settings) {
            updateSettings(this.settingsFile, (s) => {
              for (const [k, v] of Object.entries(f.fix.settings)) s[k] = { ...(s[k] || {}), ...v };
            });
            for (const [k, v] of Object.entries(f.fix.settings)) {
              if (this.cfg[k] && typeof this.cfg[k] === 'object') Object.assign(this.cfg[k], v); // in place: agents / arenas share cfg
              else this.cfg[k] = { ...v };
            }
            m.push({ type: 'settings', source: 'coach' });
            out.files.push('config/settings.json');
          }
          if (f.fix.rewards) m.coach.reset(); // re-measure from scratch with the new rewards
          out.message = `${f.fix.label}: saved to ${out.files.join(' and ')} and used from the next rollout.${f.fix.rewards ? ' The coach starts a fresh window.' : ''}`;
          return out;
        }
        if (f.fix.auto_optimize) {
          updateSettings(this.settingsFile, (s) => {
            s.auto_optimize = { ...(s.auto_optimize || {}), enabled: true };
          });
          const opt = m.setAutoOptimize(true, f.fix.auto_optimize.start);
          return { optimizer: opt, id: f.id, message: `Auto Arena Optimizer on: ${opt.active} of ${opt.connected} arenas active, re-tuned every ${opt.window_s} s (saved)` };
        }
        throw fail(409, 'Nothing to apply for this finding.');
      }
      case '/api/models/purge': {
        this.models.purge(String(body.id || ''));
        return { ...this.models.list(), message: `Permanently removed ${body.id} from the trash` };
      }
      case '/api/models/restore': {
        const name = this.models.restore(String(body.id || ''));
        return { ...this.models.list(), message: `Restored ${name}` };
      }
      case '/api/models/vault-restore': {
        // Brains > Restore From External Backup: copies back whatever this folder is missing (brains, custom skills,
        // a settings.json that is still the shipped defaults). Never overwrites a brain, skill or setting of yours.
        const st = vault.status(this.vaultScope());
        if (!st.enabled) throw fail(409, 'The external backup vault is off (MCRL_VAULT=off).');
        if (!st.brains.length && !st.skills.length) throw fail(404, `Nothing to restore: the external backup ${st.path} has no brains or custom skills yet.`);
        const r = vault.restore(this.vaultScope());
        if (r.brains.length) m.push({ type: 'brain', source: 'dashboard' });
        const line = vault.describeRestore(r)[0];
        return { ...this.models.list(), vault: vault.status(this.vaultScope()), restored: r, message: line ? `${line[0].toUpperCase()}${line.slice(1)}` : `Everything in ${st.path} is already here: nothing to restore (your brains are never overwritten)` };
      }
      case '/api/watch':
        await m.watch(parseInt(body.arena, 10));
        return {};
      case '/api/start': {
        const msg = buildStartRequest(body, this.models.names());
        if (msg.mode === 'screen' && !this._isThisPc(req)) {
          throw fail(403, 'Screen control moves the mouse and keyboard of this PC, so it can only be started from this PC (http://localhost:3001).');
        }
        const list = msg.mode === 'match' || msg.vs_human ? this.models.list() : null;
        if (msg.mode === 'match' || msg.vs_human) {
          // "" = the active brain: it must have saved weights (a brand-new brain only exists after its first checkpoint)
          const picks = msg.vs_human ? msg.match : msg;
          for (const side of ['red', 'blue']) {
            if (picks[`${side}_brain`] === '' && !list.models.some((b) => b.name === list.active)) {
              throw fail(409, `${side === 'red' ? 'Red' : 'Blue'} Team Brain: the active brain "${list.active}" is not trained yet (no saved weights in models/). Start Training once - it saves at the first checkpoint - or pick another brain or a baseline.`);
            }
          }
          const { type, mode, source, kit, ...match } = msg.vs_human ? { ...msg.match } : msg; // remembered for the next match (config/settings.json "match")
          if (!match.host) {
            delete match.host; // Localhost Only without a host keeps the saved Connect to Server host / port
            delete match.port;
          }
          updateSettings(this.settingsFile, (st) => {
            st.match = { ...(st.match || {}), ...match };
          });
          this.cfg.match = { ...(this.cfg.match || {}), ...match };
        }
        if (msg.vs_human) {
          // the AI side plays the brain picked in the match form (read-only); the Standalone Server Bot choices are remembered
          msg.brain_name = msg.brain || list.active;
          delete msg.match;
          if (msg.takeover) {
            updateSettings(this.settingsFile, (st) => {
              st.takeover = { ...(st.takeover || {}), auto_hunt: !!msg.auto_hunt, auto_requeue: !!msg.auto_requeue, auth: msg.microsoft ? 'microsoft' : 'offline', username: msg.username || '' };
            });
            this.cfg.takeover = { ...(this.cfg.takeover || {}), auto_hunt: !!msg.auto_hunt, auto_requeue: !!msg.auto_requeue, auth: msg.microsoft ? 'microsoft' : 'offline', username: msg.username || '' };
          }
        }
        const remote = (msg.mode === 'match' && msg.target === 'server') || (msg.vs_human && msg.vs_human.target === 'server');
        const needsLocal = msg.mode !== 'screen' && !remote;
        if (m.standalone && m.localServer === 'off' && needsLocal) {
          try {
            m.ensureLocalServer().catch((e) => m.report(`could not start the local server: ${e.message}`));
          } catch (e) {
            throw fail(409, e.message);
          }
        }
        if (msg.mode === 'train' && this.pendingStage) {
          msg.stage = STAGE_IDS[this.pendingStage - 1]; // Curriculum Stage Selector pick made before training started
          msg.curriculum = !(this.cfg.curriculum && this.cfg.curriculum.enabled === false);
        }
        if (!m.push(msg)) throw fail(409, NO_TRAINER);
        if (msg.mode === 'train') this.pendingStage = null;
        m.notice = null;
        if (msg.vs_human) {
          const at = `${msg.host}:${msg.port}`;
          const join = `Join ${at} in Minecraft to fight ${msg.brain_name}`;
          const how = msg.takeover ? (msg.auto_hunt ? 'Auto-Hunt is on: the bot comes for you' : msg.controller === 'human' ? 'you drive the bot until F7 hands it to the AI brain' : 'the AI brain drives (F7 takes over)') : `${msg.bots} bots hunt you`;
          return { message: `${join} (${how})...`, join, where: at, brain: msg.brain_name, takeover: !!msg.takeover, vs_human: msg.vs_human };
        }
        const where = msg.target === 'server' ? `${msg.host}:${msg.port}` : 'localhost (join 127.0.0.1:25565 to watch)';
        const label = {
          train: 'Starting the learning cycle',
          match: `Starting a ${msg.team_size}v${msg.team_size} match on ${where}: Red ${msg.red_brain || 'active brain'} vs Blue ${msg.blue_brain || 'active brain'} (no training)`,
          play: msg.takeover ? `Bot Takeover: sending your bot to ${msg.host}:${msg.port} - you drive it, F7 hands it to the AI brain` : `Sending ${msg.bots} MC-RL-bot bot(s) to ${msg.host}:${msg.port}`,
          screen: 'Starting Screen Control',
        }[msg.mode];
        return { message: `${label}...` };
      }
      case '/api/gauntlet/start': {
        // 50-Match Pro Gauntlet (rl/gauntlet.py): the brain (default: the active one) plays 10 deterministic rounds against each of
        // the 5 pro archetypes on 5 local arenas; inference only, the scorecard is added to metadata.json gauntlet_history.
        const list = this.models.list();
        const brain = String(body.brain || '').trim();
        const name = brain || list.active;
        if (!list.models.some((b) => b.name === name)) {
          throw fail(409, `The Pro Gauntlet needs a trained brain: "${name}" has no saved weights in models/ yet. Start Training once - it saves at the first checkpoint - or pick another brain.`);
        }
        if (m.standalone && m.localServer === 'off') {
          try {
            m.ensureLocalServer().catch((e) => m.report(`could not start the local server: ${e.message}`));
          } catch (e) {
            throw fail(409, e.message);
          }
        }
        if (!m.push({ type: 'mode', mode: 'gauntlet', brain, source: 'dashboard' })) throw fail(409, NO_TRAINER);
        m.notice = null;
        const g = this.cfg.gauntlet || {};
        const n = (g.archetypes || []).length || 5;
        return { message: `Starting the ${n * (g.matches_per_archetype || 10)}-Match Pro Gauntlet for ${name} (deterministic, inference only)...`, brain: name };
      }
      case '/api/tournament/start': {
        // 8-Brain Round-Robin Tournament Bracket (rl/tournament.py): 2-8 saved brains, best_peak snapshots, pro archetypes or
        // baselines play every pairing on local arenas, argmax only; nothing is written (no weights, Elo or metadata).
        let participants;
        try {
          participants = validateParticipants(body.participants, this.models);
        } catch (e) {
          throw fail(e.status || 400, e.message);
        }
        const rounds = Math.min(10, Math.max(1, Math.round(Number(body.rounds_per_pair) || (this.cfg.tournament && this.cfg.tournament.rounds_per_pair) || 2)));
        if (m.standalone && m.localServer === 'off') {
          try {
            m.ensureLocalServer().catch((e) => m.report(`could not start the local server: ${e.message}`));
          } catch (e) {
            throw fail(409, e.message);
          }
        }
        if (!m.push({ type: 'mode', mode: 'tournament', participants, rounds_per_pair: rounds, source: 'dashboard' })) throw fail(409, NO_TRAINER);
        m.notice = null;
        const n = participants.length;
        return { message: `Starting the ${n}-participant round-robin tournament (${(n * (n - 1)) / 2} pairings x ${rounds} rounds, deterministic)...`, participants, rounds_per_pair: rounds };
      }
      case '/api/screen/target': {
        // Require Nameplate toggle (default OFF): saved to config/settings.json and applied to a running session at once.
        const value = body.require_nameplate === true || body.require_nameplate === 'true';
        persistRequireNameplate(this.settingsFile, value);
        if (this.cfg.screen) this.cfg.screen.require_nameplate = value;
        if (m.mode === 'screen') m.push({ type: 'screen_target', require_nameplate: value, source: 'dashboard' }); // live, no restart
        return { require_nameplate: value, message: value ? 'Screen Control now needs a visible nameplate above the target' : 'Screen Control now tracks any player or humanoid silhouette' };
      }
      case '/api/screen/profile': {
        const profile = String(body.profile || '');
        if (!SCREEN_PROFILES[profile]) throw fail(400, `profile must be one of: ${Object.keys(SCREEN_PROFILES).join(', ')}`);
        updateSettings(this.settingsFile, (s) => {
          s.screen = { ...(s.screen || {}), profile };
        });
        if (this.cfg.screen) this.cfg.screen.profile = profile;
        if (m.mode === 'screen') m.push({ type: 'screen_profile', profile, source: 'dashboard' }); // live, no restart
        return { profile, message: `Screen Control profile: ${SCREEN_PROFILES[profile]} (saved)` };
      }
      case '/api/screen/roam': {
        // Roam / Hunter Auto Search (screen.auto_search) and the Creator HUD (screen.creator_hud): saved, applied live
        const patch = {};
        for (const key of ['auto_search', 'creator_hud']) {
          if (body[key] === undefined) continue;
          if (typeof body[key] !== 'boolean') throw fail(400, `${key} must be true or false`);
          patch[key] = body[key];
        }
        if (!Object.keys(patch).length) throw fail(400, 'nothing to change: send auto_search and / or creator_hud');
        updateSettings(this.settingsFile, (s) => {
          s.screen = { ...(s.screen || {}), ...patch };
        });
        this.cfg.screen = { ...(this.cfg.screen || {}), ...patch };
        if (m.mode === 'screen') m.push({ type: 'screen_roam', ...patch, source: 'dashboard' }); // live, no restart
        const sc = this.cfg.screen;
        return { auto_search: sc.auto_search !== false, creator_hud: sc.creator_hud !== false,
          message: `Auto Search (Roam / Hunter) ${sc.auto_search !== false ? 'on' : 'off'} · Creator HUD ${sc.creator_hud !== false ? 'on' : 'off'} (saved)` };
      }
      case '/api/screen/fps': {
        // Capture rate 30 / 60 / 120 / 144 / 240 FPS: saved to config/settings.json and applied live (the policy stays at 20 Hz)
        const fps = Number(body.fps);
        if (!SCREEN_FPS.includes(fps)) throw fail(400, `fps must be one of: ${SCREEN_FPS.join(', ')}`);
        updateSettings(this.settingsFile, (s) => {
          s.screen = { ...(s.screen || {}), fps };
        });
        if (this.cfg.screen) this.cfg.screen.fps = fps;
        if (m.mode === 'screen') m.push({ type: 'screen_fps', fps, source: 'dashboard' }); // live, no restart
        return { fps, message: `Screen Control captures at ${fps} FPS (${Math.max(1, Math.round(fps / 20))} mouse slices per 50 ms brain tick, saved)` };
      }
      case '/api/screen/test':
        if (!this._isThisPc(req)) throw fail(403, 'Test Move moves the mouse of this PC, so it can only be started from this PC (http://localhost:3001).');
        if (m.mode !== 'screen') throw fail(409, 'Start Screen Control first (it can stay on standby), then press Test Move and click into Minecraft.');
        if (!m.push({ type: 'screen_test', source: 'dashboard' })) throw fail(409, NO_TRAINER);
        return { message: 'Test Move: click into Minecraft - the camera nudges for 1 second' };
      case '/api/stop':
        if (!m.push({ type: 'mode', mode: 'idle', source: 'dashboard' })) await m.setMode('idle', undefined, 'dashboard');
        return { message: 'stopped - pick a mode at the top' };
      case '/api/share/start':
      case '/api/share/stop':
        if (!this._isThisPc(req)) throw fail(403, 'Only this PC can turn the public link on or off.');
        if (p === '/api/share/stop') return { share: this.share.stop() };
        this.share.start().catch(() => {});
        await new Promise((r) => setTimeout(r, 50));
        return { share: this.share.status() };
      default:
        throw fail(404, `unknown endpoint ${p}`);
    }
  }
}

module.exports = { Viewer, lanAddresses, parseServer, parseMatch, matchPicks, buildStartRequest, humanMatchRequest, leagueMixAutoReason, LEAGUE_MIX_AUTO, BASELINES, HUMAN };
