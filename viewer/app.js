// DriftAI RLViser-style viewer: line-only Three.js scene fed by same-origin /ws telemetry.
// Everything is drawn relative to the watched arena's centre. No block textures, no canvas module.
// Three.js r187 is served from /vendor (bundled, works offline). Beginner layer: welcome wizard,
// Share Online link, Host PIN for remote visitors and the Plain-English Error Translator.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { translateError } from '/errors.js';

const COLORS = { TeamA: 0xff4757, TeamB: 0x38bdf8, hurt: 0xffffff, ray: 0x2ed573, cage: 0x22d3ee, grid: 0x334155 };
const EYE = 1.62;
const BADGE = {
  sword: 'SWORD', axe: 'AXE', bow: 'BOW', wind_charge: 'WIND', ender_pearl: 'PEARL', cobweb: 'WEB',
  golden_apple: 'APPLE', heal_potion: 'HEAL', buff_potion: 'BUFF',
};
const $ = (id) => document.getElementById(id);

// ---- scene ----------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x090d16);
$('scene').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 500);
camera.position.set(0, 12, 22);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.target.set(0, 1, 0);
controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

const layers = {
  cage: new THREE.Group(), grid: new THREE.Group(), hitboxes: new THREE.Group(), heads: new THREE.Group(),
  reach: new THREE.Group(), rays: new THREE.Group(), velocity: new THREE.Group(),
};
Object.values(layers).forEach((g) => scene.add(g));
let showLabels = true;

const lineMat = (color, opacity = 1) => new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });

function buildArena(radius) {
  for (const g of [layers.cage, layers.grid]) g.clear();
  const size = radius * 2 + 1;
  const cage = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size, 7, size)), lineMat(COLORS.cage, 0.55));
  cage.position.y = 3.5;
  layers.cage.add(cage);
  const grid = new THREE.GridHelper(size, size, COLORS.grid, COLORS.grid);
  grid.material.transparent = true;
  grid.material.opacity = 0.35;
  layers.grid.add(grid);
  const big = new THREE.GridHelper(size * 4, 16, 0x1e293b, 0x1e293b);
  big.position.y = -0.01;
  big.material.transparent = true;
  big.material.opacity = 0.25;
  layers.grid.add(big);
}

// ---- fighters -------------------------------------------------------------------------
const fighters = new Map(); // name -> view
const boxGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.6, 1.8, 0.6));
const headGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.5, 0.5, 0.5));
const ringGeo = (() => {
  const pts = [];
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
  }
  return new THREE.BufferGeometry().setFromPoints(pts);
})();

function makeFighter(f) {
  const color = COLORS[f.team] ?? 0xaaaaaa;
  const v = { color, pos: new THREE.Vector3(), target: new THREE.Vector3(), seen: 0 };
  v.box = new THREE.LineSegments(boxGeo, lineMat(color));
  v.box.geometry = boxGeo;
  layers.hitboxes.add(v.box);
  v.head = new THREE.LineSegments(headGeo, lineMat(color));
  v.head.rotation.order = 'YXZ';
  const nose = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, -0.25), new THREE.Vector3(0, 0, -0.6)]), lineMat(color));
  v.head.add(nose);
  layers.heads.add(v.head);
  v.ring = new THREE.LineLoop(ringGeo, lineMat(color, 0.45));
  layers.reach.add(v.ring);
  v.rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  v.ray = new THREE.Line(v.rayGeo, lineMat(color, 0.6));
  layers.rays.add(v.ray);
  v.arrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 1, 0xfbbf24, 0.25, 0.15);
  layers.velocity.add(v.arrow);
  v.label = document.createElement('div');
  v.label.className = `label ${f.team === 'TeamA' ? 'a' : 'b'}`;
  $('labels').appendChild(v.label);
  fighters.set(f.name, v);
  return v;
}

function removeFighter(name) {
  const v = fighters.get(name);
  if (!v) return;
  for (const o of [v.box, v.head, v.ring, v.ray, v.arrow]) o.parent && o.parent.remove(o);
  v.label.remove();
  fighters.delete(name);
}

let center = { x: 0, y: 0, z: 0 };
let builtRadius = null;
let reach = 3;

function applyFrame(fr) {
  updateWizard(fr);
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
      v.init = true;
    }
  }
  for (const [name, v] of fighters) if (now - v.seen > 3000) removeFighter(name);
  updateHud(fr);
  for (const fl of fr.flashes || []) spawnFlash(fl);
}

const tmp = new THREE.Vector3();
function updateFighters(dt) {
  const t = performance.now();
  const k = 1 - Math.exp(-dt * 14); // smooth 10 Hz telemetry to 60 fps
  for (const v of fighters.values()) {
    const f = v.data;
    if (!f) continue;
    v.pos.lerp(v.target, k);
    const out = !!f.eliminated;
    const hurtBlink = f.hurt && Math.floor(t / 90) % 2 === 0;
    const color = hurtBlink ? COLORS.hurt : v.color;
    const opacity = out ? 0.18 : 1;
    for (const o of [v.box, v.head]) {
      o.material.color.setHex(color);
      o.material.transparent = true;
      o.material.opacity = opacity;
    }
    v.box.position.set(v.pos.x, v.pos.y + 0.9, v.pos.z);
    v.head.position.set(v.pos.x, v.pos.y + EYE, v.pos.z);
    v.head.rotation.set(f.pitch || 0, f.yaw || 0, 0);
    v.ring.position.set(v.pos.x, v.pos.y + 0.02, v.pos.z);
    v.ring.scale.setScalar(reach);
    v.ring.visible = !out;

    const eye = tmp.set(v.pos.x, v.pos.y + EYE, v.pos.z);
    const d = f.dir || { x: 0, y: 0, z: -1 };
    const p = v.rayGeo.attributes.position;
    p.setXYZ(0, eye.x, eye.y, eye.z);
    p.setXYZ(1, eye.x + d.x * reach, eye.y + d.y * reach, eye.z + d.z * reach);
    p.needsUpdate = true;
    v.ray.material.color.setHex(f.rayHit ? COLORS.ray : v.color);
    v.ray.material.opacity = f.rayHit ? 1 : 0.45;
    v.ray.visible = !out;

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
  return { x: (s.x * 0.5 + 0.5) * window.innerWidth, y: (-s.y * 0.5 + 0.5) * window.innerHeight, behind: s.z > 1 };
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

// ---- camera presets ---------------------------------------------------------------------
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

// ---- layer toggles ----------------------------------------------------------------------
document.querySelectorAll('[data-layer]').forEach((cb) => {
  cb.addEventListener('change', () => {
    if (cb.dataset.layer === 'labels') showLabels = cb.checked;
    else layers[cb.dataset.layer].visible = cb.checked;
  });
});

// ---- HUD ---------------------------------------------------------------------------------
const pct = (v) => (v === null || v === undefined ? '--' : `${Math.round(v * 100)}%`);
// The 6-stage learning cycle (config/settings.json curriculum.stages).
const STAGES = {
  standing_dummy: '1/6 Aim', strafing_dummy: '2/6 Tracking', jump_dummy: '3/6 Jumping', scripted_pvp_bot: '4/6 PvP bot',
  parallel_selfplay: '5/6 1v1 self-play', team_selfplay: '6/6 Team self-play',
};
const KEYS = ['w', 'a', 's', 'd', 'sprint', 'jump', 'lmb', 'rmb'];
// Short badge text for the device the Python side really uses (rl/device.py hud fields).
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
  $('gpu').parentElement.classList.toggle('cpu', badge.startsWith('CPU'));
  $('hw-active').textContent = i.gpu ? `Active: ${i.gpu}` : 'Active: -- (shown once the AI brain is running)';
  if (i.gpu_warning && i.gpu_warning !== lastGpuWarning) showError(i.gpu_warning, 'info');
  lastGpuWarning = i.gpu_warning || null;
  $('elo').textContent = i.elo !== null && i.elo !== undefined ? Math.round(i.elo) : '--';
  $('stage').textContent = STAGES[i.stage] || i.stage || (fr.mode === 'idle' ? 'menu' : fr.mode);
  updateKeys(fr);
  $('win').textContent = pct(i.win_rate);
  $('sps').textContent = i.sps ? Math.round(i.sps) : '--';
  $('mode').textContent = `${fr.paused ? 'PAUSED' : fr.mode === 'idle' ? 'MENU' : fr.mode === 'screen' ? 'SCREEN' : i.deterministic ? 'DUEL' : fr.mode === 'play' ? 'PLAY' : 'TRAIN'}`;
  $('team').textContent = `${fr.team_size}v${fr.team_size}`;
  $('kit').textContent = fr.kit;
  $('btn-pause').textContent = fr.paused ? 'Resume' : 'Pause';
  $('btn-pause').dataset.cmd = fr.paused ? 'resume' : 'pause';
  $('btn-duel').textContent = i.deterministic ? 'Train Mode' : 'Duel Mode';
  $('btn-duel').dataset.cmd = i.deterministic ? 'train' : 'duel';
  document.querySelectorAll('#kits button').forEach((b) => b.classList.toggle('on', fr.kit && fr.kit.startsWith(b.dataset.arg)));
  document.querySelectorAll('#sizes button').forEach((b) => b.classList.toggle('on', Number(b.dataset.arg) === fr.team_size));

  const nav = $('arenas');
  if (nav.childElementCount !== fr.arenas) {
    nav.innerHTML = '';
    for (let n = 1; n <= fr.arenas; n++) {
      const b = document.createElement('button');
      b.textContent = String(n).padStart(2, '0');
      b.addEventListener('click', () => post('/api/watch', { arena: n }));
      nav.appendChild(b);
    }
  }
  [...nav.children].forEach((b, k) => b.classList.toggle('on', k + 1 === fr.arena));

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

// ---- API + drawer --------------------------------------------------------------------------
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
let bannerRaw = null;
function showError(text, level = 'error') {
  const t = translateError(text);
  bannerRaw = t.raw;
  $('banner').className = `banner${level === 'info' ? ' info' : ''}`;
  $('banner-title').textContent = t.title;
  $('banner-help').textContent = t.help;
  $('banner-raw').textContent = t.raw && t.raw !== t.help ? `details: ${t.raw}` : '';
  $('banner').hidden = false;
}
$('banner-close').addEventListener('click', () => {
  $('banner').hidden = true;
});

// ---- welcome wizard ------------------------------------------------------------------------------
let access = { role: 'host', can_control: true, this_pc: true };
let lastNotice = 0;
let wizardCard = null;
const wasIdle = { v: null };

function applyAccess(a) {
  if (!a) return;
  access = a;
  document.body.classList.toggle('spectator', !a.can_control);
  document.body.classList.toggle('thispc', !!a.this_pc);
  const role = $('role');
  role.textContent = a.role === 'host' ? (a.this_pc ? 'Host' : 'Host (LAN)') : a.role === 'pin' ? 'Controller' : 'Spectator';
  role.className = `pill role${a.can_control ? '' : ' spec'}`;
  $('btn-pin').hidden = a.can_control;
  $('spectator-note').hidden = a.can_control;
  $('btn-share').hidden = !a.this_pc;
  if (a.pin) $('share-pin').textContent = a.pin;
}

function updateWizard(fr) {
  const idle = fr.mode === 'idle';
  $('wizard').hidden = !idle;
  $('btn-menu').hidden = idle;
  $('boot').hidden = fr.server_ready !== false;
  if (wasIdle.v === false && idle) status('wizard-status', 'Stopped. Pick what to do next.', 'ok');
  wasIdle.v = idle;
  for (const id of ['card-train', 'card-fight']) $(id).disabled = fr.server_ready === false;
  const n = fr.notice;
  if (n && n.t !== lastNotice) {
    lastNotice = n.t;
    showError(n.text, n.level);
  }
}

function openCard(name) {
  wizardCard = wizardCard === name ? null : name;
  document.querySelectorAll('.card').forEach((c) => c.classList.toggle('on', c.dataset.card === wizardCard));
  $('fight-form').hidden = wizardCard !== 'fight';
  $('screen-form').hidden = wizardCard !== 'screen';
}

async function startMode(body, label) {
  status('wizard-status', `${label}...`);
  $('banner').hidden = true;
  try {
    const r = await post('/api/start', body);
    status('wizard-status', r.message || 'started', 'ok');
  } catch (e) {
    status('wizard-status', e.message, 'err');
  }
}

$('card-train').addEventListener('click', () => {
  openCard(null);
  startMode({ mode: 'train' }, 'Starting the learning cycle (resumes at your current stage)');
});
$('card-fight').addEventListener('click', () => openCard('fight'));
$('card-screen').addEventListener('click', () => openCard('screen'));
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
$('btn-menu').addEventListener('click', async () => {
  try {
    await post('/api/stop', {});
  } catch (e) {
    showError(e.message);
  }
});

// ---- Share Online ---------------------------------------------------------------------------------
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
    const r = await post(stop ? '/api/share/stop' : '/api/share/start', {});
    applyShare(r.share);
  } catch (e) {
    showError(e.message);
  }
});
$('btn-copy').addEventListener('click', async () => {
  const url = $('share-url').value;
  try {
    await navigator.clipboard.writeText(url);
  } catch (_) {
    $('share-url').select();
    document.execCommand('copy');
  }
  $('btn-copy').textContent = 'Copied!';
  setTimeout(() => {
    $('btn-copy').textContent = 'Copy Link';
  }, 1500);
});

// ---- Host PIN (remote visitors) ------------------------------------------------------------------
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

$('drawer-toggle').addEventListener('click', () => {
  const d = $('drawer');
  d.classList.toggle('closed');
  $('drawer-toggle').setAttribute('aria-expanded', String(!d.classList.contains('closed')));
});

document.querySelectorAll('#drawer [data-cmd]').forEach((b) => {
  b.addEventListener('click', async () => {
    try {
      const r = await post('/api/command', { cmd: b.dataset.cmd, arg: b.dataset.arg ?? null });
      status('cmd-status', r.message || 'ok', 'ok');
    } catch (e) {
      status('cmd-status', e.message, 'err');
    }
  });
});

// ---- Compute Hardware Selector ---------------------------------------------------------------------
let hardware = { compute_device: 'auto', custom_device: '' };
let lastGpuWarning = null;
function renderHardware() {
  for (const id of ['hw-top', 'hw-select']) $(id).value = hardware.compute_device;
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
    const r = await post('/api/settings', { compute_device: compute, custom_device: compute === 'other' ? custom : '' });
    hardware = r;
    status('hw-status', r.message, 'ok');
  } catch (e) {
    status('hw-status', e.message, 'err');
  }
  renderHardware();
}
for (const id of ['hw-top', 'hw-select']) {
  $(id).addEventListener('change', () => saveHardware($(id).value, $('hw-custom').value.trim()));
}
$('hw-custom').addEventListener('change', () => saveHardware('other', $('hw-custom').value.trim()));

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
    const p = presets[b.dataset.preset];
    b.classList.toggle('on', Object.entries(p.values).every(([k, v]) => Math.abs(values[k] - v) < 1e-9));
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
      row.className = 'rw plain';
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
  const defaults = Object.fromEntries(Object.entries(rewardMeta).map(([k, m]) => [k, m.default]));
  try {
    await post('/api/rewards', defaults);
    await loadRewards();
    status('rewards-status', 'defaults restored', 'ok');
  } catch (e) {
    status('rewards-status', e.message, 'err');
  }
});

// ---- telemetry socket ------------------------------------------------------------------------
// Same origin (ws://host:3001/ws or wss://<name>.trycloudflare.com/ws), so the public link works too.
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    $('conn').textContent = 'live';
    $('conn').className = 'pill on';
  };
  ws.onmessage = (e) => applyFrame(JSON.parse(e.data));
  ws.onclose = () => {
    $('conn').textContent = 'offline';
    $('conn').className = 'pill off';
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

// ---- render loop -------------------------------------------------------------------------------
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});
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
boot();
