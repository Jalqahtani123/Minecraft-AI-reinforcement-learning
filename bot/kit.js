'use strict';

// 1.21.11 PvP kit: fixed hotbar layout so item actions map to slots deterministically.

const HOTBAR = { sword: 0, axe: 1, mace: 2, charge: 3, apple: 4 };
const WEAPONS = ['sword', 'axe', 'mace']; // item actions 1..3

function slot(name, index, item, count) {
  return `item replace entity ${name} hotbar.${index} with minecraft:${item}${count ? ` ${count}` : ''}`;
}

/** Full kit: weapons, consumables, offhand shield and iron armor. */
function kitCommands(name) {
  return [
    slot(name, HOTBAR.sword, 'iron_sword'),
    slot(name, HOTBAR.axe, 'iron_axe'),
    slot(name, HOTBAR.mace, 'mace'),
    slot(name, HOTBAR.charge, 'wind_charge', 64),
    slot(name, HOTBAR.apple, 'golden_apple', 16),
    `item replace entity ${name} weapon.offhand with minecraft:shield`,
    `item replace entity ${name} armor.head with minecraft:iron_helmet`,
    `item replace entity ${name} armor.chest with minecraft:iron_chestplate`,
    `item replace entity ${name} armor.legs with minecraft:iron_leggings`,
    `item replace entity ${name} armor.feet with minecraft:iron_boots`,
  ];
}

/** Top up consumables only when they run low (keeps referee traffic small). */
function restockCommands(name, { needApples, needCharges }) {
  const out = [];
  if (needApples) out.push(slot(name, HOTBAR.apple, 'golden_apple', 16));
  if (needCharges) out.push(slot(name, HOTBAR.charge, 'wind_charge', 64));
  return out;
}

module.exports = { HOTBAR, WEAPONS, kitCommands, restockCommands };
