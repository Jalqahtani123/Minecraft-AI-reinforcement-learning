// PVP RL viewer: line-only Three.js scene (r187, served from /vendor, works offline) fed by same-origin /ws telemetry.
// Every fighter is an articulated wireframe rig (head + visor, tapered torso, shoulder-pivot arms, hip-pivot legs).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { translateError } from '/errors.js';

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

function resize() {
  const w = Math.max(1, view.clientWidth);
  const h = Math.max(1, view.clientHeight);
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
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

function buildArena(radius) {
  for (const g of [layers.cage, layers.grid]) g.clear();
  const size = radius * 2 + 1;
  const cage = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size, 7, size)), lineMat(C.cage, 0.5));
  cage.position.y = 3.5;
  layers.cage.add(cage);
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

function removeFighter(name) {
  const v = fighters.get(name);
  if (!v) return;
  for (const o of [v.rig, v.ring, v.box, v.ray, v.arrow]) o.parent && o.parent.remove(o);
  v.label.remove();
  fighters.delete(name);
}

let center = { x: 0, y: 0, z: 0 };
let builtRadius = null;
let reach = 3;

function applyFrame(fr) {
  updateChooser(fr);
  reach = fr.reach || 3;
  if (fr.center) center = fr.center;
  if (builtRadius !== fr.radius) {
    buildArena(fr.radius);
    builtRadius = fr.radius;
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
  updateHud(fr);
  for (const fl of fr.flashes || []) spawnFlash(fl);
}

const tmp = new THREE.Vector3();
const lerpAngle = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;
const SWING_S = 0.24;

function updateFighters(dt) {
  const t = performance.now();
  const k = 1 - Math.exp(-dt * 14); // smooth 10 Hz telemetry to 60 fps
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
    v.label.innerHTML = `${f.name}${f.hp !== null && f.hp !== undefined ? ` ${Math.ceil(f.hp)}` : ''}${item ? `<span class="badge">[${item}${f.blocking ? '+SHIELD' : ''}]</span>` : f.blocking ? '<span class="badge">[SHIELD]</span>' : ''}`;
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
document.querySelectorAll('[data-layer]').forEach((cb) => {
  cb.addEventListener('change', () => {
    if (cb.dataset.layer === 'labels') showLabels = cb.checked;
    else layers[cb.dataset.layer].visible = cb.checked;
  });
});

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
  const t = translateError(text);
  $('banner').className = `banner${level === 'info' ? ' info' : ''}`;
  $('banner-title').textContent = t.title;
  $('banner-help').textContent = t.help;
  $('banner-raw').textContent = t.raw && t.raw !== t.help ? `details: ${t.raw}` : '';
  $('banner').hidden = false;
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
function updateKeys(fr) {
  const i = fr.info || {};
  let keys = null;
  let who = '--';
  if (fr.mode === 'screen' && i.keys) {
    keys = i.keys;
    who = 'your keyboard';
  } else {
    const f = followed();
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
  const badge = gpuText(i);
  $('gpu').textContent = badge;
  $('pill-hw').classList.toggle('cpu', badge.startsWith('CPU'));
  $('hw-active').textContent = i.gpu ? `Active: ${i.gpu}` : 'Active: -- (shown once the AI brain is running)';
  if (i.gpu_warning && i.gpu_warning !== lastGpuWarning) showError(i.gpu_warning, 'info');
  lastGpuWarning = i.gpu_warning || null;
  $('elo').textContent = i.elo !== null && i.elo !== undefined ? Math.round(i.elo) : '--';
  $('win').textContent = pct(i.win_rate);
  $('sps').textContent = i.sps ? Math.round(i.sps) : '--';
  $('mode').textContent = fr.paused ? 'PAUSED' : fr.mode === 'idle' ? 'MENU' : fr.mode === 'screen' ? 'SCREEN' : i.deterministic ? 'DUEL' : fr.mode === 'play' ? 'FIGHT' : 'LEARN';
  $('mode').title = STAGES[i.stage] ? `Learning stage ${STAGES[i.stage]}` : '';
  if (fr.mode !== 'play' && fr.mode !== 'screen' && fr.mode !== 'idle' && STAGES[i.stage]) $('mode').textContent += ` ${STAGES[i.stage].split(' ')[0]}`;
  $('btn-pause').textContent = fr.paused ? 'Resume' : 'Pause';
  $('btn-pause').dataset.cmd = fr.paused ? 'resume' : 'pause';
  $('btn-stop').hidden = fr.mode === 'idle';
  $('btn-duel').textContent = i.deterministic ? 'Train Mode' : 'Duel Mode';
  $('btn-duel').dataset.cmd = i.deterministic ? 'train' : 'duel';
  if (document.activeElement !== $('team-select')) $('team-select').value = String(fr.team_size);
  document.querySelectorAll('#kits button').forEach((b) => b.classList.toggle('on', !!fr.kit && fr.kit.startsWith(b.dataset.arg)));
  updateKeys(fr);

  const nav = $('arenas');
  if (nav.dataset.n !== String(fr.arenas)) {
    nav.dataset.n = String(fr.arenas);
    nav.innerHTML = '';
    if (!fr.arenas) nav.innerHTML = '<span class="none">No arenas running</span>';
    for (let n = 1; n <= fr.arenas; n++) {
      const b = document.createElement('button');
      b.textContent = `Arena ${String(n).padStart(2, '0')}`;
      b.addEventListener('click', () => post('/api/watch', { arena: n }).catch((e) => showError(e.message)));
      nav.appendChild(b);
    }
  }
  [...nav.querySelectorAll('button')].forEach((b, k) => b.classList.toggle('on', k + 1 === fr.arena));

  for (const [team, el] of [['TeamA', $('team-a')], ['TeamB', $('team-b')]]) {
    el.innerHTML = fr.fighters
      .filter((f) => f.team === team)
      .map((f) => {
        const hp = f.hp === null || f.hp === undefined ? 20 : f.hp;
        return `<div class="hp${f.eliminated ? ' out' : ''}"><span class="name">${f.name}</span>
          <div><div class="bar"><i style="width:${(hp / 20) * 100}%"></i></div>
          <div class="cd" style="width:${Math.round((f.cooldown ?? 1) * 100)}%"></div></div>
          <span class="num">${f.hp === null || f.hp === undefined ? '?' : hp.toFixed(1)}</span></div>`;
      })
      .join('');
  }
}

// ---- access, startup chooser modal -----------------------------------------------------------------
let access = { role: 'host', can_control: true, this_pc: true };
let lastNotice = 0;
let chooserDismissed = false;
let wasIdle = null;

function applyAccess(a) {
  if (!a) return;
  access = a;
  document.body.classList.toggle('spectator', !a.can_control);
  document.body.classList.toggle('thispc', !!a.this_pc);
  $('role').textContent = a.role === 'host' ? (a.this_pc ? 'Host' : 'Host (LAN)') : a.role === 'pin' ? 'Controller' : 'Spectator';
  $('btn-pin').hidden = a.can_control;
  $('spectator-note').hidden = a.can_control;
  $('btn-share').hidden = !a.this_pc;
  if (a.pin) $('share-pin').textContent = a.pin;
}

let wizardCard = null;
function openCard(name) {
  wizardCard = wizardCard === name ? null : name;
  document.querySelectorAll('.card').forEach((c) => c.classList.toggle('on', c.dataset.card === wizardCard));
  $('fight-form').hidden = wizardCard !== 'fight';
  $('screen-form').hidden = wizardCard !== 'screen';
}
function showChooser(card = null) {
  chooserDismissed = false;
  $('chooser').hidden = false;
  wizardCard = null;
  openCard(card);
}
function hideChooser() {
  $('chooser').hidden = true;
}
function updateChooser(fr) {
  const idle = fr.mode === 'idle';
  $('boot').hidden = fr.server_ready !== false;
  for (const id of ['card-train', 'card-fight', 'btn-learn', 'btn-fight']) $(id).disabled = fr.server_ready === false;
  if (idle && wasIdle !== true) {
    if (wasIdle === false) status('wizard-status', 'Stopped. Pick what to do next.', 'ok');
    if (!chooserDismissed) $('chooser').hidden = false;
  }
  if (!idle) {
    hideChooser(); // auto-close as soon as any mode starts
    chooserDismissed = false;
  }
  wasIdle = idle;
  const n = fr.notice;
  if (n && n.t !== lastNotice) {
    lastNotice = n.t;
    showError(n.text, n.level);
  }
}
document.querySelectorAll('[data-close]').forEach((b) =>
  b.addEventListener('click', () => {
    $(b.dataset.close).hidden = true;
    if (b.dataset.close === 'chooser') chooserDismissed = true;
  }),
);
document.querySelectorAll('.modal').forEach((m) =>
  m.addEventListener('mousedown', (e) => {
    if (e.target === m) {
      m.hidden = true;
      if (m.id === 'chooser') chooserDismissed = true;
    }
  }),
);

async function startMode(body, label) {
  status('wizard-status', `${label}...`);
  $('banner').hidden = true;
  try {
    const r = await post('/api/start', body);
    status('wizard-status', r.message || 'started', 'ok');
    hideChooser();
  } catch (e) {
    status('wizard-status', e.message, 'err');
    showChooser(wizardCard);
  }
}
const startLearning = () => startMode({ mode: 'train' }, 'Starting the learning cycle (resumes at your current stage)');
$('card-train').addEventListener('click', startLearning);
$('btn-learn').addEventListener('click', startLearning);
$('card-fight').addEventListener('click', () => openCard('fight'));
$('card-screen').addEventListener('click', () => openCard('screen'));
$('btn-fight').addEventListener('click', () => showChooser('fight'));
$('btn-screen').addEventListener('click', () => showChooser('screen'));
$('fight-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const microsoft = f.get('microsoft') === 'on';
  if (microsoft && f.get('team') !== '1') return status('wizard-status', 'Microsoft login works with 1 bot (one Minecraft account per bot) - pick 1v1', 'err');
  startMode({ mode: 'fight', server: f.get('server'), team: Number(f.get('team')), kit: f.get('kit'), microsoft },
    `Sending ${f.get('team')} bot(s) to ${f.get('server')}${microsoft ? ' (watch for the Microsoft sign-in code)' : ''}`);
});
$('screen-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  startMode({ mode: 'screen', player: String(f.get('player')).trim(), server: f.get('server') }, 'Starting screen control - click into Minecraft, F8 stops');
});
$('btn-stop').addEventListener('click', async () => {
  try {
    await post('/api/stop', {});
  } catch (e) {
    showError(e.message);
  }
});

// ---- drawer, quick commands ----------------------------------------------------------------------
$('btn-drawer').addEventListener('click', () => {
  const d = $('drawer');
  d.classList.toggle('closed');
  $('btn-drawer').setAttribute('aria-expanded', String(!d.classList.contains('closed')));
});
document.querySelectorAll('[data-cmd]').forEach((b) => {
  b.addEventListener('click', async () => {
    try {
      const r = await post('/api/command', { cmd: b.dataset.cmd, arg: b.dataset.arg ?? null });
      status('cmd-status', r.message || 'ok', 'ok');
    } catch (e) {
      status('cmd-status', e.message, 'err');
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

// ---- live reward sliders + presets -------------------------------------------------------------------------
let rewardMeta = {};
let saveTimer = null;
const pendingRewards = {};
function queueReward(key, value) {
  pendingRewards[key] = value;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const body = { ...pendingRewards };
    for (const k of Object.keys(pendingRewards)) delete pendingRewards[k];
    try {
      await post('/api/rewards', body);
      status('rewards-status', `saved ${Object.keys(body).join(', ')}`, 'ok');
    } catch (e) {
      status('rewards-status', e.message, 'err');
    }
  }, 350);
}
function renderPresets(presets) {
  const row = $('presets');
  row.innerHTML = '';
  for (const [id, p] of Object.entries(presets || {})) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = p.label;
    b.title = p.about;
    b.dataset.preset = id;
    b.addEventListener('click', async () => {
      try {
        await post('/api/rewards', p.values);
        await loadRewards();
        $('preset-about').textContent = `${p.label}: ${p.about}`;
        status('rewards-status', `${p.label} applied - used from the next rollout`, 'ok');
      } catch (e) {
        status('rewards-status', e.message, 'err');
      }
    });
    row.appendChild(b);
  }
}
async function loadRewards() {
  const { values, meta, presets } = await (await fetch('/api/rewards')).json();
  rewardMeta = meta;
  renderPresets(presets);
  for (const b of $('presets').children) {
    b.classList.toggle('on', Object.entries(presets[b.dataset.preset].values).every(([k, v]) => Math.abs(values[k] - v) < 1e-9));
  }
  const groups = {};
  for (const [key, m] of Object.entries(meta)) (groups[m.group] ||= []).push(key);
  const form = $('rewards');
  form.innerHTML = '';
  for (const [group, keys] of Object.entries(groups)) {
    const fs = document.createElement('fieldset');
    fs.innerHTML = `<legend>${group}</legend>`;
    for (const key of keys) {
      const m = meta[key];
      const row = document.createElement('div');
      row.className = 'rw';
      const tone = m.default > 0 && !/^spacing|angle/.test(key) ? 'pos' : m.default < 0 ? 'neg' : '';
      row.innerHTML = `<span class="${tone}" title="${key} (default ${m.default})">${m.label || key}</span>
        <input type="range" min="${m.min}" max="${m.max}" step="${m.step}" value="${values[key]}">
        <input type="number" step="${m.step}" value="${values[key]}">`;
      const [range, num] = row.querySelectorAll('input');
      range.addEventListener('input', () => {
        num.value = range.value;
        queueReward(key, Number(range.value));
      });
      num.addEventListener('change', () => {
        range.value = num.value;
        queueReward(key, Number(num.value));
      });
      fs.appendChild(row);
    }
    form.appendChild(fs);
  }
}
$('rewards-reset').addEventListener('click', async () => {
  try {
    await post('/api/rewards', Object.fromEntries(Object.entries(rewardMeta).map(([k, m]) => [k, m.default])));
    await loadRewards();
    status('rewards-status', 'defaults restored', 'ok');
  } catch (e) {
    status('rewards-status', e.message, 'err');
  }
});

// ---- AI brain (.zip) transfer ---------------------------------------------------------------------------------
const fmtSize = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
async function loadBrains() {
  const r = await fetch('/api/models', { cache: 'no-store' });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  $('brains-info').textContent = `Cap: ${d.max_files} files / ${d.max_total_mb} MB. Importing a brain removes the oldest one if the cap is exceeded.`;
  const list = $('brain-list');
  list.innerHTML = '';
  if (!d.models.length) list.innerHTML = '<li><span class="meta">No brains yet. Start the learning cycle, or import a .zip.</span></li>';
  for (const m of d.models) {
    const li = document.createElement('li');
    li.className = m.active ? 'active' : '';
    li.innerHTML = `<div><div class="nm"></div><div class="meta">${fmtSize(m.size)} - ${new Date(m.mtime).toLocaleString()}${m.active ? ' - IN USE' : ''}</div></div><div class="btns"></div>`;
    li.querySelector('.nm').textContent = m.name;
    const dl = document.createElement('a');
    dl.className = 'dl';
    dl.textContent = 'Download';
    dl.href = `/api/models/download/${encodeURIComponent(m.name)}`;
    dl.download = m.name;
    li.querySelector('.btns').appendChild(dl);
    if (!m.active) {
      const use = document.createElement('button');
      use.textContent = 'Use this brain';
      use.title = 'Copies it over checkpoint_latest.zip and loads it right away';
      use.addEventListener('click', async () => {
        try {
          status('brains-status', (await post('/api/models/select', { name: m.name })).message, 'ok');
          await loadBrains();
        } catch (e) {
          status('brains-status', e.message, 'err');
        }
      });
      li.querySelector('.btns').appendChild(use);
    }
    list.appendChild(li);
  }
}
$('btn-brains').addEventListener('click', async () => {
  $('brains').hidden = false;
  status('brains-status', '');
  try {
    await loadBrains();
  } catch (e) {
    status('brains-status', e.message, 'err');
  }
});
$('brain-file').addEventListener('change', () => {
  const f = $('brain-file').files[0];
  $('brain-upload').disabled = !f;
  if (f && f.size > 15 * 1048576) status('brains-status', 'That file is 15 MB or bigger - brain files must be smaller.', 'err');
});
$('brain-upload').addEventListener('click', async () => {
  const f = $('brain-file').files[0];
  if (!f) return;
  status('brains-status', 'importing...');
  try {
    const res = await fetch('/api/models/upload', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(f.name) }, body: f });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    status('brains-status', `${d.message}. Click "Use this brain" to switch to it.`, 'ok');
    $('brain-file').value = '';
    $('brain-upload').disabled = true;
    await loadBrains();
  } catch (e) {
    status('brains-status', e.message, 'err');
  }
});

// ---- telemetry socket + boot --------------------------------------------------------------------------------
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    $('conn').textContent = 'live';
    $('conn').className = 'pill live on';
  };
  ws.onmessage = (e) => applyFrame(JSON.parse(e.data));
  ws.onclose = () => {
    $('conn').textContent = 'offline';
    $('conn').className = 'pill live off';
    setTimeout(connect, 1500);
  };
}
async function boot() {
  try {
    applyFrame(await refreshState());
  } catch (_) {
    /* server still starting */
  }
  loadRewards().catch((e) => status('rewards-status', e.message, 'err'));
  loadHardware().catch((e) => status('hw-status', e.message, 'err'));
  connect();
}

let prev = performance.now();
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min(0.1, (now - prev) / 1000);
  prev = now;
  updateFighters(dt);
  if (camMode === 'follow') followTarget();
  controls.update();
  renderer.render(scene, camera);
});
new ResizeObserver(resize).observe(view);
boot();
