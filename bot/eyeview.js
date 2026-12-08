'use strict';
// Standalone Server Bot eye view (Fight Bot / Bot Takeover > Bot Spectator View > "1st-Person Bot Eye View"): everything the
// dashboard needs to draw, in a light real-time Three.js first-person scene, what the bot really sees on the server, without you
// joining it. Pure and unit-tested (scripts/tests/bot-eye.test.js); bot/takeover.js feeds it the live mineflayer state.
//   scanWorld   the nearby solid / hazard / water blocks of the bot's own world state (only the surface blocks, nearest first,
//               capped) as one flat int list [dx, dy, dz, kind, ...] relative to the bot's block
//   eyeState    the bot's eye pose (eye height 1.62, yaw / pitch the policy acts on), the opponent hitbox + health, the other
//               players, the hotbar and the held item, and the same "What the AI sees" model as the arena POV (bot/perception.js):
//               the AI's real last observation while the brain drives, the same geometry computed live while you drive / hunt

const O = require('./obs');
const { perceptionOf } = require('./perception');

const EYE_HEIGHT = 1.62;
const KIND = { solid: 0, hazard: 1, water: 2 };
const HAZARDS = new Set(['lava', 'fire', 'soul_fire', 'magma_block', 'cactus', 'sweet_berry_bush', 'campfire', 'soul_campfire', 'wither_rose', 'cobweb', 'powder_snow', 'pointed_dripstone']);
const NOTHING = new Set(['air', 'cave_air', 'void_air']);
const MAX_BLOCKS = 1400;
const RAD2DEG = 180 / Math.PI;

/** 0 solid, 1 hazard (lava, fire, magma, cactus, cobweb...), 2 water, null = nothing to draw (air, grass, flowers, torches). */
function classifyBlock(block) {
  if (!block || !block.name || NOTHING.has(block.name)) return null;
  if (HAZARDS.has(block.name)) return KIND.hazard;
  if (block.name === 'water' || block.name === 'bubble_column') return KIND.water;
  return block.boundingBox === 'block' ? KIND.solid : null;
}

/**
 * Snapshot of the blocks around the bot. `blockAt(x, y, z)` returns a mineflayer-like block ({name, boundingBox}) or null
 * (unloaded). Only surface blocks are kept (a solid block with at least one open neighbour; hazards and water always), nearest
 * first, so the cap drops the far ones. Returns {origin, rh, down, up, n, truncated, blocks: [dx, dy, dz, kind, ...], seq}.
 */
function scanWorld(blockAt, pos, { rh = 9, down = 3, up = 5, max = MAX_BLOCKS } = {}) {
  const ox = Math.floor(pos.x);
  const oy = Math.floor(pos.y);
  const oz = Math.floor(pos.z);
  const W = rh * 2 + 1;
  const H = down + up + 1;
  const kinds = new Int8Array(W * H * W).fill(-1); // -1 nothing / unloaded
  const idx = (x, y, z) => ((x + rh) * H + (y + down)) * W + (z + rh);
  for (let x = -rh; x <= rh; x++) {
    for (let y = -down; y <= up; y++) {
      for (let z = -rh; z <= rh; z++) {
        let k = null;
        try {
          k = classifyBlock(blockAt(ox + x, oy + y, oz + z));
        } catch (_) {
          k = null;
        }
        if (k !== null) kinds[idx(x, y, z)] = k;
      }
    }
  }
  const open = (x, y, z) => {
    if (x < -rh || x > rh || y < -down || y > up || z < -rh || z > rh) return false; // outside the scan: not shown as a shell
    const k = kinds[idx(x, y, z)];
    return k !== KIND.solid; // air, grass, water or a hazard next to it
  };
  const list = [];
  for (let x = -rh; x <= rh; x++) {
    for (let y = -down; y <= up; y++) {
      for (let z = -rh; z <= rh; z++) {
        const k = kinds[idx(x, y, z)];
        if (k < 0) continue;
        const surface = k !== KIND.solid || open(x + 1, y, z) || open(x - 1, y, z) || open(x, y + 1, z) || open(x, y - 1, z) || open(x, y, z + 1) || open(x, y, z - 1);
        if (surface) list.push([x * x + y * y + z * z, x, y, z, k]);
      }
    }
  }
  list.sort((a, b) => a[0] - b[0]);
  const truncated = list.length > max;
  const flat = [];
  let sum = 0;
  for (const [, x, y, z, k] of list.slice(0, max)) {
    flat.push(x, y, z, k);
    sum = (sum * 31 + x * 7 + y * 13 + z * 17 + k * 3) % 1000003;
  }
  // seq changes whenever a block, or the bot's own block (the origin), changes: the page redraws the world only then
  const seq = (((sum * 1000003 + ox * 19349663 + oy * 83492791 + oz * 73856093 + flat.length) % 2147483647) + 2147483647) % 2147483647;
  return { origin: { x: ox, y: oy, z: oz }, rh, down, up, n: flat.length / 4, truncated, blocks: flat, seq };
}

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const round = (v, p = 100) => (Number.isFinite(v) ? Math.round(v * p) / p : null);

/**
 * The same "What the AI sees" model as the arena POV, computed from the live geometry (a human driving, Auto-Hunt walking,
 * no fresh observation): distance, yaw / pitch error to the enemy's chest (the gate uses the hit capsule), the crosshair ray on the hitbox, the charge and the
 * enemy velocity along the bot's forward / right axes.
 */
function liveSee({ me, target, charge = 1, combat = {} }) {
  if (!me || !target || !target.position) return null;
  const eye = { x: me.position.x, y: me.position.y + EYE_HEIGHT, z: me.position.z };
  const g = O.geometry({ pos: me.position, yaw: me.yaw, pitch: me.pitch }, target.position);
  const dir = O.lookDir(me.yaw, me.pitch);
  const reach = Number.isFinite(Number(combat.max_swing_reach)) ? Number(combat.max_swing_reach) : 3.15;
  const box = O.rayHitsAabb(eye, dir, target.position, Math.max(reach, 3), combat.hitbox_margin ?? 0.1);
  const ray = box !== null ? box : O.rayHitsCapsule(eye, dir, target.position, Math.max(reach, 3));
  const aim = O.capsuleAim({ pos: me.position, yaw: me.yaw, pitch: me.pitch }, target.position);
  const v = target.velocity || { x: 0, y: 0, z: 0 };
  const lv = O.localVelocity ? O.localVelocity(v, me.yaw) : { forward: 0, right: 0 };
  const feat = {
    dist: g.dist3d,
    yaw_err: g.relYaw,
    pitch_err: g.pitchErr,
    cooldown: charge,
    t_v_forward: lv.forward ?? lv.f ?? 0,
    t_v_right: lv.right ?? lv.r ?? 0,
    t_vy: v.y || 0,
    ray_on_hitbox: ray !== null,
  };
  const state = { dist: g.dist3d, leadDist: g.dist3d, yawErrDeg: Math.abs(aim.yawErr) * RAD2DEG, pitchErrDeg: Math.abs(aim.pitchErr) * RAD2DEG, charge, shieldBreak: false, onTargetTicks: ray !== null ? 2 : 0 };
  return perceptionOf(feat, combat, state);
}

/** The 9 hotbar slots of a mineflayer bot: [{slot: 1-9, name, count, active}]. */
function hotbarOf(bot) {
  const out = [];
  const slots = bot && bot.inventory && bot.inventory.slots;
  const active = bot && Number.isInteger(bot.quickBarSlot) ? bot.quickBarSlot : -1;
  for (let i = 0; i < 9; i++) {
    const it = slots ? slots[36 + i] : null;
    out.push({ slot: i + 1, name: it ? String(it.displayName || it.name || '?').slice(0, 24) : null, id: it ? String(it.name || '') : null, count: it ? it.count || 1 : 0, active: i === active });
  }
  return out;
}

/** Which model kind a held item draws as in the eye view (the same names the arena viewmodel uses). */
function heldKind(name) {
  const n = String(name || '');
  if (/_axe$/.test(n)) return 'axe';
  if (/_sword$/.test(n)) return 'sword';
  if (n === 'bow' || n === 'crossbow') return 'bow';
  if (n === 'shield') return 'shield';
  return n ? 'item' : 'hand';
}

/**
 * @param {object} p {me (mineflayer entity), bot, target (entity|null), others ([entity]), agentSee (agent.perception() or null),
 *   combat (config.combat), charge (attack cooldown 0-1), targetHp, seq (world seq)}
 */
function eyeState({ me, bot, target = null, others = [], agentSee = null, combat = {}, charge = 1, targetHp = null, seq = 0 }) {
  if (!me) return null;
  const hotbar = hotbarOf(bot);
  const held = bot && bot.heldItem ? String(bot.heldItem.name || '') : '';
  const see = agentSee || liveSee({ me, target, charge, combat });
  const eye = {
    x: round(me.position.x, 1000), y: round(me.position.y, 1000), z: round(me.position.z, 1000),
    eye_height: EYE_HEIGHT, yaw: round(me.yaw, 10000), pitch: round(me.pitch, 10000),
    hp: bot && Number.isFinite(bot.health) ? round(bot.health, 10) : null,
    held, held_kind: heldKind(held), hotbar, charge: round(charge),
    reach: see ? see.reach : Number(combat.max_swing_reach) || 3.15,
    cone: see ? see.cone : Number(combat.swing_aim_cone_deg) || 20,
    see,
    seq,
    target: null,
    others: [],
  };
  if (target && target.position) {
    eye.target = {
      name: target.username || target.name || '?',
      x: round(target.position.x, 1000), y: round(target.position.y, 1000), z: round(target.position.z, 1000),
      yaw: round(target.yaw || 0, 10000),
      hp: Number.isFinite(targetHp) ? round(targetHp, 10) : null,
      dist: round(me.position.distanceTo ? me.position.distanceTo(target.position) : Math.hypot(me.position.x - target.position.x, me.position.y - target.position.y, me.position.z - target.position.z), 10),
      w: O.HITBOX ? O.HITBOX.w : 0.6, h: O.HITBOX ? O.HITBOX.h : 1.8,
    };
  }
  for (const e of (others || []).slice(0, 8)) {
    if (!e || !e.position || (target && (e === target || (e.username && e.username === target.username)))) continue;
    eye.others.push({ name: e.username || '?', x: round(e.position.x, 100), y: round(e.position.y, 100), z: round(e.position.z, 100) });
  }
  return eye;
}

module.exports = { scanWorld, classifyBlock, liveSee, eyeState, hotbarOf, heldKind, KIND, EYE_HEIGHT, MAX_BLOCKS };
