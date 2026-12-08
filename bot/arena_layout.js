'use strict';
// Arena geometry and the 4 terrain layouts, shared by the referee (the /fill commands that build each arena), the arenas
// (edge distance, spawn), the dashboard's 3D wireframe and the Replay Studio box. Pure: unit-tested.
//
//   arenas.width   floor width = length in blocks (odd; default 33 = a 33 x 33 tournament floor, ~40 % wider than the old
//                  25 x 25; radius = (width - 1) / 2 is what the observation's edge distance is normalised by, so the
//                  172-input contract is unchanged)
//   arenas.height  clear headroom above the floor (default 20) under an invisible barrier ceiling that keeps pearls and wind
//                  charges in the arena; the High-Ceiling Wind-Charge layout uses at least 24
//   arenas.layout  flat | pillars | cover | sky (Control Hub > Tuning > Arena; POST /api/arena/layout)
//
// Structures are boxes relative to the arena centre (dx, dz inclusive, h blocks tall on the floor). Spawns are on the Z axis
// at +-spawn_distance (teams spread along X), so every structure stays off the z = +-(spawn_distance +- 2) lines.
//
// Placement (arenaCenter): a compact grid of GRID_COLS (8) columns, so 60 arenas fill 8 rows (8 x 8 cells). The pitch is
// arenas.spacing when it is set (>= width + ARENA_GAP), else 0 = compact: COMPACT_SPACING = the widest floor (63) + a
// 64-block gap, rounded up to whole chunks = 128 blocks. At the default width (33: view-distance 3, 48-block players tracking
// range) a fighter at its floor's edge sees at most (3 + 1) chunks = 64 blocks out, short of the next floor 95 blocks away, so
// no fighter is sent the entities or chunks of another arena; the pitch does not depend on the current width, so resizing a
// floor never moves an arena.

const LAYOUTS = {
  flat: { label: 'Flat Standard', about: 'Wide, high-ceiling tournament duel floor.' },
  pillars: { label: 'Pillar / Void Ring-Out', about: 'Central cover pillars with open ring-out edges: knockback positioning and pearl recoveries.' },
  cover: { label: 'Obstacle Cover', about: 'Low stone / wood cover: strafe angles and bow / crossbow / wind-charge repositioning.' },
  sky: { label: 'High-Ceiling Wind-Charge', about: 'Extra-tall 24-block sky box for vertical wind-charge launches and falling crits.', min_height: 24 },
};
const LAYOUT_IDS = Object.keys(LAYOUTS);
const WIDTH = { min: 15, max: 63, default: 33 };
const HEIGHT = { min: 8, max: 40, default: 20 };
const FILL_LIMIT = 32000; // vanilla /fill refuses more than 32768 blocks: bigger boxes are split into slabs
const CLEAR_MIN_RADIUS = 24; // a rebuild clears at least this far, so a smaller arena never keeps an old bigger one's blocks
const CLEAR_MIN_HEIGHT = 25;

const clampInt = (v, lo, hi, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

/** Structures of a layout for a given radius (relative boxes: {x1, x2, z1, z2, h, block}). */
function structures(layout, radius) {
  const r = radius;
  const far = Math.max(6, Math.round(r * 0.6));
  if (layout === 'pillars') {
    // four 2 x 2 columns on the centre line (between the spawns) and two outer ones near the ring-out edges
    return [-3, 2, -far, far - 1].map((x) => ({ x1: x, x2: x + 1, z1: -1, z2: 0, h: 4, block: 'minecraft:polished_andesite' }));
  }
  if (layout === 'cover') {
    const mid = Math.max(4, Math.round(r * 0.35));
    return [
      { x1: -mid - 2, x2: -mid, z1: 0, z2: 0, h: 2, block: 'minecraft:stone_bricks' },
      { x1: mid, x2: mid + 2, z1: 0, z2: 0, h: 2, block: 'minecraft:oak_planks' },
      { x1: -1, x2: 1, z1: 0, z2: 0, h: 1, block: 'minecraft:oak_planks' },
      { x1: -far, x2: -far, z1: -2, z2: 2, h: 1, block: 'minecraft:stone_bricks' },
      { x1: far, x2: far, z1: -2, z2: 2, h: 1, block: 'minecraft:stone_bricks' },
      { x1: -far + 1, x2: -far + 2, z1: -far, z2: -far, h: 2, block: 'minecraft:oak_planks' },
      { x1: far - 2, x2: far - 1, z1: far, z2: far, h: 2, block: 'minecraft:oak_planks' },
    ];
  }
  return [];
}

const GRID_COLS = 8; // 8 x 8 cells hold the 60-arena maximum
const ARENA_GAP = 64; // empty blocks between two floors: >= players tracking range 48 and (view-distance 3 + 1) chunks at width 33
const alignChunk = (v) => Math.ceil(v / 16) * 16;
const COMPACT_SPACING = alignChunk(WIDTH.max + ARENA_GAP); // 128: the widest floor (WIDTH.max) + the gap, in whole chunks

/** Centre of arena `index` (1-based) on the compact grid: column = (index - 1) % 8 along +X, row = floor((index - 1) / 8) along +Z. */
function arenaCenter(index, geo, origin = { x: 0, y: 100, z: 0 }) {
  const i = Math.max(0, Math.floor(Number(index) || 1) - 1);
  const o = { x: Number(origin.x) || 0, y: Number(origin.y) || 0, z: Number(origin.z) || 0 };
  return { x: o.x + (i % GRID_COLS) * geo.spacing, y: o.y, z: o.z + Math.floor(i / GRID_COLS) * geo.spacing };
}

/** Bounding box of the cleared areas of `n` arenas and the number of distinct chunks they touch (the loaded footprint). */
function gridFootprint(n, geo, origin) {
  const clearR = Math.max(geo.radius + 2, CLEAR_MIN_RADIUS);
  const chunks = new Set();
  let box = null;
  for (let k = 1; k <= n; k++) {
    const c = arenaCenter(k, geo, origin);
    const [x1, z1, x2, z2] = [c.x - clearR, c.z - clearR, c.x + clearR, c.z + clearR];
    box = box ? { x1: Math.min(box.x1, x1), z1: Math.min(box.z1, z1), x2: Math.max(box.x2, x2), z2: Math.max(box.z2, z2) } : { x1, z1, x2, z2 };
    for (let cx = Math.floor(x1 / 16); cx <= Math.floor(x2 / 16); cx++) for (let cz = Math.floor(z1 / 16); cz <= Math.floor(z2 / 16); cz++) chunks.add(`${cx},${cz}`);
  }
  return { ...(box || { x1: 0, z1: 0, x2: 0, z2: 0 }), chunks: chunks.size };
}

/** The arena geometry from the `arenas` settings: {width, radius, height, layout, label, structures, spacing}. */
function arenaGeometry(a = {}) {
  let width = a.width !== undefined ? clampInt(a.width, WIDTH.min, WIDTH.max, WIDTH.default) : clampInt(2 * (Number(a.radius) || 16) + 1, WIDTH.min, WIDTH.max, WIDTH.default);
  if (width % 2 === 0) width += 1; // a centre block: the platform is 2r + 1 wide
  width = Math.min(width, WIDTH.max);
  const radius = (width - 1) / 2;
  const layout = LAYOUT_IDS.includes(a.layout) ? a.layout : 'flat';
  let height = clampInt(a.height ?? HEIGHT.default, HEIGHT.min, HEIGHT.max, HEIGHT.default);
  if (LAYOUTS[layout].min_height) height = Math.max(height, LAYOUTS[layout].min_height);
  const want = Math.round(Number(a.spacing) || 0);
  const spacing = want >= width + ARENA_GAP ? want : Math.max(COMPACT_SPACING, alignChunk(width + ARENA_GAP)); // never touch
  const sd = Number(a.spawn_distance) || 5;
  // nothing is ever built where a team spawns (z = +-spawn_distance, +-2 blocks for the random offset)
  const hits = (s, lo, hi) => !(s.z2 < lo || s.z1 > hi);
  const clear = (s) => !hits(s, sd - 2, sd + 2) && !hits(s, -sd - 2, -sd + 2);
  return { width, radius, height, layout, label: LAYOUTS[layout].label, structures: structures(layout, radius).filter(clear), spacing };
}

/** /fill commands for an axis-aligned box, split into horizontal slabs of at most FILL_LIMIT blocks. */
function fillBox(x1, y1, z1, x2, y2, z2, block, tail = '') {
  const [ax, bx] = [Math.min(x1, x2), Math.max(x1, x2)];
  const [ay, by] = [Math.min(y1, y2), Math.max(y1, y2)];
  const [az, bz] = [Math.min(z1, z2), Math.max(z1, z2)];
  const layer = (bx - ax + 1) * (bz - az + 1);
  const per = Math.max(1, Math.floor(FILL_LIMIT / layer));
  const out = [];
  for (let y = ay; y <= by; y += per) out.push(`fill ${ax} ${y} ${az} ${bx} ${Math.min(by, y + per - 1)} ${bz} ${block}${tail}`);
  return out;
}

/** Every command that (re)builds one arena at `center` with geometry `geo` (clear, floor, structures, ceiling). */
function buildCommands(center, geo) {
  const { x, y, z } = center;
  const r = geo.radius;
  const clearR = Math.max(r + 2, CLEAR_MIN_RADIUS);
  const clearH = Math.max(geo.height + 1, CLEAR_MIN_HEIGHT);
  const cmds = [
    ...fillBox(x - clearR, y, z - clearR, x + clearR, y + clearH, z + clearR, 'minecraft:air'),
    ...fillBox(x - clearR, y - 1, z - clearR, x + clearR, y - 1, z + clearR, 'minecraft:air'), // an old bigger floor goes too
    ...fillBox(x - r, y - 1, z - r, x + r, y - 1, z + r, 'minecraft:stone_bricks'),
  ];
  for (const s of geo.structures) cmds.push(...fillBox(x + s.x1, y, z + s.z1, x + s.x2, y + s.h - 1, z + s.z2, s.block));
  cmds.push(...fillBox(x - r - 1, y + geo.height, z - r - 1, x + r + 1, y + geo.height, z + r + 1, 'minecraft:barrier')); // ceiling
  return cmds;
}

/** The region to forceload while building (covers the cleared area). */
function forceloadArea(center, geo) {
  const clearR = Math.max(geo.radius + 2, CLEAR_MIN_RADIUS);
  return [center.x - clearR, center.z - clearR, center.x + clearR, center.z + clearR];
}

module.exports = {
  LAYOUTS, LAYOUT_IDS, ARENA_WIDTH: WIDTH, ARENA_HEIGHT: HEIGHT, arenaGeometry, structures, buildCommands, fillBox, forceloadArea, FILL_LIMIT,
  arenaCenter, gridFootprint, GRID_COLS, ARENA_GAP, COMPACT_SPACING,
};
