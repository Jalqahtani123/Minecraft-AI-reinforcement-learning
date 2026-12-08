'use strict';
// UI / UX unification + state sync: ONE fighter switcher (the stage toolbar's Red_01 | Blue_01 + the TEAM A / TEAM B boxes drive the
// keys AND the 1st-Person POV), ONE Theater toggle (16:9 Clean merged into it), the top-bar KIT selector and the Tuning panel's kit
// badge from one source (bot/pro_presets.js activeKitStyle), the single-row scrubber (bot/ui/dvr.js dvrStatus), a frame-accurate
// POV HUD (bot/ui/pov.js frameSee, in parity with bot/mechanics.js swingGate + bot/obs.js capsuleAim) and the compact
// "Connected · Local / LAN" badge (bot/ui/errors.js connScope). The browser half is showcase Test K.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const esm = (f) => import(pathToFileURL(path.join(ROOT, 'bot', 'ui', f)).href);
const { swingGate, SWING_GATE_DEFAULTS } = require('../../bot/mechanics');
const O = require('../../bot/obs');
const { activeKitStyle, resolvePro, KIT_STYLES, stylePreset } = require('../../bot/pro_presets');
const PAGE = read('bot', 'ui', 'page.js');
const APP = read('bot', 'ui', 'app.js');
const CSS = read('bot', 'ui', 'style.js');

// ---- 3. frame-accurate POV HUD ----------------------------------------------------------------------------------------------------
const rec = (name, team, x, z, yaw, extra = {}) => ({ name, team, x, y: 64, z, yaw, pitch: 0, vx: 0, vy: 0, vz: 0, hp: 20, cooldown: 1, on_target: 3, ...extra });

test('frameSee: no fighters / no opponent = null ("Waiting for match..."), never a made-up number', async () => {
  const P = await esm('pov.js');
  assert.strictEqual(P.frameSee(null, []), null);
  const red = rec('Red_01', 'TeamA', 0, 3, 0);
  assert.strictEqual(P.frameSee(red, [red]), null, 'no enemy');
  assert.strictEqual(P.frameSee(red, [red, rec('Blue_01', 'TeamB', 0, 0, 0, { eliminated: true })]), null, 'eliminated enemy');
  assert.strictEqual(P.WAITING_TEXT, 'Waiting for match...');
  assert.strictEqual(P.featureStrip(null).gate.text, P.WAITING_TEXT);
  assert.strictEqual(P.pillText(null), P.WAITING_TEXT);
  assert.doesNotMatch(read('bot', 'ui', 'pov.js'), /2\.40m|\+1\.2°/, 'no static sample numbers in the HUD code');
});

test('frameSee: Distance / Yaw Err / Pitch Err / Charge come from the frame positions and angles of BOTH fighters', async () => {
  const P = await esm('pov.js');
  const red = rec('Red_01', 'TeamA', 0, 3, 0, { cooldown: 0.55 });
  const blue = rec('Blue_01', 'TeamB', 0, 0, Math.PI);
  const s = P.frameSee(red, [red, blue], { reach: 3.15, cone: 20, min_charge: 0.9, on: true });
  assert.strictEqual(s.dist, 3); // feet to feet, the distance the Smart Swing Gate measures
  assert.strictEqual(s.yaw_err_deg, 0); // looking straight at -Z, the enemy is at -Z
  const geo = O.geometry({ pos: { x: 0, y: 64, z: 3 }, yaw: 0, pitch: 0 }, { x: 0, y: 64, z: 0 });
  assert.strictEqual(s.pitch_err_deg, Math.round(geo.pitchErr * O.RAD2DEG * 10) / 10, 'the policy input pitch_err (chest-signed)');
  assert.strictEqual(s.charge, 0.55);
  assert.strictEqual(s.gate, 'charging');
  assert.strictEqual(s.target, 'Blue_01');
  // the same frame seen from Blue_01: the distance agrees, Blue_01 faces away from Red_01 -> off cone / its own numbers
  const b = P.frameSee(blue, [red, blue]);
  assert.strictEqual(b.dist, s.dist, 'Orbit / POV / both eyes agree on the distance');
  assert.strictEqual(b.target, 'Red_01');
  // moving a fighter in the frame changes the HUD at once
  red.z = 6;
  assert.strictEqual(P.frameSee(red, [red, blue]).dist, 6);
  assert.strictEqual(P.frameSee(red, [red, blue]).gate, 'out_of_reach');
});

test('frameSee: the verdict is in parity with bot/mechanics.js swingGate + bot/obs.js capsuleAim / rays (500 random states)', async () => {
  const P = await esm('pov.js');
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const combat = { smart_swing_gate: true, ...SWING_GATE_DEFAULTS };
  let n = 0;
  for (let i = 0; i < 500; i++) {
    const me = rec('Red_01', 'TeamA', (rnd() - 0.5) * 8, (rnd() - 0.5) * 8, (rnd() - 0.5) * 2 * Math.PI, {
      pitch: (rnd() - 0.5) * 1.2, cooldown: rnd(), on_target: Math.floor(rnd() * 4), vx: (rnd() - 0.5) * 0.4, vz: (rnd() - 0.5) * 0.4 });
    const t = rec('Blue_01', 'TeamB', (rnd() - 0.5) * 8, (rnd() - 0.5) * 8, 0, { y: 64 + (rnd() - 0.5) * 2, vx: (rnd() - 0.5) * 0.4, vz: (rnd() - 0.5) * 0.4 });
    const see = P.frameSee(me, [me, t], { reach: combat.max_swing_reach, cone: combat.swing_aim_cone_deg, min_charge: combat.min_attack_charge, on: true, margin: 0.1 });
    const pos = { x: me.x, y: me.y, z: me.z };
    const tp = { x: t.x, y: t.y, z: t.z };
    const dist = Math.hypot(tp.x - pos.x, tp.y - pos.y, tp.z - pos.z);
    const lead = Math.hypot(tp.x + t.vx - pos.x - me.vx, tp.y + t.vy - pos.y - me.vy, tp.z + t.vz - pos.z - me.vz);
    const aim = O.capsuleAim({ pos, yaw: me.yaw, pitch: me.pitch }, tp);
    const g = swingGate({ dist, leadDist: lead, yawErrDeg: aim.yawErr * O.RAD2DEG, pitchErrDeg: aim.pitchErr * O.RAD2DEG, charge: me.cooldown, shieldBreak: false, onTargetTicks: me.on_target }, combat);
    assert.strictEqual(see.gate, g.allow ? 'ready' : g.reason, `state ${i}`);
    const eye = { x: pos.x, y: pos.y + O.EYE_HEIGHT, z: pos.z };
    const dir = O.lookDir(me.yaw, me.pitch);
    const ray = O.rayHitsAabb(eye, dir, tp, combat.max_swing_reach, 0.1) !== null || O.rayHitsCapsule(eye, dir, tp, combat.max_swing_reach) !== null;
    assert.strictEqual(see.ray, ray, `ray ${i}`);
    if (see.gate === 'ready') n++;
  }
  assert.ok(n > 0, 'the random states include swings the gate allows');
});

test('page wiring: the POV HUD and the floor reach ring read pov.see = frameSee(frame), not a stale agent snapshot', () => {
  assert.match(APP, /pov\.see = frameSee\(f, list, fr\.gate\)/);
  assert.match(APP, /function povHud\(f\) \{\n  const see = f \? pov\.see : null;/);
  assert.match(APP, /const see = f\.name === pov\.eye \? pov\.see : null;/);
  assert.match(PAGE, /id="pov-gate" class="pov-gate" data-tone="idle">Waiting for match\.\.\.</);
  const viewer = read('bot', 'viewer.js');
  assert.match(viewer, /gate: gateOf\(this\.cfg\.combat\)/, 'every frame carries the Smart Swing Gate config');
  assert.match(read('bot', 'agent.js'), /on_target: this\.onTargetTicks \|\| 0/, 'the close-range charge grace input reaches the page');
});

// ---- 1. one fighter switcher, one Theater, KIT sync ------------------------------------------------------------------------------
test('one fighter switcher: the toolbar Red_01 | Blue_01 (+ the TEAM boxes); no second toggle in the keys card', () => {
  assert.strictEqual((PAGE.match(/data-pov-eye="red"/g) || []).length, 1);
  assert.strictEqual((PAGE.match(/data-pov-eye="blue"/g) || []).length, 1);
  assert.doesNotMatch(PAGE, /data-keys-for|keys-pick/);
  assert.doesNotMatch(APP, /keysFor\b|data-keys-for/);
  const keys = PAGE.slice(PAGE.indexOf('<div id="keys"'), PAGE.indexOf('<!-- 2-column Live Reward'));
  assert.doesNotMatch(keys, /<button/, 'the keys card only shows keys');
  assert.doesNotMatch(APP, /\$\('pov-eyes'\)\.hidden/, 'the fighter buttons are always visible (they also pick the keys fighter in Orbit)');
});

test('one Theater: 16:9 Clean merged into it; hides the hero, the drawer and the reward log; Esc leaves; opening the drawer leaves', () => {
  assert.strictEqual((PAGE.match(/id="theater-btn"/g) || []).length, 1);
  assert.doesNotMatch(PAGE + APP + CSS, /clean-btn|body\.clean|setClean|16:9 Clean/);
  assert.match(CSS, /body\.theater #hero, body\.theater #reward-feed, body\.theater #drawer, body\.theater #flashes \{ display: none; \}/);
  assert.match(APP, /if \(document\.body\.classList\.contains\('theater'\)\) setTheater\(false\);/);
  assert.match(APP, /if \(open && document\.body\.classList\.contains\('theater'\)\) setTheater\(false\); \/\/ opening the Control Hub leaves Theater/);
});

test('KIT sync: activeKitStyle finds the applied style, null after any edit; both the KIT select and the Tuning badge use it', () => {
  const best = { rewards: JSON.parse(read('config', 'rewards.default.json')), combat: require('../../bot/combat').bestCombat(path.join(ROOT, 'config')) };
  for (const k of KIT_STYLES) {
    const p = resolvePro(k.id, best);
    const combat = { ...best.combat, ...p.combat };
    assert.strictEqual(activeKitStyle({ rewards: p.rewards, combat }, best), k.id, k.id);
    const edited = { ...p.rewards, hit_landed: p.rewards.hit_landed + 0.1 };
    assert.strictEqual(activeKitStyle({ rewards: edited, combat }, best), null, `${k.id}: an edit makes it custom`);
    assert.strictEqual(stylePreset(k.id), k.preset);
  }
  assert.strictEqual(activeKitStyle({ rewards: best.rewards, combat: { ...best.combat, 'kit.preset': 'utility' } }, best), null, 'the shipped defaults are no style');
  assert.match(PAGE, /id="kit-badge" class="kit-badge"/);
  assert.match(APP, /function showKitStyle\(ks, kit\)/);
  assert.match(APP, /showKitStyle\(fr\.kit_style, fr\.kit\);/, 'every frame');
  assert.match(APP, /showKitStyle\(cb\.kit_style, cb\.values && cb\.values\['kit\.preset'\]\);/, 'every Tuning load');
  assert.match(APP, /const want = style \? `style:\$\{style\.id\}` : plain;/);
  assert.match(APP, /b\.dataset\.id === style\.preset/, 'the matching Pro Kit & Balance button lights up');
});

test('KIT sync over HTTP: POST /api/tuning/pro {id: style} -> frame + /api/combat kit_style; a slider edit -> custom', async () => {
  const { Viewer } = require('../../bot/viewer');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-kit-'));
  fs.mkdirSync(path.join(root, 'config'));
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(ROOT, 'config', f), path.join(root, 'config', f));
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.default.json'), path.join(root, 'config', 'settings.json'));
  fs.copyFileSync(path.join(ROOT, 'config', 'rewards.default.json'), path.join(root, 'config', 'rewards.json'));
  const DEF = JSON.parse(read('config', 'settings.default.json'));
  const m = { mode: 'idle', arenas: [], watchIndex: 0, arenaCount: () => 0, currentArena: () => null, kit: 'sword', setKit() {}, push: () => true, cfg: DEF };
  const v = new Viewer({ ...DEF, viewer: { ...DEF.viewer, enabled: false } }, m, { settingsFile: path.join(root, 'config', 'settings.json'), rewardsFile: path.join(root, 'config', 'rewards.json') });
  try {
    assert.strictEqual(v.kitStyle(true), null, 'the shipped defaults are a custom tuning');
    await v._post('/api/tuning/pro', { id: 'axe_shield' });
    assert.deepStrictEqual(v.kitStyle(true), { id: 'axe_shield', preset: 'axe_shield' });
    await v._post('/api/tuning/pro', { id: 'mace_wind' });
    assert.deepStrictEqual(v.kitStyle(true), { id: 'mace_wind', preset: 'mace' });
    await v._post('/api/rewards', { hit_landed: 1.234 });
    assert.strictEqual(v.kitStyle(true), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---- 2. the single-row scrubber ------------------------------------------------------------------------------------------------
test('scrubber model: one LIVE / PAUSED -0:12 / REPLAY -0:12 pill, ⏸ while live or playing, ▶ only when paused, 0:12 / 1:30', async () => {
  const D = await esm('dvr.js');
  assert.deepStrictEqual([D.nextSpeed(1), D.nextSpeed(0.5), D.nextSpeed(0.25), D.nextSpeed('x')], [0.5, 0.25, 1, 0.5]);
  assert.deepStrictEqual([D.clockText(0), D.clockText(12000), D.clockText(90000), D.clockText(-5)], ['0:00', '0:12', '1:30', '0:00']);
  const live = D.dvrStatus({ live: true, src: 'live', start: 0, end: 90000 });
  assert.deepStrictEqual([live.pill, live.icon, live.time, live.tone], ['LIVE', D.PAUSE_ICON, '1:30 / 1:30', 'live']);
  const paused = D.dvrStatus({ live: false, playing: false, src: 'live', pos: 78000, start: 0, end: 90000 });
  assert.deepStrictEqual([paused.pill, paused.icon, paused.time, paused.tone], ['PAUSED -0:12', D.PLAY_ICON, '1:18 / 1:30', 'paused']);
  const playing = D.dvrStatus({ live: false, playing: true, src: 'live', pos: 78000, start: 0, end: 90000 });
  assert.deepStrictEqual([playing.pill, playing.icon], ['REPLAY -0:12', D.PAUSE_ICON]);
  const rec2 = D.dvrStatus({ live: false, playing: true, src: 'abc', pos: 12000, start: 0, end: 90000 });
  assert.deepStrictEqual([rec2.pill, rec2.time], ['REPLAY 0:12', '0:12 / 1:30'], 'a recording counts from its start');
  assert.strictEqual(D.PAUSE_ICON[0], '⏸');
  assert.strictEqual(D.PLAY_ICON, '▶');
  // the speed pill must never carry data-speed: the hero's server Speed buttons ([data-speed] -> POST /api/speed) own that attribute
  const pill = PAGE.slice(PAGE.indexOf('id="dvr-speed"'), PAGE.indexOf('>', PAGE.indexOf('id="dvr-speed"')));
  assert.match(pill, /data-rate="1"/);
  assert.doesNotMatch(pill, /data-speed/);
});

// ---- 4. header badge + one toolbar -----------------------------------------------------------------------------------------------
test('connection badge: Connected · Local / LAN / Remote, the full host:port only in the tooltip', async () => {
  const E = await esm('errors.js');
  for (const h of ['localhost', '127.0.0.1', '[::1]', '::1', 'app.localhost']) assert.strictEqual(E.connScope(h), 'Local', h);
  for (const h of ['192.168.1.20', '10.0.0.5', '172.20.1.1', 'pc.local', 'fe80::1']) assert.strictEqual(E.connScope(h), 'LAN', h);
  for (const h of ['example.trycloudflare.com', '8.8.8.8', '172.40.0.1']) assert.strictEqual(E.connScope(h), 'Remote', h);
  assert.match(APP, /setConn\('connected', `Connected · \$\{connScope\(location\.hostname\)\}`, `Connected to \$\{location\.host\}/);
});

test('stage toolbar: Arena | Camera | Red_01 | Blue_01 | Theater in ONE row above the arena (2-row grid on phones), not floating over it', () => {
  const bar = PAGE.slice(PAGE.indexOf('<nav id="arenas" class="stagebar"'), PAGE.indexOf('</nav>', PAGE.indexOf('<nav id="arenas"')));
  const order = ['id="arena-pick"', 'id="pov-switch"', 'data-pov-mode="orbit"', 'data-pov-mode="pov"', 'data-pov-mode="pip"', 'data-pov-eye="red"', 'data-pov-eye="blue"', 'id="theater-btn"'].map((k) => bar.indexOf(k));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), `toolbar order ${order}`);
  const stage = PAGE.slice(PAGE.indexOf('<main id="stage-area">'), PAGE.indexOf('</main>'));
  assert.doesNotMatch(stage, /id="pov-switch"|data-pov-eye|id="theater-btn"/, 'nothing of the toolbar floats over the 3D view');
  assert.doesNotMatch(CSS, /\.pov-switch \{ position: absolute/);
  assert.match(CSS, /#arenas \{ display: flex; align-items: center; gap: 6px; height: 40px;[^}]*white-space: nowrap;/, 'one row on desktop');
  assert.match(CSS, /#arenas \{ height: auto; display: grid; grid-template-columns: minmax\(0, 1fr\) auto; grid-template-areas: "arena theater" "cam eyes";/, '2 rows on phones');
  assert.match(APP, /function syncArenaPick\(fr\)/);
  assert.match(APP, /if \(n >= 1\) selectArena\(n\);/);
});
