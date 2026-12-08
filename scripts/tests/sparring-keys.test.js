'use strict';
// LEARN 1/6 sparring partner, the Red_01 | Blue_01 key toggle, portrait layout and the reward breakdown in the Telemetry tab.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { SparPartner, ARENA_VARIANTS } = require('../../bot/opponents');
const PAGE = require('../../bot/ui/page');
const STYLE = require('../../bot/ui/style');

const ROOT = path.resolve(__dirname, '..', '..');
const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');

const agentAt = (x, z, yaw) => ({ entity: () => ({ position: { x, y: 0, z }, yaw, pitch: 0 }) });
const target = (x, z) => ({ position: { x, y: 0, z } });

test('SparPartner walks toward the learner, faces it and never attacks, blocks, jumps or strafes', () => {
  const sp = new SparPartner();
  const far = sp.next(agentAt(0, 0, 0), target(0, -8)); // target straight ahead (yaw 0 faces -z)
  assert.strictEqual(far.forward, true);
  const side = sp.next(agentAt(0, 0, 0), target(-6, 0)); // target off to the side: must turn
  assert.notStrictEqual(side.dyawDeg, 0);
  const close = sp.next(agentAt(0, 0, 0), target(0, -1.5));
  assert.strictEqual(close.forward, false, 'stops at sparring range');
  for (const c of [far, side, close]) {
    assert.ok(!c.attack && !c.block && !c.jump && !c.left && !c.right && !c.back);
  }
  assert.deepStrictEqual(Object.keys(sp.next(agentAt(0, 0, 0), null)).includes('attack'), true);
  assert.ok(ARENA_VARIANTS.includes('spar'));
});

test('arena routes the scripted/spar mode to the sparring partner', () => {
  const src = fs.readFileSync(path.join(ROOT, 'bot', 'arena.js'), 'utf8');
  assert.match(src, /this\.variant === 'spar' \? this\.spar\[k\]/);
});

test('live key HUD follows the ONE fighter switcher (toolbar Red_01 | Blue_01 / fighter boxes) and stays visible on phones', () => {
  assert.doesNotMatch(PAGE, /data-keys-for=|keys-pick/, 'no second Red_01 / Blue_01 toggle inside the keys card');
  assert.match(PAGE, /data-pov-eye="red"[^>]*>Red_01<\/button><button[^>]*data-pov-eye="blue"[^>]*>Blue_01/);
  assert.match(app, /function keysFighter/);
  assert.match(app, /const v = pov\.eye && fighters\.get\(pov\.eye\);/, 'the keys show the same fighter as the 1st-Person POV');
  assert.match(app, /TeamB/);
  assert.ok(!/#keys \{ display: none; \}/.test(STYLE), 'the key HUD is no longer hidden on narrow screens');
});

test('portrait phones: compact hero row so the 3D canvas fills the height', () => {
  assert.match(STYLE, /max-width: 760px\) and \(orientation: portrait\)[\s\S]*#hero \{ max-height: none; flex-wrap: nowrap/);
  assert.match(STYLE, /#scene \{ position: absolute; inset: 0/);
});

test('Telemetry tab shows the live reward breakdown fed by info.reward_breakdown', () => {
  const pane = PAGE.slice(PAGE.indexOf('data-pane="telemetry"'), PAGE.indexOf('data-pane="charts"'));
  for (const term of ['optimal_spacing_per_tick', 'facing_away_per_tick', 'damage_dealt', 'missed_swing', 'early_swing_penalty']) {
    assert.match(pane, new RegExp(`data-rb="${term}"`), term);
  }
  assert.match(app, /info\b|i\.reward_breakdown/);
  assert.match(app, /updateRewardBreakdown\(i\)/);
});

test('/api/state carries the trainer reward breakdown', async () => {
  const { Viewer } = require('../../bot/viewer');
  const v = Object.create(Viewer.prototype);
  v.info = {};
  Viewer.prototype.setInfo.call(v, { type: 'hud', reward_breakdown: { terms: { damage_dealt: { episode: 1, live: null } }, episodes: 3, window: 50 } });
  assert.strictEqual(v.info.reward_breakdown.episodes, 3);
});

test('the Brain dropdown lists a brand-new brain that has no folder yet', () => {
  assert.match(app, /new, saves on first checkpoint/);
});

test('cobweb placing works with every mineflayer spelling (4.39 only has bot._placeBlockWithOptions)', () => {
  const { Agent } = require('../../bot/agent');
  for (const name of ['placeBlockWithOptions', '_placeBlockWithOptions', 'placeBlock']) {
    const calls = [];
    const agent = Object.create(Agent.prototype);
    agent.bot = { [name]: function (...a) { calls.push([name, a.length]); return Promise.resolve(); } };
    assert.doesNotThrow(() => agent._placeWeb({ name: 'stone' }));
    assert.strictEqual(calls.length, 1, name);
  }
});
