// PVP RL viewer: line-only Three.js scene (r187, served from /vendor, works offline) fed by same-origin /ws telemetry.
// Every fighter is an articulated wireframe rig (head + visor, tapered torso, shoulder-pivot arms, hip-pivot legs).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { translateError, describeNotice, connScope } from '/errors.js';
import { EYE_HEIGHT, POV_FOV, RETICLE_COLORS, povMode, pickEye, resolveEye, vignetteStep, tookDamage, viewmodelPose, coneRadiusPx, reachFraction, featureStrip, eyeLabel, pillText, xrayView, frameSee } from '/pov.js';
import { LiveBuffer, speedOf, nextSpeed, dvrStatus, advancePlayhead, bookmarkJump, replayFrames, KINDS as DVR_KINDS } from '/dvr.js';
import { HUMAN, HUMAN_LABEL, LOCAL_ADDRESS, splitHostPort, serverAddress, resolveSides, humanSide, humanPlan } from '/match.js';

const TEAM = {
  TeamA: { body: 0xff4757, accent: 0xff8fa3 },
  TeamB: { body: 0x38bdf8, accent: 0x7dd3fc },
};
const NEUTRAL = { body: 0x94a3b8, accent: 0xcbd5e1 };
const C = { hurt: 0xffffff, ray: 0x2ed573, cage: 0x22d3ee, grid: 0x334155 };
const EYE = 1.62;
const HIP = 0.75; // hip / torso pivot height
const BADGE = {
  sword: 'SWORD', axe: 'AXE', bow: 'BOW', wind_charge: 'WIND', ender_pearl: 'PEARL', cobweb: 'WEB',
  golden_apple: 'APPLE', heal_potion: 'HEAL', buff_potion: 'BUFF',
};
const $ = (id) => document.getElementById(id);
/** Player names, items and other text from a Minecraft server go into innerHTML only escaped (another server's players pick their names). */
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const at = (obj, x, y, z) => {
  obj.position.set(x, y, z); // Object3D.position is read-only: set its components
  return obj;
};

// ---- scene ----------------------------------------------------------------------------
const view = $('scene');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor(0x090d16);
view.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 500);
camera.position.set(0, 9, 16);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.target.set(0, 1, 0);
controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

// renderer.setSize() wipes the WebGL drawing buffer. A ResizeObserver callback runs AFTER the animation-frame render and
// BEFORE the browser paints, so every layout change (drawer, hero row, tab switch) used to paint one blank grey frame.
// Fix: resize only when the size really changed, and redraw the scene in the same task so the cleared buffer is never shown.
const stackedMq = window.matchMedia('(max-width: 768px), (max-width: 960px) and (max-height: 520px)'); // phones: portrait and landscape
let povReady = false; // set once the Bot Eye View state below exists (resize() runs before it)
let sizeW = 0;
let sizeH = 0;
let sizeDpr = 0;
function resize() {
  const w = Math.max(1, view.clientWidth);
  const h = Math.max(1, view.clientHeight);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (w === sizeW && h === sizeH && dpr === sizeDpr) return;
  sizeW = w;
  sizeH = h;
  document.documentElement.style.setProperty('--scene-h', `${h}px`);
  document.documentElement.style.setProperty('--scene-w', `${w}px`);
  if (dpr !== sizeDpr) renderer.setPixelRatio(dpr);
  sizeDpr = dpr;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (povReady) renderView(0);
  else renderer.render(scene, camera); // scene is a const declared above; the first call happens before any layer exists and just paints the background
}
window.addEventListener('resize', resize);
resize();

const layers = {
  cage: new THREE.Group(), grid: new THREE.Group(), rigs: new THREE.Group(), hitboxes: new THREE.Group(),
  reach: new THREE.Group(), rays: new THREE.Group(), velocity: new THREE.Group(),
};
Object.values(layers).forEach((g) => scene.add(g));
layers.hitboxes.visible = false; // the outer AABB box is off by default so the rigs look crisp
let showLabels = true;

const lineMat = (color, opacity = 1, additive = false) =>
  new THREE.LineBasicMaterial({ color, transparent: opacity < 1 || additive, opacity, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: false });

/** Remove every child of a layer and free its GPU buffers (shared geometries are kept: they are reused by every rig). */
function emptyLayer(g, keepGeometry = new Set()) {
  for (const o of [...g.children]) {
    g.remove(o);
    if (o.geometry && !keepGeometry.has(o.geometry)) o.geometry.dispose();
    const m = o.material;
    if (m) (Array.isArray(m) ? m : [m]).forEach((x) => x.dispose());
  }
}

function buildArena(radius, geo = null) {
  for (const g of [layers.cage, layers.grid]) emptyLayer(g);
  const size = radius * 2 + 1;
  const height = geo && geo.height ? geo.height : 7; // the arena's real headroom (arenas.height; 24 for High-Ceiling Wind-Charge)
  const cage = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size, height, size)), lineMat(C.cage, 0.5));
  cage.position.y = height / 2;
  layers.cage.add(cage);
  for (const s of (geo && geo.structures) || []) { // pillars / cover blocks of the layout
    const w = s.x2 - s.x1 + 1;
    const d = s.z2 - s.z1 + 1;
    const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, s.h, d)), lineMat(C.cage, 0.8));
    box.position.set(s.x1 + w / 2 - 0.5, s.h / 2, s.z1 + d / 2 - 0.5);
    layers.cage.add(box);
  }
  const grid = new THREE.GridHelper(size, size, C.grid, C.grid);
  grid.material.transparent = true;
  grid.material.opacity = 0.35;
  layers.grid.add(grid);
  const big = new THREE.GridHelper(size * 4, 16, 0x1e293b, 0x1e293b);
  big.position.y = -0.01;
  big.material.transparent = true;
  big.material.opacity = 0.25;
  layers.grid.add(big);
}

// ---- articulated fighter rig -----------------------------------------------------------
const circlePts = (r, n = 64, y = 0) => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * Math.PI * 2;
  return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
});
const ringGeo = new THREE.BufferGeometry().setFromPoints(circlePts(1));
const haloGeo = new THREE.BufferGeometry().setFromPoints([...circlePts(0.55, 48), ...circlePts(0.7, 48)].slice(0, 48));
const halo2Geo = new THREE.BufferGeometry().setFromPoints(circlePts(0.72, 48));
const hexPts = (r, z = 0) => Array.from({ length: 6 }, (_, i) => {
  const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
  return new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, z);
});
const hexGeo = new THREE.BufferGeometry().setFromPoints(hexPts(0.5));
const hexInnerGeo = new THREE.BufferGeometry().setFromPoints(hexPts(0.3));
const hexSpokes = new THREE.BufferGeometry().setFromPoints(hexPts(0.5).flatMap((p, i) => [p, hexPts(0.3)[i]]));
const aabbGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.6, 1.8, 0.6));
const slashPts = Array.from({ length: 28 }, (_, i) => {
  const th = 0.2 + (i / 27) * 2.3; // sweep from low-forward up and over
  return new THREE.Vector3(0, 1.33 - 1.05 * Math.cos(th), -1.05 * Math.sin(th));
});
const torsoGeo = (() => {
  const g = new THREE.CylinderGeometry(0.3, 0.2, 0.63, 4, 1); // tapered: wide shoulders, narrow waist
  g.rotateY(Math.PI / 4);
  g.scale(1, 1, 0.55);
  return new THREE.EdgesGeometry(g);
})();
const headGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.4, 0.4, 0.4));
const visorGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.34, 0.08, 0.04));
const armGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.12, 0.6, 0.12));
const legGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.16, 0.75, 0.16));
const swordGeo = new THREE.BufferGeometry().setFromPoints([
  new THREE.Vector3(0, -0.6, 0), new THREE.Vector3(0, -0.45, -0.85), new THREE.Vector3(-0.12, -0.58, -0.1), new THREE.Vector3(0.12, -0.58, -0.1),
]);
const axeGeo = new THREE.BufferGeometry().setFromPoints([
  new THREE.Vector3(0, -0.6, 0), new THREE.Vector3(0, -0.45, -0.7), new THREE.Vector3(0, -0.45, -0.7), new THREE.Vector3(0, -0.1, -0.78),
  new THREE.Vector3(0, -0.1, -0.78), new THREE.Vector3(0, -0.75, -0.55),
]);
const bowGeo = new THREE.BufferGeometry().setFromPoints(
  Array.from({ length: 12 }, (_, i) => new THREE.Vector3(0, -0.45 + Math.cos(((i / 11) - 0.5) * 2.2) * 0.1, -0.5 + (i / 11) * 0.9 - 0.2)),
);
const itemGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.16, 0.16, 0.16));

function makeFighter(f) {
  const pal = TEAM[f.team] || NEUTRAL;
  const v = { pal, pos: new THREE.Vector3(), target: new THREE.Vector3(), seen: 0, yaw: 0, phase: 0, lean: 0, swing: 1, lmb: false, shield: 0, mats: [] };
  const mat = (color, opacity = 1, additive = false, accent = false) => {
    const m = lineMat(color, opacity, additive);
    v.mats.push({ m, base: color, opacity, accent });
    return m;
  };
  const seg = (geo, m) => new THREE.LineSegments(geo, m);

  v.rig = new THREE.Group();
  v.rig.rotation.order = 'YXZ';
  layers.rigs.add(v.rig);

  // torso (pivot at the hip, leans forward while sprinting) with head, visor and shoulder-pivot arms
  v.torso = new THREE.Group();
  v.torso.position.y = HIP;
  v.rig.add(v.torso);
  const torso = seg(torsoGeo, mat(pal.body));
  torso.position.y = 0.315;
  v.torso.add(torso);

  v.head = new THREE.Group();
  v.head.position.y = EYE - HIP;
  v.head.rotation.order = 'YXZ';
  v.torso.add(v.head);
  v.head.add(seg(headGeo, mat(pal.body)));
  const visor = seg(visorGeo, mat(pal.accent, 1, true, true));
  visor.position.set(0, 0.02, -0.21);
  v.head.add(visor);
  const visorGlow = seg(visorGeo, mat(pal.accent, 0.35, true, true));
  visorGlow.position.copy(visor.position);
  visorGlow.scale.set(1.25, 2.6, 1);
  v.head.add(visorGlow);

  const arm = (x, main) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.58, 0);
    pivot.add(at(seg(armGeo, mat(main ? pal.accent : pal.body, 1, false, main)), 0, -0.3, 0));
    v.torso.add(pivot);
    return pivot;
  };
  v.armR = arm(0.36, true);
  v.armL = arm(-0.36, false);
  v.weapons = {
    sword: seg(swordGeo, mat(pal.accent, 1, true, true)),
    axe: seg(axeGeo, mat(pal.accent, 1, true, true)),
    bow: seg(bowGeo, mat(pal.accent, 1, true, true)),
    item: at(seg(itemGeo, mat(pal.accent, 1, true, true)), 0, -0.65, -0.1),
  };
  for (const w of Object.values(v.weapons)) v.armR.add(w);

  // hip-pivot legs
  const leg = (x) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, HIP, 0);
    pivot.add(at(seg(legGeo, mat(pal.body)), 0, -0.375, 0));
    v.rig.add(pivot);
    return pivot;
  };
  v.legL = leg(-0.13);
  v.legR = leg(0.13);

  // glowing curved weapon slash arc (in front of the main arm)
  v.slashGeo = new THREE.BufferGeometry().setFromPoints(slashPts);
  v.slash = new THREE.Line(v.slashGeo, mat(pal.accent, 0, true, true));
  v.slash.position.x = 0.36;
  v.slash.visible = false;
  v.rig.add(v.slash);

  // hexagonal wireframe shield in front of the off-hand
  v.shieldG = new THREE.Group();
  v.shieldG.position.set(-0.3, 1.05, -0.55);
  v.shieldG.add(new THREE.LineLoop(hexGeo, mat(pal.accent, 0.95, true, true)));
  v.shieldG.add(new THREE.LineLoop(hexInnerGeo, mat(pal.accent, 0.6, true, true)));
  v.shieldG.add(new THREE.LineSegments(hexSpokes, mat(pal.accent, 0.4, true, true)));
  v.shieldG.visible = false;
  v.rig.add(v.shieldG);

  // floor halo under the feet + 3.0-block melee reach circle
  v.halo = new THREE.LineLoop(haloGeo, mat(pal.accent, 0.9, true, true));
  v.halo.position.y = 0.03;
  v.halo2 = new THREE.LineLoop(halo2Geo, mat(pal.body, 0.4, true));
  v.halo2.position.y = 0.03;
  v.rig.add(v.halo, v.halo2);
  v.ring = new THREE.LineLoop(ringGeo, mat(pal.body, 0.4));
  layers.reach.add(v.ring);

  // outer 0.6 x 1.8 x 0.6 AABB collision box (Hitboxes checkbox)
  v.box = new THREE.LineSegments(aabbGeo, mat(pal.body, 0.9));
  layers.hitboxes.add(v.box);

  // eye-level laser aim ray + velocity / knockback arrow
  v.rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  v.rayMat = mat(pal.body, 0.6);
  v.ray = new THREE.Line(v.rayGeo, v.rayMat);
  layers.rays.add(v.ray);
  v.arrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 1, 0xfbbf24, 0.25, 0.15);
  layers.velocity.add(v.arrow);

  v.label = document.createElement('div');
  v.label.className = `label ${f.team === 'TeamA' ? 'a' : 'b'}`;
  $('labels').appendChild(v.label);
  fighters.set(f.name, v);
  return v;
}

const fighters = new Map(); // name -> view

/** Detach one fighter from the scene and free what it owns: its line materials, aim-ray buffer, arrow and HTML label. */
function disposeFighter(v) {
  for (const o of [v.rig, v.ring, v.box, v.ray, v.arrow]) o && o.parent && o.parent.remove(o);
  for (const e of v.mats) e.m.dispose();
  if (v.rayGeo) v.rayGeo.dispose();
  if (v.arrow && v.arrow.dispose) v.arrow.dispose();
  v.label.remove();
}

function removeFighter(name) {
  const v = fighters.get(name);
  if (!v) return;
  disposeFighter(v);
  fighters.delete(name);
}

/**
 * Arena tab switch: drop every fighter mesh, reach ring, aim ray / velocity arrow, label, health bar and floating
 * damage / swing text of the previous arena in the same frame, so nothing from it can linger or freeze.
 */
function clearArenaView() {
  for (const v of fighters.values()) disposeFighter(v);
  fighters.clear();
  for (const g of [layers.rigs, layers.reach, layers.rays, layers.velocity, layers.hitboxes]) emptyLayer(g);
  $('labels').replaceChildren();
  $('flashes').replaceChildren();
  $('team-a').replaceChildren();
  $('team-b').replaceChildren();
  pov.init = false;
  pov.last = null;
}

let shownArena = null; // arena index the scene currently shows
let wantArena = null; // arena the user just clicked; frames of other arenas are ignored until it arrives
let wantTimer = null;
/** The toolbar's Arena select (Arena 01..N): the one arena picker. Rebuilt only when the arena count changes. */
function syncArenaPick(fr) {
  const sel = $('arena-pick');
  const n = Number(fr.arenas) || 0;
  if (sel.dataset.n !== String(n)) {
    sel.dataset.n = String(n);
    sel.replaceChildren(...(n ? Array.from({ length: n }, (_, k) => new Option(`Arena ${String(k + 1).padStart(2, '0')}`, String(k + 1))) : [new Option(fr.mode === 'idle' ? 'Ready' : 'Live', '', true, true)]));
    sel.disabled = n <= 1;
  }
  if (n && document.activeElement !== sel && (wantArena === null || wantArena === fr.arena)) sel.value = String(fr.arena || 1);
}
$('arena-pick').addEventListener('change', () => {
  const n = Number($('arena-pick').value);
  if (n >= 1) selectArena(n);
});

function selectArena(n) {
  wantArena = n;
  clearArenaView(); // immediately, not on the next telemetry frame
  shownArena = n;
  clearTimeout(wantTimer);
  wantTimer = setTimeout(() => {
    wantArena = null; // never wait forever if the server never confirms
  }, 2500);
  return post('/api/watch', { arena: n }).catch((e) => {
    wantArena = null;
    showError(e.message);
  });
}

let center = { x: 0, y: 0, z: 0 };
let builtRadius = null;
let reach = 3;

// ---- 3D view visibility -> frame rate ---------------------------------------------------------------------------------
// The server sends full 3D frames only while some dashboard shows the arena. This page says {"view": "hidden"} while a stage
// panel (Screen Control, 1v1 Match setup, Bot Takeover, Mode Guide) takes the arena's place or the tab is in the background,
// and {"view": "3d"} again when it comes back; meanwhile it gets HUD-only frames (fr.hud) and skips the WebGL render.
let liveWs = null;
let sentView = null;
const STAGE_VIEWS = ['screen-view', 'match-view', 'takeover-view', 'guide-view'];
function view3dShown() {
  return !document.hidden && !STAGE_VIEWS.some((c) => document.body.classList.contains(c));
}
function reportView(force = false) {
  const view = view3dShown() ? '3d' : 'hidden';
  if (!liveWs || liveWs.readyState !== 1 || (view === sentView && !force)) return;
  sentView = view;
  try {
    liveWs.send(JSON.stringify({ view }));
  } catch (_) {
    sentView = null;
  }
}
document.addEventListener('visibilitychange', () => reportView());

let lastFrame = null; // the newest frame shown (live or scrubbed): the X-Ray strips read it
function applyFrame(fr) {
  if (wantArena !== null) {
    if (fr.arena !== wantArena) return; // a late frame of the previous arena must not repopulate the scene
    wantArena = null;
    clearTimeout(wantTimer);
  }
  if (fr.arena !== shownArena) {
    clearArenaView(); // arena changed (tab click in another window, server restart...)
    shownArena = fr.arena;
    center = { x: 0, y: 0, z: 0 };
    dvrArenaChanged();
  }
  updateView(fr);
  reportView();
  if (fr.hud) {
    updateHud(fr); // HUD-only frame: nothing for the (hidden) 3D view; fighters keep their last state
    return;
  }
  dvrRecord(fr); // the last ~90 s for the docked scrubber (every full frame, live or not)
  if (dvr.live) applyScene(fr);
  updateHud(fr);
  renderFeed(fr.reward_feed);
  if (dvr.live) for (const fl of fr.flashes || []) spawnFlash(fl);
}

/** The 3D part of a frame: arena geometry, fighter meshes and the first-person eye. A scrubbed (past) frame goes through here too. */
function applyScene(fr) {
  lastFrame = fr;
  reach = fr.reach || 3;
  if (fr.center) center = fr.center;
  const geoKey = `${fr.radius}|${fr.arena_geo ? `${fr.arena_geo.height}|${fr.arena_geo.layout}` : ''}`;
  if (builtRadius !== geoKey) {
    buildArena(fr.radius, fr.arena_geo || null);
    builtRadius = geoKey;
    syncArenaForm(fr.arena_geo);
  }
  const now = performance.now();
  for (const f of fr.fighters) {
    const v = fighters.get(f.name) || makeFighter(f);
    v.data = f;
    v.seen = now;
    v.target.set(f.x - center.x, f.y - center.y, f.z - center.z);
    if (!v.init) {
      v.pos.copy(v.target);
      v.yaw = f.yaw || 0;
      v.init = true;
    }
    const lmb = !!(f.keys && f.keys.lmb);
    if (lmb && !v.lmb) v.swing = 0; // new attack: start the arm snap + slash arc
    v.lmb = lmb;
  }
  for (const [name, v] of fighters) if (now - v.seen > 3000) removeFighter(name);
  povFrame(fr);
}

// ---- Slow-Motion Highlight Scrubber (docked below the arena view; Orbit and 1st-Person Bot Eye View) -------------------------------
// The page keeps the last ~90 s of the frames it received (LiveBuffer) and detects bookmarks in them: 5+ hit combos, falling-crit
// kills, low-HP clutches and deaths. The docked timeline plays that buffer, or one of the recorded replays (the same detector runs
// over their frames), back at 0.25x / 0.5x / 1x through the very same scene code as the live view. Nothing goes to the server.
const dvr = { buf: new LiveBuffer(), live: true, speed: 1, playing: false, pos: 0, src: 'live', rep: null, last: 0, marksKey: '', uiAt: 0, replays: [] };
const dvrBuf = () => (dvr.src === 'live' ? dvr.buf : dvr.rep);
function dvrRecord(fr) {
  if (!fr.replay) dvr.buf.push(performance.now(), fr);
}
function dvrArenaChanged() {
  dvr.buf.clear();
  dvr.marksKey = '';
  if (dvr.src === 'live' && !dvr.live) dvrGoLive(false);
}
function dvrSpeedUi() {
  const b = $('dvr-speed');
  const t = `${dvr.speed}x`;
  if (b.textContent !== t) b.textContent = t;
  b.dataset.rate = String(dvr.speed); // data-rate, never data-speed: that attribute belongs to the server Speed buttons
  b.setAttribute('aria-label', `Playback speed ${t} (click for ${nextSpeed(dvr.speed)}x)`);
}
function dvrGoLive(redraw = true) {
  const wasScrub = !dvr.live;
  dvr.live = true;
  dvr.playing = false;
  if (dvr.src !== 'live') {
    dvr.src = 'live';
    dvr.rep = null;
    $('dvr-source').value = 'live';
    clearArenaView();
  }
  document.body.classList.remove('dvr-scrub');
  if (wasScrub && redraw) {
    const f = dvr.buf.frames[dvr.buf.frames.length - 1];
    if (f) {
      applyScene(f.fr);
      renderTeams(f.fr);
    }
  }
  dvr.marksKey = '';
  dvrSync();
}
/** Jump the playhead to pos (ms on the buffer's clock); `play` keeps it running at the chosen speed. Reaching the live edge = LIVE. */
function dvrSeek(pos, play = false) {
  const b = dvrBuf();
  if (!b || !b.frames.length) return;
  const start = b.frames[0].t;
  const end = b.frames[b.frames.length - 1].t;
  dvr.pos = clamp(pos, start, end);
  if (dvr.src === 'live' && dvr.pos >= end - 1) {
    dvrGoLive();
    return;
  }
  if (dvr.live) {
    dvr.live = false;
    document.body.classList.add('dvr-scrub');
  }
  dvr.playing = !!play;
  dvr.last = performance.now();
  dvrSync(); // the pill / icon / time follow at once, not at the next 250 ms refresh
  dvrShow();
  dvrSync();
}
function dvrShow() {
  const b = dvrBuf();
  if (!b || !b.frames.length) return;
  const f = b.frames[b.indexAt(dvr.pos)];
  applyScene(f.fr);
  renderTeams(f.fr);
}
function dvrSetSpeed(v) {
  dvr.speed = speedOf(v);
  dvrSpeedUi();
}
function dvrSync() {
  const b = dvrBuf();
  const n = b ? b.frames.length : 0;
  const start = n ? b.frames[0].t : 0;
  const end = n ? b.frames[n - 1].t : 0;
  const span = Math.max(1, end - start);
  const live = dvr.live;
  // one model for the pill, the play / pause icon and the time: they can never disagree
  const st = dvrStatus({ live, playing: dvr.playing, src: dvr.src, pos: dvr.pos, start, end });
  const pill = $('dvr-live');
  pill.classList.toggle('on', live);
  pill.dataset.tone = st.tone;
  pill.setAttribute('aria-pressed', String(live));
  pill.title = live ? 'Watching live' : 'Back to the live view';
  if ($('dvr-state').textContent !== st.pill) $('dvr-state').textContent = st.pill;
  const play = $('dvr-play');
  if (play.textContent !== st.icon) play.textContent = st.icon;
  play.title = st.iconLabel;
  play.setAttribute('aria-label', st.iconLabel);
  $('dvr-scrub').value = String(live ? 1000 : Math.round(((dvr.pos - start) / span) * 1000));
  $('dvr').classList.toggle('scrub', !live);
  if ($('dvr-time').textContent !== st.time) $('dvr-time').textContent = st.time;
  dvrSpeedUi();
  document.body.dataset.dvrSpeed = String(dvr.speed);
  dvrMarks();
}
function dvrMarks() {
  const b = dvrBuf();
  const n = b ? b.frames.length : 0;
  const box = $('dvr-marks');
  if (!n) {
    if (box.childElementCount) box.replaceChildren();
    return;
  }
  const start = b.frames[0].t;
  const end = b.frames[n - 1].t;
  const span = Math.max(1, end - start);
  const evs = b.events.filter((e) => e.t >= start - 1000);
  const key = `${dvr.src}|${Math.round(start / 400)}|${Math.round(end / 400)}|${evs.map((e) => `${e.id}:${e.hits || 0}`).join(',')}`;
  if (key === dvr.marksKey) return;
  dvr.marksKey = key;
  box.innerHTML = evs.map((e) => {
    const k = DVR_KINDS[e.kind] || { label: e.kind, tone: 'combo' };
    const left = clamp(((e.t - start) / span) * 100, 0, 100);
    const ago = dvr.src === 'live' ? `${Math.max(0, (end - e.t) / 1000).toFixed(0)} s ago` : `at ${((e.t - start) / 1000).toFixed(1)} s`;
    return `<button type="button" class="dvr-mark ${esc(k.tone)}" data-ev="${e.id}" style="left:${left.toFixed(2)}%" title="${esc(`${k.label}: ${e.label || ''} (${e.who || ''}), ${ago}. Click to replay it in slow motion`)}" aria-label="${esc(`${k.label}, ${ago}`)}"></button>`;
  }).join('');
}
async function dvrLoadReplays() {
  try {
    const d = await (await fetch('/api/replays', { cache: 'no-store' })).json();
    dvr.replays = d.replays || [];
  } catch (_) {
    return;
  }
  const sel = $('dvr-source');
  const keep = sel.value;
  sel.replaceChildren(new Option('Live (last 90 s)', 'live'), ...dvr.replays.map((r) => new Option(`Replay: ${r.title || r.id}`, r.id)));
  sel.value = [...sel.options].some((o) => o.value === keep) ? keep : 'live';
}
async function dvrOpenReplay(id) {
  const res = await fetch(`/api/replays/${encodeURIComponent(id)}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`replay ${id}: HTTP ${res.status}`);
  const rep = await res.json();
  if (!rep.frames || !rep.frames.length) throw new Error('that replay has no frames');
  const rf = replayFrames(rep, {});
  const b = new LiveBuffer({ maxFrames: 1e7, maxSpanMs: 1e12, minGapMs: 0 });
  b.frames = rf.frames;
  b.detector.events = rf.events;
  dvr.src = id;
  dvr.rep = b;
  dvr.live = false;
  document.body.classList.add('dvr-scrub');
  clearArenaView();
  dvr.marksKey = '';
  dvrSeek(b.frames[0].t, true);
  document.body.classList.remove('dvr-scrub-hidden');
}
function dvrTick() {
  requestAnimationFrame(dvrTick);
  const now = performance.now();
  if (!dvr.live) {
    const b = dvrBuf();
    if (!b || !b.frames.length) {
      dvrGoLive();
      return;
    }
    const start = b.frames[0].t;
    const end = b.frames[b.frames.length - 1].t;
    if (dvr.pos < start) dvr.pos = start;
    if (dvr.playing) {
      const r = advancePlayhead(dvr.pos, now - dvr.last, dvr.speed, end);
      dvr.pos = r.pos;
      if (r.live) {
        if (dvr.src === 'live') {
          dvrGoLive();
          return;
        }
        dvr.playing = false;
      }
    }
    dvr.last = now;
    dvrShow();
  }
  if (now - dvr.uiAt > 250) {
    dvr.uiAt = now;
    dvrSync();
  }
}
requestAnimationFrame(dvrTick);
$('dvr-live').addEventListener('click', () => dvrGoLive());
$('dvr-scrub').addEventListener('input', () => {
  const b = dvrBuf();
  if (!b || !b.frames.length) return;
  const start = b.frames[0].t;
  const end = b.frames[b.frames.length - 1].t;
  dvrSeek(start + ((end - start) * Number($('dvr-scrub').value)) / 1000, false);
});
$('dvr-play').addEventListener('click', () => {
  const b = dvrBuf();
  if (!b || !b.frames.length) return;
  if (dvr.live) {
    dvrSeek(b.frames[b.frames.length - 1].t - 150, false); // pause the live view where it is
    return;
  }
  if (!dvr.playing && dvr.src !== 'live' && dvr.pos >= b.frames[b.frames.length - 1].t - 1) dvr.pos = b.frames[0].t; // replay it again
  dvr.playing = !dvr.playing;
  dvr.last = performance.now();
  dvrSync();
});
function dvrStep(dir) {
  const b = dvrBuf();
  if (!b || !b.frames.length) return;
  const start = b.frames[0].t;
  const at = dvr.live ? b.frames[b.frames.length - 1].t : dvr.pos;
  const evs = [...b.events].sort((x, y) => x.t - y.t);
  if (dir < 0) {
    const prev = evs.filter((e) => bookmarkJump(e, start) < at - 400).pop();
    dvrSeek(prev ? bookmarkJump(prev, start) : start, true);
  } else {
    const next = evs.find((e) => bookmarkJump(e, start) > at + 400);
    if (next) dvrSeek(bookmarkJump(next, start), true);
    else if (dvr.src === 'live') dvrGoLive();
  }
}
$('dvr-prev').addEventListener('click', () => {
  $('dvr-menu').open = false;
  dvrStep(-1);
});
$('dvr-next').addEventListener('click', () => {
  $('dvr-menu').open = false;
  dvrStep(1);
});
$('dvr-speed').addEventListener('click', () => {
  dvrSetSpeed(nextSpeed(dvr.speed)); // the speed pill cycles 1x -> 0.5x -> 0.25x -> 1x
  const b = dvrBuf();
  if (dvr.live && dvr.speed < 1 && b && b.frames.length > 1) dvrSeek(b.frames[b.frames.length - 1].t - 3000, true); // slow motion of the moment that just happened
  else if (!dvr.live) {
    dvr.playing = true;
    dvr.last = performance.now();
  }
  dvrSync();
});
$('dvr-marks').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-ev]');
  const b = dvrBuf();
  if (!btn || !b || !b.frames.length) return;
  const ev = b.events.find((x) => String(x.id) === btn.dataset.ev);
  if (!ev) return;
  dvrSetSpeed(0.25); // a bookmark replays at 0.25x
  dvrSeek(bookmarkJump(ev, b.frames[0].t), true);
});
$('dvr-menu').addEventListener('toggle', () => {
  if ($('dvr-menu').open) dvrLoadReplays();
});
document.addEventListener('pointerdown', (e) => {
  if ($('dvr-menu').open && !$('dvr-menu').contains(e.target)) $('dvr-menu').open = false; // the menu closes like a menu
});
$('dvr-source').addEventListener('focus', () => dvrLoadReplays());
$('dvr-source').addEventListener('change', async () => {
  const v = $('dvr-source').value;
  $('dvr-menu').open = false;
  if (v === 'live') {
    dvrGoLive();
    return;
  }
  try {
    await dvrOpenReplay(v);
  } catch (err) {
    showError(err.message);
    $('dvr-source').value = dvr.src;
  }
});
dvrSpeedUi();
dvrLoadReplays();

// ---- Theater (the one distraction-free view), the Controls fold (phones) -------------------------------------------------------------------
function setLayoutFlag(cls, on, btnId) {
  document.body.classList.toggle(cls, !!on);
  const b = $(btnId);
  b.setAttribute('aria-pressed', String(!!on));
  b.classList.toggle('on', !!on);
  requestAnimationFrame(() => {
    resize();
    povLayout();
  });
}
/** Theater: the ONE distraction-free view (it replaces the old separate Clean Stage): no KPI cards / controls, no Control Hub drawer,
 *  no reward log; the stage toolbar stays so the camera and the fighter can still be switched. Esc leaves it. */
const setTheater = (on) => {
  if (on && !$('drawer').classList.contains('closed')) setDrawer(false);
  setLayoutFlag('theater', on, 'theater-btn');
};
$('theater-btn').addEventListener('click', () => setTheater(!document.body.classList.contains('theater')));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('.modal:not([hidden])')) return;
  if (document.body.classList.contains('theater')) setTheater(false);
});
// Controls (phones, <= 768 px): Speed / Arenas / Stage / League / Brain / Behavior / Kit fold into one thin bar. Closed by default
// while spectating a running mode, open while idle; the first tap on the toggle wins from then on.
const ctl = { open: null, mode: 'idle' };
function syncControls() {
  const open = ctl.open === null ? ctl.mode === 'idle' : ctl.open;
  document.body.classList.toggle('ctl-open', open);
  const b = $('controls-toggle');
  b.setAttribute('aria-expanded', String(open));
  b.innerHTML = `Controls ${open ? '&#9652;' : '&#9662;'}`;
}
$('controls-toggle').addEventListener('click', () => {
  ctl.open = !document.body.classList.contains('ctl-open');
  syncControls();
  requestAnimationFrame(resize);
});
syncControls();

// ---- League Mix (training bar) and Tale of the Tape ----------------------------------------------------------------------------
let leagueMixOn = false;
function showLeagueMix(on) {
  leagueMixOn = !!on;
  const b = $('league-mix');
  b.setAttribute('aria-pressed', String(leagueMixOn));
  b.classList.toggle('on', leagueMixOn);
  b.textContent = leagueMixOn ? 'Mix: on' : 'Mix';
}
$('league-mix').addEventListener('click', async () => {
  const want = !leagueMixOn;
  showLeagueMix(want);
  try {
    const r = await post('/api/league/mix', { enabled: want });
    showLeagueMix(r.league_mix);
    status('quick-status', r.message, 'ok');
  } catch (e) {
    showLeagueMix(!want);
    showError(e.message);
  }
});
let tapeSeen = 0;
let tapeData = null;
const TAPE_ROWS = [
  ['Elo', (r) => (r.elo === null ? '--' : String(r.elo))],
  ['Hit %', (r) => (r.hit_pct === null ? '--' : `${r.hit_pct}%`)],
  ['Max Combo', (r) => String(r.max_combo)],
  ['Crit %', (r) => (r.crit_pct === null ? '--' : `${r.crit_pct}%`)],
  ['Win Rate', (r) => (r.win_rate === null ? '--' : `${r.win_rate}%`)],
];
function renderTape(t) {
  $('tape-title').textContent = t.title;
  $('tape-sub').textContent = `${t.rounds} round${t.rounds === 1 ? '' : 's'}${t.draws ? ` (${t.draws} draw${t.draws === 1 ? '' : 's'})` : ''}${t.note ? ` | ${t.note}` : ''}${t.final ? '' : ' | still running'}`;
  const [a, b] = t.sides;
  $('tape-h-red').textContent = a.label;
  $('tape-h-blue').textContent = b.label;
  const best = (fn, hi = true) => {
    const x = fn(a);
    const y = fn(b);
    return x === null || y === null || x === y ? '' : (x > y) === hi ? 'a' : 'b';
  };
  const win = { Elo: best((r) => r.elo), 'Hit %': best((r) => r.hit_pct), 'Max Combo': best((r) => r.max_combo), 'Crit %': best((r) => r.crit_pct), 'Win Rate': best((r) => r.win_rate) };
  $('tape-table').querySelector('tbody').innerHTML = TAPE_ROWS.map(([label, fn]) =>
    `<tr><th scope="row">${esc(label)}</th><td class="${win[label] === 'a' ? 'lead' : ''}">${esc(fn(a))}</td><td class="${win[label] === 'b' ? 'lead' : ''}">${esc(fn(b))}</td></tr>`).join('');
  // per-fighter root cause (bot/coach.js tapeDiagnosis) with a 1-click Apply Fix when a tuning mismatch explains it
  const diags = t.sides.filter((r) => r.diag);
  $('tape-diag').hidden = !diags.length;
  $('tape-diag').innerHTML = diags.map((r) => `<div class="td-row" data-side="${esc(r.side)}"><b class="${esc(r.side)}">${esc(r.label)}</b><span>${esc(r.diag.text)}</span>${
    r.diag.fix ? `<button type="button" class="primary tape-fix" data-side="${esc(r.side)}" data-control title="Restores the Best Optimization values behind this result (config/rewards.json / config/settings.json only)">Apply Fix</button>` : ''}</div>`).join('');
}
$('tape-diag').addEventListener('click', async (e) => {
  const b = e.target.closest('.tape-fix');
  if (!b) return;
  b.disabled = true;
  try {
    const r = await post('/api/tape/fix', { side: b.dataset.side });
    b.textContent = 'Applied';
    status('quick-status', r.message, 'ok');
    if (typeof loadTuning === 'function') loadTuning().catch(() => {});
  } catch (err) {
    b.disabled = false;
    status('quick-status', err.message, 'err');
  }
});
function showTape(t) {
  tapeData = t || null;
  $('tape-open').hidden = !tapeData;
  if (tapeData && tapeData.final && tapeData.id !== tapeSeen) {
    tapeSeen = tapeData.id;
    renderTape(tapeData);
    $('tape-dialog').hidden = false; // once, when a match / gauntlet ends; the button reopens it
  }
}
$('tape-open').addEventListener('click', () => {
  if (!tapeData) return;
  renderTape(tapeData);
  $('tape-dialog').hidden = false;
});
$('xray-btn').addEventListener('click', () => setXray(!xrayOn()));

const tmp = new THREE.Vector3();
const lerpAngle = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;
const SWING_S = 0.24;

function updateFighters(dt) {
  const t = performance.now();
  const k = 1 - Math.exp(-dt * 14 * (dvr.live ? 1 : dvr.speed)); // smooth 10 Hz telemetry to 60 fps (slower while scrubbing in slow motion)
  for (const v of fighters.values()) {
    const f = v.data;
    if (!f) continue;
    v.pos.lerp(v.target, k);
    v.yaw = lerpAngle(v.yaw, f.yaw || 0, k);
    const out = !!f.eliminated;
    const hurtBlink = f.hurt && Math.floor(t / 90) % 2 === 0;
    const keys = f.keys || {};

    // flash white on hurtTime, fade everything when eliminated
    for (const e of v.mats) {
      e.m.color.setHex(hurtBlink ? C.hurt : e.base);
      e.m.opacity = out ? 0.15 : e.opacity;
    }

    // movement: stride from horizontal speed, torso lean while sprinting
    const speedBps = Math.hypot(f.vx || 0, f.vz || 0) * 20; // blocks per second
    const sprinting = !!keys.sprint || speedBps > 5.4;
    const amp = clamp(speedBps / 5, 0, 1) * 0.95;
    v.phase += dt * (2.5 + speedBps * 1.5);
    const air = Math.abs(f.vy || 0) > 0.12;
    const stride = Math.sin(v.phase) * amp;
    v.legR.rotation.x = air ? 0.5 : stride;
    v.legL.rotation.x = air ? -0.3 : -stride;
    v.lean += ((sprinting && speedBps > 1 ? 0.3 : speedBps > 0.5 ? 0.08 : 0) - v.lean) * k;
    v.torso.rotation.x = -v.lean; // negative = top of the body moves forward (-Z)

    // head: yaw follows the rig, pitch is the look pitch (cancel the torso lean)
    v.head.rotation.set((f.pitch || 0) + v.lean, 0, 0);

    // arms: counter-swing while walking, snap forward on attack
    let main = -0.15 - stride * 0.6;
    if (v.swing < 1) {
      v.swing = Math.min(1, v.swing + dt / SWING_S);
      main = 2.3 * Math.sin(v.swing * Math.PI) + (1 - v.swing) * -0.2;
    }
    v.armR.rotation.x = main;
    const blocking = !!f.blocking || !!keys.rmb && f.item !== 'bow';
    v.shield += ((blocking ? 1 : 0) - v.shield) * clamp(dt * 14, 0, 1);
    v.armL.rotation.x = stride * 0.6 * (1 - v.shield) + 1.25 * v.shield;
    v.shieldG.visible = v.shield > 0.15 && !out;
    v.shieldG.rotation.z = t / 2500;
    v.shieldG.scale.setScalar(0.6 + 0.4 * v.shield);
    const slash = v.slash;
    slash.visible = v.swing < 1 && !out;
    if (slash.visible) {
      v.slashGeo.setDrawRange(0, Math.max(2, Math.floor(clamp(v.swing / 0.7, 0, 1) * slashPts.length)));
      const e = v.mats.find((m) => m.m === slash.material);
      if (!hurtBlink) slash.material.opacity = (1 - v.swing) * 0.95;
      if (e) e.opacity = 0;
    }
    const heldKey = f.item === 'axe' ? 'axe' : f.item === 'bow' ? 'bow' : !f.item || f.item === 'sword' ? 'sword' : 'item';
    for (const [name, w] of Object.entries(v.weapons)) w.visible = name === heldKey;

    // placement
    v.rig.position.set(v.pos.x, v.pos.y, v.pos.z);
    v.rig.rotation.y = v.yaw;
    v.halo.visible = v.halo2.visible = !out;
    v.box.position.set(v.pos.x, v.pos.y + 0.9, v.pos.z);
    v.ring.position.set(v.pos.x, v.pos.y + 0.02, v.pos.z);
    v.ring.scale.setScalar(reach);
    v.ring.visible = !out;

    // eye-level ray, green on hitbox lock
    const eye = tmp.set(v.pos.x, v.pos.y + EYE, v.pos.z);
    const d = f.dir || { x: 0, y: 0, z: -1 };
    const p = v.rayGeo.attributes.position;
    p.setXYZ(0, eye.x, eye.y, eye.z);
    p.setXYZ(1, eye.x + d.x * reach, eye.y + d.y * reach, eye.z + d.z * reach);
    p.needsUpdate = true;
    const re = v.mats.find((m) => m.m === v.rayMat);
    re.base = f.rayHit ? C.ray : v.pal.body;
    re.opacity = f.rayHit ? 1 : 0.45;
    v.ray.visible = !out;

    // velocity / knockback arrow
    const vel = new THREE.Vector3(f.vx || 0, f.vy || 0, f.vz || 0);
    const speed = vel.length();
    v.arrow.visible = !out && speed > 0.03;
    if (v.arrow.visible) {
      v.arrow.position.set(v.pos.x, v.pos.y + 0.9, v.pos.z);
      v.arrow.setDirection(vel.normalize());
      v.arrow.setLength(Math.min(4, 0.4 + speed * 8), 0.25, 0.15);
    }

    const item = BADGE[f.item] || '';
    v.label.className = `label ${f.team === 'TeamA' ? 'a' : 'b'}${out ? ' out' : ''}`;
    v.label.innerHTML = `${esc(f.name)}${f.hp !== null && f.hp !== undefined ? ` ${Math.ceil(f.hp)}` : ''}${item ? `<span class="badge">[${esc(item)}${f.blocking ? '+SHIELD' : ''}]</span>` : f.blocking ? '<span class="badge">[SHIELD]</span>' : ''}`;
    placeLabel(v.label, v.pos, 2.25);
  }
}

function project(pos, dy) {
  const s = tmp.set(pos.x, pos.y + dy, pos.z).project(camera);
  return { x: (s.x * 0.5 + 0.5) * view.clientWidth, y: (-s.y * 0.5 + 0.5) * view.clientHeight, behind: s.z > 1 };
}
function placeLabel(el, pos, dy) {
  const s = project(pos, dy);
  el.style.display = showLabels && !s.behind ? 'block' : 'none';
  el.style.left = `${s.x}px`;
  el.style.top = `${s.y}px`;
}
function spawnFlash(fl) {
  const v = fighters.get(fl.name);
  if (!v || !showLabels) return;
  const el = document.createElement('div');
  el.className = `flash ${fl.delta >= 0 ? 'pos' : 'neg'}`;
  el.textContent = `${fl.delta >= 0 ? '+' : ''}${Number(fl.delta).toFixed(1)} ${fl.label}`;
  const s = project(v.pos, 2.7);
  el.style.left = `${s.x + (Math.random() * 40 - 20)}px`;
  el.style.top = `${s.y}px`;
  $('flashes').appendChild(el);
  setTimeout(() => el.remove(), 1300);
}

// ---- camera presets + layer toggles ---------------------------------------------------------
let camMode = 'follow';
function setCam(mode) {
  camMode = mode;
  document.querySelectorAll('[data-cam]').forEach((b) => b.classList.toggle('on', b.dataset.cam === mode));
  const r = builtRadius || 12;
  if (mode === 'side') {
    camera.position.set(0, 6, r * 2.1);
    controls.target.set(0, 1, 0);
  } else if (mode === 'top') {
    camera.position.set(0, r * 3, 0.01);
    controls.target.set(0, 0, 0);
  }
}
document.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => setCam(b.dataset.cam)));

function followed() {
  return [...fighters.values()].find((v) => v.data && v.data.team === 'TeamA' && !v.data.eliminated) || fighters.values().next().value;
}
function followTarget() {
  const first = followed();
  if (!first) return;
  const goal = new THREE.Vector3(first.pos.x, first.pos.y + 1, first.pos.z);
  const delta = goal.clone().sub(controls.target);
  controls.target.add(delta.multiplyScalar(0.15));
  camera.position.add(delta);
}
// ---- Bot Eye View: 1st-Person POV, Split PiP and the "What the AI sees" HUD (math in /pov.js, perception model in bot/perception.js) ----
const povCam = new THREE.PerspectiveCamera(POV_FOV, 1.6, 0.05, 500);
povCam.rotation.order = 'YXZ'; // yaw about Y, then pitch about X: the mineflayer convention the policy acts in
scene.add(povCam);
const pov = { see: null, mode: 'orbit', eye: null, side: 'red', yaw: 0, pitch: 0, init: false, vig: 0, hit: false, last: null, fighters: [], hudKey: '', rect: null, vw: 0, vh: 0 };

// held-weapon viewmodel (child of the eye camera, only visible during the eye pass)
const vmMat = new THREE.LineBasicMaterial({ color: 0xff4757, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false });
const lineGeo = (pts) => new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(...p)));
const vmGeos = {
  sword: lineGeo([[0, 0, 0.14], [0, 0, -0.62], [-0.09, 0, -0.04], [0.09, 0, -0.04], [0, 0, -0.62], [0.028, 0, -0.5], [0, 0, -0.62], [-0.028, 0, -0.5], [0, 0.03, -0.08], [0, 0.03, -0.56]]),
  axe: lineGeo([[0, 0, 0.14], [0, 0, -0.62], [0, 0, -0.6], [0, 0.17, -0.68], [0, 0.17, -0.68], [0, 0.17, -0.4], [0, 0.17, -0.4], [0, 0, -0.46], [0, 0, -0.6], [0, -0.1, -0.66]]),
  item: new THREE.EdgesGeometry(new THREE.BoxGeometry(0.13, 0.13, 0.13)),
};
const vm = new THREE.Group();
vm.visible = false;
vm.renderOrder = 999;
const vmHold = new THREE.Group();
vm.add(vmHold);
const vmArm = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.1, 0.1, 0.42)), vmMat);
vmArm.position.set(0, -0.02, 0.32);
vmHold.add(vmArm);
const vmWeapons = {};
for (const [k, g] of Object.entries(vmGeos)) {
  vmWeapons[k] = new THREE.LineSegments(g, vmMat);
  vmHold.add(vmWeapons[k]);
}
const vmShield = new THREE.LineLoop(hexGeo, vmMat);
vmShield.position.set(-0.28, -0.04, -0.62);
vmShield.scale.setScalar(0.55);
vm.add(vmShield);
povCam.add(vm);

const eyeVisual = () => {
  const v = pov.eye && fighters.get(pov.eye);
  return v && v.data ? v : null;
};

function setPovMode(mode) {
  pov.mode = povMode(mode);
  document.body.classList.toggle('pov-mode', pov.mode === 'pov');
  document.body.classList.toggle('pip-mode', pov.mode === 'pip');
  document.querySelectorAll('[data-pov-mode]').forEach((b) => {
    const on = b.dataset.povMode === pov.mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const fr = $('pov-frame');
  fr.hidden = pov.mode === 'orbit';
  fr.classList.toggle('pov', pov.mode === 'pov');
  fr.classList.toggle('pip', pov.mode === 'pip');
  controls.enabled = pov.mode !== 'pov'; // the eye camera is not draggable
  pov.init = false;
  pov.hudKey = '';
  povSyncBoxes();
  requestAnimationFrame(povLayout);
}

function setPovEye(name, side) {
  if (!name) return;
  pov.eye = name;
  pov.side = side === 'blue' ? 'blue' : 'red';
  pov.init = false;
  pov.vig = 0;
  pov.last = null;
  pov.hudKey = '';
  povSyncBoxes();
  const f = pov.fighters.find((x) => x.name === name);
  if (f) {
    pov.see = frameSee(f, pov.fighters, lastFrame && lastFrame.gate);
    povHud(f);
  }
}

/** Highlight the team box / row / eye button of the bot whose eyes the camera is in. */
function povSyncBoxes() {
  const on = pov.mode !== 'orbit';
  document.querySelectorAll('.team[data-eye]').forEach((b) => b.classList.toggle('eye', on && b.dataset.eye === pov.side));
  document.querySelectorAll('[data-pov-eye]').forEach((b) => {
    const sel = b.dataset.povEye === pov.side;
    b.classList.toggle('on', sel);
    b.setAttribute('aria-pressed', String(sel));
  });
  document.querySelectorAll('#teams .hp[data-name]').forEach((r) => r.classList.toggle('eye', on && r.dataset.name === pov.eye));
  $('pov-eyename').textContent = pov.eye ? `${eyeLabel(pov.eye, pov.side)} · eye ${EYE_HEIGHT}` : '';
  $('pov-frame').dataset.eye = pov.eye || '';
}

/** Per telemetry frame: resolve whose eyes we are in, queue the damage vignette, refresh the eye buttons and the HUD. */
function povFrame(fr) {
  const list = fr.fighters || [];
  pov.fighters = list;
  const f = resolveEye(list, pov.eye, pov.side);
  for (const side of ['red', 'blue']) {
    const b = document.querySelector(`[data-pov-eye="${side}"]`);
    const label = eyeLabel(pickEye(list, side), side);
    if (b && b.textContent !== label) b.textContent = label;
  }
  if (!f) {
    pov.eye = null;
    pov.last = null;
    pov.see = null;
    if (pov.mode !== 'orbit') povHud(null); // "Waiting for match...": no fighters, so nothing to measure
    return;
  }
  if (f.name !== pov.eye) {
    pov.eye = f.name;
    pov.side = f.team === 'TeamB' ? 'blue' : 'red';
    pov.init = false;
    pov.last = null;
    pov.hudKey = '';
    povSyncBoxes();
  }
  if (tookDamage(pov.last, f)) pov.hit = true;
  pov.last = f;
  pov.see = frameSee(f, list, fr.gate); // the HUD numbers come from THIS frame's positions / angles, the same the Orbit view draws
  if (pov.mode !== 'orbit') povHud(f);
}

const RET_POV = { g: 'pov-g', cone: 'povh-cone', reach: 'povh-reach', charge: 'povh-charge', cross: 'povh-cross' };
const RET_TK = { g: 'tke-g', cone: 'tkeh-cone', reach: 'tkeh-reach', charge: 'tkeh-charge', cross: 'tkeh-cross' };

/** The reticle geometry in a w x h view: aim-cone circle, reach ring (shrinks as the enemy gets farther than the reach),
 *  attack-charge ring and the crosshair. Colour comes from the container's data-reticle (green / amber / red). */
function drawReticle(ids, see, w, h) {
  const sc = clamp(h / 420, 0.55, 1);
  $(ids.g).setAttribute('transform', `translate(${(w / 2).toFixed(1)} ${(h / 2).toFixed(1)})`);
  $(ids.cone).setAttribute('r', coneRadiusPx(see ? see.cone : 20, POV_FOV, h).toFixed(1));
  const rr = 17 * sc;
  const reach = $(ids.reach);
  reach.setAttribute('r', rr.toFixed(1));
  const circ = 2 * Math.PI * rr;
  reach.setAttribute('stroke-dasharray', `${(circ * reachFraction(see ? see.dist : 0, see ? see.reach : 3.15)).toFixed(1)} ${circ.toFixed(1)}`);
  const cr = 23 * sc;
  const ch = $(ids.charge);
  ch.setAttribute('r', cr.toFixed(1));
  const ccirc = 2 * Math.PI * cr;
  ch.setAttribute('stroke-dasharray', `${(ccirc * clamp(see && typeof see.charge === 'number' ? see.charge : 0, 0, 1)).toFixed(1)} ${ccirc.toFixed(1)}`);
  $(ids.cross).setAttribute('transform', `scale(${sc.toFixed(2)})`);
}

/** Fill a feature strip (chips + Smart Swing Gate badge + the phone pill); returns the featureStrip() model. Skips the DOM when nothing changed. */
function drawStrip(chipsEl, gateEl, see, hostEl, memo, pillEl = null) {
  const strip = featureStrip(see);
  const pill = pillText(see);
  const key = JSON.stringify([strip.chips.map((c) => c.text), strip.gate.text, strip.reticle, pill]);
  if (key !== memo.key) {
    memo.key = key;
    chipsEl.innerHTML = strip.chips.map((c) => `<span class="pov-chip" data-key="${esc(c.key)}" title="${esc(c.title)}"><i>${esc(c.label)}</i>${esc(c.text)}</span>`).join('');
    gateEl.textContent = strip.gate.text;
    gateEl.dataset.tone = strip.gate.tone;
    gateEl.dataset.gate = strip.gate.gate || '';
    hostEl.dataset.reticle = strip.reticle;
    if (pillEl) {
      pillEl.textContent = pill; // one compact line on phones: distance · yaw error · charge · verdict (live from the frame)
      pillEl.dataset.tone = strip.gate.tone;
    }
  }
  return strip;
}

// ---- Brain X-Ray (rl/xray.py): Win-Confidence meter + the most likely choice of each action head, docked in the strip ----------
const xr = { on: null, memo: { pov: '', tk: '' } };
const phoneMq = window.matchMedia('(max-width: 768px), (max-width: 960px) and (max-height: 520px)');
function xrayOn() {
  if (xr.on === null) {
    const saved = localStorage.getItem('pvprl.xray');
    xr.on = saved === null ? !phoneMq.matches : saved === '1'; // phones: off until you ask for it (the strip stays uncluttered)
  }
  return xr.on;
}
function drawXray(el, xray, side, memoKey) {
  const on = xrayOn();
  el.hidden = !on;
  if (!on) return;
  const v = xrayView(xray, side);
  const key = v ? `${v.win}|${v.heads.map((h) => h.choice + h.pct).join(',')}` : 'none';
  if (xr.memo[memoKey] === key) return;
  xr.memo[memoKey] = key;
  if (!v) {
    el.innerHTML = '<span class="xr-none" title="The policy only streams for the learner bot (Training) and for each brain of a 1v1 Match / server bot">X-Ray: no policy data for this bot</span>';
    return;
  }
  const tone = v.win >= 60 ? 'good' : v.win <= 40 ? 'bad' : 'mid';
  el.innerHTML = `<span class="xr-win" data-tone="${tone}" title="Win-Confidence: the critic's value estimate${v.value === null ? '' : ` (${v.value.toFixed(2)})`} as 0-100 %"><i>Win</i><span class="xr-bar"><u style="width:${v.win}%"></u></span><b>${v.win}%</b></span>` +
    v.heads.map((h) => `<span class="xr-head" data-key="${esc(h.key)}" title="${esc(h.label)}: most likely ${esc(h.choice)} (${h.pct}%)"><i>${esc(h.label)}</i>${esc(h.choice)} <b>${h.pct}%</b></span>`).join('');
}
function setXray(on) {
  xr.on = !!on;
  localStorage.setItem('pvprl.xray', on ? '1' : '0');
  xr.memo = { pov: '', tk: '' };
  $('xray-btn').setAttribute('aria-pressed', String(!!on));
  $('xray-btn').classList.toggle('on', !!on);
  drawXray($('pov-xray'), lastFrame && lastFrame.xray, pov.side, 'pov');
  drawXray($('tk-eye-xray'), lastFrame && lastFrame.xray, 'red', 'tk');
}

/** The reticle, the feature strip and the Smart Swing Gate verdict of the arena POV. */
function povHud(f) {
  const see = f ? pov.see : null;
  const memo = { key: pov.hudKey };
  drawStrip($('pov-chips'), $('pov-gate'), see, $('pov-frame'), memo, $('pov-pill'));
  pov.hudKey = memo.key;
  drawReticle(RET_POV, see, pov.vw || 1, pov.vh || 1);
  drawXray($('pov-xray'), lastFrame && lastFrame.xray, pov.side, 'pov');
}

/** Rectangle of the eye view inside the WebGL canvas (CSS px, top-left origin): the whole canvas for POV, the inset for PiP. */
function povLayout() {
  if (pov.mode === 'orbit') return null;
  const r = $('pov-view').getBoundingClientRect();
  const s = view.getBoundingClientRect();
  pov.stacked = pov.mode === 'pip' && stackedMq.matches; // phones: the inset is a box under the arena, not a corner overlay
  pov.rect = { x: r.left - s.left, y: r.top - s.top, w: Math.max(1, r.width), h: Math.max(1, r.height) };
  pov.vw = pov.rect.w;
  pov.vh = pov.rect.h;
  $('pov-frame').style.setProperty('--pov-top', '8px'); // the camera switch is docked in the stage toolbar above the view
  return pov.rect;
}

/** Smooth the eye yaw / pitch towards the angles the network acted with; fade the damage vignette. Called every animation frame. */
function povUpdate(dt) {
  if (pov.mode === 'orbit') return;
  pov.vig = vignetteStep(pov.vig, dt, pov.hit);
  pov.hit = false;
  $('pov-vignette').style.opacity = pov.vig > 0.004 ? pov.vig.toFixed(3) : '0';
  const v = eyeVisual();
  if (!v) return;
  const f = v.data;
  const ty = f.yaw || 0;
  const tp = clamp(f.pitch || 0, -1.55, 1.55);
  if (!pov.init) {
    pov.yaw = ty;
    pov.pitch = tp;
    pov.init = true;
  } else {
    const k = 1 - Math.exp(-dt * 18);
    pov.yaw = lerpAngle(pov.yaw, ty, k);
    pov.pitch += (tp - pov.pitch) * k;
  }
  // the reach ring on the floor takes the reticle colour and the Smart Swing Gate's reach
  const ringE = v.mats.find((m) => m.m === v.ring.material);
  const see = f.name === pov.eye ? pov.see : null;
  if (ringE && see) {
    ringE.base = parseInt((RETICLE_COLORS[see.reticle] || RETICLE_COLORS.red).slice(1), 16);
    ringE.opacity = 0.9;
    v.ring.scale.setScalar(see.reach || reach);
  }
}

/** Draw the scene from the eye of fighter v into the (x, y, w, h) CSS-pixel rectangle of the canvas (y from the top). */
function drawEye(v, x, y, w, h, inset, dt) {
  const f = v.data;
  povCam.aspect = w / h;
  povCam.updateProjectionMatrix();
  povCam.position.set(v.pos.x, v.pos.y + EYE_HEIGHT, v.pos.z);
  povCam.rotation.set(pov.pitch, pov.yaw, 0);
  // viewmodel pose: swing arc + cooldown dip, held item
  const key = f.item === 'axe' ? 'axe' : !f.item || f.item === 'sword' ? 'sword' : 'item';
  for (const [name, w3] of Object.entries(vmWeapons)) w3.visible = name === key;
  const pose = viewmodelPose(v.swing, f.cooldown ?? 1, key, performance.now() / 1000);
  vmHold.position.set(pose.x, pose.y, pose.z);
  vmHold.rotation.set(pose.rx, pose.ry, pose.rz);
  const pal = v.pal;
  vmMat.color.setHex(pal.accent);
  vmShield.visible = !!(f.blocking || (f.keys && f.keys.rmb && f.item !== 'bow'));
  vm.visible = true;
  const hidden = [v.rig, v.ray, v.arrow].map((o) => [o, o.visible]);
  for (const [o] of hidden) o.visible = false; // never look at your own body
  if (inset) {
    renderer.setScissorTest(true);
    renderer.setViewport(x, sizeH - y - h, w, h);
    renderer.setScissor(x, sizeH - y - h, w, h);
  }
  renderer.render(scene, povCam);
  if (inset) {
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, sizeW, sizeH);
  }
  for (const [o, vis] of hidden) o.visible = vis;
  vm.visible = false;
}

/** The animation-loop render: Orbit = the spectator camera; 1st-Person POV = the eye camera over the whole view; Split PiP = both. */
function renderView(dt) {
  const v = pov.mode === 'orbit' ? null : eyeVisual();
  if (!v) {
    renderer.render(scene, camera);
    return;
  }
  const r = povLayout();
  if (pov.mode === 'pov') {
    drawEye(v, 0, 0, sizeW, sizeH, false, dt);
    return;
  }
  if (r && pov.stacked) {
    // Stacked (phones): the eye view is drawn into a spare corner of the canvas, copied into the box under the arena, and the
    // orbit view then paints over that corner, so the two never overlap on screen.
    const w = Math.min(sizeW, Math.round(r.w));
    const h = Math.min(sizeH, Math.round(r.h));
    drawEye(v, 0, sizeH - h, w, h, true, dt);
    mirrorEye(w, h);
    renderer.render(scene, camera);
    return;
  }
  renderer.render(scene, camera);
  if (r) drawEye(v, r.x, r.y, r.w, r.h, true, dt);
}

/** Copy the eye view just rendered in the canvas' bottom-left w x h CSS-pixel corner into the 2D canvas of the stacked box. */
function mirrorEye(w, h) {
  const cv = $('pov-mirror');
  const dpr = sizeDpr || 1;
  const pw = Math.max(1, Math.round(w * dpr));
  const ph = Math.max(1, Math.round(h * dpr));
  if (cv.width !== pw || cv.height !== ph) {
    cv.width = pw;
    cv.height = ph;
  }
  const g = cv.getContext('2d');
  g.drawImage(renderer.domElement, 0, renderer.domElement.height - ph, pw, ph, 0, 0, pw, ph);
}

document.querySelectorAll('[data-pov-mode]').forEach((b) => b.addEventListener('click', () => setPovMode(b.dataset.povMode)));
document.querySelectorAll('[data-pov-eye]').forEach((b) =>
  b.addEventListener('click', () => {
    const side = b.dataset.povEye;
    setPovEye(pickEye(pov.fighters, side), side);
  }));
$('teams').addEventListener('click', (e) => {
  const box = e.target.closest ? e.target.closest('.team[data-eye]') : null;
  if (!box) return;
  const row = e.target.closest('.hp[data-name]');
  const side = box.dataset.eye;
  const name = row ? row.dataset.name : pickEye(pov.fighters, side);
  if (!name) return;
  setPovEye(name, side);
  if (pov.mode === 'orbit') setPovMode('pov'); // clicking a fighter box locks the camera into that bot's eyes
});
$('teams').addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.team[data-eye]')) {
    e.preventDefault();
    e.target.click();
  }
});
new ResizeObserver(() => povLayout()).observe($('pov-view'));
new ResizeObserver(() => povLayout()).observe($('arenas'));
povReady = true;

document.querySelectorAll('[data-layer]').forEach((cb) => {
  cb.addEventListener('change', () => {
    if (cb.dataset.layer === 'labels') showLabels = cb.checked;
    else layers[cb.dataset.layer].visible = cb.checked;
  });
});

// ---- styled confirmation dialog (replaces window.confirm) ------------------------------------------
function confirmDialog(text, okLabel = 'Confirm', title = 'Are you sure?') {
  const d = $('confirm-dialog');
  $('confirm-input').hidden = true;
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = okLabel;
  return new Promise((resolve) => {
    const done = (v) => {
      d.close();
      resolve(v);
    };
    $('confirm-ok').onclick = () => done(true);
    $('confirm-cancel').onclick = () => done(false);
    d.oncancel = () => resolve(false);
    d.showModal();
    $('confirm-cancel').focus();
  });
}

/** Styled text prompt (replaces window.prompt): resolves to the trimmed text, or null when cancelled. */
function promptDialog(text, value = '', okLabel = 'OK', title = 'Enter a name') {
  const d = $('confirm-dialog');
  const input = $('confirm-input');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = okLabel;
  input.hidden = false;
  input.value = value;
  return new Promise((resolve) => {
    const done = (v) => {
      input.onkeydown = null;
      d.close();
      input.hidden = true;
      resolve(v);
    };
    $('confirm-ok').onclick = () => done(input.value.trim() || null);
    $('confirm-cancel').onclick = () => done(null);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        done(input.value.trim() || null);
      }
    };
    d.oncancel = () => {
      input.hidden = true;
      resolve(null);
    };
    d.showModal();
    input.focus();
    input.select();
  });
}

// ---- API helpers ------------------------------------------------------------------------------
async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
function status(id, text, kind = '') {
  const el = $(id);
  el.textContent = text;
  el.className = `status ${kind}`;
  if (kind === 'err') showError(text);
}

// ---- Plain-English Error Translator banner ------------------------------------------------------
function showError(text, level = 'error') {
  // a save notice is a calm green info banner (role=status), never the red "Something went wrong" alert
  const t = describeNotice(text, level);
  const banner = $('banner');
  banner.className = `banner${t.tone === 'ok' ? ' ok' : t.tone === 'info' ? ' info' : ''}`;
  banner.setAttribute('role', t.tone === 'error' ? 'alert' : 'status');
  $('banner-title').textContent = t.title;
  $('banner-help').textContent = t.help;
  $('banner-raw').textContent = t.raw && t.raw !== t.help ? `details: ${t.raw}` : '';
  banner.hidden = false;
  clearTimeout(showError.timer);
  if (t.tone === 'ok') showError.timer = setTimeout(() => { banner.hidden = true; }, 8000); // good news fades by itself
}
$('banner-close').addEventListener('click', () => {
  $('banner').hidden = true;
});

// ---- top bar HUD -------------------------------------------------------------------------------
const pct = (v) => (v === null || v === undefined ? '--' : `${Math.round(v * 100)}`);
const STAGES = {
  standing_dummy: '1/6 Aim', strafing_dummy: '2/6 Tracking', jump_dummy: '3/6 Jumping', scripted_pvp_bot: '4/6 PvP bot',
  parallel_selfplay: '5/6 1v1', team_selfplay: '6/6 Teams',
};
function gpuText(i) {
  const dev = String(i.gpu_device || (i.gpu === 'CPU' ? 'cpu' : /\(xpu/.test(i.gpu || '') ? 'xpu' : ''));
  const kind = dev.split(':')[0];
  if (!kind) return '--';
  if (kind === 'xpu') return 'Intel Arc XPU';
  if (kind === 'cuda') return /ROCm/.test(i.gpu || '') ? 'AMD ROCm' : 'NVIDIA CUDA';
  if (kind === 'mps') return 'Apple MPS';
  if (kind === 'privateuseone') return 'DirectML';
  return i.gpu_warning ? 'CPU (fallback)' : 'CPU';
}
let lastGpuWarning = null;
/** The live key HUD shows the ONE selected fighter (the toolbar's Red_01 / Blue_01 buttons or a TEAM A / TEAM B box): the same
 *  bot the 1st-Person POV looks through, so the keys and the eye view never show two different fighters. */
function keysFighter() {
  const v = pov.eye && fighters.get(pov.eye);
  if (v && v.data) return v;
  const team = pov.side === 'blue' ? 'TeamB' : 'TeamA';
  const mine = [...fighters.values()].filter((x) => x.data && x.data.team === team).sort((a, b) => (a.data.name < b.data.name ? -1 : 1));
  return mine[0] || followed();
}
function updateKeys(fr) {
  const i = fr.info || {};
  let keys = null;
  let who = '--';
  if (fr.mode === 'screen' && i.keys) {
    keys = i.keys;
    who = 'your keyboard';
  } else {
    const f = keysFighter();
    if (f && f.data && f.data.keys) {
      keys = f.data.keys;
      who = f.data.name;
    }
  }
  document.querySelectorAll('#keys kbd').forEach((k) => k.classList.toggle('down', !!(keys && keys[k.dataset.key])));
  $('keys-who').textContent = who;
}
function updateHud(fr) {
  const i = fr.info || {};
  syncStage(isTraining(fr.mode) ? i.curriculum : null);
  if (isTraining(fr.mode) && i.drills && typeof i.drills.active === 'string') showDrills({ active: i.drills.active, ladder: { enabled: !!i.drills.ladder }, locks: i.drills.locks || {} }, i.drills);
  if (fr.mode === 'screen') {
    if (i.screen) $('screen-state').textContent = `${i.screen}${i.screen_warning ? ` | WARNING: ${i.screen_warning}` : ''}`;
    if (i.screen_binds) showScreenBinds(i.screen_binds);
    const v = i.screen_vision;
    if (v) {
      const lock = v.target_found ? `LOCKED | ${Math.round((v.confidence || 0) * 100)}% | yaw ${v.yaw_offset >= 0 ? '+' : ''}${v.yaw_offset} | ${v.distance} blocks` : v.status;
      $('screen-vision').textContent = `${lock} | ${v.fps}${v.target_fps ? `/${v.target_fps}` : ''} FPS${v.capture ? ` (${v.capture})` : ''}${v.tracking ? ` | ${v.tracking}` : ''}`;
      $('screen-vision').classList.toggle('locked', !!v.target_found);
      const prof = i.screen_profile || {};
      const ms = (x) => (x === null || x === undefined ? '--' : `${x} ms`);
      $('screen-latency').textContent = `react ${prof.reaction_ms || '50'} ms | capture ${ms(v.capture_ms)} | vision ${ms(v.vision_ms)}` +
        (v.own_hp === null || v.own_hp === undefined ? '' : ` | HP ${v.own_hp}`);
    }
    if (i.screen_profile && document.activeElement !== $('screen-profile')) $('screen-profile').value = i.screen_profile.id;
    if (i.screen_roam) $('screen-roam').textContent = roamText(i.screen_roam);
  } else if (document.body.classList.contains('screen-view')) {
    $('screen-state').textContent = 'not running - click Start Screen Control, or focus Minecraft and press F8 / F9';
    $('screen-vision').textContent = 'waiting for Minecraft';
    $('screen-vision').classList.remove('locked');
  }
  screenPreview(fr.mode === 'screen'); // the detector also runs on standby, so the preview shows before F8 / F9
  showMatchHud(fr.mode === 'match' ? i.match : null);
  updateGauntlet(i);
  updateTournament(i);
  const badge = gpuText(i);
  $('gpu').textContent = badge;
  $('pill-hw').classList.toggle('cpu', badge.startsWith('CPU'));
  $('hw-active').textContent = i.gpu ? `Active: ${i.gpu}` : 'Active: -- (shown once the AI brain is running)';
  if (i.gpu_warning && i.gpu_warning !== lastGpuWarning) showError(i.gpu_warning, 'info');
  lastGpuWarning = i.gpu_warning || null;
  $('win').textContent = pct(i.win_rate);
  const examining = fr.mode !== 'idle' && i.gauntlet && i.gauntlet.state === 'running'; // 50-Match Pro Gauntlet
  $('mode').textContent = fr.paused ? 'PAUSED' : fr.mode === 'idle' ? 'READY' : fr.mode === 'screen' ? 'SCREEN' : fr.mode === 'match' ? 'MATCH' : examining ? 'GAUNTLET' : i.deterministic ? 'DUEL' : fr.mode === 'play' ? 'FIGHT' : 'LEARN';
  $('mode').title = fr.mode === 'match' ? '1v1 Match: no training, inference only' : STAGES[i.stage] ? `Learning stage ${STAGES[i.stage]}` : '';
  if (isTraining(fr.mode) && STAGES[i.stage]) $('mode').textContent += ` ${STAGES[i.stage].split(' ')[0]}`;
  $('btn-stop').hidden = fr.mode === 'idle';
  $('btn-duel').textContent = i.deterministic ? 'Train Mode' : 'Duel Mode';
  $('btn-duel').dataset.cmd = i.deterministic ? 'train' : 'duel';
  if (document.activeElement !== $('team-select')) $('team-select').value = String(fr.team_size);
  showKitStyle(fr.kit_style, fr.kit);
  updateHero(fr);
  updateTelemetry(fr);
  updateKeys(fr);
  ctl.mode = fr.mode;
  syncControls();
  showLeagueMix(fr.league_mix);
  showTape(fr.tape);

  syncArenaPick(fr);

  if (!fr.hud && dvr.live) renderTeams(fr);
}

/** The TEAM A / TEAM B health boxes of one frame (the live one, or the scrubbed one). */
function renderTeams(fr) {
  for (const [team, el] of [['TeamA', $('team-a')], ['TeamB', $('team-b')]]) {
    el.innerHTML = fr.fighters
      .filter((f) => f.team === team)
      .map((f) => {
        const hp = f.hp === null || f.hp === undefined ? 20 : f.hp;
        return `<div class="hp${f.eliminated ? ' out' : ''}${pov.mode !== 'orbit' && f.name === pov.eye ? ' eye' : ''}" data-name="${esc(f.name)}"><span class="name" title="${esc(f.name)}">${esc(f.name)}</span>
          <div><div class="bar"><i style="width:${(hp / 20) * 100}%"></i></div>
          <div class="cd" style="width:${Math.round((f.cooldown ?? 1) * 100)}%"></div></div>
          <span class="num">${f.hp === null || f.hp === undefined ? '?' : hp.toFixed(1)}</span></div>`;
      })
      .join('');
  }
}

// ---- Simple / Advanced mode (persisted) ---------------------------------------------------------------------
let uiMode = localStorage.getItem('pvprl.ui') === 'advanced' ? 'advanced' : 'simple';
function setUiMode(mode) {
  uiMode = mode === 'advanced' ? 'advanced' : 'simple';
  localStorage.setItem('pvprl.ui', uiMode);
  document.body.dataset.ui = uiMode;
  if (uiMode === 'simple') {
    if (document.querySelector('[data-tab].on.adv')) showDrawerTab('brains'); // Advanced-only tabs are not available in Simple mode
  }
  refreshGuide();
  requestAnimationFrame(resize); // the hero row height can change
}
document.querySelectorAll('[data-ui]').forEach((b) => b.addEventListener('click', () => setUiMode(b.dataset.ui)));
setUiMode(uiMode);

// ---- hero KPIs, quick controls -----------------------------------------------------------------------------------
let run = { mode: 'idle', paused: false };
/** Live PaperMC tick time: "1.9 ms MSPT" ("~4.1 ms MSPT" when estimated from the measured TPS), '' when unknown. */
const msptText = (pace) => (Number.isFinite(pace.mspt) ? `${pace.mspt_source === 'estimate' ? '~' : ''}${pace.mspt.toFixed(1)} ms MSPT` : '');
/** "18.8x real time · 20x 376/400 TPS · 1.9 ms MSPT": measured multiple of real time (Python's steps/s per learner bot, else
 *  the step loop's own measurement), the local server's current / target tick rate and its live ms per tick. */
function speedText(sps, bots, speed, pace) {
  const real = sps ? sps / (20 * bots) : pace.speed_x || null;
  const tps = pace.tps || 20;
  const preset = speed === 'max' ? `Max ${tps} TPS` : Number(speed) === 20 ? `20x ${tps}/${pace.target_tps || 400} TPS` : `${speed || 1}x ${tps} TPS`;
  const ms = msptText(pace);
  return `${real ? `${real.toFixed(1)}x real time · ${preset}` : `preset ${preset}`}${ms ? ` · ${ms}` : ''}`;
}
function updateHero(fr) {
  const i = fr.info || {};
  const hit = fr.hit || {};
  $('kpi-elo').textContent = i.elo !== null && i.elo !== undefined ? Math.round(i.elo) : '--';
  $('kpi-hit').textContent = hit.pct === null || hit.pct === undefined ? '--' : `${Math.round(hit.pct * 100)}%`;
  $('kpi-hit-sub').textContent = hit.swings
    ? `${hit.hits}/${hit.swings} swings${hit.per_min !== null && hit.per_min !== undefined ? ` · ${hit.per_min} hits/min` : ''}, last 60 s`
    : 'last 60 s';
  $('kpi-sps').textContent = i.sps ? Math.round(i.sps) : '--';
  const bots = Math.max(1, (fr.active_arenas || 0) * (fr.team_size || 1)); // learner bots; real time = 20 steps/s each
  $('kpi-speed').textContent = speedText(i.sps, bots, fr.speed, i.pacer || {});
  $('kpi-arenas').textContent = `${fr.active_arenas ?? 0}/${fr.arenas ?? 0}`;
  run = { mode: fr.mode, paused: !!fr.paused };
  $('btn-run').textContent = fr.mode === 'idle' ? 'Start' : fr.paused ? 'Resume' : 'Pause';
  document.querySelectorAll('[data-speed]').forEach((b) => b.classList.toggle('on', b.dataset.speed === String(fr.speed || 1)));
  showAuto(i.optimizer || {});
  syncArenaCount(fr.arenas_setting ?? fr.arenas);
  sample(fr);
}
$('btn-run').addEventListener('click', async () => {
  try {
    if (run.mode === 'idle') await startLearning();
    else status('quick-status', (await post('/api/command', { cmd: run.paused ? 'resume' : 'pause', arg: null })).message || 'ok', 'ok');
  } catch (e) {
    status('quick-status', e.message, 'err');
  }
});
document.querySelectorAll('[data-speed]').forEach((b) =>
  b.addEventListener('click', async () => {
    try {
      const v = b.dataset.speed;
      status('quick-status', (await post('/api/speed', { preset: v === 'max' ? 'max' : Number(v) })).message, 'ok');
    } catch (e) {
      status('quick-status', e.message, 'err');
    }
  }),
);
// ---- Arenas: a 1-60 dropdown, - / + steppers and the Auto Arena Optimizer toggle ------------------------------------------
// Picking a number (or - / +) saves it and switches Auto off in one request (POST /api/arenas); Auto switches it back on.
const ARENA_MIN = 1;
const ARENA_MAX = 60;
const clampArenas = (n) => Math.min(ARENA_MAX, Math.max(ARENA_MIN, Math.round(Number(n)) || ARENA_MIN));
let arenaPending = null; // {n, until}: a count just picked; frames still carrying the old count never snap the dropdown back
let arenaTimer = null;
function showAuto(opt) {
  const auto = $('btn-auto-arenas');
  auto.classList.toggle('on', !!opt.enabled);
  auto.setAttribute('aria-pressed', opt.enabled ? 'true' : 'false');
  auto.textContent = opt.enabled && opt.active ? `Auto ${opt.active}` : 'Auto';
}
function showArenaCount(n) {
  const v = clampArenas(n);
  $('arena-select').value = String(v);
  $('arena-dec').disabled = v <= ARENA_MIN;
  $('arena-inc').disabled = v >= ARENA_MAX;
}
function syncArenaCount(n) {
  if (!n) return;
  if (arenaPending && (Date.now() < arenaPending.until || arenaTimer) && Number(n) !== arenaPending.n) return;
  arenaPending = null;
  if (document.activeElement !== $('arena-select')) showArenaCount(n);
}
async function sendArenas(n) {
  try {
    const r = await post('/api/arenas', { n });
    showAuto(r.optimizer || { enabled: false });
    status('quick-status', r.message, 'ok');
  } catch (e) {
    arenaPending = null;
    status('quick-status', e.message, 'err');
  }
}
/** Show `n` at once; send it right away (dropdown) or after 400 ms without another click (- / +, so 5 clicks = 1 resize). */
function pickArenas(n, delay = 0) {
  const v = clampArenas(n);
  showArenaCount(v);
  showAuto({ enabled: false });
  arenaPending = { n: v, until: Date.now() + 5000 };
  clearTimeout(arenaTimer);
  arenaTimer = setTimeout(() => {
    arenaTimer = null;
    if (arenaPending) arenaPending.until = Date.now() + 5000;
    sendArenas(v);
  }, delay);
}
$('arena-select').addEventListener('change', () => pickArenas($('arena-select').value));
$('arena-dec').addEventListener('click', () => pickArenas(Number($('arena-select').value) - 1, 400));
$('arena-inc').addEventListener('click', () => pickArenas(Number($('arena-select').value) + 1, 400));
// ---- Manual Curriculum Stage Selector (hero + Control Hub > Brains): 1/6-6/6 + Auto ---------------------------------
const STAGE_SELECTS = ['stage-select', 'stage-select-hub'];
const STAGE_AUTOS = ['stage-auto', 'stage-auto-hub'];
let stagePending = null; // {stage, auto, until}: a pick just sent; frames still carrying the old stage never snap it back
function showStage(stage, auto) {
  for (const id of STAGE_SELECTS) if (stage && document.activeElement !== $(id)) $(id).value = String(stage);
  for (const id of STAGE_AUTOS) {
    if (auto === null || auto === undefined) continue;
    $(id).classList.toggle('on', !!auto);
    $(id).setAttribute('aria-pressed', auto ? 'true' : 'false');
  }
}
function syncStage(cur) {
  if (!cur || !cur.index) return;
  if (stagePending && Date.now() < stagePending.until && (Number(cur.index) !== stagePending.stage || (stagePending.auto !== null && !!cur.auto !== stagePending.auto))) return;
  stagePending = null;
  showStage(cur.index, cur.auto);
}
async function sendStage(body, statusId) {
  stagePending = { stage: Number(body.stage) || Number($('stage-select').value), auto: body.auto ?? null, until: Date.now() + 8000 };
  showStage(body.stage, body.auto);
  try {
    const r = await post('/api/curriculum/stage', body);
    status(statusId, r.message, 'ok');
  } catch (e) {
    stagePending = null;
    status(statusId, e.message, 'err');
  }
}
STAGE_SELECTS.forEach((id, k) => $(id).addEventListener('change', () => sendStage({ stage: Number($(id).value) }, k ? 'brains-status' : 'quick-status')));
STAGE_AUTOS.forEach((id, k) => $(id).addEventListener('click', () => sendStage({ auto: $(id).getAttribute('aria-pressed') !== 'true' }, k ? 'brains-status' : 'quick-status')));
fetch('/api/curriculum').then((r) => r.json()).then((c) => showStage(c.stage, c.auto)).catch(() => {});
// ---- Micro-skill drills + action-head lock matrix (Control Hub > Brains) ----------------------------------------------
const DRILL_LOCKS = ['move', 'jump', 'sprint', 'attack', 'look', 'shield', 'hotbar'];
let drillPending = 0; // a change just sent: frames / polls never snap the controls back before the save lands
function showDrills(saved, live) {
  if (!saved || Date.now() < drillPending) return;
  if (document.activeElement !== $('drill-select')) $('drill-select').value = saved.active || '';
  $('drill-ladder').classList.toggle('on', !!saved.ladder.enabled);
  $('drill-ladder').setAttribute('aria-pressed', saved.ladder.enabled ? 'true' : 'false');
  for (const k of DRILL_LOCKS) $(`drill-lock-${k}`).checked = !!(saved.locks && saved.locks[k]);
  if (live && live.active) $('drill-note').textContent = `${live.title}: ${live.metric} ${live.value === null ? '-' : Number(live.value).toFixed(1)} (goal ${live.target}) after ${live.steps.toLocaleString()} steps`;
}
async function sendDrills(body) {
  drillPending = Date.now() + 4000;
  try {
    const r = await post('/api/drills', body);
    drillPending = 0;
    showDrills(r.saved, r.live);
    status('brains-status', r.message, 'ok');
  } catch (e) {
    drillPending = 0;
    status('brains-status', e.message, 'err');
  }
}
fetch('/api/drills').then((r) => r.json()).then((d) => {
  const opts = d.drills.map((x) => `<option value="${esc(x.id)}">${esc(x.title)}</option>`).join('');
  $('drill-select').insertAdjacentHTML('beforeend', opts);
  showDrills(d.saved, d.live);
}).catch(() => {});
$('drill-select').addEventListener('change', () => sendDrills({ drill: $('drill-select').value }));
$('drill-ladder').addEventListener('click', () => sendDrills({ ladder: $('drill-ladder').getAttribute('aria-pressed') !== 'true' }));
for (const k of DRILL_LOCKS) $(`drill-lock-${k}`).addEventListener('change', () => sendDrills({ locks: { [k]: $(`drill-lock-${k}`).checked } }));

// ---- 2-column Live Reward & Penalty Feed (bottom HUD) -----------------------------------------------------------------
const signed = (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}`;
let feedKey = '';
function renderFeed(feed) {
  if (!feed) return;
  const key = ['red', 'blue'].map((s) => (feed[s] && feed[s].items.length ? `${feed[s].items[0].id}:${feed[s].items[0].count}` : '-')).join('|');
  if (key === feedKey) return; // nothing new: leave the DOM alone
  feedKey = key;
  for (const side of ['red', 'blue']) {
    const col = feed[side] || { items: [], counts: [] };
    $(`rf-${side}-title`).textContent = `${side === 'red' ? 'TEAM A' : 'TEAM B'}${col.name ? ` · ${col.name}` : ''}`;
    const box = $(`rf-${side}`);
    box.querySelector('.rf-items').innerHTML = col.items.length
      ? col.items.map((it) => `<li title="${esc(`${signed(it.each)} x ${it.count} = ${signed(it.delta)} ${it.reason}`)}"><b class="rf-badge ${it.delta > 0 ? 'good' : 'bad'}">${esc(signed(it.delta))}</b><span class="rf-r">${esc(it.reason)}</span>${it.count > 1 ? `<span class="rf-n">x${it.count}</span>` : ''}</li>`).join('')
      : '<li class="rf-empty">waiting for rewards...</li>';
    box.querySelector('.rf-counts').innerHTML = (col.counts || []).slice(0, 4)
      .map((c) => `<span class="${c.good ? 'good' : 'bad'}" title="${esc(`${c.reason}: ${c.n} times, ${signed(c.total)} in the last 60 s`)}">${esc(c.reason)} <b>${c.n}</b></span>`).join('');
  }
}
const declutter = localStorage.getItem('pvprl.declutter') === '1';
$('rf-declutter').checked = declutter;
document.body.classList.toggle('declutter', declutter);
$('rf-declutter').addEventListener('change', () => {
  document.body.classList.toggle('declutter', $('rf-declutter').checked);
  localStorage.setItem('pvprl.declutter', $('rf-declutter').checked ? '1' : '0');
});

$('btn-auto-arenas').addEventListener('click', async () => {
  try {
    const on = $('btn-auto-arenas').getAttribute('aria-pressed') !== 'true';
    const r = await post('/api/arenas/auto', { enabled: on });
    if (r.optimizer) showAuto(r.optimizer);
    status('quick-status', r.message, 'ok');
  } catch (err) {
    status('quick-status', err.message, 'err');
  }
});
/** The plain kit of the KIT selector ("style:<id>" options are 1-click style presets, not kits). */
const kitValue = () => {
  const v = $('kit-select').value;
  if (!v.startsWith('style:')) return v;
  const o = KIT_STYLE_KITS[v.slice(6)];
  return o || 'sword';
};
const KIT_STYLE_KITS = { sword_classic: 'sword', axe_shield: 'axe_shield', mace_wind: 'mace', potpvp: 'potpvp' };
const KIT_STYLE_LABELS = { sword_classic: 'Sword Classic', axe_shield: 'Axe & Shield', mace_wind: 'Mace + Wind Charge', potpvp: 'PotPvP' };
/**
 * KIT sync, both directions: the server's `kit_style` (bot/pro_presets.js activeKitStyle of the saved values) is the one source of
 * truth for the top-bar KIT selector AND the Tuning panel's active kit badge + highlighted Pro Kit & Balance button. Applying a
 * style from either place saves the values; the next frame / loadTuning then shows it in both.
 */
const kitSync = { style: null, kit: null };
function showKitStyle(ks, kit) {
  const style = ks && ks.id ? ks : null;
  if (kit) kitSync.kit = kit;
  kitSync.style = style;
  const sel = $('kit-select');
  if (document.activeElement !== sel) {
    const plain = Object.keys(KITS).includes(kitSync.kit) ? kitSync.kit : 'sword';
    const want = style ? `style:${style.id}` : plain;
    if (sel.value !== want) sel.value = want;
  }
  const badge = $('kit-badge');
  if (badge) {
    const text = style ? `Active kit: ${KIT_STYLE_LABELS[style.id] || style.id}` : `Kit: ${KITS[kitSync.kit] || kitSync.kit || '--'} (custom tuning)`;
    if (badge.textContent !== text) badge.textContent = text;
    badge.dataset.state = style ? 'style' : 'custom';
  }
  document.querySelectorAll('#pro-presets [data-id]').forEach((b) => {
    const on = !!(style && b.dataset.id === style.preset);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}
$('kit-select').addEventListener('change', async () => {
  const sel = $('kit-select');
  const v = sel.value;
  try {
    if (v.startsWith('style:')) {
      // 1.21.11 style preset: kit + hotbar loadout + reward weights + combat values in one save (POST /api/tuning/pro)
      const id = v.slice(6);
      const label = sel.selectedOptions[0].textContent;
      if (!(await confirmDialog(`${label} sets the kit (hotbar loadout), the reward weights and the combat values together and saves them; your brain is not changed. Your current reward values are replaced by the style's.`, `Apply ${label}`, `Apply ${label}?`))) {
        showKitStyle(kitSync.style, kitSync.kit); // cancelled: back to what is really active
        return;
      }
      const r = await post('/api/tuning/pro', { id });
      showKitStyle({ id, preset: null }, KIT_STYLE_KITS[id] || 'sword');
      if (typeof loadTuning === 'function') await loadTuning(); // the Tuning badge + Pro Kit button light up from the saved values
      status('quick-status', `${label} applied: kit, rewards and combat saved (from the next round)`, 'ok');
      return r;
    }
    const r = await post('/api/combat', { 'kit.preset': v }); // saved to config/settings.json, applied live, trainer told
    adoptSaved('combat', r.values || {});
    showKitStyle(null, v);
    status('quick-status', `Kit set to ${KITS[v] || v} (from the next round)`, 'ok');
  } catch (e) {
    status('quick-status', e.message, 'err');
  }
});


// ---- Advanced: telemetry + rolling charts ---------------------------------------------------------------------------
const mbText = (mb) => (mb === null || mb === undefined ? '--' : mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);
const rbNum = (v) => (v === null || v === undefined ? '--' : (v > 0 ? '+' : '') + v.toFixed(2));
function updateRewardBreakdown(i) {
  const rb = i.reward_breakdown;
  $('rb-n').textContent = rb ? rb.episodes : 0;
  document.querySelectorAll('#reward-breakdown [data-rb]').forEach((row) => {
    const t = rb && rb.terms && rb.terms[row.dataset.rb];
    for (const [cls, v] of [['ep', t && t.episode], ['lv', t && t.live]]) {
      const cell = row.querySelector('.' + cls);
      cell.textContent = rbNum(t ? v : null);
      cell.className = cls + (v > 0 ? ' pos' : v < 0 ? ' neg' : '');
    }
  });
}
const pctText = (v) => (v === null || v === undefined ? '--' : `${Math.round(v)}%`);
let leagueSig = '';
function updateLeague(i) {
  const rows = (i.league && i.league.rows) || null;
  const sig = JSON.stringify(rows);
  if (sig === leagueSig) return;
  leagueSig = sig;
  const body = $('league-table').tBodies[0];
  if (!rows) {
    body.innerHTML = '<tr><td colspan="6" class="dim">Starts with self-play in LEARN 6/6 (settings: league)</td></tr>';
    return;
  }
  const order = { self: 0, checkpoint: 1, archetype: 2 };
  const list = [...rows].sort((a, b) => order[a.kind] - order[b.kind] || (a.elo || 0) - (b.elo || 0));
  body.innerHTML = list
    .map((r) => {
      const cls = (v) => (v === null || v === undefined ? '' : v >= 60 ? ' pos' : v < 40 ? ' neg' : '');
      const name = r.kind === 'checkpoint' ? `Checkpoint ${r.elo} Elo` : r.label;
      return `<tr title="${esc(r.id)}: ${r.wins}W ${r.losses}L ${r.draws}D"><td>${esc(name)}</td><td>${r.games}</td>` +
        `<td class="${cls(r.live_win_pct).trim()}">${pctText(r.live_win_pct)}</td><td class="${cls(r.win_pct).trim()}">${pctText(r.win_pct)}</td>` +
        `<td>${pctText(r.pick_pct)}</td><td>${r.arenas || ''}</td></tr>`;
    })
    .join('');
}
let stabilitySig = '';
/** Telemetry > Training Stability (info.stability from the trainer / the benchmark): LR, target KL, last_good, rollbacks. */
function updateStability(i) {
  const st = i.stability || null;
  const sig = JSON.stringify(st);
  if (sig === stabilitySig) return;
  stabilitySig = sig;
  const num = (v, d = 3) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '--' : Number(v).toFixed(d));
  const steps = (v) => (v === null || v === undefined ? '--' : `${Math.round(Number(v) / 1000)}k`);
  const lg = st && st.last_good;
  const bench = st && st.last_benchmark;
  const rb = st && st.last_rollback;
  const text = {
    lr: st ? `${st.lr ? Number(st.lr).toExponential(2) : '--'} (x${num(st.lr_scale, 3)})` : '--',
    ppo: st ? `${num(st.target_kl, 2)} / ${num(st.ent_coef, 4)} (floor ${num(st.min_ent_coef, 3)})` : '--',
    last_good: lg ? `${steps(lg.steps)} steps · ${num(lg.win_pct, 0)}% win · ${num(lg.composite, 3)}` : 'none yet',
    benchmark: bench ? `${bench.verdict === 'rollback' ? 'ROLLBACK' : 'ok'} · ${num(bench.win_pct, 0)}% win · ${num(bench.composite, 3)}` +
      (st.next_benchmark_at ? ` · next ${steps(st.next_benchmark_at)}` : '') : (st && st.next_benchmark_at ? `next at ${steps(st.next_benchmark_at)}` : '--'),
    rollbacks: st ? `${st.rollbacks || 0}${rb ? ` · last: ${(rb.reasons || []).join(', ')}` : ''}` : '--',
    sparring: st && st.sparring ? `${st.sparring.pinned || 0} / ${st.sparring.blended || 0} of ${st.sparring.arenas || 0}` : '--',
  };
  document.querySelectorAll('#stability-table [data-st]').forEach((row) => {
    const cell = row.cells[1];
    cell.textContent = text[row.dataset.st] || '--';
    cell.className = row.dataset.st === 'benchmark' && bench && bench.verdict === 'rollback' ? 'neg' : '';
  });
}
// ---- 50-Match Pro Gauntlet (Brains + Telemetry) -------------------------------------------
let gauntletSig = '';
let gauntletSaved = null; // newest saved scorecard of the active brain (GET /api/gauntlet)
const archName = (id) => String(id || '').replace(/^Pro_/, '').replace(/_/g, ' ');
const TIER_CLASS = { 'S+': 'tsp', S: 'ts', A: 'ta', B: 'tb', C: 'tc', D: 'td', F: 'tf' };
const kpiText = (v, unit = '') => (v === null || v === undefined ? '--' : `${v}${unit}`);
function gauntletHtml(live, card) {
  const running = live && live.state === 'running';
  if (!running && !card) return '<p class="hint">No gauntlet run yet for this brain. Run it to get a tier grade (F / D / C / B / A / S / S+).</p>';
  let html = '';
  if (running) {
    const p = live.total ? Math.round((100 * live.done) / live.total) : 0;
    html += `<div class="g-run"><b>Running: ${esc(live.brain)}</b> ${live.done} / ${live.total} rounds - ${Math.round(live.elapsed_s || 0)} s</div>` +
      `<div class="g-bar" role="progressbar" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100"><i style="width:${p}%"></i></div>` +
      '<table class="rbreak g-arch"><thead><tr><th>Archetype</th><th>Played</th><th>W-L-D</th></tr></thead><tbody>' +
      (live.rows || []).map((r) => `<tr><td>${esc(archName(r.archetype))}</td><td>${r.played} / ${r.target}</td><td>${r.wins}-${r.losses}-${r.draws}</td></tr>`).join('') +
      '</tbody></table>';
    return html;
  }
  const c = card;
  const when = c.at ? new Date(c.at).toLocaleString() : '';
  html += `<div class="g-top"><span class="g-tier ${TIER_CLASS[c.tier] || 'tf'}" title="Tier by overall win %: F < 20, D 20-35, C 35-50, B 50-65, A 65-80, S 80-92, S+ >= 92 with >= 90 % cooldown accuracy">${esc(c.tier)}</span>` +
    `<div><b>${Math.round(c.win_pct)}% wins</b> ${c.wins}-${c.losses}-${c.draws} in ${c.matches} matches` +
    `<br><small>${esc(c.brain)} - Elo ${c.elo === null || c.elo === undefined ? '--' : Math.round(c.elo)} - ${esc(when)}${c.kit ? ` - kit ${esc(c.kit)}` : ''}</small></div></div>` +
    '<table class="rbreak g-arch"><thead><tr><th>Archetype</th><th>W-L-D</th><th>Win</th></tr></thead><tbody>' +
    Object.entries(c.per_archetype || {}).map(([id, r]) => {
      const cls = r.win_pct === null ? '' : r.win_pct >= 60 ? 'pos' : r.win_pct < 40 ? 'neg' : '';
      return `<tr><td>${esc(archName(id))}</td><td>${r.wins}-${r.losses}-${r.draws}</td><td class="${cls}">${pctText(r.win_pct)}</td></tr>`;
    }).join('') +
    '</tbody></table>' +
    '<dl class="stats g-kpi">' +
    `<dt>Avg combo</dt><dd>${kpiText(c.avg_combo)}</dd>` +
    `<dt>Max combo streak</dt><dd>${kpiText(c.max_combo)}</dd>` +
    `<dt>Falling crit rate</dt><dd>${kpiText(c.falling_crit_pct, '%')}</dd>` +
    `<dt>Damage dealt / taken</dt><dd>${kpiText(c.damage_ratio)}</dd>` +
    `<dt title="Share of swings at >= 0.90 attack charge">Cooldown accuracy</dt><dd class="${(c.cooldown_accuracy_pct ?? 100) >= 90 ? 'pos' : 'neg'}">${kpiText(c.cooldown_accuracy_pct, '%')}</dd>` +
    `<dt title="Shield stuns followed by a landed hit within 1.5 s">Shield-break conversion</dt><dd>${kpiText(c.shield_break_conversion_pct, '%')}</dd>` +
    '</dl>';
  return html;
}
function updateGauntlet(i) {
  const live = i.gauntlet || null;
  const card = live && live.state === 'done' && live.card ? live.card : gauntletSaved;
  const sig = JSON.stringify([live && live.state === 'running' ? live : null, card]);
  if (sig === gauntletSig) return;
  if (gauntletSig && live && live.state === 'done' && live.card && (!gauntletSaved || gauntletSaved.at !== live.card.at)) {
    gauntletSaved = live.card;
    loadBrains().catch(() => {}); // the brain list shows the new tier
  }
  gauntletSig = sig;
  const html = gauntletHtml(live, card);
  document.querySelectorAll('[data-gauntlet] .g-body').forEach((el) => {
    el.innerHTML = html;
  });
  const running = !!(live && live.state === 'running');
  document.querySelectorAll('.btn-gauntlet').forEach((b) => {
    b.disabled = running;
    b.textContent = running ? 'Gauntlet running...' : 'Run 50-Match Pro Gauntlet';
  });
}
async function loadGauntlet() {
  const r = await fetch('/api/gauntlet', { cache: 'no-store' });
  if (!r.ok) return;
  const d = await r.json();
  gauntletSaved = d.history && d.history.length ? d.history[d.history.length - 1] : null;
  gauntletSig = '';
}
function gauntletStatus(text, kind = '') {
  document.querySelectorAll('[data-gauntlet] .g-status').forEach((el) => {
    el.textContent = text;
    el.className = `status g-status ${kind}`;
  });
  if (kind === 'err') showError(text);
}
document.querySelectorAll('.btn-gauntlet').forEach((b) => b.addEventListener('click', async () => {
  gauntletStatus('starting the Pro Gauntlet...');
  try {
    const r = await post('/api/gauntlet/start', { brain: '' });
    gauntletStatus(r.message, 'ok');
  } catch (err) {
    gauntletStatus(err.message, 'err');
  }
}));

// ---------------- 8-Brain Round-Robin Tournament Bracket (Brains; rl/tournament.py) ----------------
const TOURNEY_KIND = { brain: 'brain', peak: 'best_peak', archetype: 'pro', baseline: 'baseline' };
let tourneyMax = 8;
let tourneySig = '';
const tourneyPicked = new Set();
function tourneyBoardHtml(t) {
  if (!t || !t.board) return '<p class="hint">No tournament yet.</p>';
  const state = t.state === 'running' ? `Running: ${t.done} / ${t.pairings} pairings` : t.state === 'stopped' ? 'Stopped' : 'Final standings';
  return `<div class="g-run"><b>${esc(state)}</b> - ${t.rounds_per_pair} round(s) per pairing on ${t.arenas} arena(s), ${Math.round(t.seconds || 0)} s</div>` +
    '<table class="rbreak"><thead><tr><th>#</th><th>Participant</th><th>W</th><th>L</th><th>D</th><th title="Average hits per combo chain">Avg Combo</th><th title="Damage dealt / damage taken">Damage Trade</th></tr></thead><tbody>' +
    t.board.map((r) => `<tr><td>${r.rank}</td><td class="${r.champion ? 'champ' : ''}"><b>${esc(r.label)}</b> <small>${esc(TOURNEY_KIND[r.kind] || r.kind)}</small>` +
      `${r.champion && t.state !== 'running' ? '<span class="champ-badge" title="Tournament champion">CHAMPION</span>' : ''}</td>` +
      `<td>${r.wins}</td><td>${r.losses}</td><td>${r.draws}</td><td>${Number(r.avg_combo || 0).toFixed(2)}</td>` +
      `<td>${r.damage_ratio === null || r.damage_ratio === undefined ? (r.damage_dealt > 0 ? '&infin;' : '--') : Number(r.damage_ratio).toFixed(2)}</td></tr>`).join('') +
    '</tbody></table>';
}
function updateTournament(i) {
  const t = i.tournament || null;
  const sig = JSON.stringify(t);
  if (sig === tourneySig) return;
  tourneySig = sig;
  $('tourney-board').innerHTML = tourneyBoardHtml(t);
  const running = !!(t && t.state === 'running');
  $('tourney-start').disabled = running;
  $('tourney-start').textContent = running ? 'Tournament running...' : 'Start Tournament';
}
function tourneyCount() {
  $('tourney-meta').textContent = `${tourneyPicked.size} / ${tourneyMax} picked - round-robin, deterministic`;
}
async function loadTournament() {
  const r = await fetch('/api/tournament', { cache: 'no-store' });
  if (!r.ok) return;
  const d = await r.json();
  tourneyMax = d.max || 8;
  if (d.rounds_per_pair) $('tourney-rounds').value = d.rounds_per_pair;
  const ids = new Set(d.options.map((o) => o.id));
  [...tourneyPicked].forEach((id) => ids.has(id) || tourneyPicked.delete(id));
  const box = $('tourney-pick');
  box.innerHTML = d.options.map((o) => `<label class="${tourneyPicked.has(o.id) ? 'on' : ''}"><input type="checkbox" value="${esc(o.id)}"${tourneyPicked.has(o.id) ? ' checked' : ''}> ${esc(o.label)} <small>${esc(TOURNEY_KIND[o.kind] || o.kind)}</small></label>`).join('');
  tourneyCount();
  if (d.live) updateTournament({ tournament: d.live });
}
$('tourney-pick').addEventListener('change', (e) => {
  const cb = e.target.closest('input[type=checkbox]');
  if (!cb) return;
  if (cb.checked && tourneyPicked.size >= tourneyMax) {
    cb.checked = false;
    $('tourney-status').textContent = `At most ${tourneyMax} participants.`;
    return;
  }
  if (cb.checked) tourneyPicked.add(cb.value);
  else tourneyPicked.delete(cb.value);
  cb.parentElement.classList.toggle('on', cb.checked);
  tourneyCount();
});
$('tourney-start').addEventListener('click', async () => {
  const st = $('tourney-status');
  st.className = 'status';
  st.textContent = 'starting the tournament...';
  try {
    const r = await post('/api/tournament/start', { participants: [...tourneyPicked], rounds_per_pair: Number($('tourney-rounds').value) || 2 });
    st.textContent = r.message;
    st.className = 'status ok';
  } catch (err) {
    st.textContent = err.message;
    st.className = 'status err';
  }
});

function updateTelemetry(fr) {
  if (uiMode !== 'advanced') return;
  const i = fr.info || {};
  updateRewardBreakdown(i);
  updateLeague(i);
  updateStability(i);
  const sys = fr.sys || {};
  $('t-backend').textContent = i.gpu ? `${gpuText(i)} (${i.gpu_device || '?'})` : '--';
  $('t-dtype').textContent = i.dtype || (i.gpu ? 'float32' : '--');
  $('t-vram').textContent = i.vram_total_mb ? `${mbText(i.vram_used_mb)} / ${mbText(i.vram_total_mb)}` : 'n/a for this backend';
  $('t-ram').textContent = sys.ram_total_mb ? `${mbText(sys.ram_used_mb)} / ${mbText(sys.ram_total_mb)}` : '--';
  $('t-node').textContent = sys.node_rss_mb ? mbText(sys.node_rss_mb) : '--';
  const tps = $('t-tps');
  tps.textContent = sys.tps === null || sys.tps === undefined ? '--' : sys.tps.toFixed(1);
  const pace = i.pacer || {};
  const want = pace.tps || 20; // the rate the pacer asked for
  tps.className = sys.tps === null || sys.tps === undefined ? '' : sys.tps < 0.6 * want ? 'bad' : sys.tps < 0.9 * want ? 'warn' : '';
  $('t-pacer').textContent = pace.tps
    ? `${pace.mode === 'adaptive' ? 'Max (adaptive)' : pace.mode === 'turbo' ? '20x lockstep' : 'fixed'} ${pace.tps}${pace.target_tps && pace.target_tps !== pace.tps ? `/${pace.target_tps}` : ''} TPS | ack ${pace.ack_pct ?? '--'}% | step ${pace.ack_ms ?? '--'} ms${pace.speed_x ? ` | ${pace.speed_x}x real time` : ''}${pace.ticks_per_step ? ` | ${pace.ticks_per_step} ticks/step` : ''}${msptText(pace) ? ` | ${msptText(pace)}` : ''}`
    : '--';
  const opt = i.optimizer || {};
  $('t-optimizer').textContent = opt.enabled
    ? `${opt.active}/${opt.connected} active | EQT ${opt.eqt ?? '--'}${opt.best ? ` (best ${opt.best.eqt} @ ${opt.best.active})` : ''}`
    : 'off (all arenas active)';
  const box = $('workers');
  const list = sys.workers || [];
  if (box.children.length !== list.length) box.replaceChildren(...list.map(() => document.createElement('span')));
  list.forEach((w, k) => {
    const el = box.children[k];
    el.className = w.state;
    el.textContent = `A${String(w.arena).padStart(2, '0')} ${w.state}`;
    el.title = w.age_ms === null ? 'no step yet' : `last step ${Math.round(w.age_ms)} ms ago`;
  });
}

const HISTORY = 120;
const series = { elo: [], sps: [], win: [], hit: [] };
let lastSample = 0;
function sample(fr) {
  const now = Date.now();
  if (now - lastSample < 1000) return;
  lastSample = now;
  const i = fr.info || {};
  const push = (k, v) => {
    if (v === null || v === undefined || Number.isNaN(v)) return;
    series[k].push(v);
    if (series[k].length > HISTORY) series[k].shift();
  };
  push('elo', i.elo);
  push('sps', i.sps);
  push('win', i.win_rate === null || i.win_rate === undefined ? null : i.win_rate * 100);
  push('hit', fr.hit && fr.hit.pct !== null ? fr.hit.pct * 100 : null);
  if (uiMode === 'advanced') drawCharts();
}
function drawCharts() {
  for (const cv of document.querySelectorAll('canvas[data-chart]')) {
    if (!cv.offsetParent) continue; // tab not visible
    const k = cv.dataset.chart;
    const data = series[k];
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(cv.clientWidth * dpr));
    const h = Math.max(1, Math.round(cv.clientHeight * dpr));
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }
    const g = cv.getContext('2d');
    g.clearRect(0, 0, w, h);
    const last = data.length ? data[data.length - 1] : null;
    $(`c-${k}`).textContent = last === null ? '--' : k === 'sps' || k === 'elo' ? String(Math.round(last)) : `${last.toFixed(0)}%`;
    if (data.length < 2) continue;
    let lo = Math.min(...data);
    let hi = Math.max(...data);
    if (k === 'win' || k === 'hit') [lo, hi] = [0, Math.max(100, hi)];
    if (hi - lo < 1e-6) hi = lo + 1;
    g.strokeStyle = '#1e293b';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, h - 0.5);
    g.lineTo(w, h - 0.5);
    g.stroke();
    g.strokeStyle = '#22d3ee';
    g.lineWidth = 1.5 * dpr;
    g.beginPath();
    data.forEach((v, n) => {
      const x = (n / (HISTORY - 1)) * w;
      const y = h - 3 - ((v - lo) / (hi - lo)) * (h - 6);
      if (n === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    });
    g.stroke();
  }
}

// ---- access, views (training / Screen Control / 1v1 Match panels) ---------------------------------------------
let access = { role: 'host', can_control: true, this_pc: true };
let lastNotice = 0;
let wasIdle = null;
let everStarted = false;
/** Training reports its curriculum stage as the mode (scripted, selfplay, ...): anything but idle / play / match / screen is training. */
const isTraining = (mode) => !['idle', 'play', 'match', 'screen'].includes(mode);
let lastViewMode = null;
let screenWanted = null; // null until the first frame: then --mode screen (launch = 'screen') opens the panel directly
let launchSeen = false; // the launcher's view (train / screen / match) is applied once, on the first frame
let matchWanted = false; // the 1v1 Match setup panel is open
let takeoverWanted = false; // the Bot Takeover panel (Virtual Controller) is open

function applyAccess(a) {
  if (!a) return;
  access = a;
  document.body.classList.toggle('spectator', !a.can_control);
  document.body.classList.toggle('thispc', !!a.this_pc);
  $('role').textContent = a.role === 'host' ? (a.this_pc ? 'Host' : 'Host (LAN)') : a.role === 'pin' ? 'Controller' : 'Spectator';
  // top-bar access indicator (desktop and phone): local host / LAN host / Host PIN holder / view-only spectator
  const accessText = a.role === 'host' ? (a.this_pc ? 'Local host' : 'Host (LAN)') : a.role === 'pin' ? 'Host PIN' : 'Spectator';
  $('access-text').textContent = accessText;
  $('pill-access').dataset.role = a.role === 'host' ? (a.this_pc ? 'local' : 'lan') : a.role === 'pin' ? 'pin' : 'spectator';
  $('btn-pin').hidden = a.can_control;
  $('spectator-note').hidden = a.can_control;
  $('btn-share').hidden = !a.this_pc;
  if (a.pin) $('share-pin').textContent = a.pin;
}

let bindsLoaded = 0;
/** Detected Minecraft keybinds (from options.txt, or clean defaults) in the Screen Control panel. */
async function loadScreenBinds() {
  if (Date.now() - bindsLoaded < 4000) return;
  bindsLoaded = Date.now();
  try {
    const r = await fetch('/api/screen/keybinds');
    showScreenBinds(await r.json());
  } catch (_) {
    $('screen-binds-src').textContent = 'Could not read the Minecraft keybinds (defaults W A S D, Space, Ctrl, Shift, mouse buttons are used).';
  }
}
$('screen-profile').addEventListener('change', async (e) => {
  try {
    status('screen-status', (await post('/api/screen/profile', { profile: e.target.value })).message, 'ok');
  } catch (err) {
    status('screen-status', err.message, 'err');
  }
});
$('screen-fps').addEventListener('change', async (e) => {
  try {
    status('screen-status', (await post('/api/screen/fps', { fps: Number(e.target.value) })).message, 'ok');
  } catch (err) {
    status('screen-status', err.message, 'err');
  }
});
/** Screen Control > Roam / Hunter status line (rl/screen_control.py roam_info()). */
function roamText(r) {
  const ms = (x) => (x === null || x === undefined ? '--' : `${x} ms`);
  const state = !r.auto_search ? 'Auto Search off' : r.active ? `ROAMING (${String(r.phase || 'sweep').replace('_', ' ')}) ±${Math.round(r.sweep_deg || 85)}°` : 'ready (starts after 350 ms with nobody on screen)';
  const hits = r.clicks ? ` | hits ${r.hits}/${r.clicks} (${r.hit_pct}%)` : '';
  return `Roam / Hunter: ${state} | ${r.searches || 0} search(es), ${r.stalls || 0} stall jump(s), ${r.turns || 0} wall turn(s) | cancel ${ms(r.cancel_ms)} | startup ${ms(r.startup_ms)} (warm ${ms(r.warm_ms)})${hits} | ${r.static_rejected || 0} static block(s) ignored`;
}
async function screenRoam(key, input) {
  try {
    const r = await post('/api/screen/roam', { [key]: input.checked });
    status('screen-status', r.message, 'ok');
  } catch (err) {
    input.checked = !input.checked;
    status('screen-status', err.message, 'err');
  }
}
$('screen-search').addEventListener('change', (e) => screenRoam('auto_search', e.target));
$('screen-creator').addEventListener('change', (e) => screenRoam('creator_hud', e.target));
$('screen-nameplate').addEventListener('change', async (e) => {
  try {
    const r = await post('/api/screen/target', { require_nameplate: e.target.checked });
    status('screen-status', r.message, 'ok');
  } catch (err) {
    e.target.checked = !e.target.checked;
    status('screen-status', err.message, 'err');
  }
});
// Fix Raw Input in options.txt (POST /api/screen/rawinput/fix -> rl/keybinds.py fix_raw_input): rawMouseInput:false, original backed up
$('screen-rawinput-fix').addEventListener('click', async () => {
  const b = $('screen-rawinput-fix');
  b.disabled = true;
  try {
    const r = await post('/api/screen/rawinput/fix', {});
    status('screen-rawinput-status', r.message, 'ok');
    status('screen-status', r.message, 'ok');
    if (r.raw_mouse_input === false) setTimeout(() => { $('screen-rawinput').hidden = true; }, 4000);
  } catch (err) {
    status('screen-rawinput-status', err.message, 'err');
  } finally {
    b.disabled = false;
  }
});
function showScreenBinds(b) {
  if (typeof b.require_nameplate === 'boolean') $('screen-nameplate').checked = b.require_nameplate;
  if (typeof b.auto_search === 'boolean') $('screen-search').checked = b.auto_search;
  if (typeof b.creator_hud === 'boolean') $('screen-creator').checked = b.creator_hud;
  if (b.profile) $('screen-profile').value = b.profile;
  if (b.fps && document.activeElement !== $('screen-fps')) $('screen-fps').value = String(b.fps);
  $('screen-binds-src').textContent = b.found ? `Keybinds from ${b.path} (mouse sensitivity ${Math.round(b.sensitivity * 200)}%)` : 'Minecraft options.txt not found - using the clean defaults.';
  $('screen-rawinput').hidden = b.raw_mouse_input !== true; // options.txt rawMouseInput:true -> "set Raw Input: OFF" banner
  $('screen-rawinput-fix').hidden = !b.found; // only when an options.txt was found
  const table = $('screen-binds');
  table.textContent = '';
  for (const k of b.keys || []) {
    const tr = table.insertRow();
    tr.insertCell().textContent = k.label;
    const td = tr.insertCell();
    const kbd = document.createElement('kbd');
    kbd.textContent = k.display;
    td.appendChild(kbd);
    if (!k.supported) td.appendChild(document.createTextNode(' (cannot be sent)'));
  }
}
/** Highlights the current mode in the top-bar switch (the only mode switcher): an open panel wins over the running mode. */
function markMode(mode) {
  const on = screenWanted ? 'screen' : matchWanted ? 'match' : isTraining(mode) ? 'train' : mode === 'match' || mode === 'play' ? 'match' : null; // server bots live in 1v1 Match
  document.querySelectorAll('[data-go]').forEach((b) => {
    b.classList.toggle('on', b.dataset.go === on);
    b.setAttribute('aria-pressed', String(b.dataset.go === on));
  });
}
/** Bot Takeover panel on / off: like Screen Control it takes the place of the 3D view (the arena canvas is hidden). */
function setTakeoverView(on) {
  takeoverWanted = on;
  if (on && screenWanted) setScreenView((screenWanted = false));
  if (on && matchWanted) setMatchView(false);
  if (!on) tkReleaseAll();
  if (document.body.classList.contains('takeover-view') === on) return;
  document.body.classList.toggle('takeover-view', on);
  $('takeover-panel').hidden = !on;
  if (on) tkeEnsure(); // the 1st-Person Bot Eye View renders only while this panel is open
  refreshGuide();
  reportView();
  requestAnimationFrame(resize);
}
/** Screen Control panel on / off: it takes the place of the 3D view (the arena canvas is hidden, not covered). */
function setScreenView(on) {
  if (on && matchWanted) setMatchView(false);
  if (on && takeoverWanted) setTakeoverView(false);
  markMode(run.mode);
  if (document.body.classList.contains('screen-view') === on) return;
  document.body.classList.toggle('screen-view', on);
  $('screen-panel').hidden = !on;
  if (on) loadScreenBinds();
  refreshGuide();
  reportView();
  requestAnimationFrame(resize);
}
/** 1v1 Match setup panel on / off: like Screen Control it takes the place of the 3D view until a match starts. */
function setMatchView(on) {
  matchWanted = on;
  if (on && screenWanted) setScreenView((screenWanted = false));
  if (on && takeoverWanted) setTakeoverView(false);
  markMode(run.mode);
  if (document.body.classList.contains('match-view') === on) return;
  document.body.classList.toggle('match-view', on);
  $('match-panel').hidden = !on;
  refreshGuide();
  reportView();
  requestAnimationFrame(resize);
}
// ---- Mode Guide (Simple mode, while idle) -------------------------------------------------------------------------------
// Four read-only cards explaining the modes of the top-bar switch and the KPI numbers. It never starts anything (the top-bar
// switch stays the only mode switcher): pointing at a card lights up that mode's button. It takes the place of the empty 3D
// view while idle in Simple mode; Hide guide keeps it closed until Simple is clicked again. Reads only the DOM and
// localStorage, so it is safe to call from anywhere (also before the first frame).
function refreshGuide() {
  const b = document.body;
  const on = b.dataset.ui === 'simple' && b.classList.contains('idle') && !b.classList.contains('takeover-view') && localStorage.getItem('pvprl.guide') !== 'off';
  if (b.classList.contains('guide-view') === on) return;
  b.classList.toggle('guide-view', on);
  $('guide-panel').hidden = !on;
  if (!on) glowGo(null);
  reportView();
  requestAnimationFrame(resize);
}
function glowGo(which) {
  document.querySelectorAll('#mode-go [data-go]').forEach((btn) => btn.classList.toggle('glow', btn.dataset.go === which));
}
document.querySelectorAll('.mg-card[data-guide]').forEach((c) => {
  for (const ev of ['mouseenter', 'focus']) c.addEventListener(ev, () => glowGo(c.dataset.guide));
  for (const ev of ['mouseleave', 'blur']) c.addEventListener(ev, () => glowGo(null));
});
$('guide-close').addEventListener('click', () => {
  localStorage.setItem('pvprl.guide', 'off');
  refreshGuide();
});
document.querySelectorAll('button[data-ui="simple"]').forEach((btn) => btn.addEventListener('click', () => {
  localStorage.removeItem('pvprl.guide'); // clicking Simple shows the Mode Guide again
  refreshGuide();
}));
// ---- Initialize Starter Brain (models/ has no brain) ---------------------------------------------------------------------
function showStarter(d) {
  const none = !!d && Array.isArray(d.models) && d.models.length === 0;
  $('starter-box').hidden = !none;
  $('brains-starter-box').hidden = !none;
}
document.querySelectorAll('.btn-starter').forEach((btn) => btn.addEventListener('click', async () => {
  const boxes = [...document.querySelectorAll('.starter-status')];
  const say = (text, cls) => boxes.forEach((el) => {
    el.textContent = text;
    el.className = `status starter-status ${cls || ''}`;
  });
  document.querySelectorAll('.btn-starter').forEach((x) => (x.disabled = true));
  say('Creating the starter brain (about 10 s)...');
  try {
    const r = await post('/api/models/starter', {});
    await loadBrains();
    say(r.message, 'ok');
    status('quick-status', r.message, 'ok');
  } catch (err) {
    say(err.message, 'err');
  } finally {
    document.querySelectorAll('.btn-starter').forEach((x) => (x.disabled = false));
  }
}));
// Learn From My Duels (1v1 Match > Server Bot) and the recorded-duel count shown in Brains
let demosState = { enabled: false, files: 0 };
async function loadDemos() {
  const r = await fetch('/api/demos', { cache: 'no-store' });
  if (!r.ok) return;
  demosState = await r.json();
  $('match-learn').checked = !!demosState.enabled;
  $('demos-info').textContent = `Fine-Tune on My Duels: ${demosState.files} recorded duel${demosState.files === 1 ? '' : 's'} in ${demosState.dir || 'replays/human_demos'}/ ` +
    `(Learn From My Duels is ${demosState.enabled ? 'on' : 'off'} - toggle it in 1v1 Match > Server Bot). Clone default_brain first, then use the clone's Fine-Tune on My Duels button.`;
}
// Arena width / height / layout (Control Hub > Tuning > Arena)
const ARENA_ABOUT = {
  flat: 'Flat Standard: wide, high-ceiling tournament duel floor.',
  pillars: 'Pillar / Void Ring-Out: central cover pillars with open ring-out edges, for knockback positioning and pearl recoveries.',
  cover: 'Obstacle Cover: low stone / wood cover that rewards strafe angles and bow / crossbow / wind-charge repositioning.',
  sky: 'High-Ceiling Wind-Charge: a 24-block sky box for vertical wind-charge launches and falling crits.',
};
let arenaFormDirty = false;
function syncArenaForm(geo) {
  if (!geo || arenaFormDirty) return;
  $('arena-layout').value = geo.layout;
  $('arena-width').value = String(geo.width);
  $('arena-height').value = String(geo.height);
  $('arena-about').textContent = `${ARENA_ABOUT[geo.layout] || ''} Now: ${geo.width}x${geo.width} floor, ${geo.height} blocks of headroom.`;
}
for (const id of ['arena-layout', 'arena-width', 'arena-height']) {
  $(id).addEventListener('input', () => {
    arenaFormDirty = true;
    $('arena-about').textContent = ARENA_ABOUT[$('arena-layout').value] || '';
  });
}
$('arena-apply').addEventListener('click', async () => {
  try {
    const d = await post('/api/arena/layout', { layout: $('arena-layout').value, width: Number($('arena-width').value), height: Number($('arena-height').value) });
    arenaFormDirty = false;
    syncArenaForm(d.arena);
    status('arena-status', d.message, 'ok');
  } catch (e) {
    status('arena-status', e.message, 'err');
  }
});
$('match-learn').addEventListener('change', async () => {
  try {
    const d = await post('/api/demos/learn', { enabled: $('match-learn').checked });
    status('match-status', d.message, 'ok');
    demosState = d.demos || demosState;
  } catch (e) {
    $('match-learn').checked = !$('match-learn').checked;
    status('match-status', e.message, 'err');
  }
});
/** No terminal menu and no second mode bar: START.bat / start.sh open the dashboard idle and the top-bar switch (Training /
 *  1v1 Match / Screen Control) is the one place to pick a mode. --mode train starts Training by itself, --mode
 *  screen opens the Screen Control panel, --mode match the 1v1 Match panel. */
function updateView(fr) {
  const idle = fr.mode === 'idle';
  showTakeover(fr.takeover || null);
  if (!launchSeen) {
    launchSeen = true;
    if (fr.launch === 'match' && idle) openMatch();
  }
  $('boot').hidden = fr.server_ready !== false;
  for (const id of ['go-train', 'btn-run']) $(id).disabled = fr.server_ready === false; // a match on another server needs no PaperMC
  if (screenWanted === null) screenWanted = fr.launch === 'screen' || fr.mode === 'screen';
  if (!idle) everStarted = true;
  const kind = isTraining(fr.mode) ? 'train' : fr.mode; // a stage change inside training is not a new mode
  if (kind !== lastViewMode && ['train', 'play', 'match'].includes(kind)) {
    screenWanted = false; // a training / match / fight just started: show the arena
    if (matchWanted && !(kind === 'play' && humanMatch)) setMatchView(false); // vs you: the join line and Server Bot stay in view
  }
  lastViewMode = kind;
  if (fr.mode === 'screen') screenWanted = true;
  setScreenView(!!screenWanted);
  document.body.classList.toggle('idle', idle && !screenWanted && !matchWanted);
  refreshGuide();
  if (idle && wasIdle === false) {
    status('quick-status', 'Stopped. Pick Training, 1v1 Match or Screen Control in the top bar.', 'ok');
    humanMatch = null;
    showJoin(null);
  }
  else if (idle && !everStarted && fr.launch === 'train') status('quick-status', 'Starting the learning cycle...', 'ok');
  wasIdle = idle;
  markMode(fr.mode);
  const n = fr.notice;
  if (n && n.t !== lastNotice) {
    lastNotice = n.t;
    showError(n.text, n.level);
    if (/^Saved /.test(n.text)) {
      setSaveChip(n.text.replace(/^Saved models\/([^/]+)\/ on (\w+): /, 'Saved $1 ($2) - '));
      refreshSaveChip();
    } else if (/^NOT saved/.test(n.text)) setSaveChip(n.text, false);
  }
}
document.querySelectorAll('[data-close]').forEach((b) =>
  b.addEventListener('click', () => {
    $(b.dataset.close).hidden = true;
  }),
);
document.querySelectorAll('.modal').forEach((m) =>
  m.addEventListener('mousedown', (e) => {
    if (e.target === m) m.hidden = true;
  }),
);

// ---- 1v1 Match (no training): server target + Red / Blue Team Brain ---------------------------------------------------
const eloText = (e) => (e === null || e === undefined ? '--' : Math.round(e));
function openMatch() {
  setMatchView(true);
  loadBrains().catch((e) => status('match-status', e.message, 'err'));
  loadDemos().catch(() => {}); // Learn From My Duels (Server Bot)
}
const BASELINES = { standing_dummy: ['standing_dummy (stands still)', 'Baseline: stands still and never swings'], random: ['random (random buttons)', 'Baseline: presses random buttons every tick'] };
let matchData = null;
const brainMeta = (m) => `Elo ${eloText(m.elo)} | ${Number(m.total_steps || 0).toLocaleString()} steps | ${Number(m.episodes || 0).toLocaleString()} rounds`;
function matchSideMeta(side) {
  const d = matchData;
  const v = $(`match-${side}`).value;
  let text = 'Plays its best move every tick';
  if (v === HUMAN) text = 'You, in Minecraft: only the other team\'s AI bot joins and hunts you';
  else if (d && v === '') {
    const m = d.models.find((x) => x.name === d.active);
    text = m ? `Follows the active brain (${m.display_name || m.name}): ${brainMeta(m)}` : 'The active brain is not trained yet';
  } else if (BASELINES[v]) text = BASELINES[v][1];
  else if (d) {
    const m = d.models.find((x) => x.name === v);
    if (m) text = brainMeta(m);
  }
  $(`match-${side}-meta`).textContent = text;
}
/** Red / Blue Team Brain: the active brain, every brain in models/ and the baselines. The server's match_picks are valid
 *  defaults (the saved choice in config/settings.json while it still exists), so neither dropdown is ever blank. */
function fillMatchForm(d) {
  matchData = d;
  const f = $('match-form');
  const activeSaved = d.active_saved ?? d.models.some((m) => m.name === d.active);
  const picks = d.match_picks || {};
  for (const side of ['red', 'blue']) {
    const el = $(`match-${side}`);
    const brains = document.createElement('optgroup');
    brains.label = 'Brains in models/';
    const active = d.models.find((m) => m.name === d.active);
    const follow = new Option(activeSaved ? `Active brain: ${active ? active.display_name || active.name : d.active}` : `Active brain: ${d.active || 'none'} (not trained yet)`, '');
    follow.disabled = !activeSaved;
    brains.append(follow, ...d.models.map((m) => new Option(`${m.display_name || m.name} (Elo ${eloText(m.elo)})${m.name === d.active ? ' - active' : ''}`, m.name)));
    const base = document.createElement('optgroup');
    base.label = 'Built-in baselines';
    base.append(...(d.baselines || Object.keys(BASELINES)).map((b) => new Option(BASELINES[b] ? BASELINES[b][0] : b, b)));
    const you = document.createElement('optgroup');
    you.label = 'You';
    you.append(new Option(HUMAN_LABEL, HUMAN)); // fight the AI yourself in Minecraft
    const want = el.dataset.touched ? el.value : picks[side] ?? (side === 'red' ? '' : 'standing_dummy');
    el.replaceChildren(you, brains, base);
    const ok = (v) => [...el.options].some((o) => o.value === v && !o.disabled);
    el.value = ok(want) ? want : ok(picks[side]) ? picks[side] : side === 'blue' ? 'standing_dummy' : d.models.length ? d.models[0].name : 'random';
    matchSideMeta(side);
  }
  if (!f.dataset.loaded) {
    f.dataset.loaded = '1';
    const saved = d.match || {};
    f.elements.target.value = saved.target === 'server' ? 'server' : 'local';
    if (saved.host) f.elements.host.value = saved.host;
    if (saved.port) f.elements.port.value = saved.port;
    f.elements.team_size.value = String(Math.min(2, Math.max(1, Number(saved.team_size) || 1)));
    const kit = kitValue();
    f.elements.kit.value = kit === 'axe_shield' ? 'axe' : Object.keys(KITS).includes(kit) ? kit : 'utility';
  }
  showMatchTarget();
}
/** The AI brain a "Me (Human Player)" side faces by default: the active brain while it has weights, else the first saved one. */
function matchAiDefault() {
  const d = matchData;
  if (!d) return '';
  const activeSaved = d.active_saved ?? d.models.some((m) => m.name === d.active);
  return activeSaved ? '' : d.models.length ? d.models[0].name : '';
}
function matchBrainName(v) {
  const d = matchData;
  if (!v) return d && d.active ? d.active : 'the active brain';
  const m = d && d.models.find((x) => x.name === v);
  return m ? m.display_name || m.name : v;
}
/** Server Host / IP, Me (Human Player) and the Server Bot block follow the form: the block shows with you on a side or with
 *  Connect to Server; Bot Takeover / username / Auto-Re-Match are for the one 1v1 bot, Auto-Hunt for every bot that hunts you. */
function showMatchTarget() {
  const f = $('match-form');
  const server = f.elements.target.value === 'server';
  $('match-server').hidden = !server;
  const human = humanSide(f.elements.red_brain.value, f.elements.blue_brain.value);
  const one = f.elements.team_size.value !== '2';
  $('match-bot').hidden = !human && !server;
  $('match-bot').classList.toggle('inert', !human);
  for (const el of f.querySelectorAll('#match-drive input, #match-requeue, #match-username')) el.disabled = !human || !one;
  for (const el of f.querySelectorAll('#match-hunt, #match-auth, #match-learn')) el.disabled = !human;
  if (!one && f.elements.auth.value === 'microsoft') f.elements.auth.value = 'offline';
  f.elements.auth.querySelector('option[value="microsoft"]').disabled = !one;
  $('match-bot-sub').textContent = human ? `the ${human === 'red' ? 'Blue' : 'Red'} AI bot${one ? '' : 's'} that join${one ? 's' : ''} to fight you` : 'pick Me (Human Player) on one side to fight a bot yourself';
  $('match-bot-hint').textContent = !human
    ? 'Red and Blue bots (PvpRed / PvpBlue) join the server and fight each other. Pick Me (Human Player) on one side to fight the AI yourself: Bot Takeover [F7], Auto-Hunt and Auto-Re-Match apply to that bot.'
    : one ? 'F7 (or the AI Brain / Drive It Yourself switch) swaps who drives the bot at any moment while it runs. Auto-Hunt hands it to the AI brain.'
      : 'Bot Takeover drives one bot: with 2v2 both AI bots hunt you and the brain fights (pick 1v1 for Drive It Yourself).';
  $('match-start').textContent = human ? 'Start Match (Fight the AI)' : 'Start Match';
}
$('match-form').addEventListener('change', (e) => {
  if (e.target.id === 'match-red' || e.target.id === 'match-blue') {
    const side = e.target.id === 'match-red' ? 'red' : 'blue';
    e.target.dataset.touched = '1';
    const f = $('match-form');
    const r = resolveSides(f.elements.red_brain.value, f.elements.blue_brain.value, side, matchAiDefault());
    if (r.switched) {
      const other = $(`match-${r.switched}`);
      other.value = r[r.switched];
      other.dataset.touched = '1';
      matchSideMeta(r.switched);
      status('match-status', `${r.switched === 'red' ? 'Red' : 'Blue'} Team Brain switched to ${matchBrainName(r[r.switched])}: you fight an AI brain`, 'ok');
    }
    matchSideMeta(side);
  }
  if (e.target.id === 'match-drive' || e.target.name === 'controller') {
    if (e.target.value === 'human' && $('match-hunt').checked) $('match-hunt').checked = false; // you drive: no Auto-Hunt
    if (tk.state && tk.state.active) matchControl(e.target.value); // live: the same as F7
  }
  if (e.target.id === 'match-hunt' && tk.state && tk.state.active) liveSwitch('/api/takeover/hunt', $('match-hunt'));
  if (e.target.id === 'match-requeue' && tk.state && tk.state.active) liveSwitch('/api/takeover/requeue', $('match-requeue'));
  showMatchTarget();
});
async function matchControl(to) {
  try {
    const r = await post('/api/takeover/control', { to });
    tk.keys = {};
    status('match-status', r.message, 'ok');
    showTakeover(r.takeover);
  } catch (err) {
    status('match-status', err.message, 'err');
  }
}
async function liveSwitch(route, box) {
  try {
    status('match-status', (await post(route, { enabled: box.checked })).message, 'ok');
  } catch (err) {
    box.checked = !box.checked;
    status('match-status', err.message, 'err');
  }
}
/** Auto-Split host:port: "192.168.1.20:25565" pasted (or typed) into Server Host / IP keeps the host there and moves the port. */
function splitMatchHost(text) {
  const { host, port } = splitHostPort(text);
  const f = $('match-form');
  if (port === null) return false;
  f.elements.host.value = host;
  f.elements.port.value = String(port);
  status('match-status', `Server ${host}, port ${port} (split from the address you pasted)`, 'ok');
  return true;
}
$('match-host').addEventListener('paste', (e) => {
  const text = e.clipboardData ? e.clipboardData.getData('text') : '';
  if (!text || !/:\d/.test(text) || $('match-host').selectionStart !== 0 || $('match-host').selectionEnd !== $('match-host').value.length) return;
  if (splitHostPort(text).port !== null) {
    e.preventDefault();
    splitMatchHost(text);
  }
});
for (const ev of ['change', 'blur']) $('match-host').addEventListener(ev, () => splitMatchHost($('match-host').value));
/** 1-click Copy of the local server address (127.0.0.1:25565) for Minecraft > Multiplayer > Direct Connection. */
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {
    /* fall back below */
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (_) {
    ok = false;
  }
  ta.remove();
  return ok;
}
async function copyAddress(text, btn) {
  const ok = await copyText(text);
  btn.textContent = ok ? 'Copied' : 'Copy';
  btn.classList.toggle('done', ok);
  setTimeout(() => {
    btn.textContent = 'Copy';
    btn.classList.remove('done');
  }, 1600);
  status('match-status', ok ? `Copied ${text}: Minecraft > Multiplayer > Direct Connection, paste it, Join Server` : `Copy did not work in this browser: type ${text} in Minecraft`, ok ? 'ok' : 'err');
}
$('match-copy').addEventListener('click', (e) => {
  e.preventDefault();
  copyAddress(LOCAL_ADDRESS, $('match-copy'));
});
$('match-copy-server').addEventListener('click', (e) => {
  e.preventDefault();
  copyAddress(serverAddress($('match-host').value, $('match-port').value), $('match-copy-server'));
});
/** The join line of a match against you ("Join 127.0.0.1:25565 in Minecraft to fight <AI Brain>"), with its own Copy. */
let humanMatch = null;
function showJoin(plan) {
  const el = $('match-join');
  el.hidden = !plan;
  if (!plan) return el.replaceChildren();
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'mini';
  b.textContent = 'Copy';
  b.title = `Copy ${plan.where}`;
  b.addEventListener('click', () => copyAddress(plan.where, b));
  const t = document.createElement('b');
  t.textContent = plan.join;
  el.replaceChildren(t, b);
}
$('match-takeover-open').addEventListener('click', () => setTakeoverView(true));
$('match-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  splitMatchHost(String(f.get('host') || '')) && f.set('host', $('match-form').elements.host.value);
  const body = { mode: 'match', target: f.get('target'), host: $('match-form').elements.host.value, port: $('match-form').elements.port.value, team_size: Number(f.get('team_size')),
    red_brain: f.get('red_brain'), blue_brain: f.get('blue_brain'), kit: f.get('kit') };
  if (body.target === 'server' && !String(body.host || '').trim()) return status('match-status', 'Enter the Server Host / IP (or pick Localhost Only)', 'err');
  const plan = humanPlan({ red: body.red_brain, blue: body.blue_brain, target: body.target, host: body.host, port: body.port, teamSize: body.team_size,
    brainName: matchBrainName(body.red_brain === HUMAN ? body.blue_brain : body.red_brain) });
  if (plan) {
    Object.assign(body, { controller: f.get('controller') || 'brain', auto_hunt: $('match-hunt').checked, auto_requeue: $('match-requeue').checked,
      username: String(f.get('username') || '').trim(), auth: f.get('auth') || 'offline' });
    if (body.auth === 'microsoft' && plan.bots !== 1) return status('match-status', 'Microsoft login works with 1 bot (one Minecraft account per bot) - pick 1v1', 'err');
    humanMatch = plan;
    return startMode(body, `${plan.join}: sending the ${plan.ai === 'red' ? 'Red' : 'Blue'} AI bot${plan.bots > 1 ? 's' : ''}`, 'match-status');
  }
  humanMatch = null;
  showJoin(null);
  startMode(body, 'Starting the match (no training)', 'match-status');
});
$('match-stop').addEventListener('click', async () => {
  try {
    await post('/api/stop', {});
    status('match-status', 'Match stopped - nothing was learned or saved', 'ok');
  } catch (err) {
    status('match-status', err.message, 'err');
  }
});
/** HUD while a match runs: both team brains with their Elo, and the score. */
function showMatchHud(mt) {
  document.body.classList.toggle('match-mode', !!mt);
  $('team-a-title').textContent = mt ? `RED: ${mt.red.brain} (Elo ${eloText(mt.red.elo)})` : 'TEAM A';
  $('team-b-title').textContent = mt ? `BLUE: ${mt.blue.brain} (Elo ${eloText(mt.blue.elo)})` : 'TEAM B';
  $('match-score').hidden = !mt;
  if (mt) {
    $('match-score').textContent = `${mt.team_size}v${mt.team_size} MATCH on ${mt.where} | Red ${mt.score.red} : ${mt.score.blue} Blue${mt.score.draws ? ` | draws ${mt.score.draws}` : ''} | no training`;
  }
}

async function startMode(body, label, where = 'quick-status') {
  status(where, `${label}...`);
  $('banner').hidden = true;
  try {
    const r = await post('/api/start', body);
    status(where, r.message || 'started', 'ok');
    if (where !== 'quick-status') status('quick-status', r.message || 'started', 'ok');
    if (r.join && humanMatch) {
      humanMatch = { ...humanMatch, join: r.join, where: r.where || humanMatch.where };
      showJoin(humanMatch);
      if (r.takeover && body.controller === 'human' && !body.auto_hunt) setTakeoverView(true); // you drive: the Virtual Controller
    }
  } catch (e) {
    if (body.mode === 'match') humanMatch = null;
    status(where, e.message, 'err');
    if (where !== 'quick-status') status('quick-status', e.message, 'err');
  }
}
const startLearning = () => {
  screenWanted = false;
  return startMode({ mode: 'train' }, 'Starting the learning cycle (resumes at your current stage)');
};
$('go-train').addEventListener('click', () => (isTraining(run.mode) ? setScreenView((screenWanted = false)) : startLearning()));
$('go-match').addEventListener('click', openMatch);
$('go-screen').addEventListener('click', () => setScreenView((screenWanted = true)));
$('screen-close').addEventListener('click', () => setScreenView((screenWanted = false)));
$('match-close').addEventListener('click', () => setMatchView(false));
// ---- Bot Takeover: Virtual Controller (keys, pointer-lock mouse look, LMB / RMB, hotbar 1-9, chat) and F7 ----
// sprint is R, not Ctrl: Ctrl+W closes the browser tab and no page can stop that
const TK_KEYS = { KeyW: 'forward', KeyS: 'back', KeyA: 'left', KeyD: 'right', Space: 'jump', ShiftLeft: 'sneak', ShiftRight: 'sneak', KeyR: 'sprint' };
const tk = { keys: {}, dyaw: 0, dpitch: 0, degPerPx: 0.15, state: null, rmb: false };
function tkLive() {
  return takeoverWanted && !!tk.state && tk.state.active !== false;
}
function tkSend(msg) {
  if (!tkLive()) return;
  fetch('/api/takeover/input', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg) }).catch(() => {});
}
function tkKey(name, on) {
  if (!!tk.keys[name] === on) return;
  tk.keys[name] = on;
  const b = document.querySelector(`.tk-key[data-key="${name}"]`);
  if (b) b.setAttribute('aria-pressed', String(on));
  tkSend({ keys: { [name]: on } });
}
function tkReleaseAll() {
  const keys = {};
  for (const k of Object.keys(tk.keys)) if (tk.keys[k]) keys[k] = false;
  tk.keys = {};
  tk.dyaw = tk.dpitch = 0;
  if (Object.keys(keys).length || tk.rmb) tkSend({ keys, rmb: false });
  tk.rmb = false;
  if (document.pointerLockElement === $('tk-pad')) document.exitPointerLock();
}
async function tkToggle() {
  try {
    const r = await post('/api/takeover/control', { to: 'toggle' });
    tk.keys = {};
    status('takeover-status', r.message, 'ok');
    showTakeover(r.takeover);
  } catch (e) {
    status('takeover-status', e.message, 'err');
  }
}
setInterval(() => { // mouse look: one message per ~33 ms with everything moved since
  if (!tk.dyaw && !tk.dpitch) return;
  const look = { dyaw: Math.round(tk.dyaw * 100) / 100, dpitch: Math.round(tk.dpitch * 100) / 100 };
  tk.dyaw = tk.dpitch = 0;
  tkSend({ look });
}, 33);
$('tk-pad').addEventListener('click', () => {
  if (document.pointerLockElement !== $('tk-pad')) $('tk-pad').requestPointerLock();
});
document.addEventListener('pointerlockchange', () => {
  const on = document.pointerLockElement === $('tk-pad');
  $('tk-pad').classList.toggle('locked', on);
  if (!on && tk.rmb) {
    tk.rmb = false;
    tkSend({ rmb: false });
  }
});
document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== $('tk-pad')) return;
  tk.dyaw -= e.movementX * tk.degPerPx; // mouse right = turn right (-yaw), mouse up = look up (+pitch)
  tk.dpitch -= e.movementY * tk.degPerPx;
});
$('tk-pad').addEventListener('mousedown', (e) => {
  if (document.pointerLockElement !== $('tk-pad')) return;
  e.preventDefault();
  if (e.button === 0) tkSend({ lmb: true });
  if (e.button === 2 && !tk.rmb) {
    tk.rmb = true;
    tkSend({ rmb: true });
  }
});
document.addEventListener('mouseup', (e) => {
  if (e.button === 2 && tk.rmb) {
    tk.rmb = false;
    tkSend({ rmb: false });
  }
});
$('tk-pad').addEventListener('contextmenu', (e) => e.preventDefault());
document.querySelectorAll('.tk-key').forEach((b) => {
  b.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    tkKey(b.dataset.key, true);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => tkKey(b.dataset.key, false));
});
document.querySelectorAll('.tk-slot').forEach((b) => b.addEventListener('click', () => tkSend({ slot: Number(b.dataset.slot) })));
document.addEventListener('keydown', (e) => {
  if (e.key === 'F7' && !takeoverWanted && tk.state && tk.state.active) { // 1v1 Match vs you: F7 works from the match panel too
    e.preventDefault();
    if (!e.repeat) matchControl('toggle');
    return;
  }
  if (!takeoverWanted) return;
  if (e.key === 'F7') {
    e.preventDefault();
    if (!e.repeat) tkToggle();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return; // browser shortcuts stay the browser's
  if (e.target && e.target.closest && e.target.closest('input, select, textarea')) return; // typing in the chat box
  if ((e.code === 'KeyT' || e.code === 'Enter') && !e.repeat) {
    e.preventDefault();
    if (document.pointerLockElement) document.exitPointerLock();
    $('tk-chat').focus();
    return;
  }
  const slot = /^Digit([1-9])$/.exec(e.code);
  if (slot) {
    e.preventDefault();
    if (!e.repeat) tkSend({ slot: Number(slot[1]) });
    return;
  }
  const k = TK_KEYS[e.code];
  if (!k) return;
  e.preventDefault();
  tkKey(k, true);
});
document.addEventListener('keyup', (e) => {
  const k = TK_KEYS[e.code];
  if (k && takeoverWanted) tkKey(k, false);
});
window.addEventListener('blur', () => {
  if (takeoverWanted) tkReleaseAll(); // never leave a key held when the dashboard loses focus
});
$('tk-chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('tk-chat').value.trim();
  if (!text) return;
  tkSend({ chat: text });
  $('tk-chat').value = '';
  $('tk-chat').blur();
});
$('tk-toggle').addEventListener('click', tkToggle);
$('tk-record').addEventListener('change', async () => {
  try {
    status('takeover-status', (await post('/api/takeover/record', { enabled: $('tk-record').checked })).message, 'ok');
  } catch (e) {
    $('tk-record').checked = !$('tk-record').checked;
    status('takeover-status', e.message, 'err');
  }
});
$('tk-stop').addEventListener('click', async () => {
  tkReleaseAll();
  try {
    status('takeover-status', (await post('/api/stop', {})).message, 'ok');
  } catch (e) {
    status('takeover-status', e.message, 'err');
  }
});
$('takeover-close').addEventListener('click', () => setTakeoverView(false));
/** The takeover state of every frame: who drives, the target, the bot's keys and hotbar slot. */
function showTakeover(st) {
  tk.state = st || null;
  const brain = !!(st && st.controller === 'brain');
  $('tk-who').textContent = !st ? 'not connected' : brain ? 'AI BRAIN drives' : 'YOU drive';
  $('tk-bot').textContent = st ? `${st.bot}${st.alive ? '' : ' (down)'}${st.hp === null || st.hp === undefined ? '' : ` | ${st.hp} HP`}` : '--';
  $('tk-target').textContent = st && st.target ? `${st.target.name} | ${st.target.dist} blocks` : st ? 'no opponent nearby' : '--';
  $('tk-toggle').textContent = brain ? 'Take Back Control [F7]' : 'Turn On AI Brain [F7]';
  $('tk-toggle').classList.toggle('brain', brain);
  $('tk-toggle').disabled = !st;
  $('tk-pad').classList.toggle('brain', brain);
  showMatchLive(st);
  if (st && document.activeElement !== $('tk-record')) $('tk-record').checked = !!st.record;
  const keys = (st && st.keys) || {};
  const map = { forward: 'w', back: 's', left: 'a', right: 'd', jump: 'jump', sprint: 'sprint' };
  document.querySelectorAll('.tk-key').forEach((b) => b.classList.toggle('on', !!keys[map[b.dataset.key]] || (!brain && !!tk.keys[b.dataset.key])));
  $('tk-lmb').classList.toggle('on', !!keys.lmb);
  $('tk-rmb').classList.toggle('on', !!keys.rmb);
  document.querySelectorAll('.tk-slot').forEach((b) => b.classList.toggle('on', !!st && Number(b.dataset.slot) === st.slot));
  renderSpectator(st);
}
/** 1v1 Match > Server Bot while the bot runs: who drives (the AI Brain [F7] / Drive It Yourself switch follows F7), Auto-Hunt. */
let matchLiveKey = '';
function showMatchLive(st) {
  const live = !!(st && st.active);
  const key = live ? `${st.controller}|${st.hunt && st.hunt.on}|${st.requeue && st.requeue.enabled}|${huntText(st)}|${st.bot}` : '';
  if (key === matchLiveKey) return;
  matchLiveKey = key;
  $('match-live').hidden = !live;
  if (!live) return;
  $('match-live-state').textContent = `${st.bot}: ${st.controller === 'brain' ? 'AI brain (PPO policy) drives' : 'you drive'}${huntText(st) ? ` · ${huntText(st)}` : ''}`;
  const f = $('match-form');
  if (!f.contains(document.activeElement)) {
    f.elements.controller.value = st.controller === 'brain' ? 'brain' : 'human';
    $('match-hunt').checked = !!(st.hunt && st.hunt.on);
    $('match-requeue').checked = !!(st.requeue && st.requeue.enabled);
  }
}
// ---- Bot Spectator View: radar, nearby players, chat log, the open server GUI (click a slot to click it in game) ----
let tkChatKey = '';
let tkGuiKey = '';
function renderSpectator(st) {
  if (st && document.activeElement !== $('tk-hunt')) $('tk-hunt').checked = !!(st.hunt && st.hunt.on);
  if (st && document.activeElement !== $('tk-requeue')) $('tk-requeue').checked = !!(st.requeue && st.requeue.enabled);
  $('tk-hunt-state').textContent = huntText(st);
  tkeUpdate(st);
  $('tk-pos').textContent = st && st.pos ? `${st.pos.x} ${st.pos.y} ${st.pos.z} · ${st.server || ''}` : '--';
  drawRadar(st ? st.radar || [] : []);
  const players = st ? st.radar || [] : [];
  $('tk-players').innerHTML = players.length
    ? players.slice(0, 8).map((p) => `<li class="${p.bot ? 'bot' : ''}"><b>${esc(p.name)}</b><span>${p.dist} m${p.dy ? ` · ${p.dy > 0 ? '+' : ''}${p.dy} y` : ''}</span></li>`).join('')
    : '<li class="meta">nobody within 48 blocks</li>';
  const chat = st ? st.chat || [] : [];
  const ck = chat.length ? `${chat.length}:${chat[chat.length - 1].t}` : '';
  if (ck !== tkChatKey) {
    tkChatKey = ck;
    const box = $('tk-chatlog');
    box.innerHTML = chat.map((c) => `<li class="${c.dir}">${esc(c.text)}</li>`).join('') || '<li class="meta">no chat yet</li>';
    box.scrollTop = box.scrollHeight;
  }
  const w = st && st.window;
  const gk = w ? `${w.id}:${w.slots.map((x) => `${x.name}${x.count}`).join(',')}` : '';
  if (gk !== tkGuiKey) {
    tkGuiKey = gk;
    $('tk-gui-title').textContent = w ? w.title : 'no window open';
    $('tk-gui').innerHTML = w ? w.slots.map((x) => `<button type="button" class="tk-cell${x.name ? '' : ' empty'}" data-slot="${x.slot}" title="${esc(x.name ? `${x.name} x${x.count} (slot ${x.slot})` : `empty slot ${x.slot}`)}">${x.name ? esc(x.name.slice(0, 10)) : ''}${x.count > 1 ? `<small>${x.count}</small>` : ''}</button>`).join('') : '';
    $('tk-gui-close').hidden = !w;
  }
}
// ---- Standalone Server Bot: 1st-Person Bot Eye View (bot/eyeview.js): a light Three.js first-person scene of the bot's real server
// surroundings (the nearby solid / hazard / water blocks of its world state, the opponent's hitbox + health bar, the held hotbar
// item) with the same live AI crosshair, reach and gate HUD as the arena POV, and the Auto-Hunt / PPO combat state under it.
const tke = { mode: localStorage.getItem('pvprl.tkview') || 'radar', ready: false, st: null, seq: -1, polling: false, pollAt: 0, init: false,
  yaw: 0, pitch: 0, px: 0, py: 0, pz: 0, swing: 1, lmb: false, running: false, last: 0, memo: { key: '' }, w: 0, h: 0, origin: null };
if (!['radar', 'eye', 'both'].includes(tke.mode)) tke.mode = 'radar';
const tkeKinds = [{ color: 0x4a5f82, opacity: 0.85 }, { color: 0xff6a3d, opacity: 1 }, { color: 0x2e86ff, opacity: 0.55 }]; // solid | hazard | water

function tkeInit() {
  if (tke.ready) return;
  tke.ready = true;
  tke.renderer = new THREE.WebGLRenderer({ antialias: false });
  tke.renderer.setClearColor(0x090d16);
  tke.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  $('tk-eye').prepend(tke.renderer.domElement);
  tke.scene = new THREE.Scene();
  tke.cam = new THREE.PerspectiveCamera(POV_FOV, 1.6, 0.05, 80);
  tke.cam.rotation.order = 'YXZ';
  tke.scene.add(tke.cam);
  tke.world = new THREE.Group();
  tke.actors = new THREE.Group();
  tke.scene.add(tke.world, tke.actors);
  // floor reference grid under the bot so a flat void still reads as ground
  tke.box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.6, 1.8, 0.6)), new THREE.LineBasicMaterial({ color: 0xff4757 }));
  tke.box.visible = false;
  tke.actors.add(tke.box);
  tke.ring = new THREE.LineLoop(ringGeo, new THREE.LineBasicMaterial({ color: 0xff4757, transparent: true, opacity: 0.7 }));
  tke.actors.add(tke.ring);
  tke.others = [];
  const mat = new THREE.LineBasicMaterial({ color: 0xff4757, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false });
  tke.vmMat = mat;
  tke.vm = new THREE.Group();
  tke.vm.renderOrder = 999;
  tke.vmHold = new THREE.Group();
  tke.vm.add(tke.vmHold);
  tke.vmHold.add(at(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.1, 0.1, 0.42)), mat), 0, -0.02, 0.32));
  tke.vmWeapons = {};
  for (const [k, g] of Object.entries(vmGeos)) {
    tke.vmWeapons[k] = new THREE.LineSegments(g, mat);
    tke.vmHold.add(tke.vmWeapons[k]);
  }
  tke.vmShield = new THREE.LineLoop(hexGeo, mat);
  tke.vmShield.position.set(-0.28, -0.04, -0.62);
  tke.vmShield.scale.setScalar(0.55);
  tke.vm.add(tke.vmShield);
  tke.cam.add(tke.vm);
  new ResizeObserver(tkeResize).observe($('tk-eye'));
  tkeResize();
}

function tkeResize() {
  if (!tke.ready) return;
  const el = $('tk-eye');
  const w = Math.max(1, el.clientWidth);
  const h = Math.max(1, el.clientHeight);
  if (w === tke.w && h === tke.h) return;
  tke.w = w;
  tke.h = h;
  tke.renderer.setSize(w, h);
  tke.cam.aspect = w / h;
  tke.cam.updateProjectionMatrix();
}

/** Rebuild the block wireframes from a /api/takeover/world snapshot: one LineSegments per kind (solid / hazard / water). */
function tkeBuildWorld(w) {
  for (const o of [...tke.world.children]) {
    tke.world.remove(o);
    o.geometry.dispose();
    o.material.dispose();
  }
  const cube = [[0, 0, 0, 1, 0, 0], [0, 0, 0, 0, 1, 0], [0, 0, 0, 0, 0, 1], [1, 1, 0, 0, 1, 0], [1, 1, 0, 1, 0, 0], [1, 1, 0, 1, 1, 1],
    [0, 1, 1, 0, 1, 0], [0, 1, 1, 1, 1, 1], [0, 1, 1, 0, 0, 1], [1, 0, 1, 1, 0, 0], [1, 0, 1, 0, 0, 1], [1, 0, 1, 1, 1, 1]];
  const pos = [[], [], []];
  const b = w.blocks;
  for (let i = 0; i < b.length; i += 4) {
    const kind = b[i + 3] >= 0 && b[i + 3] <= 2 ? b[i + 3] : 0;
    const arr = pos[kind];
    const x = b[i];
    const y = b[i + 1];
    const z = b[i + 2];
    for (const [ax, ay, az, bx, by, bz] of cube) arr.push(x + ax, y + ay, z + az, x + ax + bx * (ax ? -1 : 1), y + ay + by * (ay ? -1 : 1), z + az + bz * (az ? -1 : 1));
  }
  pos.forEach((arr, kind) => {
    if (!arr.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    const k = tkeKinds[kind];
    tke.world.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: k.color, transparent: k.opacity < 1, opacity: k.opacity })));
  });
  tke.origin = w.origin;
  tke.seq = w.seq;
}

/** Poll the block snapshot (2 Hz, and only the delta check when nothing changed). */
function tkePoll(now) {
  if (tke.polling || now - tke.pollAt < 500) return;
  tke.polling = true;
  tke.pollAt = now;
  fetch(`/api/takeover/world?seq=${tke.seq}`, { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      const w = j && j.world;
      if (w && !w.unchanged && Array.isArray(w.blocks)) tkeBuildWorld(w);
    })
    .catch(() => {})
    .finally(() => {
      tke.polling = false;
    });
}

const huntText = (st) => {
  const h = st && st.hunt;
  const rq = st && st.requeue;
  return [
    h && h.on ? (h.phase === 'approach' ? `hunting ${h.target} (${h.dist} blocks)` : h.phase === 'fight' ? `fighting ${h.target}` : 'searching for a player') : '',
    rq && rq.enabled ? (rq.reconnecting ? 'reconnecting...' : rq.pending ? 're-queuing...' : rq.last || 'queue loop armed') : '',
  ].filter(Boolean).join(' · ');
};

function setTkView(mode) {
  tke.mode = ['radar', 'eye', 'both'].includes(mode) ? mode : 'radar';
  localStorage.setItem('pvprl.tkview', tke.mode);
  const eye = tke.mode !== 'radar';
  $('tk-spec').dataset.view = tke.mode;
  $('tk-radar-card').hidden = tke.mode === 'eye';
  $('tk-eye-card').hidden = !eye;
  document.querySelectorAll('[data-tk-view]').forEach((b) => {
    const on = b.dataset.tkView === tke.mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  tkeEnsure();
}
/** Create the eye-view renderer and start its loop, only while the Bot Takeover panel is open and an eye view is picked. */
function tkeEnsure() {
  if (tke.mode === 'radar' || !document.body.classList.contains('takeover-view')) return;
  tkeInit();
  requestAnimationFrame(tkeResize);
  tkeStart();
}
document.querySelectorAll('[data-tk-view]').forEach((b) => b.addEventListener('click', () => setTkView(b.dataset.tkView)));

/** The HUD half of the eye view, once per telemetry frame (the 3D half runs in tkeLoop). */
function tkeUpdate(st) {
  tke.st = st || null;
  if (tke.mode === 'radar') return;
  tkeEnsure();
  if (!tke.ready) return;
  const eye = st && st.eye;
  const card = $('tk-eye-card');
  $('tk-eye-sub').textContent = eye ? `${st.bot} · eye ${eye.eye_height} · ${eye.held || 'hand'}` : 'waiting for the bot';
  const see = eye && eye.see ? eye.see : null;
  drawStrip($('tk-eye-chips'), $('tk-eye-gate'), see, card, tke.memo);
  drawXray($('tk-eye-xray'), lastFrame && lastFrame.xray, 'red', 'tk');
  if (!see) $('tk-eye-gate').textContent = eye ? 'NO OPPONENT' : 'NO TARGET YET';
  drawReticle(RET_TK, see, tke.w || 1, tke.h || 1);
  $('tk-eye-state').textContent = st ? [st.controller === 'brain' ? 'AI brain (PPO policy) drives' : 'You drive', huntText(st)].filter(Boolean).join(' · ') : '';
  const hb = eye ? eye.hotbar : [];
  const hk = hb.map((x) => `${x.name}${x.count}${x.active ? '*' : ''}`).join('|');
  if (hk !== tke.hbKey) {
    tke.hbKey = hk;
    $('tk-eye-hotbar').innerHTML = hb.map((x) => `<div class="eye-slot${x.active ? ' on' : ''}" title="${esc(x.name ? `${x.name} x${x.count} (slot ${x.slot})` : `empty slot ${x.slot}`)}">${x.slot}<b>${x.name ? esc(x.name.slice(0, 8)) : '&nbsp;'}</b></div>`).join('');
  }
  const lmb = !!(st && st.keys && st.keys.lmb);
  if (lmb && !tke.lmb) tke.swing = 0;
  tke.lmb = lmb;
  if (eye) tkePoll(performance.now());
}

function tkeFrame(dt) {
  const st = tke.st;
  const eye = st && st.eye;
  if (!eye || !tke.origin) {
    tke.renderer.render(tke.scene, tke.cam);
    return;
  }
  const o = tke.origin;
  const k = 1 - Math.exp(-dt * 18);
  const tx = eye.x - o.x;
  const ty = eye.y - o.y + EYE_HEIGHT;
  const tz = eye.z - o.z;
  if (!tke.init) {
    Object.assign(tke, { px: tx, py: ty, pz: tz, yaw: eye.yaw, pitch: eye.pitch, init: true });
  } else {
    tke.px += (tx - tke.px) * k;
    tke.py += (ty - tke.py) * k;
    tke.pz += (tz - tke.pz) * k;
    tke.yaw = lerpAngle(tke.yaw, eye.yaw, k);
    tke.pitch += (clamp(eye.pitch, -1.55, 1.55) - tke.pitch) * k;
  }
  tke.cam.position.set(tke.px, tke.py, tke.pz);
  tke.cam.rotation.set(tke.pitch, tke.yaw, 0);
  const reticle = (eye.see && eye.see.reticle) || 'red';
  const col = parseInt((RETICLE_COLORS[reticle] || RETICLE_COLORS.red).slice(1), 16);
  // opponent hitbox (0.6 x 1.8, coloured like the reticle) + reach ring on the floor
  const t = eye.target;
  tke.box.visible = !!t;
  tke.box.material.color.setHex(col);
  if (t) tke.box.position.set(t.x - o.x, t.y - o.y + t.h / 2, t.z - o.z);
  tke.ring.position.set(eye.x - o.x, eye.y - o.y + 0.03, eye.z - o.z);
  tke.ring.scale.setScalar(eye.reach || 3.15);
  tke.ring.material.color.setHex(col);
  // the other players as grey boxes
  const others = eye.others || [];
  while (tke.others.length < others.length) {
    const b = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.6, 1.8, 0.6)), new THREE.LineBasicMaterial({ color: 0x7a8aa3 }));
    tke.actors.add(b);
    tke.others.push(b);
  }
  tke.others.forEach((b, i) => {
    b.visible = i < others.length;
    if (i < others.length) b.position.set(others[i].x - o.x, others[i].y - o.y + 0.9, others[i].z - o.z);
  });
  // held-item viewmodel (swing arc + cooldown dip)
  tke.swing = Math.min(1, tke.swing + dt / SWING_S);
  const kind = eye.held_kind;
  for (const [name, w3] of Object.entries(tke.vmWeapons)) w3.visible = name === (kind === 'bow' ? 'item' : kind) && kind !== 'hand' && kind !== 'shield';
  const pose = viewmodelPose(tke.swing, eye.charge ?? 1, kind === 'axe' ? 'axe' : 'sword', performance.now() / 1000);
  tke.vmHold.position.set(pose.x, pose.y, pose.z);
  tke.vmHold.rotation.set(pose.rx, pose.ry, pose.rz);
  tke.vmMat.color.setHex(col);
  tke.vmShield.visible = kind === 'shield' || !!(st.keys && st.keys.rmb);
  tke.renderer.render(tke.scene, tke.cam);
  // opponent name + health bar over the head
  const tag = $('tk-eye-tag');
  if (t) {
    const p = new THREE.Vector3(t.x - o.x, t.y - o.y + t.h + 0.35, t.z - o.z).project(tke.cam);
    tag.hidden = p.z > 1 || Math.abs(p.x) > 1.1 || Math.abs(p.y) > 1.1;
    tag.style.left = `${(p.x * 0.5 + 0.5) * tke.w}px`;
    tag.style.top = `${(-p.y * 0.5 + 0.5) * tke.h}px`;
    const hp = t.hp === null || t.hp === undefined ? 20 : t.hp;
    tag.firstChild.textContent = `${t.name} ${t.hp === null || t.hp === undefined ? '' : Math.ceil(hp)}`;
    tag.querySelector('u').style.width = `${clamp(hp / 20, 0, 1) * 100}%`;
  } else {
    tag.hidden = true;
  }
}

function tkeLoop(now) {
  const visible = tke.mode !== 'radar' && tke.ready && document.body.classList.contains('takeover-view') && !document.hidden;
  if (!visible) {
    tke.running = false;
    return;
  }
  const dt = Math.min(0.1, (now - tke.last) / 1000 || 0.016);
  tke.last = now;
  tkeResize();
  tkeFrame(dt);
  requestAnimationFrame(tkeLoop);
}
function tkeStart() {
  if (tke.running || tke.mode === 'radar' || !tke.ready) return;
  tke.running = true;
  tke.last = performance.now();
  requestAnimationFrame(tkeLoop);
}
document.addEventListener('visibilitychange', tkeStart);

function drawRadar(list) {
  const c = $('tk-radar');
  const g = c.getContext('2d');
  const W = c.width;
  const R = W / 2 - 8;
  g.clearRect(0, 0, W, W);
  g.strokeStyle = 'rgba(56, 214, 240, .25)';
  for (const r of [R / 3, (2 * R) / 3, R]) {
    g.beginPath();
    g.arc(W / 2, W / 2, r, 0, Math.PI * 2);
    g.stroke();
  }
  g.fillStyle = '#38d6f0';
  g.beginPath(); // the bot: a triangle pointing where it looks
  g.moveTo(W / 2, W / 2 - 7);
  g.lineTo(W / 2 - 5, W / 2 + 5);
  g.lineTo(W / 2 + 5, W / 2 + 5);
  g.fill();
  g.font = '10px ui-monospace, monospace';
  for (const p of list) {
    const k = R / 48;
    const x = W / 2 + p.right * k;
    const y = W / 2 - p.ahead * k;
    g.fillStyle = p.bot ? '#7a8aa3' : '#ff5468';
    g.beginPath();
    g.arc(x, y, 4, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#d5dde8';
    g.fillText(p.name.slice(0, 12), x + 6, y + 3);
  }
}
$('tk-gui').addEventListener('click', (e) => {
  const b = e.target.closest('.tk-cell');
  if (b) tkSend({ click: { slot: Number(b.dataset.slot), button: e.shiftKey ? 1 : 0 } });
});
$('tk-gui-close').addEventListener('click', () => tkSend({ close_window: true }));
for (const [id, route] of [['tk-hunt', '/api/takeover/hunt'], ['tk-requeue', '/api/takeover/requeue']]) {
  $(id).addEventListener('change', async () => {
    try {
      status('takeover-status', (await post(route, { enabled: $(id).checked })).message, 'ok');
    } catch (err) {
      $(id).checked = !$(id).checked;
      status('takeover-status', err.message, 'err');
    }
  });
}
setTkView(tke.mode);
fetch('/api/takeover', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((s) => {
  const v = s && Number(s.mouse_deg_per_px);
  if (v > 0) tk.degPerPx = v; // takeover.mouse_deg_per_px (config/settings.json)
  if (!s) return;
  const f = $('match-form'); // the saved Server Bot choices (takeover.*; Auto-Hunt stays on by default when you fight it)
  if (s.username) f.elements.username.value = s.username;
  f.elements.auth.value = s.auth === 'microsoft' ? 'microsoft' : 'offline';
  $('match-requeue').checked = !!s.auto_requeue;
}).catch(() => {});
$('screen-form').addEventListener('submit', (e) => {
  e.preventDefault();
  startMode({ mode: 'screen' }, 'Starting Screen Control - focus Minecraft (F8 stops)', 'screen-status');
});
$('btn-screen-test').addEventListener('click', async () => {
  try {
    const r = await post('/api/screen/test', {});
    status('screen-status', `${r.message} (switch to the Minecraft window now)`, 'ok');
  } catch (e) {
    status('screen-status', e.message, 'err');
    showError(e.message);
  }
});
$('btn-screen-stop').addEventListener('click', async () => {
  try {
    await post('/api/stop', {});
    status('screen-status', 'Screen Control stopped - every key released, manual control is yours', 'ok');
  } catch (e) {
    showError(e.message);
  }
});
$('btn-stop').addEventListener('click', async () => {
  try {
    await post('/api/stop', {});
  } catch (e) {
    showError(e.message);
  }
});

// ---- drawer, quick commands ----------------------------------------------------------------------
/** The one collapsible right-hand panel (Control Hub): Brains, Skills and the Advanced tabs. Nothing floats over the 3D view. */
function setDrawer(open) {
  if (open && document.body.classList.contains('theater')) setTheater(false); // opening the Control Hub leaves Theater
  $('drawer').classList.toggle('closed', !open);
  $('btn-drawer').setAttribute('aria-expanded', String(open));
  drawCharts();
}
function showDrawerTab(name) {
  document.querySelectorAll('[data-tab]').forEach((t) => t.classList.toggle('on', t.dataset.tab === name));
  document.querySelectorAll('[data-pane]').forEach((p) => {
    p.hidden = p.dataset.pane !== name;
  });
  drawCharts();
}
$('drawer-close').addEventListener('click', () => setDrawer(false));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return; // native dialogs close themselves
  const modal = [...document.querySelectorAll('.modal')].find((m) => !m.hidden);
  if (modal) modal.hidden = true;
  else if (!$('drawer').classList.contains('closed')) setDrawer(false);
  else if (matchWanted) setMatchView(false);
  else if (takeoverWanted && !document.pointerLockElement) setTakeoverView(false);
});
$('arenas').addEventListener('wheel', (e) => {
  const nav = e.currentTarget; // a vertical mouse wheel scrolls the arena strip sideways
  if (nav.scrollWidth <= nav.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  nav.scrollLeft += e.deltaY;
  e.preventDefault();
}, { passive: false });
$('btn-drawer').addEventListener('click', () => setDrawer($('drawer').classList.contains('closed')));
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showDrawerTab(b.dataset.tab)));
document.querySelectorAll('[data-cmd]').forEach((b) => {
  b.addEventListener('click', async () => {
    try {
      const r = await post('/api/command', { cmd: b.dataset.cmd, arg: b.dataset.arg ?? null });
      status('cmd-status', r.message || 'ok', 'ok');
      status('quick-status', r.message || 'ok', 'ok');
      if (b.dataset.cmd === 'save') setTimeout(refreshSaveChip, 1500);
    } catch (e) {
      status('cmd-status', e.message, 'err');
      status('quick-status', e.message, 'err');
    }
  });
});
$('team-select').addEventListener('change', async () => {
  try {
    const r = await post('/api/command', { cmd: 'team', arg: $('team-select').value });
    status('cmd-status', r.message || 'ok', 'ok');
  } catch (e) {
    status('cmd-status', e.message, 'err');
  }
});

// ---- Share Online + Host PIN --------------------------------------------------------------------
let share = { state: 'off', url: null, error: null };
let shareError = null;
function applyShare(st) {
  if (!st) return;
  share = st;
  const on = st.state !== 'off';
  $('btn-share').classList.toggle('on', on && st.state !== 'error');
  $('btn-share').textContent = on && st.state !== 'error' ? 'Stop Sharing' : 'Share Online';
  $('share-panel').hidden = !on || !access.this_pc;
  const label = { installing: 'Installing cloudflared (first time only)...', starting: 'Creating your public link...', online: 'LIVE:', error: 'Could not share:' };
  $('share-state').textContent = label[st.state] || '';
  $('share-url').value = st.url || '';
  $('btn-copy').disabled = !st.url;
  if (st.state === 'error' && st.error && st.error !== shareError) showError(st.error);
  shareError = st.error;
}
$('btn-share').addEventListener('click', async () => {
  const stop = share.state !== 'off' && share.state !== 'error';
  try {
    applyShare((await post(stop ? '/api/share/stop' : '/api/share/start', {})).share);
  } catch (e) {
    showError(e.message);
  }
});
$('btn-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('share-url').value);
  } catch (_) {
    $('share-url').select();
    document.execCommand('copy');
  }
  $('btn-copy').textContent = 'Copied!';
  setTimeout(() => {
    $('btn-copy').textContent = 'Copy';
  }, 1500);
});
$('btn-pin').addEventListener('click', () => {
  $('pin-input').value = '';
  $('pin-status').textContent = '';
  $('pin-dialog').showModal();
});
$('pin-form').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancel') return;
  e.preventDefault();
  try {
    await post('/api/auth', { pin: $('pin-input').value });
    $('pin-dialog').close();
    await refreshState();
    loadRewards().catch(() => {});
  } catch (err) {
    $('pin-status').textContent = err.message;
    $('pin-status').className = 'status err';
  }
});
async function refreshState() {
  const st = await (await fetch('/api/state', { cache: 'no-store' })).json();
  applyAccess(st.access);
  applyShare(st.share);
  return st;
}
setInterval(() => refreshState().catch(() => {}), 2500);

// ---- Compute Hardware Selector -------------------------------------------------------------------------
let hardware = { compute_device: 'auto', custom_device: '' };
function renderHardware() {
  $('hw-select').value = hardware.compute_device;
  $('hw-custom').hidden = hardware.compute_device !== 'other';
  if (document.activeElement !== $('hw-custom')) $('hw-custom').value = hardware.custom_device || '';
}
async function loadHardware() {
  hardware = await (await fetch('/api/settings')).json();
  renderHardware();
}
async function saveHardware(compute, custom) {
  status('hw-status', 'saving...');
  try {
    hardware = await post('/api/settings', { compute_device: compute, custom_device: compute === 'other' ? custom : '' });
    status('hw-status', hardware.message, 'ok');
  } catch (e) {
    status('hw-status', e.message, 'err');
  }
  renderHardware();
}
$('hw-select').addEventListener('change', () => saveHardware($('hw-select').value, $('hw-custom').value.trim()));
$('hw-custom').addEventListener('change', () => saveHardware('other', $('hw-custom').value.trim()));

// ---- Live Reward & Combat Tuning: one panel, one Save (config/rewards.json + config/settings.json) ------------------
// Inputs are built once and updated in place, so saving or hot-reloading never resets the sliders.
let rewardMeta = {};
let combatMeta = {};
let rewardPresets = {}; // id -> {label, about, values}: "best" is the shipped default
let aimPresets = {};
let bestCombatValues = {}; // the Best Optimization combat / aim / round values (config/settings.default.json)
let rushPreset = null; // RELENTLESS_RUSH {rewards, combat} from GET /api/rewards
const saved = { rewards: {}, combat: {} }; // last values known to be on disk
const dirty = { rewards: {}, combat: {} }; // edits not saved yet
const inputs = { rewards: {}, combat: {} }; // key -> {rows, set(value)}
const fmt = (v) => (Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4))));
function markDirty(kind, key, value) {
  if (saved[kind][key] === value) delete dirty[kind][key];
  else dirty[kind][key] = value;
  inputs[kind][key].row.classList.toggle('dirty', key in dirty[kind]);
  const n = Object.keys(dirty.rewards).length + Object.keys(dirty.combat).length;
  $('tuning-save').disabled = !n;
  $('tuning-revert').disabled = !n;
  status('rewards-status', n ? `${n} unsaved change${n === 1 ? '' : 's'}` : '');
  refreshTuningState();
}
function edit(kind, key, value) {
  inputs[kind][key].set(value);
  markDirty(kind, key, value);
}
// ---- "?" help popover on every slider: What it does / Recommended / If too low / If too high ----------------------------
// Hover or keyboard focus shows it on a desktop; a tap / click pins it (tap again, tap outside or Escape closes it). One shared
// element, positioned with position: fixed and clamped inside the viewport so it never clips at an edge.
const helpPop = document.createElement('div');
helpPop.id = 'help-pop';
helpPop.className = 'help-pop';
helpPop.setAttribute('role', 'tooltip');
helpPop.hidden = true;
document.body.appendChild(helpPop);
const help = { btn: null, pinned: false };
const canHover = () => !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
function fillHelp(title, h) {
  helpPop.replaceChildren();
  const t = document.createElement('b');
  t.className = 'hp-title';
  t.textContent = title;
  helpPop.appendChild(t);
  for (const [label, text, cls] of [['What it does', h.description, ''], ['Recommended', h.recommended, 'rec'], ['If too low', h.tooLow, 'low'], ['If too high', h.tooHigh, 'high']]) {
    const p = document.createElement('p');
    p.className = cls;
    const l = document.createElement('span');
    l.textContent = label;
    p.append(l, document.createTextNode(text || ''));
    helpPop.appendChild(p);
  }
}
function placeHelp(btn) {
  const r = btn.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  helpPop.style.maxWidth = `${Math.min(320, vw - 16)}px`;
  helpPop.style.left = '0px';
  helpPop.style.top = '0px';
  const w = helpPop.offsetWidth;
  const hgt = helpPop.offsetHeight;
  let top = r.bottom + 6;
  if (top + hgt > vh - 8) top = r.top - hgt - 6; // no room below: open above
  top = Math.max(8, Math.min(top, vh - hgt - 8));
  const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, vw - w - 8));
  helpPop.style.left = `${Math.round(left)}px`;
  helpPop.style.top = `${Math.round(top)}px`;
}
function showHelp(btn, pinned) {
  if (help.btn && help.btn !== btn) help.btn.setAttribute('aria-expanded', 'false');
  help.btn = btn;
  help.pinned = pinned;
  fillHelp(btn.dataset.title, btn._help);
  helpPop.hidden = false;
  helpPop.classList.toggle('pinned', pinned);
  btn.setAttribute('aria-expanded', 'true');
  btn.setAttribute('aria-describedby', 'help-pop');
  placeHelp(btn);
}
function hideHelp() {
  if (help.btn) {
    help.btn.setAttribute('aria-expanded', 'false');
    help.btn.removeAttribute('aria-describedby');
  }
  help.btn = null;
  help.pinned = false;
  helpPop.hidden = true;
}
function helpButton(title, h) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'help-q';
  b.textContent = '?';
  b.dataset.title = title;
  b._help = h;
  b.setAttribute('aria-label', `Help: ${title}`);
  b.setAttribute('aria-expanded', 'false');
  b.addEventListener('mouseenter', () => { if (!help.pinned && canHover()) showHelp(b, false); });
  b.addEventListener('mouseleave', () => { if (!help.pinned && help.btn === b) hideHelp(); });
  b.addEventListener('focus', () => { if (!help.pinned) showHelp(b, false); });
  b.addEventListener('blur', () => { if (!help.pinned && help.btn === b) hideHelp(); });
  b.addEventListener('click', (e) => {
    e.preventDefault(); // never toggles the checkbox of a surrounding <label>
    e.stopPropagation();
    if (help.btn === b && help.pinned) hideHelp();
    else showHelp(b, true);
  });
  return b;
}
document.addEventListener('click', (e) => { if (help.pinned && !helpPop.contains(e.target)) hideHelp(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !help.btn) return;
  const b = help.btn;
  hideHelp();
  e.stopPropagation(); // Escape closes the help first, not the panel behind it
  b.focus({ preventScroll: true });
}, true);
window.addEventListener('resize', () => { if (help.btn) placeHelp(help.btn); });
document.addEventListener('scroll', () => { if (help.btn) placeHelp(help.btn); }, true);

// ---- Category Reward Freeze Switches (config/settings.json rewards_enabled) --------------------------------------------
let rewardCats = { meta: {}, enabled: {}, frozen: [] };
function frozenRewardKeys() {
  return new Set((rewardCats.frozen || []).flatMap((id) => ((rewardCats.meta || {})[id] || {}).keys || []));
}
function markFrozenSliders() {
  const frozen = frozenRewardKeys();
  for (const [k, inp] of Object.entries(inputs.rewards)) {
    inp.row.classList.toggle('frozen', frozen.has(k));
    inp.row.title = frozen.has(k) ? 'Frozen: its reward category is switched off (pays 0, the value is kept)' : '';
  }
}
function renderCategories(state) {
  if (state && state.meta) rewardCats = state;
  const box = $('reward-cats');
  box.replaceChildren();
  for (const [id, c] of Object.entries(rewardCats.meta || {})) {
    const lab = document.createElement('label');
    lab.className = 'cat-switch';
    lab.dataset.cat = id;
    lab.title = `${c.about} Off = these ${c.keys.length} rewards / penalties pay 0 from the next rollout (slider values kept).`;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.setAttribute('role', 'switch');
    cb.checked = (rewardCats.enabled || {})[id] !== false;
    const name = document.createElement('span');
    name.textContent = c.label;
    const n = document.createElement('small');
    n.textContent = cb.checked ? `${c.keys.length} on` : 'frozen';
    lab.classList.toggle('off', !cb.checked);
    lab.append(cb, name, n);
    cb.addEventListener('change', async () => {
      cb.disabled = true;
      try {
        const r = await post('/api/rewards/categories', { [id]: cb.checked });
        renderCategories(r);
        status('rewards-status', r.message, 'ok');
      } catch (e) {
        cb.checked = !cb.checked;
        status('rewards-status', e.message, 'err');
      }
      cb.disabled = false;
    });
    box.appendChild(lab);
  }
  $('cat-warning').hidden = (rewardCats.enabled || {}).survival_match !== false;
  markFrozenSliders();
  applyStudioFilter();
}

function rangeRow(kind, key, m, label, className) {
  const row = document.createElement('div');
  row.className = className;
  const start = saved[kind][key];
  row.innerHTML = `<span title="${key}"></span>
    <input type="range" min="${m.min}" max="${m.max}" step="${m.step}" value="${start}">
    <input type="number" min="${m.min}" max="${m.max}" step="${m.step}" value="${start}">`;
  row.querySelector('span').textContent = label;
  if (m.help) row.querySelector('span').appendChild(helpButton(label, m.help));
  const [range, num] = row.querySelectorAll('input');
  const clampTo = (v) => Math.min(Number(m.max), Math.max(Number(m.min), Number(v)));
  range.addEventListener('input', () => edit(kind, key, Number(range.value)));
  num.addEventListener('change', () => edit(kind, key, Number.isFinite(Number(num.value)) ? clampTo(num.value) : saved[kind][key]));
  inputs[kind][key] = { row, set: (v) => { range.value = v; num.value = fmt(Number(v)); } };
  return row;
}
function renderCombat(values, meta, presets) {
  combatMeta = meta;
  for (const key of Object.keys(meta)) {
    const m = meta[key];
    saved.combat[key] = values[key];
    let row;
    if (m.type === 'bool') {
      row = document.createElement('label');
      row.className = 'cb wide';
      row.innerHTML = '<span></span><input type="checkbox">';
      row.querySelector('span').textContent = m.label;
      const cb = row.querySelector('input');
      cb.checked = !!values[key];
      cb.addEventListener('change', () => edit('combat', key, cb.checked));
      inputs.combat[key] = { row, set: (v) => { cb.checked = !!v; } };
    } else if (m.type === 'enum') {
      row = document.createElement('label');
      row.className = 'cb wide';
      row.innerHTML = '<span></span><select></select>';
      row.querySelector('span').textContent = m.label;
      const sel = row.querySelector('select');
      for (const o of m.options) sel.add(new Option(KITS[o] || ENUM_LABELS[o] || o, o));
      sel.value = values[key];
      sel.addEventListener('change', () => edit('combat', key, sel.value));
      inputs.combat[key] = { row, set: (v) => { sel.value = v; } };
    } else row = rangeRow('combat', key, m, m.label, 'cb');
    if (m.help && m.type !== 'number' && m.type !== 'int') row.querySelector('span').appendChild(helpButton(m.label, m.help));
    if (m.about) row.title = m.about;
    row.dataset.key = key;
    row.dataset.kind = 'combat';
  }
  aimPresets = presets || {};
  const bar = $('aim-presets');
  bar.replaceChildren();
  for (const [id, p] of Object.entries(aimPresets)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.id = id;
    b.textContent = p.label;
    b.title = p.about;
    b.addEventListener('click', () => Object.entries(p.values).forEach(([k, v]) => edit('combat', k, v)));
    bar.appendChild(b);
  }
}
function renderRewards(values, meta, presets, groups) {
  rewardMeta = meta;
  rewardPresets = presets || {};
  const row = $('presets');
  row.replaceChildren();
  for (const [id, p] of Object.entries(rewardPresets)) {
    if (id === 'best') continue; // the Best Optimization card above restores rewards AND combat values
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.id = id;
    b.textContent = p.label;
    b.title = p.about;
    b.addEventListener('click', () => {
      for (const [k, v] of Object.entries(p.values)) if (k in inputs.rewards) edit('rewards', k, v);
      $('preset-about').textContent = `${p.label}: ${p.about} Press Save & Apply to use it.`;
    });
    row.appendChild(b);
  }
  // every slider row is built once here; renderStudio() places it in its accordion category card
  rewardGroups = groups || [];
  for (const [key, m] of Object.entries(meta)) {
    saved.rewards[key] = values[key];
    const tone = m.default > 0 && !/^spacing|angle/.test(key) ? 'pos' : m.default < 0 ? 'neg' : '';
    const r = rangeRow('rewards', key, m, m.label || key, 'rw');
    r.querySelector('span').className = tone;
    const g = rewardGroups.find((x) => x.id === m.group);
    r.querySelector('span').title = `${key} (Best Optimization: ${m.default})${m.group ? ` - ${m.group}${g && g.skill ? `, paid while ${g.skill} trains` : ''}` : ''}`;
    r.dataset.key = key;
    r.dataset.kind = 'rewards';
  }
}

// ---- Rewards Studio: 5 collapsible accordion category cards (the Reward Category Freeze Switch categories, in order) ------
// Each card holds the combat mechanics (bot/combat.js SPEC `category`) and the rewards / penalties of that behaviour.
// #rs-search filters by name, key or help text; #rs-modified shows only values that differ from Best Optimization.
let rewardGroups = [];
const STUDIO_OPEN = 'pvprl.rs.open';
function studioOpenSet() {
  try {
    const v = JSON.parse(localStorage.getItem(STUDIO_OPEN));
    if (Array.isArray(v)) return new Set(v);
  } catch (_) { /* default below */ }
  return new Set(['aim_crosshair']);
}
function saveStudioOpen() {
  if (studioFiltering()) return; // a search opens matching cards for the moment only
  const open = [...document.querySelectorAll('#rewards details.rs-cat[open]')].map((d) => d.dataset.cat);
  localStorage.setItem(STUDIO_OPEN, JSON.stringify(open));
}
const studioFiltering = () => !!($('rs-search').value.trim() || $('rs-modified').checked);
function isModified(kind, key) {
  if (kind === 'rewards') return !!rewardMeta[key] && !sameValue(shown('rewards', key), rewardMeta[key].default);
  return key in bestCombatValues && !sameValue(shown('combat', key), bestCombatValues[key]);
}
function renderStudio() {
  const form = $('rewards');
  form.replaceChildren();
  const cats = rewardCats.meta || {};
  const open = studioOpenSet();
  let n = 0;
  for (const [id, c] of Object.entries(cats)) {
    n += 1;
    const card = document.createElement('details');
    card.className = 'rs-cat';
    card.dataset.cat = id;
    card.open = open.has(id);
    const sum = document.createElement('summary');
    const title = document.createElement('span');
    title.className = 'rs-title';
    title.textContent = `${n}. ${c.label}`;
    const info = document.createElement('small');
    info.className = 'rs-info';
    const state = document.createElement('span');
    state.className = 'rs-state';
    sum.append(title, info, state);
    card.appendChild(sum);
    const body = document.createElement('div');
    body.className = 'rs-body';
    if (c.about) {
      const p = document.createElement('p');
      p.className = 'grp-about';
      p.textContent = c.about;
      body.appendChild(p);
    }
    const mech = Object.keys(combatMeta).filter((k) => combatMeta[k].category === id && inputs.combat[k]);
    if (mech.length) {
      const h = document.createElement('h5');
      h.className = 'rs-sub';
      h.textContent = 'Mechanics';
      body.appendChild(h);
      for (const k of mech) body.appendChild(inputs.combat[k].row);
    }
    const keys = (c.keys || []).filter((k) => inputs.rewards[k]);
    if (keys.length) {
      const h = document.createElement('h5');
      h.className = 'rs-sub';
      h.textContent = 'Rewards & penalties';
      body.appendChild(h);
      for (const k of keys) body.appendChild(inputs.rewards[k].row);
    }
    card.appendChild(body);
    card.addEventListener('toggle', saveStudioOpen);
    form.appendChild(card);
  }
  // a combat value with no category (a newer server) still gets a card
  const rest = [...Object.keys(combatMeta).filter((k) => inputs.combat[k] && !cats[combatMeta[k].category]).map((k) => inputs.combat[k].row),
    ...Object.keys(rewardMeta).filter((k) => inputs.rewards[k] && !Object.values(cats).some((c) => (c.keys || []).includes(k))).map((k) => inputs.rewards[k].row)];
  if (rest.length) {
    const card = document.createElement('details');
    card.className = 'rs-cat';
    card.dataset.cat = 'other';
    card.innerHTML = '<summary><span class="rs-title">More</span><small class="rs-info"></small><span class="rs-state"></span></summary><div class="rs-body"></div>';
    card.querySelector('.rs-body').append(...rest);
    form.appendChild(card);
  }
  applyStudioFilter();
}
function applyStudioFilter() {
  const form = $('rewards');
  if (!form || !form.children.length) return;
  const q = $('rs-search').value.trim().toLowerCase();
  const onlyMod = $('rs-modified').checked;
  const filtering = !!(q || onlyMod);
  let shownRows = 0;
  let total = 0;
  for (const card of form.querySelectorAll('details.rs-cat')) {
    let vis = 0;
    let mods = 0;
    const rows = card.querySelectorAll('.rs-body > [data-key]');
    for (const row of rows) {
      const { key, kind } = row.dataset;
      const meta = (kind === 'rewards' ? rewardMeta : combatMeta)[key] || {};
      const h = meta.help || {};
      const text = `${meta.label || ''} ${key} ${h.description || ''}`.toLowerCase();
      const mod = isModified(kind, key);
      row.classList.toggle('modified', mod);
      if (mod) mods += 1;
      const ok = (!q || text.includes(q)) && (!onlyMod || mod);
      row.hidden = !ok;
      if (ok) vis += 1;
    }
    total += rows.length;
    shownRows += vis;
    card.hidden = filtering && !vis;
    if (filtering && vis) card.open = true;
    for (const h of card.querySelectorAll('.rs-sub')) {
      let el = h.nextElementSibling;
      let any = false;
      while (el && !el.classList.contains('rs-sub')) {
        if (!el.hidden) any = true;
        el = el.nextElementSibling;
      }
      h.hidden = !any;
    }
    const frozen = (rewardCats.frozen || []).includes(card.dataset.cat);
    card.classList.toggle('frozen', frozen);
    card.querySelector('.rs-info').textContent = `${rows.length} slider${rows.length === 1 ? '' : 's'}${mods ? ` · ${mods} modified` : ''}`;
    const st = card.querySelector('.rs-state');
    st.textContent = card.dataset.cat === 'other' ? '' : frozen ? 'Frozen' : 'On';
    st.className = `rs-state ${frozen ? 'off' : 'on'}`;
  }
  $('rs-count').textContent = filtering ? `${shownRows} of ${total} shown` : `${total} sliders`;
  $('rs-empty').hidden = !filtering || shownRows > 0;
}
$('rs-search').addEventListener('input', applyStudioFilter);
$('rs-modified').addEventListener('change', applyStudioFilter);
$('rs-toggle-all').addEventListener('click', () => {
  const cards = [...document.querySelectorAll('#rewards details.rs-cat:not([hidden])')];
  const open = !cards.every((c) => c.open);
  cards.forEach((c) => { c.open = open; });
  $('rs-toggle-all').textContent = open ? 'Collapse all' : 'Expand all';
  saveStudioOpen();
});
/** Opens Control Hub > Tuning, expands the cards that hold `keys` (rewards or combat paths) and highlights those rows. */
function highlightTuning(keys) {
  if (uiMode !== 'advanced') setUiMode('advanced'); // Tuning is an Advanced tab
  setDrawer(true);
  showDrawerTab('tuning');
  $('rs-search').value = '';
  $('rs-modified').checked = false;
  applyStudioFilter();
  document.querySelectorAll('#rewards .rs-hl').forEach((r) => r.classList.remove('rs-hl'));
  const rows = (keys || []).map((k) => (inputs.rewards[k] || inputs.combat[k] || {}).row).filter(Boolean);
  for (const row of rows) {
    const card = row.closest('details.rs-cat');
    if (card) card.open = true;
    row.classList.add('rs-hl');
  }
  if (rows[0]) requestAnimationFrame(() => rows[0].scrollIntoView({ block: 'center', behavior: 'smooth' }));
  setTimeout(() => rows.forEach((r) => r.classList.remove('rs-hl')), 9000);
  return rows.length;
}
/** Best Optimization card, preset highlights and the hero Behavior selector all follow the saved + edited values. */
const sameValue = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-9 : a === b);
const shown = (kind, k) => (k in dirty[kind] ? dirty[kind][k] : saved[kind][k]);
function differences(kind, values, read) {
  return Object.entries(values || {}).filter(([k, v]) => k in saved[kind] && !sameValue(read(kind, k), v)).length;
}
function bestDiff(read) {
  return differences('rewards', (rewardPresets.best || {}).values, read) + differences('combat', bestCombatValues, read);
}
function refreshTuningState() {
  for (const b of $('presets').children) b.classList.toggle('on', !differences('rewards', rewardPresets[b.dataset.id].values, shown));
  for (const b of $('aim-presets').children) b.classList.toggle('on', !differences('combat', aimPresets[b.dataset.id].values, shown));
  if (rewardPresets.best) {
    const onDisk = bestDiff((kind, k) => saved[kind][k]);
    const onScreen = bestDiff(shown);
    const active = !onDisk && !onScreen;
    $('best-opt').dataset.state = active ? 'active' : 'custom';
    $('best-badge').textContent = active ? 'Active' : 'Custom';
    $('btn-best').disabled = active;
    $('btn-best').textContent = active ? 'Applied' : 'Apply Best Optimization';
    $('best-state').textContent = active
      ? 'In use: every combat, aim, round and reward value is at its tuned default.'
      : onDisk
        ? `${onDisk} saved value${onDisk === 1 ? '' : 's'} differ${onDisk === 1 ? 's' : ''} from Best Optimization. One click restores and saves them all (your kit is kept).`
        : `${onScreen} unsaved edit${onScreen === 1 ? '' : 's'} differ${onScreen === 1 ? 's' : ''} from Best Optimization (Revert drops them).`;
  }
  syncPresetSelect();
  refreshRush();
  refreshPoison();
  applyStudioFilter();
}
/** Poisoned tuning banner (Tuning + training bar): saved rewards that freeze 1v1 combat (bot/rewards.js POISON_RULES). */
let poisonRules = [];
function poisonedOf(values) {
  return poisonRules.filter((r) => {
    const v = Number((values || {})[r.key]);
    return Number.isFinite(v) && (r.op === '<' ? v < r.limit : v > r.limit);
  }).map((r) => ({ ...r, value: Number(values[r.key]) }));
}
function refreshPoison() {
  const bad = poisonedOf(saved.rewards);
  const why = bad.map((r) => `${r.key} ${r.value} (${r.op === '<' ? 'below' : 'above'} ${r.limit}: ${r.why})`).join('; ');
  for (const id of ['poison-warn', 'poison-bar']) {
    const el = $(id);
    if (!el) continue;
    el.hidden = !bad.length;
    el.querySelector('.poison-why').textContent = why;
  }
}
document.querySelectorAll('.poison-fix').forEach((b) => b.addEventListener('click', async () => {
  b.disabled = true;
  try {
    await applyBest(b.closest('#poison-bar') ? 'quick-status' : 'rewards-status');
  } catch (e) {
    status('rewards-status', e.message, 'err');
  }
  b.disabled = false;
  refreshTuningState();
}));
function fillPresetSelect() {
  const sel = $('preset-select');
  const custom = new Option('Custom (edited in Tuning)', '');
  sel.replaceChildren(...Object.entries(rewardPresets).map(([id, p]) => new Option(p.label, id)), custom);
  syncPresetSelect();
}
function syncPresetSelect() {
  const sel = $('preset-select');
  if (document.activeElement === sel || !Object.keys(rewardPresets).length) return;
  const onDisk = (kind, k) => saved[kind][k];
  const id = Object.keys(rewardPresets).find((p) =>
    !differences('rewards', rewardPresets[p].values, onDisk) && (p !== 'best' || !differences('combat', bestCombatValues, onDisk)));
  const custom = sel.querySelector('option[value=""]');
  if (custom) custom.hidden = !!id;
  sel.value = id || '';
}
async function applyBest(where) {
  const n = Object.keys(dirty.rewards).length + Object.keys(dirty.combat).length;
  if (n && !(await confirmDialog(`You have ${n} unsaved edit${n === 1 ? '' : 's'} in Tuning. Best Optimization replaces them with the tuned values.`, 'Apply Best Optimization', 'Apply Best Optimization?'))) return;
  const r = await post('/api/tuning/best', {}); // config/rewards.json + the combat / aim / round keys of config/settings.json
  await loadTuning();
  status('rewards-status', r.message, 'ok');
  if (where !== 'rewards-status') status(where, 'Best Optimization applied and saved - used from the next round', 'ok');
}
/** Relentless Rush: the calibrated inside-reach rewards + Smart Swing Gate values over the current tuning (POST /api/tuning/rush). */
function refreshRush() {
  if (!rushPreset) return;
  const onDisk = (kind, k) => saved[kind][k];
  const off = differences('rewards', rushPreset.rewards, onDisk) + differences('combat', rushPreset.combat, onDisk);
  $('rush-opt').dataset.state = off ? 'custom' : 'active';
  $('rush-badge').textContent = off ? 'Custom' : 'Active';
  $('btn-rush').textContent = off ? 'Apply Relentless Rush' : 'Applied';
  $('btn-rush').disabled = !off;
}
$('btn-rush').addEventListener('click', async () => {
  const n = Object.keys(dirty.rewards).length + Object.keys(dirty.combat).length;
  if (n && !(await confirmDialog(`You have ${n} unsaved edit${n === 1 ? '' : 's'} in Tuning. Relentless Rush saves its 11 values; your other unsaved edits are dropped.`, 'Apply Relentless Rush', 'Apply Relentless Rush?'))) return;
  $('btn-rush').disabled = true;
  try {
    const r = await post('/api/tuning/rush', {});
    await loadTuning();
    status('rewards-status', r.message, 'ok');
  } catch (e) {
    status('rewards-status', e.message, 'err');
    refreshRush();
  }
});
/** Pro Kit & Balance Presets: kit + rewards + combat of one format in one save (POST /api/tuning/pro). */
function renderPro(list) {
  const bar = $('pro-presets');
  bar.replaceChildren();
  for (const p of list || []) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.id = p.id;
    b.textContent = p.label;
    b.title = p.about;
    b.addEventListener('click', async () => {
      const n = Object.keys(dirty.rewards).length + Object.keys(dirty.combat).length;
      const msg = `${p.about}${n ? ` Your ${n} unsaved edit${n === 1 ? '' : 's'} in Tuning will be replaced.` : ''} Kit: ${KITS[p.kit] || p.kit}. Rewards and combat values are saved; the brain is not changed.`;
      if (!(await confirmDialog(msg, `Apply ${p.label}`, `Apply ${p.label}?`))) return;
      try {
        const r = await post('/api/tuning/pro', { id: p.id });
        await loadTuning();
        status('rewards-status', r.message, 'ok');
        $('pro-about').textContent = `${p.label}: ${p.about}`;
      } catch (e) {
        status('rewards-status', e.message, 'err');
      }
    });
    bar.appendChild(b);
  }
}
async function loadTuning() {
  const [rw, cb] = await Promise.all([fetch('/api/rewards').then((r) => r.json()), fetch('/api/combat').then((r) => r.json())]);
  for (const k of ['rewards', 'combat']) {
    saved[k] = {};
    for (const key of Object.keys(dirty[k])) delete dirty[k][key];
    inputs[k] = {};
  }
  bestCombatValues = cb.best || {};
  rushPreset = rw.rush || null;
  poisonRules = Array.isArray(rw.poison_rules) ? rw.poison_rules : poisonRules;
  if (rw.categories && rw.categories.meta) rewardCats = rw.categories;
  renderRewards(rw.values, rw.meta, rw.presets, rw.groups);
  renderCombat(cb.values, cb.meta, cb.presets);
  renderStudio();
  renderPro(cb.pro);
  showKitStyle(cb.kit_style, cb.values && cb.values['kit.preset']);
  renderCategories(rw.categories);
  $('tuning-save').disabled = $('tuning-revert').disabled = true;
  fillPresetSelect();
  refreshTuningState();
}
const loadRewards = loadTuning; // PIN unlock re-reads the panel
/** After Save / external change: adopt the server's values without touching inputs the user is still editing. */
function adoptSaved(kind, values) {
  for (const [key, v] of Object.entries(values)) {
    if (!(key in inputs[kind])) continue;
    saved[kind][key] = v;
    if (!(key in dirty[kind])) inputs[kind][key].set(v);
  }
  refreshTuningState();
}
$('tuning-save').addEventListener('click', async () => {
  const body = { rewards: { ...dirty.rewards }, combat: { ...dirty.combat } };
  $('tuning-save').disabled = true;
  try {
    const r = await post('/api/tuning', body);
    for (const kind of ['rewards', 'combat']) {
      for (const key of Object.keys(body[kind])) {
        saved[kind][key] = body[kind][key];
        delete dirty[kind][key];
        inputs[kind][key].row.classList.remove('dirty');
      }
    }
    adoptSaved('rewards', r.rewards || {});
    adoptSaved('combat', r.values || {});
    $('tuning-revert').disabled = true;
    refreshTuningState();
    status('rewards-status', r.message, 'ok');
    status('quick-status', 'Settings saved', 'ok');
  } catch (e) {
    $('tuning-save').disabled = false;
    status('rewards-status', e.message, 'err');
  }
});
$('tuning-revert').addEventListener('click', () => {
  for (const kind of ['rewards', 'combat']) {
    for (const key of Object.keys(dirty[kind])) {
      inputs[kind][key].set(saved[kind][key]);
      inputs[kind][key].row.classList.remove('dirty');
      delete dirty[kind][key];
    }
  }
  $('tuning-save').disabled = $('tuning-revert').disabled = true;
  refreshTuningState();
  status('rewards-status', 'edits reverted', 'ok');
});
$('btn-best').addEventListener('click', async () => {
  $('btn-best').disabled = true;
  try {
    await applyBest('quick-status');
  } catch (e) {
    status('rewards-status', e.message, 'err');
  }
  refreshTuningState();
});

// ---- Brains folder manager: self-contained folders in models/ + recoverable trash --------------------------------
const fmtSize = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const KITS = { sword: 'Sword', axe_shield: 'Axe + Shield', utility: 'Full Utility', uhc: 'UHC / Diamond', smp: 'SMP / Utility', mace: 'Mace & Wind', potpvp: 'PotPvP' };
const ENUM_LABELS = { wtap: 'W-tap (release W 1 tick)', stap: 'S-tap (tap S 1 tick)', off: 'Off (brain only)' };
const cancelled = (message) => Object.assign(new Error(message), { cancelled: true }); // a dismissed prompt is not an error
function brainButton(label, title, run) {
  const b = document.createElement('button');
  b.textContent = label;
  b.title = title;
  b.addEventListener('click', async () => {
    try {
      status('brains-status', (await run()).message, 'ok');
      await loadBrains();
    } catch (e) {
      status('brains-status', e.message, e.cancelled ? '' : 'err');
    }
  });
  return b;
}
function brainRow(text, meta, cls, buttons) {
  const li = document.createElement('li');
  li.className = cls;
  li.innerHTML = '<div><div class="nm"></div><div class="meta"></div></div><div class="btns"></div>';
  li.querySelector('.nm').textContent = text;
  li.querySelector('.meta').textContent = meta;
  for (const b of buttons) li.querySelector('.btns').appendChild(b);
  return li;
}
function showBrainTab(tab) {
  document.querySelectorAll('[data-btab]').forEach((b) => b.classList.toggle('on', b.dataset.btab === tab));
  $('brain-list').hidden = tab !== 'brains';
  $('brain-new').hidden = tab !== 'brains';
  $('trash-list').hidden = tab !== 'trash';
}
document.querySelectorAll('[data-btab]').forEach((b) => b.addEventListener('click', () => showBrainTab(b.dataset.btab)));
/** The Simple-mode brain dropdown mirrors the brain list. */
function fillBrainSelect(d) {
  const sel = $('brain-select');
  sel.replaceChildren(...d.models.map((m) => new Option(`${m.display_name || m.name} (Elo ${m.elo === null ? '--' : Math.round(m.elo)})`, m.name)));
  if (d.active && !d.models.some((m) => m.name === d.active)) sel.append(new Option(`${d.active} (new, saves on first checkpoint)`, d.active)); // a brand-new brain has no folder until its first save
  sel.value = d.active;
}
async function fetchBrains() {
  const r = await fetch('/api/models', { cache: 'no-store' });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  showStarter(d);
  return d;
}
async function loadBrains() {
  loadDemos().catch(() => {});
  const d = await fetchBrains();
  fillBrainSelect(d);
  fillMatchForm(d);
  const list = $('brain-list');
  list.replaceChildren();
  if (!d.models.length) list.innerHTML = '<li><span class="meta">No brains yet. Create one above, or press Start and the first one is saved automatically.</span></li>';
  for (const m of d.models) {
    const tags = [m.active ? 'ACTIVE' : '', m.opponent ? 'SPARRING' : ''].filter(Boolean).join(' + ');
    const meta = [
      `Elo ${m.elo === null ? '--' : Math.round(m.elo)}`,
      `${Number(m.total_steps).toLocaleString()} steps`,
      `${Number(m.episodes || 0).toLocaleString()} rounds`,
      m.device ? `trained on ${m.device}` : '',
      m.kit_preset ? `kit ${KITS[m.kit_preset] || m.kit_preset}` : 'kit --',
      m.gauntlet_last ? `Gauntlet ${m.gauntlet_last.tier}${m.gauntlet_last.win_pct === null ? '' : ` (${Math.round(m.gauntlet_last.win_pct)}%)`}` : '',
      m.best_peak ? `best_peak ${m.best_peak.snapshot_elo === null ? '' : `${Math.round(m.best_peak.snapshot_elo)} Elo`}${m.best_peak.reason === 'gauntlet' ? ' (gauntlet)' : ''}` : '',
      fmtSize(m.size),
      tags,
    ].filter(Boolean).join(' - ');
    const btns = [];
    if (!m.active) btns.push(brainButton('Set Active Brain', 'Train / fight with this brain (switches live; the current one is saved first)', () => post('/api/models/select', { name: m.name })));
    btns.push(m.opponent
      ? brainButton('Clear Sparring Opponent', 'Go back to playing against your own past selves', () => post('/api/models/select', { opponent: null }))
      : brainButton('Set Sparring Opponent', 'Team B plays a frozen copy of this brain', () => post('/api/models/select', { opponent: m.name })));
    btns.push(brainButton('Rename', 'Renames the folder in models/', async () => {
      const to = await promptDialog(`New name for "${m.name}" (letters, digits, _ - .)`, m.name, 'Rename', 'Rename brain');
      if (!to || to === m.name) return Promise.reject(cancelled('rename cancelled'));
      return post('/api/models/rename', { name: m.name, to: to.trim() });
    }));
    btns.push(brainButton('Clone Brain', `Copies ${m.name} to ${m.name}_pro in one click: an independent copy to experiment on (${m.name} is never changed)`, () => post('/api/models/clone', { name: m.name })));
    btns.push(brainButton('Fine-Tune on My Duels', `Behaviour cloning on your recorded duels against the bot (replays/human_demos/), then an optional self-play polish. Elo, steps and best_peak/ stay as they are.${m.name === 'default_brain' ? ' Clone this brain first: fine-tuning default_brain itself asks for confirmation.' : ''}`, async () => {
      const confirmMain = m.name === 'default_brain';
      if (confirmMain && !(await confirmDialog('Fine-tune default_brain itself? Cloning it first (Clone Brain) is safer. Its current weights are kept in default_brain/best_peak/ either way.', 'Fine-tune default_brain', 'Fine-tune your main brain?'))) {
        throw cancelled('fine-tune cancelled');
      }
      const polish = await confirmDialog(`Fine-tune ${m.name} on your recorded duels now. Also start a self-play polish (Training on ${m.name}) afterwards? Cancel = fine-tune only.`, 'Fine-tune + polish', 'Self-play polish too?');
      status('brains-status', `Fine-tuning ${m.name} on your duels... (this can take a minute)`, '');
      return post('/api/models/finetune', { name: m.name, confirm: confirmMain, polish });
    }));
    btns.push(brainButton('Export Brain', `Portable copy of ${m.name} in exports/ (next to models/, never inside it): weights.pt, metadata.json, rewards and frozen skills plus brain.json with a checksum per file. No .zip; ${m.name} is only read.`, () => post('/api/models/export', { name: m.name })));
    btns.push(brainButton('Duplicate', 'Copies the brain into a new, independent folder', async () => {
      const to = await promptDialog(`Name for the copy of "${m.name}"`, `${m.name}-copy`, 'Duplicate', 'Duplicate brain');
      if (!to) return Promise.reject(cancelled('duplicate cancelled'));
      return post('/api/models/duplicate', { name: m.name, to: to.trim() });
    }));
    btns.push(brainButton('Delete (Move to Trash)', 'Moves the folder to models/trash_backups/ - you can restore it', () => post('/api/models/delete', { name: m.name })));
    list.appendChild(brainRow(m.display_name || m.name, meta, m.active ? 'active' : m.opponent ? 'sparring' : '', btns));
  }
  const trash = $('trash-list');
  trash.replaceChildren();
  $('trash-count').textContent = d.trash.length ? `(${d.trash.length})` : '';
  if (!d.trash.length) trash.innerHTML = '<li><span class="meta">Trash is empty. Deleted brains wait here in models/trash_backups/ until you restore them.</span></li>';
  for (const t of d.trash) {
    trash.appendChild(brainRow(t.name, `deleted ${new Date(t.deleted_at).toLocaleString()} - models/trash_backups/${t.id}`, '', [
      brainButton('Restore', 'Move it back into models/', () => post('/api/models/restore', { id: t.id })),
      brainButton('Delete Forever', 'Permanently removes this one trashed brain (cannot be undone)', async () => {
        if (!(await confirmDialog(`Permanently delete "${t.name}" from the trash? This cannot be undone.`, 'Delete forever', 'Delete forever?'))) throw cancelled('kept in trash');
        return post('/api/models/purge', { id: t.id });
      }),
    ]));
  }
  showVault(d.vault);
  showExports(d.exports || []);
  await loadGauntlet().catch(() => {});
  await loadTournament().catch(() => {});
  await loadSkills();
}
/** Brains > Shared Brains (exports/): exported or received brain folders, each importable as a NEW brain (checksums first). */
function showExports(list) {
  const ul = $('export-list');
  ul.replaceChildren();
  if (!list.length) {
    ul.innerHTML = '<li><span class="meta">Nothing in exports/ yet. Use a brain\'s Export Brain button, or drop a shared brain folder into exports/.</span></li>';
    return;
  }
  for (const x of list) {
    const meta = x.valid
      ? [`Elo ${x.elo === null ? '--' : Math.round(x.elo)}`, `${Number(x.total_steps || 0).toLocaleString()} steps`, x.exported_at ? `exported ${new Date(x.exported_at).toLocaleString()}` : '', `exports/${x.id}/`].filter(Boolean).join(' - ')
      : `exports/${x.id}/ has no brain.json manifest: not importable`;
    const btns = x.valid ? [brainButton('Import as New Brain', `Copies exports/${x.id}/ into models/ as a new brain after checking every file's checksum. Never overwrites a brain.`, async () => {
      const to = await promptDialog(`Name for the imported brain (letters, digits, _ - .). Leave it as is to keep "${x.name}" (or ${x.name}-imported when that name is taken).`, x.name, 'Import', 'Import shared brain');
      if (to === null || to === undefined) return Promise.reject(cancelled('import cancelled'));
      const name = to.trim();
      return post('/api/models/import', name && name !== x.name ? { id: x.id, name } : { id: x.id });
    })] : [];
    ul.appendChild(brainRow(x.display_name || x.name, meta, '', btns));
  }
}
/** Brains > external backup vault (~/.mc-rl-bot-backups/): what it holds and what this folder is missing. */
function showVault(v) {
  const info = $('vault-info');
  const btn = $('vault-restore');
  if (!v || !v.enabled) {
    info.textContent = 'External backup is off (MCRL_VAULT=off).';
    btn.disabled = true;
    return;
  }
  const when = v.updated_at ? `last backup ${new Date(v.updated_at).toLocaleString()}` : 'no backup yet';
  const missing = v.missing && v.missing.length ? ` - missing here: ${v.missing.join(', ')}` : '';
  info.textContent = `External backup ${v.path}: ${v.brains.length} brain(s), ${v.skills.length} custom skill(s), ${when}${missing}`;
  info.title = `Brains, custom skills and config/settings.json are copied here on every save, so a moved or re-cloned folder gets them back. ${v.brains.join(', ')}`;
  btn.disabled = !v.brains.length && !v.skills.length;
}
$('vault-restore').addEventListener('click', async () => {
  status('brains-status', 'restoring from the external backup...');
  try {
    const r = await post('/api/models/vault-restore', {});
    await loadBrains(); // the list shows the restored brains BEFORE the "Restored ..." line appears
    status('brains-status', r.message, 'ok');
  } catch (err) {
    status('brains-status', err.message, 'err');
  }
});
const SKILL_MODES = [['active', 'Train (Editable)'], ['frozen', 'Freeze (Keep & Use)'], ['off', 'Off']];
let skillData = { skills: [], catalog: null };
async function loadSkills() {
  const d = await (await fetch('/api/skills', { cache: 'no-store' })).json();
  skillData = d;
  const list = $('skill-list');
  list.replaceChildren();
  if (!d.skills.length) list.innerHTML = '<li><span class="meta">No skills found. Add a folder with a skill.json to skills/ (see the README).</span></li>';
  for (const k of d.skills) {
    const li = document.createElement('li');
    li.className = `mode-${k.mode}`;
    li.innerHTML = '<div><div class="nm"></div><div class="meta"></div></div><div class="btns"><span class="cat"></span><span class="badge"></span><select aria-label="Skill mode"></select></div>';
    li.querySelector('.nm').textContent = k.name;
    li.querySelector('.meta').textContent = [k.description, k.rewards.length ? `rewards: ${k.rewards.join(', ')}` : '', k.items.length ? `items: ${k.items.join(', ')}` : ''].filter(Boolean).join(' - ');
    li.querySelector('.cat').textContent = k.shipped ? k.category : `${k.category} · custom`;
    const badge = li.querySelector('.badge');
    if (k.mode === 'frozen') {
      badge.textContent = 'Locked';
      badge.title = 'Frozen: still used, but new training cannot overwrite it';
    } else if (k.snapshot) {
      badge.textContent = 'Saved Skill Ready';
      badge.title = `Snapshot kept in models/<brain>/frozen_skills/${k.id}/ - switch to Freeze to use and protect it`;
    } else badge.hidden = true;
    const sel = li.querySelector('select');
    for (const [v, label] of SKILL_MODES) sel.add(new Option(label, v));
    sel.value = k.mode;
    sel.title = 'Train = rewards shape it. Freeze = keep using what it learned, protected from overwriting. Off = disabled (a saved snapshot stays on disk).';
    sel.addEventListener('change', async () => {
      try {
        status('skills-status', (await post('/api/skills', { id: k.id, mode: sel.value })).message, 'ok');
        await loadSkills();
      } catch (e) {
        sel.value = k.mode;
        status('skills-status', e.message, 'err');
      }
    });
    if (k.snapshot) {
      const reset = document.createElement('button');
      reset.textContent = 'Reset Skill';
      reset.title = 'Wipes this skill\'s saved snapshot so it starts fresh';
      reset.addEventListener('click', async () => {
        if (!(await confirmDialog(`Its saved snapshot is permanently deleted and the skill starts fresh. This cannot be undone.`, 'Reset skill', `Reset "${k.name}"?`))) return;
        try {
          status('skills-status', (await post('/api/skills/reset', { id: k.id })).message, 'ok');
          await loadSkills();
        } catch (e) {
          status('skills-status', e.message, 'err');
        }
      });
      li.querySelector('.btns').appendChild(reset);
    }
    list.appendChild(li);
  }
  for (const p of d.problems || []) {
    const li = document.createElement('li');
    li.innerHTML = '<span class="meta"></span>';
    li.querySelector('.meta').textContent = `skills/${p.folder}: ${p.error} (skipped)`;
    list.appendChild(li);
  }
}
// ---- Skill Selector Modal: "Which skill do you want to edit?" -> the skills in skills/ + "+ Create New Custom Skill" ----------
// A custom skill's skill.json is saved by POST /api/skills/save (create = a new skills/<id>/ from skills/_template/); the
// shipped skills keep their skill.json: their mode is set here and "Tune Its Rewards" highlights their sliders in Tuning.
const sk = { skill: null, create: false };
async function openSkillPicker() {
  await loadSkills();
  const pick = $('skill-pick');
  pick.replaceChildren();
  for (const k of skillData.skills) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sk-pick';
    b.dataset.skill = k.id;
    b.innerHTML = '<b></b><small></small>';
    b.querySelector('b').textContent = k.name;
    b.querySelector('small').textContent = `${k.id} · ${k.category} · ${(SKILL_MODES.find(([v]) => v === k.mode) || [, k.mode])[1]}${k.shipped ? ' · shipped' : ' · custom'}`;
    b.addEventListener('click', () => editSkill(k));
    pick.appendChild(b);
  }
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'sk-pick sk-new';
  add.id = 'skill-create';
  add.innerHTML = '<b>+ Create New Custom Skill</b><small>a new folder in skills/ from the _template (git-ignored, backed up outside the repository)</small>';
  add.addEventListener('click', () => editSkill(null));
  pick.appendChild(add);
  pick.hidden = false;
  $('skill-form').hidden = true;
  $('skill-dialog-title').textContent = 'Which skill do you want to edit?';
  status('skill-form-status', '');
  $('skill-dialog').hidden = false;
}
function skillChecks(box, values, chosen, label) {
  box.replaceChildren();
  for (const v of values) {
    const lab = document.createElement('label');
    lab.className = 'sk-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = v;
    cb.checked = chosen.includes(v);
    const t = document.createElement('span');
    t.textContent = label(v);
    lab.title = v;
    lab.append(cb, t);
    box.appendChild(lab);
  }
}
function editSkill(k) {
  const cat = skillData.catalog || { categories: ['combat', 'movement', 'utility', 'team'], items: [], rewards: Object.keys(rewardMeta) };
  sk.skill = k;
  sk.create = !k;
  const ro = !!(k && k.shipped);
  $('skill-pick').hidden = true;
  $('skill-form').hidden = false;
  $('skill-dialog-title').textContent = k ? `Edit ${k.name}` : 'Create New Custom Skill';
  $('sk-id').value = k ? k.id : '';
  $('sk-id').readOnly = !!k;
  $('sk-name').value = k ? k.name : '';
  $('sk-desc').value = k ? k.description : '';
  $('sk-cat').replaceChildren(...cat.categories.map((c) => new Option(c, c)));
  $('sk-cat').value = k ? k.category : 'combat';
  $('sk-mode').replaceChildren(...SKILL_MODES.map(([v, label]) => new Option(label, v)));
  $('sk-mode').value = k ? k.mode : 'off';
  skillChecks($('sk-rewards'), cat.rewards, k ? k.rewards : [], (v) => (rewardMeta[v] && rewardMeta[v].label) || v);
  skillChecks($('sk-items'), cat.items, k ? k.items : [], (v) => KITS[v] || v.replace(/_/g, ' '));
  for (const el of [$('sk-name'), $('sk-desc'), $('sk-cat'), ...$('skill-form').querySelectorAll('.sk-checks input')]) el.disabled = ro;
  $('sk-tune').disabled = !k || !k.rewards.length;
  $('skill-form-note').textContent = ro
    ? `${k.id} is a shipped skill: its skill.json stays as shipped. Change its mode here, or Tune Its Rewards in Tuning.`
    : k ? `Saves skills/${k.id}/skill.json (your own skill: git-ignored and backed up outside the repository).`
      : 'Creates skills/<id>/ with a skill.json and a hooks.py from skills/_template/. It starts Off; set it to Train when it is ready.';
  status('skill-form-status', '');
  (k ? $('sk-name') : $('sk-id')).focus({ preventScroll: true });
}
const checked = (box) => [...box.querySelectorAll('input:checked')].map((c) => c.value);
$('skill-edit').addEventListener('click', () => openSkillPicker().catch((e) => status('skills-status', e.message, 'err')));
$('sk-back').addEventListener('click', () => openSkillPicker().catch(() => {}));
$('sk-tune').addEventListener('click', () => {
  const keys = sk.skill ? sk.skill.rewards : [];
  $('skill-dialog').hidden = true;
  if (keys.length) highlightTuning(keys);
});
$('skill-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('sk-id').value.trim();
  const mode = $('sk-mode').value;
  $('sk-save').disabled = true;
  try {
    let msg = '';
    if (!(sk.skill && sk.skill.shipped)) {
      const r = await post('/api/skills/save', {
        id, create: sk.create, name: $('sk-name').value.trim() || id, description: $('sk-desc').value.trim(), category: $('sk-cat').value,
        rewards: checked($('sk-rewards')), items: checked($('sk-items')),
      });
      msg = r.message;
    }
    if (!sk.create ? mode !== sk.skill.mode : mode !== 'off') msg = (await post('/api/skills', { id, mode })).message;
    await loadSkills();
    sk.skill = skillData.skills.find((x) => x.id === id) || sk.skill;
    sk.create = false;
    $('sk-id').readOnly = true;
    status('skill-form-status', msg || 'Nothing changed', 'ok');
    status('skills-status', msg || '', 'ok');
  } catch (err) {
    status('skill-form-status', err.message, 'err');
  }
  $('sk-save').disabled = false;
});
document.querySelector('[data-tab="skills"]').addEventListener('click', () => loadSkills().catch((e) => status('skills-status', e.message, 'err')));

// Warm-Start Fresh Brain from Replays: a fresh 0-step brain behaviour-cloned on replays/human_demos/ (POST /api/models/warmstart)
$('brain-warmstart').addEventListener('click', async () => {
  const input = $('brain-new-name');
  const name = input.value.trim();
  if (!name || !input.checkValidity()) {
    input.reportValidity();
    status('brains-status', 'Type a name for the warm-started brain first.', 'err');
    return;
  }
  const b = $('brain-warmstart');
  b.disabled = true;
  status('brains-status', `warm-starting "${name}" from your recorded duels (this can take a few minutes)...`);
  try {
    status('brains-status', (await post('/api/models/warmstart', { name })).message, 'ok');
    input.value = '';
    await loadBrains();
  } catch (err) {
    status('brains-status', err.message, 'err');
  } finally {
    b.disabled = false;
  }
});
$('brain-new').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('brain-new-name').value.trim();
  status('brains-status', `creating fresh brain "${name}" (0 steps, tuning snapshot saved)...`);
  try {
    status('brains-status', (await post('/api/models/create', { name })).message, 'ok');
    $('brain-new-name').value = '';
    await loadBrains();
  } catch (err) {
    status('brains-status', err.message, 'err');
  }
});
$('brain-select').addEventListener('change', async () => {
  try {
    status('quick-status', (await post('/api/models/select', { name: $('brain-select').value })).message, 'ok');
    await loadBrains();
  } catch (e) {
    status('quick-status', e.message, 'err');
    loadBrains().catch(() => {});
  }
});
$('preset-select').addEventListener('change', async () => {
  const sel = $('preset-select');
  const p = rewardPresets[sel.value];
  if (!p) return;
  try {
    if (sel.value === 'best') await applyBest('quick-status');
    else {
      const r = await post('/api/rewards', p.values);
      adoptSaved('rewards', r.values || {});
      status('quick-status', `${p.label}: ${p.about}`, 'ok');
    }
  } catch (e) {
    status('quick-status', e.message, 'err');
  }
  sel.blur();
  syncPresetSelect();
});
async function openBrains(tab) {
  setDrawer(true);
  showDrawerTab('brains');
  showBrainTab(tab);
  status('brains-status', '');
  try {
    await loadBrains();
  } catch (e) {
    status('brains-status', e.message, 'err');
  }
}
$('save-chip').addEventListener('click', () => openBrains('brains')); // brain status shortcut: Control Hub > Brains

// ---- telemetry socket + boot --------------------------------------------------------------------------------
const ORIGIN = location.origin;
let wsUp = false;
let pingOk = null;
function setConn(state, text, title) {
  const el = $('conn');
  el.className = `conn ${state}`;
  $('conn-text').textContent = text;
  el.title = title || '';
  $('offline').hidden = state === 'connected';
  $('offline-url').textContent = ORIGIN;
}
function renderConn() {
  if (pingOk === null) return setConn('connecting', 'Connecting...', `Contacting ${ORIGIN}`);
  if (!pingOk) return setConn('offline', 'Backend offline', `${ORIGIN} does not answer. Start START.bat / ./start.sh; the dashboard reconnects by itself.`);
  if (!wsUp) return setConn('connecting', 'Backend up - live feed starting', `${ORIGIN} answers; waiting for the live telemetry socket`);
  setConn('connected', `Connected · ${connScope(location.hostname)}`, `Connected to ${location.host} (${ORIGIN}): live telemetry`);
}
async function pingLoop() {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 2500);
  try {
    const r = await fetch('/api/ping', { cache: 'no-store', signal: ctl.signal });
    pingOk = r.ok;
  } catch (_) {
    pingOk = false;
  }
  clearTimeout(t);
  renderConn();
  setTimeout(pingLoop, pingOk && wsUp ? 5000 : 1500);
}
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    liveWs = ws;
    reportView(true); // a reconnect starts at full 3D frames until told otherwise
    wsUp = true;
    renderConn();
    refreshSaveChip();
    refreshCoreSkills();
  };
  ws.onmessage = (e) => applyFrame(JSON.parse(e.data));
  ws.onclose = () => {
    wsUp = false;
    renderConn();
    setTimeout(connect, 1500);
  };
}
// ---- Simple mode: core skill modes + safe-save status -------------------------------------------------
const CORE_SKILLS = ['sword_pvp', 'axe_pvp', 'shield_pvp'];
async function refreshCoreSkills() {
  try {
    const d = await (await fetch('/api/skills', { cache: 'no-store' })).json();
    const box = $('core-skills');
    box.replaceChildren();
    for (const k of CORE_SKILLS.map((id) => d.skills.find((x) => x.id === id)).filter(Boolean)) {
      const lab = document.createElement('label');
      lab.className = `coreskill mode-${k.mode}`;
      lab.title = `${k.description}`;
      lab.innerHTML = '<span></span><select aria-label="Skill mode"></select>';
      lab.querySelector('span').textContent = k.name.replace(' PvP', '').replace(' Defense', '');
      const sel = lab.querySelector('select');
      for (const [v, label] of SKILL_MODES) sel.add(new Option(label, v));
      sel.value = k.mode;
      sel.addEventListener('change', async () => {
        try {
          status('quick-status', (await post('/api/skills', { id: k.id, mode: sel.value })).message, 'ok');
        } catch (e) {
          status('quick-status', e.message, 'err');
        }
        refreshCoreSkills();
      });
      box.appendChild(lab);
    }
  } catch (_) {
    /* backend offline: the connection badge already says so */
  }
}
function setSaveChip(text, ok = true) {
  const c = $('save-chip');
  c.classList.toggle('ok', ok);
  c.classList.toggle('bad', !ok);
  c.querySelector('span').textContent = text;
}
async function refreshSaveChip() {
  try {
    const d = await fetchBrains();
    const m = d.models.find((x) => x.active);
    if (!m) return setSaveChip('No save yet', false);
    const when = m.last_updated ? ` ${new Date(m.last_updated).toLocaleTimeString()}` : '';
    setSaveChip(`Saved${when} - ${m.name} - ${Number(m.total_steps).toLocaleString()} steps - Elo ${m.elo === null ? '--' : Math.round(m.elo)}`);
  } catch (_) {
    /* spectators cannot list brains */
  }
}
setInterval(() => wsUp && refreshSaveChip(), 20000);
async function boot() {
  try {
    applyFrame(await refreshState());
  } catch (_) {
    /* server still starting */
  }
  loadTuning().catch((e) => status('rewards-status', e.message, 'err'));
  loadHardware().catch((e) => status('hw-status', e.message, 'err'));
  fetchBrains().then(fillBrainSelect).catch(() => {}); // spectators cannot list brains; the dropdown stays empty for them
  pingLoop();
  connect();
}

// ---- Section 6: Combat Coach, Replay Studio, Clone / Compare Brains, Training History ------------------------
const paneOpen = (name) => !$('drawer').classList.contains('closed') && !document.querySelector(`[data-pane="${name}"]`).hidden;
const numText = (v, unit = '') => (v === null || v === undefined ? '--' : `${typeof v === 'number' && !Number.isInteger(v) ? Number(v.toFixed(2)) : v}${unit}`);

/** Live AI Combat Coach (Coach & Replays tab): metrics of the last 100 engagements and the findings with 1-click fixes. */
async function loadCoach() {
  const r = await fetch('/api/coach', { cache: 'no-store' });
  if (!r.ok) return;
  const d = await r.json();
  const m = d.metrics || {};
  const chip = (label, value, title = '') => `<span class="chip-kpi" title="${esc(title)}"><small>${esc(label)}</small><b>${esc(value)}</b></span>`;
  $('coach-metrics').innerHTML = m.engagements
    ? chip('Engagements', `${m.engagements} / ${d.window}`, 'finished training rounds analysed (one round in one arena)') +
      chip('Early swings', numText(m.early_pct, '%'), 'swings below the 0.90 attack charge') +
      chip('Retreat', numText(m.retreat_pct, '%'), 'S instead of W right after landing a hit') +
      chip('Falling crits', numText(m.crit_pct, '%'), 'share of landed hits') +
      chip('Hit %', numText(m.hit_pct, '%'), 'landed / swung melee hits (target 50-75 %)') +
      chip('Hits/min', numText(m.hits_per_min), 'landed hits per minute of game time per arena (target 18+)') +
      chip('Win %', numText(m.win_pct, '%')) +
      chip('Avg combo', numText(m.avg_combo)) +
      chip('Dmg ratio', numText(m.damage_ratio), 'damage dealt / damage taken')
    : '<span class="meta">Waiting for training rounds: the coach reads the learner in every training arena (not 1v1 Match, server bots or the Gauntlet).</span>';
  const list = $('coach-findings');
  list.replaceChildren();
  if (m.engagements && m.engagements < d.min_engagements) {
    list.innerHTML = `<li class="ok"><span class="meta">Collecting: ${m.engagements} of ${d.min_engagements} engagements before the first verdict.</span></li>`;
  } else if (m.engagements && !d.findings.length) {
    list.innerHTML = '<li class="ok"><b>No problems found</b><span class="meta">Spacing, cooldown discipline, pressure and crits all look healthy in the last engagements.</span></li>';
  }
  advisor.list = advisorChanges(d.suggestions);
  for (const f of d.findings) {
    const li = document.createElement('li');
    li.className = `sev-${f.severity}`;
    li.innerHTML = '<b></b><span class="meta"></span>';
    li.querySelector('b').textContent = f.title;
    li.querySelector('.meta').textContent = f.applied ? `${f.detail} ${f.applied}.` : f.detail;
    if (f.fix && advisor.list.some((x) => x.id === f.id)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'primary';
      b.dataset.control = '';
      b.textContent = 'Review Fix';
      b.title = `${f.fix.label}: see the before / after graphic and the exact changes first`;
      b.addEventListener('click', () => openAdvisor(f.id));
      li.appendChild(b);
    }
    list.appendChild(li);
  }
  return d;
}

// ---- Visual AI Smart Suggestion Advisor (#advisor-dialog) -----------------------------------------------------------
// GET /api/coach `suggestions` (bot/advisor.js): SVG before / after, Current -> Suggested diffs and one sentence.
// Allow & Apply = POST /api/coach/fix; I'll Change Them Myself = Control Hub > Tuning, the cards opened, the rows highlighted.
// While training, a new suggestion opens the dialog once per browser session (sessionStorage), unless switched off.
const advisor = { list: [], id: null };
const ADVISOR_SEEN = 'pvprl.advisor.seen';
const ADVISOR_AUTO = 'pvprl.advisor.auto';
const advisorValue = (v) => (v === null || v === undefined ? '--' : typeof v === 'boolean' ? (v ? 'On' : 'Off') : typeof v === 'number' ? fmt(v) : String(v));
/** Suggestions that would really change a value: rows with |current - suggested| < 1e-6 are dropped, an empty one is never shown. */
function advisorChanges(list) {
  return (list || []).map((sug) => ({ ...sug, diffs: (sug.diffs || []).filter((d) => !advisorNoop(d.current, d.suggested)) })).filter((sug) => sug.diffs.length);
}
function advisorNoop(cur, next) {
  if (cur === null || cur === undefined) return false;
  if (typeof cur === 'number' && typeof next === 'number') return Math.abs(cur - next) < 1e-6;
  return JSON.stringify(cur) === JSON.stringify(next);
}
function openAdvisor(id) {
  const list = advisor.list = advisorChanges(advisor.list);
  const sug = list.find((x) => x.id === id) || list[0];
  if (!sug) {
    $('advisor-dialog').hidden = true; // nothing would change: no modal
    return false;
  }
  advisor.id = sug.id;
  $('advisor-title').textContent = sug.title;
  $('advisor-sentence').textContent = sug.sentence;
  const sev = $('advisor-sev');
  sev.textContent = sug.severity === 'high' ? 'High impact' : sug.severity === 'medium' ? 'Medium impact' : 'Tip';
  sev.dataset.sev = sug.severity || '';
  $('advisor-nav').textContent = list.length > 1 ? `${list.indexOf(sug) + 1} of ${list.length}` : '';
  $('advisor-graphic').innerHTML = sug.svg || ''; // built and escaped by bot/advisor.js impactSvg()
  const body = $('advisor-diffs').tBodies[0];
  body.replaceChildren();
  for (const d of sug.diffs || []) {
    const tr = document.createElement('tr');
    tr.dataset.key = d.key;
    for (const [text, cls] of [[d.label, 'adv-k'], [advisorValue(d.current), 'adv-cur'], ['\u2192', 'adv-to'], [advisorValue(d.suggested), 'adv-new']]) {
      const td = document.createElement('td');
      td.className = cls;
      td.textContent = text;
      tr.appendChild(td);
    }
    tr.title = d.key;
    body.appendChild(tr);
  }
  const manual = $('advisor-manual');
  manual.disabled = !(sug.tuning || []).length;
  manual.title = manual.disabled ? 'This fix has no Tuning slider: use Allow & Apply' : 'Opens Control Hub > Tuning with these sliders expanded and highlighted';
  $('advisor-apply').disabled = false;
  $('advisor-next').hidden = list.length < 2;
  $('advisor-auto').checked = localStorage.getItem(ADVISOR_AUTO) !== 'off';
  status('advisor-status', '');
  markAdvisorSeen(sug.id);
  $('advisor-dialog').hidden = false;
  return true;
}
function markAdvisorSeen(id) {
  const seen = new Set(JSON.parse(sessionStorage.getItem(ADVISOR_SEEN) || '[]'));
  seen.add(id);
  sessionStorage.setItem(ADVISOR_SEEN, JSON.stringify([...seen]));
}
$('advisor-apply').addEventListener('click', async () => {
  const b = $('advisor-apply');
  b.disabled = true;
  try {
    const r = await post('/api/coach/fix', { id: advisor.id });
    status('advisor-status', r.message, 'ok');
    status('coach-status', r.message, 'ok');
    loadTuning().catch(() => {});
    await loadCoach();
    setTimeout(() => { $('advisor-dialog').hidden = true; }, 1200);
  } catch (e) {
    status('advisor-status', e.message, 'err');
    b.disabled = false;
  }
});
$('advisor-manual').addEventListener('click', () => {
  const sug = advisor.list.find((x) => x.id === advisor.id);
  $('advisor-dialog').hidden = true;
  if (sug) highlightTuning(sug.tuning);
});
$('advisor-next').addEventListener('click', () => {
  const i = advisor.list.findIndex((x) => x.id === advisor.id);
  openAdvisor((advisor.list[(i + 1) % advisor.list.length] || {}).id);
});
$('advisor-auto').addEventListener('change', (e) => localStorage.setItem(ADVISOR_AUTO, e.target.checked ? 'on' : 'off'));
/** While training (host only, nothing else open): fetch the coach every 15 s and show a suggestion not seen this session. */
setInterval(async () => {
  if (!isTraining(run.mode) || document.body.classList.contains('spectator') || localStorage.getItem(ADVISOR_AUTO) === 'off') return;
  if (document.querySelector('.modal:not([hidden]), dialog[open]')) return;
  try {
    const d = paneOpen('coach') ? { suggestions: advisor.list } : await fetch('/api/coach', { cache: 'no-store' }).then((r) => r.json());
    advisor.list = advisorChanges(d.suggestions);
    const seen = new Set(JSON.parse(sessionStorage.getItem(ADVISOR_SEEN) || '[]'));
    const fresh = advisor.list.find((x) => !seen.has(x.id));
    if (fresh) openAdvisor(fresh.id);
  } catch (_) { /* the next tick retries */ }
}, 15000);
setInterval(() => {
  if (paneOpen('coach')) loadCoach().catch(() => {});
}, 3000);

// Replay Studio: top-down canvas, reach rings, damage / reward tags, both fighters' keys, scrub, speed and frame step.
const rp = { list: [], rep: null, idx: 0, cursor: 0, playing: false, speed: 1, lastT: 0 };
const TEAM_COLOR = { TeamA: '#ff4757', TeamB: '#38bdf8' };
const REPLAY_REACH = 3.0; // vanilla melee reach (blocks): the ring around each fighter
async function loadReplays() {
  const r = await fetch('/api/replays', { cache: 'no-store' });
  if (!r.ok) return;
  const d = await r.json();
  rp.list = d.replays || [];
  const sel = $('replay-pick');
  const keep = sel.value;
  sel.replaceChildren(...rp.list.map((x) => {
    const who = x.meta && (x.meta.red || x.meta.blue) ? `${x.meta.red || 'active'} vs ${x.meta.blue || 'active'}` : x.names.join(' vs ');
    const win = x.winner ? ` - ${x.winner === 'red' ? 'Red' : 'Blue'} won` : '';
    const hl = x.highlights && x.highlights.length ? ` - ${x.highlights.length} highlight${x.highlights.length > 1 ? 's' : ''}` : '';
    return new Option(`${x.label} ${new Date(x.started_at).toLocaleString()} - ${who} - ${x.duration_s} s${win}${hl}`, x.id);
  }));
  const empty = !rp.list.length;
  $('replay-empty').hidden = !empty;
  for (const id of ['replay-canvas', 'rp-scrub', 'rp-marks', 'rp-hl']) $(id).hidden = empty;
  document.querySelector('#replay-studio .rp-controls').hidden = empty;
  if (empty) {
    rp.rep = null;
    $('replay-hud').replaceChildren();
    return;
  }
  sel.value = rp.list.some((x) => x.id === keep) ? keep : rp.list[0].id;
  if (!rp.rep || rp.rep.id !== sel.value) await openReplay(sel.value);
}
async function openReplay(id) {
  const r = await fetch(`/api/replays/${encodeURIComponent(id)}`, { cache: 'no-store' });
  if (!r.ok) return;
  const rep = await r.json();
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const fr of rep.frames) {
    for (const f of fr.f) {
      if (!f) continue;
      x0 = Math.min(x0, f[0]); x1 = Math.max(x1, f[0]);
      z0 = Math.min(z0, f[2]); z1 = Math.max(z1, f[2]);
    }
  }
  const span = rep.frames.length > 1 ? rep.frames[rep.frames.length - 1].t : 0;
  if (rep.frames.length > 1 && !(span >= (rep.frames.length - 1) * 10)) rep.frames.forEach((fr, n) => (fr.t = n * 50)); // no usable clock: 20 steps/s
  const pad = REPLAY_REACH + 1;
  const ar = rep.meta && rep.meta.arena && rep.meta.arena.center ? rep.meta.arena : null; // the local arena's real floor
  if (ar) {
    const r = (ar.width - 1) / 2 + 0.5;
    x0 = Math.min(x0, ar.center.x - r); x1 = Math.max(x1, ar.center.x + r + 1);
    z0 = Math.min(z0, ar.center.z - r); z1 = Math.max(z1, ar.center.z + r + 1);
  }
  rep.bounds = { x0: x0 - pad, x1: x1 + pad, z0: z0 - pad, z1: z1 + pad };
  rp.rep = rep;
  rp.playing = false;
  $('rp-play').textContent = 'Play';
  $('rp-scrub').max = String(rep.frames.length - 1);
  drawHighlights(rep);
  seekFrame(0);
}
// Highlight markers (Combo Streak, Falling-Crit Finish, Shield-Break Stun; tagged by bot/replays.js): a dot on the scrub bar
// and a chip each; a click jumps to 1 s before the moment and plays it in 0.25x slow motion.
const HL_TEXT = { combo: 'Combo', crit_finish: 'Falling-crit finish', shield_break: 'Shield-break stun' };
function drawHighlights(rep) {
  const marks = $('rp-marks');
  const chips = $('rp-hl');
  const n = Math.max(1, rep.frames.length - 1);
  const list = Array.isArray(rep.highlights) ? rep.highlights : [];
  const jump = (h) => () => {
    seekFrame(Math.max(0, h.k - 20));
    rp.speed = 0.25;
    document.querySelectorAll('#rp-speed [data-speed]').forEach((x) => x.classList.toggle('on', x.dataset.speed === '0.25'));
    rp.playing = true;
    $('rp-play').textContent = 'Pause';
  };
  marks.replaceChildren(...list.map((h) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `rp-mark ${h.kind}`;
    b.style.left = `${(clamp(h.k, 0, n) / n) * 100}%`;
    b.title = `${h.label || HL_TEXT[h.kind] || h.kind}${h.who ? ` - ${h.who}` : ''} at ${(rep.frames[clamp(h.k, 0, n)].t / 1000).toFixed(1)} s`;
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', jump(h));
    return b;
  }));
  chips.replaceChildren(...list.map((h) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `ghost rp-chip ${h.kind}`;
    const dot = document.createElement('i');
    b.append(dot, `${h.label || HL_TEXT[h.kind] || h.kind}${h.who ? ` (${h.who})` : ''} ${(rep.frames[clamp(h.k, 0, n)].t / 1000).toFixed(1)} s`);
    b.addEventListener('click', jump(h));
    return b;
  }));
}
function seekFrame(i) {
  const rep = rp.rep;
  if (!rep) return;
  rp.idx = clamp(Math.round(i), 0, rep.frames.length - 1);
  rp.cursor = rep.frames[rp.idx].t;
  $('rp-scrub').value = String(rp.idx);
  drawReplay();
}
function drawReplay() {
  const rep = rp.rep;
  const cv = $('replay-canvas');
  if (!rep || !cv.offsetParent) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(cv.clientWidth * dpr));
  const h = Math.max(1, Math.round(cv.clientHeight * dpr));
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  const g = cv.getContext('2d');
  g.clearRect(0, 0, w, h);
  const b = rep.bounds;
  const scale = Math.min(w / (b.x1 - b.x0), h / (b.z1 - b.z0));
  const ox = (w - (b.x1 - b.x0) * scale) / 2;
  const oz = (h - (b.z1 - b.z0) * scale) / 2;
  const px = (x) => ox + (x - b.x0) * scale;
  const pz = (z) => oz + (z - b.z0) * scale;
  g.strokeStyle = '#16213a';
  g.lineWidth = 1;
  for (let x = Math.ceil(b.x0); x <= b.x1; x += 1) {
    g.beginPath(); g.moveTo(px(x), 0); g.lineTo(px(x), h); g.stroke();
  }
  for (let z = Math.ceil(b.z0); z <= b.z1; z += 1) {
    g.beginPath(); g.moveTo(0, pz(z)); g.lineTo(w, pz(z)); g.stroke();
  }
  const ar = rep.meta && rep.meta.arena && rep.meta.arena.center ? rep.meta.arena : null;
  if (ar) { // arena floor edge (ring-out line) and the layout's pillars / cover
    const r = (ar.width - 1) / 2;
    g.strokeStyle = '#3b4a6b';
    g.lineWidth = 2 * dpr;
    g.strokeRect(px(ar.center.x - r), pz(ar.center.z - r), (2 * r + 1) * scale, (2 * r + 1) * scale);
    g.fillStyle = 'rgba(148, 163, 184, 0.35)';
    for (const s of ar.structures || []) g.fillRect(px(ar.center.x + s.x1), pz(ar.center.z + s.z1), (s.x2 - s.x1 + 1) * scale, (s.z2 - s.z1 + 1) * scale);
  }
  const fr = rep.frames[rp.idx];
  g.font = `${11 * dpr}px ui-monospace, monospace`;
  g.textAlign = 'center';
  fr.f.forEach((f, i) => {
    if (!f) return;
    const [x, , z, yaw, , , , , blocking, out] = f;
    const color = TEAM_COLOR[rep.teams[i]] || '#e2e8f0';
    const cx = px(x);
    const cz = pz(z);
    g.globalAlpha = out ? 0.3 : 1;
    g.setLineDash([4 * dpr, 4 * dpr]); // 3-block reach ring
    g.strokeStyle = color;
    g.lineWidth = 1 * dpr;
    g.beginPath(); g.arc(cx, cz, REPLAY_REACH * scale, 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
    g.lineWidth = 2 * dpr; // look direction (mineflayer yaw 0 faces -Z)
    g.beginPath(); g.moveTo(cx, cz); g.lineTo(cx - Math.sin(yaw) * 1.6 * scale, cz - Math.cos(yaw) * 1.6 * scale); g.stroke();
    g.fillStyle = color;
    g.beginPath(); g.arc(cx, cz, Math.max(5 * dpr, 0.35 * scale), 0, Math.PI * 2); g.fill();
    if (blocking) {
      g.strokeStyle = '#fbbf24';
      g.beginPath(); g.arc(cx, cz, Math.max(8 * dpr, 0.55 * scale), 0, Math.PI * 2); g.stroke();
    }
    g.fillStyle = '#e2e8f0';
    g.fillText(rep.names[i], cx, cz - Math.max(10 * dpr, 0.6 * scale));
    g.globalAlpha = 1;
  });
  // tags of the last 0.75 s float up and fade: newest first, at most 3 per fighter so a flurry stays readable
  const shown = new Map();
  for (let k = rp.idx; k >= 0 && fr.t - rep.frames[k].t <= 750; k -= 1) {
    const age = (fr.t - rep.frames[k].t) / 750;
    for (const t of rep.frames[k].tags) {
      const f = fr.f[t.i];
      const n = shown.get(t.i) || 0;
      if (!f || n >= 3) continue;
      shown.set(t.i, n + 1);
      g.globalAlpha = 1 - age;
      g.fillStyle = t.kind === 'dmg' ? '#ff5468' : t.delta >= 0 ? '#34d399' : '#fb923c';
      const label = t.kind === 'dmg' ? `${t.label} HP` : `${t.label} ${t.delta >= 0 ? '+' : ''}${t.delta}`;
      g.fillText(label, px(f[0]), pz(f[2]) - (24 + 13 * n) * dpr - age * 12 * dpr);
    }
  }
  g.globalAlpha = 1;
  $('rp-time').textContent = `${(fr.t / 1000).toFixed(1)} / ${(rep.frames[rep.frames.length - 1].t / 1000).toFixed(1)} s`;
  const keyNames = ['W', 'A', 'S', 'D', 'SPRINT', 'JUMP', 'LMB', 'RMB'];
  $('replay-hud').innerHTML = rep.names.map((name, i) => {
    const f = fr.f[i];
    if (!f) return '';
    const hp = f[5] === null ? null : f[5];
    const keys = keyNames.map((k, bit) => `<span class="${f[6] & (1 << bit) ? 'on' : ''}">${k}</span>`).join('');
    return `<div class="rp-fighter ${rep.teams[i] === 'TeamB' ? 'b' : 'a'}"><div class="rp-name" title="${esc(name)}">${esc(name)}</div>` +
      `<div class="rp-bars"><div class="bar"><i style="width:${hp === null ? 100 : (hp / 20) * 100}%"></i></div><div class="cd" style="width:${Math.round((f[7] ?? 1) * 100)}%"></div></div>` +
      `<span class="num">${hp === null ? '?' : hp.toFixed(1)}</span><div class="rp-keys">${keys}</div></div>`;
  }).join('');
}
function replayLoop(now) {
  if (rp.playing && rp.rep) {
    const dt = Math.min(250, now - rp.lastT);
    rp.cursor += dt * rp.speed;
    const frames = rp.rep.frames;
    while (rp.idx < frames.length - 1 && frames[rp.idx + 1].t <= rp.cursor) rp.idx += 1;
    $('rp-scrub').value = String(rp.idx);
    if (rp.idx >= frames.length - 1) {
      rp.playing = false;
      $('rp-play').textContent = 'Replay';
    }
    drawReplay();
  }
  rp.lastT = now;
  requestAnimationFrame(replayLoop);
}
requestAnimationFrame(replayLoop);
$('replay-pick').addEventListener('change', () => openReplay($('replay-pick').value));
$('replay-refresh').addEventListener('click', () => loadReplays().catch(() => {}));
$('rp-scrub').addEventListener('input', () => {
  rp.playing = false;
  $('rp-play').textContent = 'Play';
  seekFrame(Number($('rp-scrub').value));
});
$('rp-play').addEventListener('click', () => {
  if (!rp.rep) return;
  if (!rp.playing && rp.idx >= rp.rep.frames.length - 1) seekFrame(0);
  rp.playing = !rp.playing;
  $('rp-play').textContent = rp.playing ? 'Pause' : 'Play';
});
for (const [id, step] of [['rp-back', -1], ['rp-fwd', 1]]) {
  $(id).addEventListener('click', () => {
    rp.playing = false;
    $('rp-play').textContent = 'Play';
    seekFrame(rp.idx + step);
  });
}
document.querySelectorAll('#rp-speed [data-speed]').forEach((b) => b.addEventListener('click', () => {
  rp.speed = Number(b.dataset.speed);
  document.querySelectorAll('#rp-speed [data-speed]').forEach((x) => x.classList.toggle('on', x === b));
}));
setInterval(() => {
  if (paneOpen('coach') && !rp.playing) loadReplays().catch(() => {});
}, 10000);

// Training History (Charts tab): the active brain's training_history, one point per autosave.
let histPoints = [];
async function loadHistory() {
  const r = await fetch('/api/history', { cache: 'no-store' });
  if (!r.ok) return;
  histPoints = (await r.json()).points || [];
  drawHistory();
}
function drawLines(cv, sets, fixed = null) {
  if (!cv.offsetParent) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(cv.clientWidth * dpr));
  const h = Math.max(1, Math.round(cv.clientHeight * dpr));
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  const g = cv.getContext('2d');
  g.clearRect(0, 0, w, h);
  const all = sets.flatMap((s) => s.values.filter((v) => v !== null && v !== undefined));
  if (!all.length) return;
  let [lo, hi] = fixed || [Math.min(...all), Math.max(...all)];
  if (hi - lo < 1e-6) hi = lo + 1;
  g.strokeStyle = '#1e293b';
  g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, h - 0.5); g.lineTo(w, h - 0.5); g.stroke();
  for (const s of sets) {
    g.strokeStyle = s.color;
    g.lineWidth = 1.5 * dpr;
    g.beginPath();
    let pen = false;
    s.values.forEach((v, n) => {
      if (v === null || v === undefined) {
        pen = false;
        return;
      }
      const x = s.values.length < 2 ? w / 2 : (n / (s.values.length - 1)) * w;
      const y = h - 3 - ((v - lo) / (hi - lo)) * (h - 6);
      if (!pen) g.moveTo(x, y);
      else g.lineTo(x, y);
      pen = true;
    });
    g.stroke();
  }
}
function drawHistory() {
  const pts = histPoints;
  $('hist-empty').hidden = pts.length > 0;
  const col = (k) => pts.map((p) => (typeof p[k] === 'number' ? p[k] : null));
  const last = pts[pts.length - 1] || {};
  $('h-elo').textContent = numText(last.elo === undefined ? null : Math.round(last.elo));
  $('h-pct').textContent = `${numText(last.win_pct, '%')} / ${numText(last.hit_pct, '%')} / ${numText(last.early_pct, '%')}`;
  $('h-combo').textContent = numText(last.avg_combo);
  drawLines(document.querySelector('canvas[data-hist="elo"]'), [{ values: col('elo'), color: '#22d3ee' }]);
  drawLines(document.querySelector('canvas[data-hist="pct"]'), [
    { values: col('win_pct'), color: '#34d399' },
    { values: col('hit_pct'), color: '#22d3ee' },
    { values: col('early_pct'), color: '#fb923c' },
  ], [0, 100]);
  drawLines(document.querySelector('canvas[data-hist="combo"]'), [{ values: col('avg_combo'), color: '#fbbf24' }]);
}
setInterval(() => {
  if (paneOpen('charts')) loadHistory().catch(() => {});
}, 60000);

// Compare Brains modal: two brains side by side (table + radar).
let cmpBrains = [];
async function openCompare() {
  const d = await fetchBrains();
  cmpBrains = d.models;
  if (cmpBrains.length < 1) {
    status('brains-status', 'No saved brains to compare yet.', 'err');
    return;
  }
  for (const id of ['cmp-a', 'cmp-b']) $(id).replaceChildren(...cmpBrains.map((m) => new Option(m.display_name || m.name, m.name)));
  $('cmp-a').value = cmpBrains.some((m) => m.name === d.active) ? d.active : cmpBrains[0].name;
  const other = cmpBrains.find((m) => m.name !== $('cmp-a').value);
  $('cmp-b').value = other ? other.name : cmpBrains[0].name;
  $('compare-dialog').hidden = false;
  await renderCompare();
}
async function gauntletCard(name) {
  const r = await fetch(`/api/gauntlet?brain=${encodeURIComponent(name)}`, { cache: 'no-store' });
  if (!r.ok) return null;
  const h = (await r.json()).history || [];
  return h.length ? h[h.length - 1] : null;
}
/** Compare Brains > Tuning Diff (GET /api/models/tuning-diff): only the rewards / combat values that differ between A and B. */
async function renderTuningDiff(pick) {
  const body = $('cmp-tuning').tBodies[0];
  const note = $('cmp-tuning-note');
  if (!pick[0] || !pick[1]) {
    body.innerHTML = '';
    return;
  }
  if (pick[0].name === pick[1].name) {
    body.innerHTML = '<tr class="none"><td colspan="3">Pick two different brains to see their tuning diff.</td></tr>';
    return;
  }
  const r = await fetch(`/api/models/tuning-diff?a=${encodeURIComponent(pick[0].name)}&b=${encodeURIComponent(pick[1].name)}`, { cache: 'no-store' });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || 'tuning diff failed');
  const src = (v) => (v === 'tuning_snapshot' ? 'tuning snapshot' : v === 'rewards_snapshot' ? 'rewards only' : 'no snapshot');
  note.textContent = `A: ${src(d.sources[0])}, B: ${src(d.sources[1])}. Only the values that differ are listed.`;
  const val = (v) => (v === null || v === undefined ? '--' : typeof v === 'boolean' ? (v ? 'On' : 'Off') : typeof v === 'number' ? fmt(v) : String(v));
  const label = (row) => ((row.kind === 'reward' ? rewardMeta : combatMeta)[row.key] || {}).label || row.key;
  body.innerHTML = '<tr><th>Value</th><th class="a">A</th><th class="b">B</th></tr>' + (d.rows.length
    ? d.rows.map((row) => `<tr title="${esc(row.key)}"><td class="k">${esc(label(row))}</td><td class="diff-hi">${esc(val(row.a))}</td><td class="diff-hi">${esc(val(row.b))}</td></tr>`).join('')
    : `<tr class="none"><td colspan="3">${d.sources.every(Boolean) ? 'Identical tuning.' : 'Nothing to compare: a brain has no tuning snapshot yet (create one with + Fresh Brain).'}</td></tr>`);
}
async function renderCompare() {
  const pick = [$('cmp-a').value, $('cmp-b').value].map((n) => cmpBrains.find((m) => m.name === n) || null);
  const cards = await Promise.all(pick.map((m) => (m ? gauntletCard(m.name) : null)));
  const hist = (m, k) => (m && m.last_history && m.last_history[k] !== null && m.last_history[k] !== undefined ? m.last_history[k] : null);
  const rows = [
    ['Elo', (m) => (m && m.elo !== null ? Math.round(m.elo) : '--')],
    ['Steps', (m) => (m ? Number(m.total_steps || 0).toLocaleString() : '--')],
    ['Rounds', (m) => (m ? Number(m.episodes || 0).toLocaleString() : '--')],
    ['Hit %', (m) => numText(hist(m, 'hit_pct'), '%')],
    ['Win %', (m) => numText(hist(m, 'win_pct'), '%')],
    ['Early-Swing %', (m) => numText(hist(m, 'early_pct'), '%')],
    ['Avg Combo', (m) => numText(hist(m, 'avg_combo'))],
    ['Gauntlet tier', (m, c) => (c ? `${c.tier} (${Math.round(c.win_pct)}%)` : 'not run')],
    ['Cooldown accuracy', (m, c) => numText(c && c.cooldown_accuracy_pct, '%')],
    ['Kit', (m) => (m && m.kit_preset ? KITS[m.kit_preset] || m.kit_preset : '--')],
  ];
  $('cmp-table').tBodies[0].innerHTML = '<tr><th></th><th class="a">A</th><th class="b">B</th></tr>' +
    `<tr><td>Brain</td><td>${esc(pick[0] ? pick[0].name : '--')}</td><td>${esc(pick[1] ? pick[1].name : '--')}</td></tr>` +
    rows.map(([label, f]) => `<tr><td>${esc(label)}</td><td>${esc(f(pick[0], cards[0]))}</td><td>${esc(f(pick[1], cards[1]))}</td></tr>`).join('');
  renderTuningDiff(pick).catch(() => {});
  // radar: every axis scaled to 0..1
  const axes = [
    ['Elo', (m) => (m && m.elo !== null ? clamp(m.elo / 3500, 0, 1) : 0)],
    ['Hit %', (m) => (hist(m, 'hit_pct') || 0) / 100],
    ['Win %', (m) => (hist(m, 'win_pct') || 0) / 100],
    ['Discipline', (m) => (hist(m, 'early_pct') === null ? 0 : clamp(1 - hist(m, 'early_pct') / 50, 0, 1))],
    ['Combo', (m) => clamp((hist(m, 'avg_combo') || 0) / 4, 0, 1)],
    ['Gauntlet', (m, c) => (c ? c.win_pct / 100 : 0)],
  ];
  const cv = $('cmp-radar');
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(cv.clientWidth * dpr));
  const h = Math.max(1, Math.round(cv.clientHeight * dpr));
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d');
  const cx = w / 2;
  const cy = h / 2;
  const R = Math.min(w, h) / 2 - 30 * dpr;
  const at = (k, v) => {
    const a = -Math.PI / 2 + (k / axes.length) * Math.PI * 2;
    return [cx + Math.cos(a) * R * v, cy + Math.sin(a) * R * v];
  };
  g.strokeStyle = '#1e293b';
  g.fillStyle = '#7a8aa3';
  g.font = `${11 * dpr}px system-ui, sans-serif`;
  g.textAlign = 'center';
  for (const ring of [0.25, 0.5, 0.75, 1]) {
    g.beginPath();
    axes.forEach((_, k) => (k ? g.lineTo(...at(k, ring)) : g.moveTo(...at(k, ring))));
    g.closePath();
    g.stroke();
  }
  axes.forEach(([label], k) => {
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(...at(k, 1)); g.stroke();
    const [x, y] = at(k, 1.13);
    g.fillText(label, x, y + 4 * dpr);
  });
  [['#ff4757', 0], ['#38bdf8', 1]].forEach(([color, s]) => {
    if (!pick[s]) return;
    g.beginPath();
    axes.forEach(([, f], k) => {
      const p = at(k, f(pick[s], cards[s]));
      if (k) g.lineTo(...p);
      else g.moveTo(...p);
    });
    g.closePath();
    g.globalAlpha = 0.25;
    g.fillStyle = color;
    g.fill();
    g.globalAlpha = 1;
    g.strokeStyle = color;
    g.lineWidth = 2 * dpr;
    g.stroke();
  });
}
$('btn-compare').addEventListener('click', () => openCompare().catch((e) => status('brains-status', e.message, 'err')));
for (const id of ['cmp-a', 'cmp-b']) $(id).addEventListener('change', () => renderCompare().catch(() => {}));

// refresh a pane when it is shown
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.tab === 'coach') {
    loadCoach().catch(() => {});
    loadReplays().catch(() => {});
  }
  if (b.dataset.tab === 'charts') loadHistory().catch(() => {});
}));
$('btn-drawer').addEventListener('click', () => {
  if (paneOpen('coach')) {
    loadCoach().catch(() => {});
    loadReplays().catch(() => {});
  }
  if (paneOpen('charts')) loadHistory().catch(() => {});
});
window.addEventListener('resize', () => {
  drawReplay();
  drawHistory();
});
$('pill-access').addEventListener('click', () => {
  if (!access.can_control) $('btn-pin').click();
  else if (access.this_pc) showDrawerTab('more');
});

let prev = performance.now();
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min(0.1, (now - prev) / 1000);
  prev = now;
  if (!view3dShown()) return; // a stage panel replaces the arena: no WebGL work
  updateFighters(dt);
  povUpdate(dt);
  if (camMode === 'follow' && pov.mode !== 'pov') followTarget();
  controls.update();
  renderView(dt);
});
new ResizeObserver(resize).observe(view);
boot();

// Live "what the detector sees" preview (about 5 FPS while Screen Control is running).
let previewTimer = null;
function screenPreview(running) {
  const img = $('screen-debug');
  if (!img) return;
  if (!running) {
    if (previewTimer) clearInterval(previewTimer);
    previewTimer = null;
    img.hidden = true;
    return;
  }
  if (previewTimer) return;
  const tick = () => {
    img.src = `/api/screen/debug.jpg?t=${Date.now()}`;
  };
  img.onload = () => {
    img.hidden = false;
  };
  img.onerror = () => {
    img.hidden = true;
  };
  tick();
  previewTimer = setInterval(tick, 200);
}
