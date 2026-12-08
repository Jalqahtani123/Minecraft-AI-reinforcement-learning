'use strict';

// 1.21.11 PvP kit presets. A fixed hotbar layout maps item actions to slots
// deterministically inside the training arenas; on external servers the hotbar is scanned.

const HOTBAR = {
  sword: 0,
  axe: 1,
  bow: 2,
  wind_charge: 3,
  ender_pearl: 4,
  cobweb: 5,
  golden_apple: 6,
  heal_potion: 7,
  buff_potion: 8,
};

/** Item action head (index = action code). 0 = keep the current item. */
const ITEM_ACTIONS = [
  null,
  'sword',
  'axe',
  'bow',
  'wind_charge',
  'ender_pearl',
  'cobweb',
  'golden_apple',
  'heal_potion',
  'buff_potion',
];

const potion = (id) => `minecraft:splash_potion[potion_contents={potion:"minecraft:${id}"}]`;

/** Preset -> {hotbar slot name: [item id, count]}, offhand, extra inventory slots. */
const PRESETS = {
  sword: {
    label: 'Sword',
    hotbar: { sword: ['minecraft:iron_sword', 1] },
    offhand: null,
    inventory: {},
  },
  axe_shield: {
    label: 'Axe+Shield',
    hotbar: { sword: ['minecraft:iron_sword', 1], axe: ['minecraft:iron_axe', 1] },
    offhand: 'minecraft:shield',
    inventory: {},
  },
  uhc: {
    label: 'UHC / Diamond',
    armor: 'diamond',
    hotbar: {
      sword: ['minecraft:diamond_sword', 1],
      axe: ['minecraft:diamond_axe', 1],
      bow: ['minecraft:bow', 1],
      golden_apple: ['minecraft:golden_apple', 6],
    },
    offhand: 'minecraft:shield',
    inventory: { 'inventory.0': ['minecraft:arrow', 32] },
  },
  smp: {
    label: 'SMP / Utility',
    armor: 'diamond',
    hotbar: {
      sword: ['minecraft:diamond_sword', 1],
      axe: ['minecraft:diamond_axe', 1],
      wind_charge: ['minecraft:wind_charge', 16],
      ender_pearl: ['minecraft:ender_pearl', 8],
      golden_apple: ['minecraft:golden_apple', 8],
    },
    offhand: 'minecraft:shield',
    inventory: {},
  },
  mace: {
    label: 'Mace & Wind',
    armor: 'diamond',
    hotbar: {
      sword: ['minecraft:diamond_sword', 1],
      axe: ['minecraft:mace', 1], // the mace rides the axe slot / item action: slower swing, fall-damage smash, no shield stun
      wind_charge: ['minecraft:wind_charge', 32],
      golden_apple: ['minecraft:golden_apple', 4],
    },
    offhand: 'minecraft:shield',
    inventory: {},
  },
  potpvp: {
    label: 'PotPvP',
    armor: 'diamond',
    hotbar: {
      sword: ['minecraft:diamond_sword', 1],
      golden_apple: ['minecraft:golden_apple', 6],
      heal_potion: [potion('strong_healing'), 3],
      buff_potion: null, // strength or swiftness, chosen per episode
    },
    offhand: null, // no shield: pots and gapples decide the fight
    inventory: {},
  },
  utility: {
    label: 'Full Utility',
    hotbar: {
      sword: ['minecraft:iron_sword', 1],
      axe: ['minecraft:iron_axe', 1],
      bow: ['minecraft:bow', 1],
      wind_charge: ['minecraft:wind_charge', 16],
      ender_pearl: ['minecraft:ender_pearl', 4],
      cobweb: ['minecraft:cobweb', 8],
      golden_apple: ['minecraft:golden_apple', 6],
      heal_potion: [potion('strong_healing'), 3],
      buff_potion: null, // strength or swiftness, chosen per episode
    },
    offhand: 'minecraft:shield',
    inventory: { 'inventory.0': ['minecraft:arrow', 32] },
  },
};

/** Aliases accepted from the terminal, chat and dashboard. */
const PRESET_ALIASES = {
  sword: 'sword', axe: 'axe_shield', axe_shield: 'axe_shield', shield: 'axe_shield', utility: 'utility', full: 'utility',
  uhc: 'uhc', diamond: 'uhc', smp: 'smp', mace: 'mace', wind: 'mace', potpvp: 'potpvp', pot: 'potpvp', pots: 'potpvp',
};

function presetName(name) {
  const key = PRESET_ALIASES[String(name || '').toLowerCase()];
  if (!key) throw new Error(`kit must be one of: sword, axe, utility, uhc, smp, mace, potpvp`);
  return key;
}

const ARMOR_SLOTS = ['head:helmet', 'chest:chestplate', 'legs:leggings', 'feet:boots'];

/**
 * Commands that give the full preset to every player matched by `selector`
 * (e.g. `@a[distance=..60,team=!]` run positioned at an arena centre).
 */
function kitCommands(selector, preset = 'utility', buff = 'strength') {
  const p = PRESETS[presetName(preset)];
  const out = [`clear ${selector}`];
  const put = (slot, item, count) => out.push(`item replace entity ${selector} ${slot} with ${item}${count > 1 ? ` ${count}` : ''}`);
  for (const [name, spec] of Object.entries(p.hotbar)) {
    if (name === 'buff_potion') {
      put(`hotbar.${HOTBAR.buff_potion}`, potion(buff === 'swiftness' ? 'strong_swiftness' : 'strong_strength'), 1);
    } else if (spec) {
      put(`hotbar.${HOTBAR[name]}`, spec[0], spec[1]);
    }
  }
  for (const [slot, [item, count]] of Object.entries(p.inventory)) put(slot, item, count);
  if (p.offhand) put('weapon.offhand', p.offhand, 1);
  for (const a of ARMOR_SLOTS) {
    const [slot, piece] = a.split(':');
    put(`armor.${slot}`, `minecraft:${p.armor || 'iron'}_${piece}`, 1);
  }
  return out;
}

/** Item-name patterns used to find kit items in an unknown hotbar (LAN / multiplayer). */
const EXTERNAL_KINDS = [
  ['sword', /_sword$/],
  ['axe', /(_axe|^mace)$/],
  ['bow', /^(bow|crossbow)$/],
  ['wind_charge', /^wind_charge$/],
  ['ender_pearl', /^ender_pearl$/],
  ['cobweb', /^cobweb$/],
  ['golden_apple', /^(enchanted_)?golden_apple$/],
  ['heal_potion', /^splash_potion$/],
  ['buff_potion', /^splash_potion$/], // second splash potion found
];

/** {kind: hotbar index | null} for a 9-slot hotbar given as an array of item names (or null). */
function scanHotbarNames(names) {
  const found = Object.fromEntries(Object.keys(HOTBAR).map((k) => [k, null]));
  const used = new Set();
  for (const [kind, re] of EXTERNAL_KINDS) {
    for (let i = 0; i < 9; i++) {
      if (used.has(i) || !names[i] || !re.test(names[i])) continue;
      found[kind] = i;
      used.add(i);
      break;
    }
  }
  return found;
}

module.exports = { HOTBAR, ITEM_ACTIONS, PRESETS, presetName, kitCommands, scanHotbarNames };
