'use strict';

// Micro-skill drills (Phase 1) + the custom action-head lock matrix. Pure: the registry mirrors rl/drills.py (a test keeps both
// equal). The lock itself runs in Python (`ArenaVecEnv.step_async`); Node validates the request, saves `drills.*` in
// config/settings.json and pushes {type: 'drills'} to the trainer. The frozen heads [3,3,2,2,2,9,7,2,10] are never touched.
// POST /api/drills {drill: id | "" | null, ladder: bool, locks: {move, jump, sprint, attack, look, shield, hotbar: bool}}.

const LOCK_ORDER = ['move', 'jump', 'sprint', 'attack', 'look', 'shield', 'hotbar'];
const LOCK_GROUPS = { move: [0, 1], jump: [2], sprint: [3], attack: [4], look: [5, 6], shield: [7], hotbar: [8] };
const LOCK_LABELS = {
  move: 'Move (W / S / A / D)', jump: 'Jump', sprint: 'Sprint', attack: 'Attack', look: 'Look (yaw + pitch)', shield: 'Shield', hotbar: 'Hotbar (item swaps)',
};

const d = (id, title, locks, forced, opponent, kit, metric, op, value, min_steps, min_samples) => ({
  id, title, locks, forced, opponent, kit, metric, op, value, min_steps, min_samples,
});
const DRILLS = [
  d('aim_stare', 'Aim-Only Stare', ['move', 'jump', 'sprint', 'attack', 'shield', 'hotbar'], {}, 'standing_dummy', '', 'aim_pct', '>=', 60, 20000, 200),
  d('aim_click', 'Aim + Auto-Click', ['move', 'jump', 'sprint', 'shield', 'hotbar'], { attack: 1 }, 'standing_dummy', '', 'hit_pct', '>=', 55, 30000, 40),
  d('range_spacing', 'Range & Spacing (2.85)', ['jump', 'shield', 'hotbar'], { attack: 1 }, 'strafing_dummy', '', 'hit_pct', '>=', 50, 40000, 40),
  d('cooldown_gate', 'Cooldown Swing Gate (>= 90 %)', ['move', 'jump', 'sprint', 'shield', 'hotbar'], {}, 'standing_dummy', '', 'early_pct', '<=', 8, 30000, 40),
  d('wtap_reset', 'W-Tap & Sprint-Reset', ['shield', 'hotbar'], {}, 'scripted_pvp_bot', '', 'avg_combo', '>=', 2.5, 50000, 20),
  d('strafe_select', 'Strafe & Hit-Select', ['shield', 'hotbar'], {}, 'strafing_dummy', '', 'hit_pct', '>=', 45, 50000, 40),
  d('shield_break', 'Shield-Break Swap (Axe -> Sword)', [], {}, 'scripted_pvp_bot', 'axe', 'hit_pct', '>=', 40, 60000, 40),
  d('mace_swap', 'Wind Launch -> Mace Swap', [], {}, 'scripted_pvp_bot', 'mace', 'hit_pct', '>=', 35, 60000, 40),
];
const DRILL_IDS = DRILLS.map((x) => x.id);
const byId = (id) => DRILLS.find((x) => x.id === id) || null;

/** Validates a POST /api/drills body into a settings patch: {active?: string, ladder?: bool, locks?: {toggle: bool}}. Throws a readable message. */
function parseDrillRequest(body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('expected a JSON object like {"drill": "aim_stare", "ladder": true}');
  const patch = {};
  if (body.drill !== undefined) {
    const id = body.drill === null ? '' : String(body.drill).trim().toLowerCase();
    if (id && !byId(id)) throw new Error(`drill must be one of: ${DRILL_IDS.join(', ')} (or "" for none)`);
    patch.active = id;
  }
  if (body.ladder !== undefined) {
    if (typeof body.ladder !== 'boolean') throw new Error('"ladder" must be true or false');
    patch.ladder = body.ladder;
  }
  if (body.locks !== undefined) {
    if (!body.locks || typeof body.locks !== 'object' || Array.isArray(body.locks)) throw new Error('"locks" must be an object like {"look": true}');
    patch.locks = {};
    for (const [k, v] of Object.entries(body.locks)) {
      if (!LOCK_ORDER.includes(k)) throw new Error(`unknown lock "${k}": use ${LOCK_ORDER.join(', ')}`);
      if (typeof v !== 'boolean') throw new Error(`lock "${k}" must be true or false`);
      patch.locks[k] = v;
    }
  }
  if (!Object.keys(patch).length) throw new Error('nothing to change: send drill, ladder and / or locks');
  return patch;
}

/** The saved `drills` section with every key present (anything missing or malformed falls back to the default). */
function cleanDrills(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const locks = {};
  for (const k of LOCK_ORDER) locks[k] = !!(r.locks && r.locks[k] === true);
  return { active: byId(r.active) ? r.active : '', ladder: { enabled: !!(r.ladder && r.ladder.enabled === true) }, locks };
}

/** Applies a parsed patch to a saved section and returns the new clean section. */
function applyPatch(raw, patch) {
  const cur = cleanDrills(raw);
  if (patch.active !== undefined) cur.active = patch.active;
  if (patch.ladder !== undefined) cur.ladder = { enabled: patch.ladder };
  if (patch.locks) cur.locks = { ...cur.locks, ...patch.locks };
  return cur;
}

/** The dashboard list: [{id, title, locks, opponent, kit, metric, op, value}]. */
function drillList() {
  return DRILLS.map(({ id, title, locks, forced, opponent, kit, metric, op, value }) => ({ id, title, locks, forced, opponent, kit, metric, op, value }));
}

module.exports = { LOCK_ORDER, LOCK_GROUPS, LOCK_LABELS, DRILLS, DRILL_IDS, parseDrillRequest, cleanDrills, applyPatch, drillList };
