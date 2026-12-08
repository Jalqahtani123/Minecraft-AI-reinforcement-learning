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

/** The arena geometry from the `arenas` settings: {width, radius, height, layout, label, structures, spacing}. */
function arenaGeometry(a = {}) {
  let width = a.width !== undefined ? clampInt(a.width, WIDTH.min, WIDTH.max, WIDTH.default) : clampInt(2 * (Number(a.radius) || 16) + 1, WIDTH.min, WIDTH.max, WIDTH.default);
  if (width % 2 === 0) width += 1; // a centre block: the platform is 2r + 1 wide
  width = Math.min(width, WIDTH.max);
  const radius = (width - 1) / 2;
  const layout = LAYOUT_IDS.includes(a.layout) ? a.layout : 'flat';
  let height = clampInt(a.height ?? HEIGHT.default, HEIGHT.min, HEIGHT.max, HEIGHT.default);
  if (LAYOUTS[layout].min_height) height = Math.max(height, LAYOUTS[layout].min_height);
  const spacing = Math.max(Number(a.spacing) || 500, width + 64); // neighbouring arenas never touch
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

module.exports = { LAYOUTS, LAYOUT_IDS, ARENA_WIDTH: WIDTH, ARENA_HEIGHT: HEIGHT, arenaGeometry, structures, buildCommands, fillBox, forceloadArea, FILL_LIMIT };
