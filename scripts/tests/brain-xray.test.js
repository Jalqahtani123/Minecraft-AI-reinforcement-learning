'use strict';
// Brain X-Ray (Win-Confidence + action-head probabilities), the Slow-Motion Highlight Scrubber (bookmarks + 0.25x / 0.5x / 1x),
// the 1.21.11 KIT style presets, League Mix, the Tale of the Tape scorecard and the phone layout (stacked Split PiP, Theater,
// Clean Stage, Controls fold). Pure helpers + page / server wiring; the browser half is showcase Test I.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const dvr = () => import(pathToFileURL(path.join(ROOT, 'bot', 'ui', 'dvr.js')).href);
const pov = () => import(pathToFileURL(path.join(ROOT, 'bot', 'ui', 'pov.js')).href);
const { TapeTracker } = require('../../bot/tape');
const { kitStyleList, resolvePro, PRO_PRESETS } = require('../../bot/pro_presets');
const { presetName: parseKit, PRESETS } = require('../../bot/kit');

const fighter = (name, team, hp, extra = {}) => ({ name, team, x: team === 'TeamA' ? 0 : 0, y: 64, z: team === 'TeamA' ? 3 : -2, yaw: 0, pitch: 0, vx: 0, vy: 0, vz: 0, hp, eliminated: false, ...extra });

// ---- Brain X-Ray ---------------------------------------------------------------------------------------------------------------
test('X-Ray: the strip shows the Win-Confidence and the most likely choice of the six action heads', async () => {
  const { xrayView, XRAY_HEADS } = await pov();
  assert.deepStrictEqual(XRAY_HEADS.map((h) => h.label), ['Move', 'Strafe', 'Sprint', 'Jump', 'Attack', 'Use/Shield']);
  const x = { brain: 'b', sides: { red: { win: 71.6, value: 3.2, heads: { move: [0.05, 0.9, 0.05], strafe: [0.2, 0.5, 0.3], sprint: [0.1, 0.9], jump: [0.8, 0.2], attack: [0.3, 0.7], shield: [0.95, 0.05] } } } };
  const v = xrayView(x, 'red');
  assert.strictEqual(v.win, 72);
  assert.deepStrictEqual(v.heads.map((h) => `${h.label}:${h.choice}:${h.pct}`), ['Move:fwd:90', 'Strafe:left:50', 'Sprint:on:90', 'Jump:off:80', 'Attack:on:70', 'Use/Shield:off:95']);
  assert.strictEqual(xrayView(x, 'blue'), null, 'a side without policy data (scripted opponent) shows no X-Ray');
  assert.strictEqual(xrayView(null, 'red'), null);
  assert.strictEqual(xrayView({ sides: { red: { win: 400, heads: {} } } }, 'red').win, 100, 'win is clamped to 0-100');
});

test('X-Ray: the phone pill is one line: distance, yaw error, charge, Smart Swing Gate verdict', async () => {
  const { pillText } = await pov();
  const see = { dist: 2.4, yaw_err_deg: 1.2, charge: 1, gate: 'ready' };
  assert.strictEqual(pillText(see), '2.40m · +1.2° · 100% · SWING READY');
  assert.strictEqual(pillText({ ...see, yaw_err_deg: -7.5, charge: 0.5, gate: 'charging' }), '2.40m · -7.5° · 50% · HELD: CHARGING');
  assert.strictEqual(pillText(null), 'Waiting for match...');
});

test('X-Ray backend: rl/xray.py streams over the bridge, the viewer keeps it fresh for 1.5 s and the frame carries it', () => {
  const py = read('rl', 'xray.py');
  assert.match(py, /"type": "xray"/);
  assert.match(py, /XRAY_HZ = 4\.0/);
  assert.match(read('bot', 'bridge.js'), /case 'xray':[^\n]*\n\s*m\.viewer\.setXray\(msg\)/);
  const { Viewer } = require('../../bot/viewer');
  const v = Object.create(Viewer.prototype);
  v.xray = null;
  v.setXray({ arena: 2, brain: 'b', sides: { red: { win: 60, heads: {} } } });
  assert.strictEqual(v.xrayNow().sides.red.win, 60);
  v.xray.at -= 2000;
  assert.strictEqual(v.xrayNow(), null, 'stale data is not shown');
  v.setXray({ sides: 'nope' });
  assert.ok(v.xray, 'a malformed message is ignored, not stored');
  assert.match(read('bot', 'viewer.js'), /xray: this\.xrayNow\(\)/);
  assert.match(read('rl', 'train.py'), /XrayStreamer/);
  assert.match(read('rl', 'match.py'), /XrayStreamer/);
  assert.match(read('rl', 'play.py'), /XrayStreamer/);
});

// ---- Slow-motion scrubber ----------------------------------------------------------------------------------------------------------
test('scrubber: 5+ hit combos, falling-crit kills, low-HP clutches and deaths are bookmarked', async () => {
  const { BookmarkDetector, COMBO_HITS } = await dvr();
  assert.strictEqual(COMBO_HITS, 5);
  const d = new BookmarkDetector();
  let hp = 20;
  const red = (extra = {}) => fighter('Red_01', 'TeamA', 20, extra);
  d.feed(0, [red(), fighter('Blue_01', 'TeamB', hp)]);
  for (let i = 1; i <= 4; i++) d.feed(i * 200, [red(), fighter('Blue_01', 'TeamB', (hp -= 2))]);
  assert.strictEqual(d.events.length, 0, '4 hits are not a combo bookmark');
  d.feed(1000, [red(), fighter('Blue_01', 'TeamB', (hp -= 2))]);
  assert.deepStrictEqual(d.events.map((e) => [e.kind, e.hits]), [['combo', 5]], 'the 5th hit bookmarks the combo at its first hit');
  assert.strictEqual(d.events[0].t, 200);
  d.feed(1200, [red(), fighter('Blue_01', 'TeamB', (hp -= 2))]);
  assert.strictEqual(d.events[0].hits, 6, 'the bookmark grows with the combo');
  // a falling-crit kill (attacker vy < 0) that also is a clutch (the winner has <= 3 hearts)
  d.feed(1400, [red({ hp: 5, vy: -0.4 }), fighter('Blue_01', 'TeamB', 0)]);
  const kinds = d.events.map((e) => e.kind).sort();
  assert.deepStrictEqual(kinds, ['clutch', 'combo', 'crit_kill', 'death']);
});

test('scrubber: a hit taken ends the streak and a new round resets the detector state', async () => {
  const { BookmarkDetector } = await dvr();
  const d = new BookmarkDetector();
  let blue = 20;
  let red = 20;
  const f = () => [fighter('Red_01', 'TeamA', red), fighter('Blue_01', 'TeamB', blue)];
  d.feed(0, f());
  for (let i = 1; i <= 3; i++) d.feed(i * 100, ((blue -= 2), f()));
  d.feed(400, ((red -= 2), f())); // the victim hits back: Red's streak is not the point, Blue's was
  for (let i = 5; i <= 8; i++) d.feed(i * 100, ((blue -= 2), f()));
  assert.strictEqual(d.events.filter((e) => e.kind === 'combo').length, 0, '3 + 4 hits with a hit taken in between is no 5-hit combo');
  red = 20; blue = 20; // a new round: HP is back
  d.feed(2000, f());
  for (let i = 1; i <= 5; i++) d.feed(2000 + i * 100, ((blue -= 2), f()));
  assert.strictEqual(d.events.filter((e) => e.kind === 'combo').length, 1);
});

test('scrubber: the live buffer keeps ~90 s / 1200 frames, finds frames by time and speeds are 0.25x / 0.5x / 1x', async () => {
  const { LiveBuffer, SPEEDS, speedOf, advancePlayhead, bookmarkJump, MAX_FRAMES } = await dvr();
  assert.deepStrictEqual(SPEEDS, [0.25, 0.5, 1]);
  assert.strictEqual(speedOf(0.25), 0.25);
  assert.strictEqual(speedOf(3), 1, 'anything else is 1x');
  assert.strictEqual(MAX_FRAMES, 1200);
  const b = new LiveBuffer();
  for (let t = 0; t <= 120000; t += 100) b.push(t, { fighters: [fighter('Red_01', 'TeamA', 20)] });
  assert.ok(b.length <= 1200);
  assert.ok(b.frames[b.length - 1].t - b.frames[0].t <= 90000, 'at most 90 s are kept');
  const mid = b.frames[10].t + 30;
  assert.strictEqual(b.frames[b.indexAt(mid)].t, b.frames[10].t, 'indexAt = the last frame at or before t');
  assert.strictEqual(b.indexAt(-5), 0);
  // 0.25x: a second of wall time moves the playhead a quarter second
  assert.deepStrictEqual(advancePlayhead(1000, 1000, 0.25, 9000), { pos: 1250, live: false });
  assert.deepStrictEqual(advancePlayhead(8900, 1000, 1, 9000), { pos: 9000, live: true }, 'catching up with the end = LIVE');
  assert.strictEqual(bookmarkJump({ t: 5000 }, 0), 4000, 'a bookmark jump starts one second before the moment');
  assert.strictEqual(bookmarkJump({ t: 300 }, 0), 0);
});

test('scrubber: a recorded replay runs through the same detector and gets the "what the AI sees" model from geometry', async () => {
  const { replayFrames } = await dvr();
  // replay frame: [x, y, z, yaw, pitch, hp, keys, charge, blocking, out, vy, item]
  const frames = [];
  let hpB = 20;
  for (let k = 0; k < 14; k++) {
    if (k >= 4 && k < 10) hpB -= 2;
    frames.push({ t: k * 100, f: [[0, 64, 3, 0, 0, 20, 0, 1, 0, 0, 0, 'diamond_sword'], [0, 64, -2, Math.PI, 0, hpB, 0, 1, 0, 0, 0, 'diamond_axe']], tags: [] });
  }
  const rep = { names: ['Red_01', 'Blue_01'], teams: ['TeamA', 'TeamB'], frames, meta: {} };
  const r = replayFrames(rep, {});
  assert.strictEqual(r.frames.length, 14);
  assert.ok(r.events.some((e) => e.kind === 'combo' && e.hits >= 5), 'the 6 hits of the replay are one bookmarked combo');
  const red = r.frames[0].fr.fighters[0];
  assert.strictEqual(red.name, 'Red_01');
  assert.ok(red.see && ['ready', 'out_of_reach', 'off_aim', 'charging'].includes(red.see.gate), 'every fighter gets a see model');
  assert.strictEqual(red.item, 'sword');
  assert.strictEqual(r.frames[0].fr.fighters[1].item, 'axe');
});

test('scrubber: the docked timeline is wired below the arena view (not over it), in Orbit and in the 1st-Person Bot Eye View', () => {
  const html = read('bot', 'ui', 'page.js');
  const app = read('bot', 'ui', 'app.js');
  const css = read('bot', 'ui', 'style.js');
  assert.match(html, /<\/main>\s*<!--[\s\S]*?-->\s*<div id="dvr" class="dvr"/, '#dvr is a sibling AFTER #stage-area: docked, not an overlay');
  for (const id of ['dvr-live', 'dvr-state', 'dvr-prev', 'dvr-play', 'dvr-next', 'dvr-time', 'dvr-speed', 'dvr-menu', 'dvr-source', 'dvr-scrub', 'dvr-marks']) assert.match(html, new RegExp(`id="${id}"`), id);
  // one row: pill | play / pause | timeline | time | speed pill | menu; the source + bookmark jumps live inside the compact menu
  const dvrHtml = html.slice(html.indexOf('<div id="dvr"'), html.indexOf('<!-- Skill Selector Modal'));
  const order = ['id="dvr-live"', 'id="dvr-play"', 'class="dvr-track"', 'id="dvr-time"', 'id="dvr-speed"', 'id="dvr-menu"'].map((k) => dvrHtml.indexOf(k));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), `single-row order ${order}`);
  assert.ok(dvrHtml.indexOf('id="dvr-source"') > dvrHtml.indexOf('id="dvr-menu"'), 'the source selector is inside the menu');
  assert.doesNotMatch(dvrHtml, /data-dvr-speed=/, 'one cycling speed pill, not three buttons');
  assert.doesNotMatch(dvrHtml, /class="dvr-time"[^>]*>LIVE</, 'no second LIVE label next to the play button');
  assert.match(css, /\.dvr \{ display: flex; flex-wrap: nowrap;/, 'never two rows');
  assert.match(app, /dvrSetSpeed\(nextSpeed\(dvr\.speed\)\)/);
  assert.match(app, /dvrStatus\(\{ live, playing: dvr\.playing/, 'the pill, the icon and the time come from one model');
  assert.match(css, /#dvr \{ grid-row: 5; \}/, 'the fifth grid row of #app');
  assert.doesNotMatch(css.slice(css.indexOf('.dvr {')), /^\.dvr \{[^}]*position: (absolute|fixed)/m);
  assert.match(app, /function applyScene\(fr\)/, 'live and scrubbed frames share one scene path (Orbit and POV alike)');
  assert.match(app, /dvrSetSpeed\(0\.25\); \/\/ a bookmark replays at 0\.25x/);
  assert.match(app, /if \(dvr\.live\) applyScene\(fr\)/);
});

// ---- 1.21.11 kit presets ---------------------------------------------------------------------------------------------------------
test('KIT presets: Sword Classic, Axe & Shield, Mace + Wind Charge and PotPvP load a kit and the pro reward weights in one click', () => {
  const styles = kitStyleList();
  assert.deepStrictEqual(styles.map((s) => s.label), ['Sword Classic', 'Axe & Shield', 'Mace + Wind Charge', 'PotPvP']);
  assert.deepStrictEqual(styles.map((s) => s.kit), ['sword', 'axe_shield', 'mace', 'potpvp']);
  const best = JSON.parse(read('config', 'settings.default.json'));
  const defaults = { rewards: JSON.parse(read('config', 'rewards.default.json')), combat: best.combat };
  for (const s of styles) {
    const r = resolvePro(s.id, defaults);
    assert.strictEqual(r.combat['kit.preset'], s.kit);
    assert.strictEqual(Object.keys(r.rewards).length, Object.keys(defaults.rewards).length, 'every reward key is present: the preset only re-weights the existing ones');
  }
  assert.ok(resolvePro('potpvp', defaults).rewards.smart_heal_bonus > defaults.rewards.smart_heal_bonus, 'PotPvP rewards heal discipline');
  assert.strictEqual(parseKit('potpvp'), 'potpvp');
  assert.strictEqual(parseKit('pots'), 'potpvp');
  assert.ok(PRESETS.potpvp, 'the PotPvP hotbar loadout exists');
  assert.ok(PRO_PRESETS.potpvp && PRO_PRESETS.mace);
  const html = read('bot', 'ui', 'page.js');
  for (const v of ['style:sword_classic', 'style:axe_shield', 'style:mace_wind', 'style:potpvp']) assert.match(html, new RegExp(`<option value="${v}">`));
  assert.match(read('rl', 'train.py'), /"potpvp"/);
  // the contract is not touched by a kit: the hotbar changes, the 43-field observation does not
  const contract = read('rl', 'tests', 'test_contract.py');
  assert.match(contract, /172|stacked/i);
});

test('KIT presets: the shipped skills/ folder is untouched (4 shipped skills, no new folder)', () => {
  const dirs = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  assert.deepStrictEqual(dirs, ['_template', 'axe_pvp', 'shield_pvp', 'sword_pvp']);
});

// ---- League Mix -------------------------------------------------------------------------------------------------------------------
test('League Mix: a saved toggle on the training bar, off by default, in both default files', () => {
  const def = JSON.parse(read('config', 'settings.default.json'));
  assert.strictEqual(def.league.mix, false);
  assert.strictEqual(def.league.enabled, true);
  const { CANONICAL_SETTINGS } = require('../../bot/defaults');
  assert.strictEqual(CANONICAL_SETTINGS.league.mix, false, 'the in-code defaults match the file');
  const html = read('bot', 'ui', 'page.js');
  assert.match(html, /id="league-ctl"[\s\S]{0,900}id="league-mix"/);
  assert.match(read('bot', 'ui', 'app.js'), /post\('\/api\/league\/mix', \{ enabled: want \}\)/);
  assert.match(read('bot', 'viewer.js'), /case '\/api\/league\/mix'/);
  assert.match(read('rl', 'league.py'), /LAST_GOOD_ID/);
});

// ---- Tale of the Tape --------------------------------------------------------------------------------------------------------------
test('Tale of the Tape: Elo, Hit %, Max Combo, Crit % and Win Rate per side from the step events of a match', () => {
  const t = new TapeTracker();
  t.start('match', { red: { brain: 'alpha', elo: 1520.4 }, blue: { brain: 'beta', elo: 1480 } });
  const step = (red, blue, extra = {}) => [{ ready: true, red: [{ ready: true, events: red }], blue: [{ ready: true, events: blue }], ...extra }];
  t.feed(step({ swing: true, hit: true, crit: true, combo: 1 }, { swing: true }));
  t.feed(step({ swing: true, hit: true, combo: 2 }, { swing: true, hit: true, combo: 1 }));
  t.feed(step({ swing: true }, { swing: true }, { done: true, winner: 'red', reason: 'kill' }));
  t.feed(step({ swing: true }, {}, { done: true, winner: 'blue' }));
  t.feed([{ ready: false, done: true, winner: 'red' }, { ready: true, done: true, reason: 'parked', red: [], blue: [], winner: 'red' }]);
  const card = t.finish();
  assert.strictEqual(card.title, '1v1 Match');
  assert.strictEqual(card.rounds, 2, 'parked / not-ready arenas count nothing');
  const [r, b] = card.sides;
  assert.deepStrictEqual([r.elo, r.hit_pct, r.max_combo, r.crit_pct, r.win_rate], [1520, 50, 2, 50, 50]);
  assert.deepStrictEqual([b.elo, b.hit_pct, b.max_combo, b.crit_pct, b.win_rate], [1480, 33.3, 1, 0, 50]);
  assert.strictEqual(t.snapshot().final, true, 'the finished card stays for the button');
  assert.strictEqual(new TapeTracker().finish(), null, 'no run: no card');
  const g = new TapeTracker();
  g.start('gauntlet', {});
  g.feed(step({ swing: true }, {}, { done: true, winner: 'red' }));
  assert.strictEqual(g.finish({ red: { label: 'My brain' }, blue: { label: 'Pro archetypes' } }).title, '50-Match Pro Gauntlet');
});

test('Tale of the Tape: the viewer closes it when a match ends / a gauntlet is done, and the page shows it once as a dialog', () => {
  const { Viewer } = require('../../bot/viewer');
  const v = Object.create(Viewer.prototype);
  v.tape = new TapeTracker();
  v.info = { elo: 1400, gauntlet: null, match: { red: { brain: 'a', elo: 1500 }, blue: { brain: 'b', elo: 1400 } } };
  const result = [{ ready: true, red: [{ ready: true, events: { swing: true, hit: true } }], blue: [{ ready: true, events: {} }], done: true, winner: 'red' }];
  v.tapeFeed('match', false, result);
  assert.ok(v.tape.running);
  v.tapeInfo({ match: null });
  assert.ok(!v.tape.running);
  assert.strictEqual(v.tape.snapshot().sides[0].label, 'a');
  assert.strictEqual(v.tape.snapshot().sides[0].elo, 1500);
  const app = read('bot', 'ui', 'app.js');
  assert.match(app, /tapeData\.final && tapeData\.id !== tapeSeen/, 'shown once per finished run');
  for (const row of ['Elo', 'Hit %', 'Max Combo', 'Crit %', 'Win Rate']) assert.ok(app.includes(`['${row}'`), row);
  assert.match(read('bot', 'ui', 'page.js'), /id="tape-dialog"[\s\S]*id="tape-table"/);
});

// ---- phone layout -------------------------------------------------------------------------------------------------------------------
test('phone layout: stacked Split PiP (185 px, relative, under the arena), Controls fold, single-line pill, one Theater toggle', () => {
  const css = read('bot', 'ui', 'style.js');
  const html = read('bot', 'ui', 'page.js');
  const phone = css.slice(css.indexOf('/* Phones: portrait <= 768 px'));
  assert.match(phone, /@media \(max-width: 768px\), \(max-width: 960px\) and \(max-height: 520px\) \{/);
  assert.match(phone, /#pov-frame\.pip \{ position: relative; order: 1;[^}]*width: 100%; height: 185px;/);
  assert.match(phone, /#hud-left \{ position: relative;/);
  assert.match(phone, /#stage-area \{ display: flex; flex-direction: column; \}/);
  assert.match(phone, /body:not\(\.ctl-open\) \.ctl-fold/);
  assert.match(phone, /\.pov-strip \.pov-chips, \.pov-strip \.pov-gate \{ display: none; \}/);
  assert.match(phone, /\.pov-pill \{ display: block;/);
  assert.match(phone, /\.tk-spec \{ grid-template-columns: minmax\(0, 1fr\); \}/, 'the Server Bot radar / eye cards stack');
  assert.match(css, /#app \{ grid-template-columns: minmax\(0, 1fr\); \}/, 'a wide child can never stretch the page sideways');
  assert.match(css, /body\.theater #hero, body\.theater #reward-feed, body\.theater #drawer, body\.theater #flashes \{ display: none; \}/);
  assert.doesNotMatch(css + html, /body\.clean|clean-btn|16:9 Clean/, 'Theater is the one distraction-free view (16:9 Clean merged into it)');
  for (const id of ['theater-btn', 'controls-toggle', 'pov-pill', 'xray-btn', 'pov-xray', 'pov-mirror', 'tk-eye-xray']) assert.match(html, new RegExp(`id="${id}"`), id);
  // header controls wrap instead of clipping on landscape phones (844 x 390)
  assert.match(css, /#topbar \{ flex-wrap: wrap; row-gap: 4px;/);
  const app = read('bot/ui/app.js'.split('/').join(path.sep));
  assert.match(app, /const stackedMq = window\.matchMedia\('\(max-width: 768px\), \(max-width: 960px\) and \(max-height: 520px\)'\)/);
  assert.match(app, /function mirrorEye\(w, h\)/);
  assert.match(app, /e\.key !== 'Escape'/, 'Esc leaves Theater');
});
