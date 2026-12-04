'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { load } = require('../bot/config');
const { HOTBAR, ITEM_ACTIONS, PRESETS, presetName, kitCommands, scanHotbarNames } = require('../bot/kit');
const { DEFAULT_REWARDS, REWARD_META, EVENT_REWARD, rewardFlashes, mergeRewards, readRewards, writeRewardsAtomic } = require('../bot/rewards');
const { blankEvents } = require('../bot/arena');

const cfg = load();
const ROOT = path.resolve(__dirname, '..');

// ---- kits (no mace) -------------------------------------------------------------------------
assert.deepStrictEqual(Object.keys(PRESETS).sort(), ['axe_shield', 'sword', 'utility']);
assert.strictEqual(ITEM_ACTIONS.length, cfg.env.action_dims[8]);
assert.strictEqual(ITEM_ACTIONS[0], null);
for (const name of ITEM_ACTIONS.slice(1)) assert.ok(name in HOTBAR, name);
assert.ok(!/mace/i.test(JSON.stringify({ HOTBAR, ITEM_ACTIONS, PRESETS })), 'no mace anywhere in the kits');
assert.strictEqual(presetName('axe'), 'axe_shield');
assert.strictEqual(presetName('Full'), 'utility');
assert.throws(() => presetName('mace'));

const util = kitCommands('@a[team=!]', 'utility');
assert.ok(util[0].startsWith('clear '), 'inventory is cleared first');
for (const item of ['iron_sword', 'iron_axe', 'minecraft:bow', 'wind_charge', 'ender_pearl', 'cobweb', 'golden_apple', 'strong_healing', 'arrow', 'shield', 'iron_chestplate']) {
  assert.ok(util.some((c) => c.includes(item)), `utility kit has ${item}`);
}
assert.ok(util.some((c) => c.includes('weapon.offhand with minecraft:shield')));
assert.ok(util.some((c) => /splash_potion\[potion_contents=\{potion:"minecraft:strong_healing"\}\]/.test(c)), '1.21 item component syntax');
assert.ok(kitCommands('x', 'utility', 'swiftness').some((c) => c.includes('strong_swiftness')));
const sword = kitCommands('x', 'sword');
assert.ok(!sword.some((c) => /shield|axe|wind_charge/.test(c)), 'sword kit is just the sword + armor');
const axe = kitCommands('x', 'axe');
assert.ok(axe.some((c) => c.includes('iron_axe')) && axe.some((c) => c.includes('shield')));
const scanned = scanHotbarNames(['diamond_sword', 'crossbow', null, 'splash_potion', 'golden_apple', 'splash_potion', 'cobweb', 'wind_charge', 'ender_pearl']);
assert.deepStrictEqual(
  [scanned.sword, scanned.bow, scanned.heal_potion, scanned.golden_apple, scanned.buff_potion, scanned.cobweb, scanned.wind_charge, scanned.ender_pearl, scanned.axe],
  [0, 1, 3, 4, 5, 6, 7, 8, null]
);

// ---- rewards: required defaults --------------------------------------------------------------
const REQUIRED = {
  hit_landed: 1.0,
  sprint_crit_bonus: 1.5,
  w_tap_combo_bonus: 0.7,
  jump_reset_bonus: 0.6,
  shield_disable_bonus: 1.4,
  wind_charge_play_bonus: 0.8,
  smart_heal_bonus: 1.0,
  wasted_heal_penalty: -0.5,
  outnumbered_retreat_bonus: 0.4,
  kill_win: 10.0,
  death_loss: -10.0,
  damage_taken: -0.8,
  ring_out_penalty: -5.0,
};
for (const [k, v] of Object.entries(REQUIRED)) assert.strictEqual(DEFAULT_REWARDS[k], v, k);
assert.ok(!Object.keys(DEFAULT_REWARDS).some((k) => /mace/.test(k)));
const shipped = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rewards.json'), 'utf8'));
assert.deepStrictEqual(Object.keys(shipped), Object.keys(DEFAULT_REWARDS), 'config/rewards.json has every key, in order');
for (const [k, v] of Object.entries(REQUIRED)) assert.strictEqual(shipped[k], v, `config/rewards.json ${k}`);
for (const [k, m] of Object.entries(REWARD_META)) {
  assert.ok(m.min <= m.default && m.default <= m.max && m.step > 0, `slider range for ${k}`);
}
const events = blankEvents();
for (const ev of Object.keys(EVENT_REWARD)) assert.ok(ev in events, `arena reports ${ev}`);

// ---- live editing: validation + atomic save ---------------------------------------------------
assert.throws(() => mergeRewards({}, { mace_smash_bonus: 4 }), /unknown reward/);
assert.throws(() => mergeRewards({}, { hit_landed: 'lots' }), /must be a number/);
assert.throws(() => mergeRewards({}, [1, 2]), /JSON object/);
assert.throws(() => mergeRewards({}, { kill_win: 1e9 }), /out of range/);
const merged = mergeRewards({ ...DEFAULT_REWARDS }, { hit_landed: '2.5' });
assert.strictEqual(merged.hit_landed, 2.5);
assert.strictEqual(merged.kill_win, 10);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'driftai-rw-'));
const file = path.join(dir, 'rewards.json');
assert.deepStrictEqual(readRewards(file), DEFAULT_REWARDS, 'missing file -> defaults');
writeRewardsAtomic(file, merged);
assert.strictEqual(readRewards(file).hit_landed, 2.5);
assert.deepStrictEqual(fs.readdirSync(dir), ['rewards.json'], 'no temp file left behind');
fs.writeFileSync(file, '{ broken');
assert.deepStrictEqual(readRewards(file), DEFAULT_REWARDS, 'corrupt file -> defaults');
fs.rmSync(dir, { recursive: true, force: true });

// ---- dashboard flashes -------------------------------------------------------------------------
const fl = rewardFlashes({ hit: true, sprint_crit: true, damage_taken: 2, miss: false, win: true });
assert.deepStrictEqual(fl.map((f) => f.label), ['HIT', 'SPRINT CRIT', 'WIN', 'HURT']);
assert.deepStrictEqual(fl.map((f) => f.delta), [1, 1.5, 10, -0.8]);
assert.strictEqual(rewardFlashes({ hit: true }, { hit_landed: 3 })[0].delta, 3, 'flashes use the live values');
assert.deepStrictEqual(rewardFlashes(null), []);

console.log('kit_rewards.test.js passed');

// Brain & Rewards drawer: plain-English labels + 3 one-click presets inside the slider ranges.
const { REWARD_PRESETS } = require('../bot/rewards');
for (const [k, m] of Object.entries(REWARD_META)) assert.ok(m.label && m.label !== k, `${k} has a plain-English label`);
assert.deepStrictEqual(Object.keys(REWARD_PRESETS), ['balanced_pro', 'aggressive_combo', 'smart_tactical']);
assert.deepStrictEqual(REWARD_PRESETS.balanced_pro.values, DEFAULT_REWARDS, 'Balanced Pro = the defaults');
for (const [id, p] of Object.entries(REWARD_PRESETS)) {
  assert.deepStrictEqual(Object.keys(p.values), Object.keys(DEFAULT_REWARDS), `${id} sets every key`);
  for (const [k, v] of Object.entries(p.values)) assert.ok(v >= REWARD_META[k].min && v <= REWARD_META[k].max, `${id}.${k}=${v} in range`);
  assert.ok(!Object.keys(p.values).some((k) => /mace/i.test(k)), 'no Mace');
}
assert.strictEqual(EVENT_REWARD.early_swing, 'early_swing_penalty');
