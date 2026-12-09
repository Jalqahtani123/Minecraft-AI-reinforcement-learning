'use strict';
// Doctor (scripts/doctor.js, npm run doctor, the launcher's quick check), Initialize Starter Brain (POST /api/models/starter)
// and the Simple-mode Mode Guide. Every test works in a temp folder: the real models/, config/, local_server/ and the external
// backup vault are never touched (the vault test names its own temp vault).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const doctor = require('../doctor');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG = path.join(ROOT, 'config');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-doctor-'));
const write = (file, text = 'x') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(...p), 'utf8'));

test('doctor creates replays/, replays/human_demos/, models/ and config/ (--check only reports them)', () => {
  const dir = tmp();
  const check = doctor.ensureFolders(dir, { check: true });
  assert.deepStrictEqual(check.created, []);
  assert.deepStrictEqual(check.missing.sort(), ['config', 'models', 'replays', 'replays/human_demos']);
  assert.ok(!fs.existsSync(path.join(dir, 'models')), '--check changes nothing');
  const r = doctor.ensureFolders(dir);
  assert.deepStrictEqual(r.created.sort(), ['config', 'models', 'replays', 'replays/human_demos']);
  for (const f of ['models', 'config', 'replays', path.join('replays', 'human_demos')]) assert.ok(fs.statSync(path.join(dir, f)).isDirectory(), f);
  assert.deepStrictEqual(doctor.ensureFolders(dir).created, [], 'idempotent');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('models/: a .zip is only reported (never moved), a stale .tmp is quarantined outside models/, a fresh .tmp is left alone', () => {
  const dir = tmp();
  const now = Date.now();
  const zip = path.join(dir, 'models', 'old', 'checkpoint_1.zip');
  const stale = path.join(dir, 'models', 'brain_a', 'weights.pt.tmp');
  const fresh = path.join(dir, 'models', 'brain_a', '.metadata.json.42.1.tmp');
  const weights = path.join(dir, 'models', 'brain_a', 'weights.pt');
  write(zip, 'PK');
  write(stale, 'half a save');
  write(fresh, 'being written');
  write(weights, 'w');
  const old = (now - 2 * doctor.STALE_TMP_MS) / 1000;
  fs.utimesSync(stale, old, old);

  const check = doctor.scanModels(dir, { check: true, now });
  assert.deepStrictEqual(check.zips, ['models/old/checkpoint_1.zip']);
  assert.deepStrictEqual(check.tmps, ['models/brain_a/weights.pt.tmp']);
  assert.deepStrictEqual(check.fresh_tmps, ['models/brain_a/.metadata.json.42.1.tmp']);
  assert.deepStrictEqual(check.quarantined, []);
  assert.ok(fs.existsSync(stale), '--check moves nothing');

  const r = doctor.scanModels(dir, { now });
  assert.deepStrictEqual(r.quarantined, ['models/brain_a/weights.pt.tmp']);
  assert.match(r.quarantine_dir, /^replays\/quarantine\/\d{8}-\d{6}$/);
  assert.ok(!fs.existsSync(stale), 'the stale temp file left models/');
  assert.strictEqual(fs.readFileSync(path.join(dir, r.quarantine_dir, 'models', 'brain_a', 'weights.pt.tmp'), 'utf8'), 'half a save', 'kept, never deleted');
  assert.ok(fs.existsSync(zip), 'zips are never moved, extracted or deleted');
  assert.ok(fs.existsSync(fresh), 'a save in progress is never touched');
  assert.strictEqual(fs.readFileSync(weights, 'utf8'), 'w', 'brain files untouched');
  const report = doctor.runDoctor({ root: dir, quick: true, now });
  assert.ok(report.ok);
  assert.ok(report.warnings.some((w) => /models\/old\/checkpoint_1\.zip: a \.zip inside models\/ \(left as it is/.test(w)), 'the zip is a warning');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('config/ self-heal: missing files are recreated from the defaults, your values are kept, --check only reports', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'config'));
  const check = doctor.healConfig(dir, { check: true });
  assert.strictEqual(check.problems.length, 4);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'config')), []);
  write(path.join(dir, 'config', 'settings.json'), JSON.stringify({ parallel_arenas: 7 }));
  const r = doctor.healConfig(dir);
  assert.ok(r.repaired.some((l) => /settings\.default\.json was missing/.test(l)));
  assert.ok(r.repaired.some((l) => /rewards\.json was missing/.test(l)));
  const mine = readJson(dir, 'config', 'settings.json');
  assert.strictEqual(mine.parallel_arenas, 7, 'your value is kept');
  assert.strictEqual(mine.arenas.width, readJson(CONFIG, 'settings.default.json').arenas.width, 'missing keys merged');
  assert.deepStrictEqual(doctor.healConfig(dir).repaired, [], 'idempotent');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('PaperMC: view-distance = max(2, ceil(arenas.width * 1.45 / 16)) plus the low-MSPT keys', () => {
  assert.strictEqual(doctor.viewDistanceFor(33), 3);
  assert.strictEqual(doctor.viewDistanceFor(64), 6);
  assert.strictEqual(doctor.viewDistanceFor(15), 2);
  const dir = tmp();
  const none = doctor.tuneServer(dir, { arenas: { width: 33 } });
  assert.strictEqual(none.present, false, 'nothing to patch before PaperMC is set up');
  write(path.join(dir, 'local_server', 'server.properties'), 'motd=mine\nview-distance=2\nsimulation-distance=10\n');
  const check = doctor.tuneServer(dir, { arenas: { width: 63 } }, { check: true });
  assert.deepStrictEqual([check.current, check.view_distance, check.changed], [2, 6, []]);
  const r = doctor.tuneServer(dir, { arenas: { width: 63 } });
  assert.deepStrictEqual(r.changed.sort(), ['bukkit.yml', 'server.properties'], 'bukkit.yml is written by the tuning itself; other Paper files wait for Paper');
  const props = fs.readFileSync(path.join(dir, 'local_server', 'server.properties'), 'utf8');
  assert.match(props, /^view-distance=6$/m);
  assert.match(props, /^simulation-distance=2$/m, 'simulation distance stays 2 (low MSPT)');
  assert.match(props, /^network-compression-threshold=-1$/m);
  assert.match(props, /^motd=mine$/m, 'your other keys stay');
  assert.deepStrictEqual(doctor.tuneServer(dir, { arenas: { width: 63 } }).changed, [], 'idempotent');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('hardware: CPU / RAM from the OS, the PyTorch probe parsed (CUDA / XPU / MPS), a failed probe never throws', () => {
  const quick = doctor.hardware({ torch: false });
  assert.ok(quick.cpu_cores >= 1 && quick.ram_gb > 0 && quick.torch === null);
  const calls = [];
  const fake = (cmd, args, opts) => {
    calls.push([cmd, args, opts.timeout]);
    return { status: 0, stdout: 'noise\n{"torch": "2.8.0+xpu", "cuda": false, "xpu": true, "xpu_name": "Intel(R) Arc(TM) 140V GPU", "mps": false, "directml": false, "best": "xpu"}\n' };
  };
  const hw = doctor.hardware({ run: fake });
  assert.deepStrictEqual(calls[0][1], ['-m', 'rl.device', '--json']);
  assert.ok(calls[0][2] > 0, 'the probe has a timeout');
  assert.strictEqual(hw.torch.best, 'xpu');
  const broken = doctor.hardware({ run: () => ({ status: 1, stdout: '', stderr: 'No module named torch' }) });
  assert.strictEqual(broken.torch.torch, null);
  assert.match(broken.torch.error, /No module named torch/);
  assert.doesNotThrow(() => doctor.hardware({ run: () => { throw new Error('spawn ENOENT'); } }));
  assert.strictEqual(doctor.suggestRam(64), '12G');
  assert.strictEqual(doctor.suggestRam(16), '8G');
  assert.strictEqual(doctor.suggestRam(8), '4G');
  const lines = doctor.formatReport({ ...doctor.runDoctor({ root: tmp(), quick: true }), hardware: hw });
  assert.ok(lines.some((l) => /compute +torch 2\.8\.0\+xpu - Intel XPU: Intel\(R\) Arc/.test(l)), lines.join('\n'));
});

test('npm run doctor exists and the launcher runs the quick doctor before loading the settings (--dry-run: check only)', () => {
  assert.strictEqual(readJson(ROOT, 'package.json').scripts.doctor, 'node scripts/doctor.js');
  const launcher = fs.readFileSync(path.join(ROOT, 'scripts', 'launcher.js'), 'utf8');
  const at = launcher.indexOf('quickDoctor(ROOT, console.log, { check: !!opts.dryRun })');
  assert.ok(at > 0 && at < launcher.indexOf('const settings = load();'), 'doctor before load()');
  const lines = [];
  const dir = tmp();
  doctor.quickDoctor(dir, (l) => lines.push(l));
  assert.ok(lines.some((l) => /^\[doctor\] created /.test(l)));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A Viewer over a temp models/ + config/ (no brain unless given). */
function starterViewer(brains = []) {
  const dir = tmp();
  const cfgDir = path.join(dir, 'config');
  fs.mkdirSync(cfgDir);
  const settingsFile = path.join(cfgDir, 'settings.json');
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), settingsFile);
  fs.copyFileSync(path.join(CONFIG, 'rewards.default.json'), path.join(cfgDir, 'rewards.json'));
  const modelsDir = path.join(dir, 'models');
  fs.mkdirSync(modelsDir);
  for (const n of brains) write(path.join(modelsDir, n, 'weights.pt'), 'w');
  const { Viewer } = require('../../bot/viewer');
  const { Models } = require('../../bot/models');
  const { SkillStore } = require('../../bot/skills');
  const models = new Models({}, modelsDir);
  const created = [];
  models.create = async (name) => {
    created.push(name);
    write(path.join(modelsDir, name, 'weights.pt'), 'fresh');
    write(path.join(modelsDir, name, 'metadata.json'), JSON.stringify({ model_name: name, elo: 1000, total_steps: 0 }));
    return name;
  };
  const pushes = [];
  const manager = { push: (m) => pushes.push(m), arenas: [], setKit() {}, currentArena: () => null, arenaCount: () => 0, kit: 'sword', mode: 'idle', paused: false, play: null, screen: null, serverReady: true, speed: 1, teamSize: 1, watchIndex: 0, hasTrainer: () => false };
  const cfg = { ...readJson(settingsFile), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { models, settingsFile, rewardsFile: path.join(cfgDir, 'rewards.json'), skills: new SkillStore({ settingsFile, models }), share: { pinHint: null }, access: { pin: '0000' } });
  return { viewer, models, modelsDir, created, pushes, dir, close: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('Initialize Starter Brain: models/ empty -> a fresh starter_brain is created and made active; refused once a brain exists', async () => {
  const saved = process.env.MCRL_VAULT;
  process.env.MCRL_VAULT = 'off';
  const t = starterViewer();
  try {
    const r = await t.viewer._post('/api/models/starter', {}, {});
    assert.deepStrictEqual(t.created, ['starter_brain'], 'never default_brain: a backed-up default_brain is never refreshed with a blank one');
    assert.strictEqual(r.starter, 'starter_brain');
    assert.strictEqual(r.active, 'starter_brain');
    assert.match(r.message, /Starter brain "starter_brain" is ready and active/);
    assert.ok(t.pushes.some((p) => p.type === 'brain'), 'a running brain process switches to it');
    await assert.rejects(t.viewer._post('/api/models/starter', {}, {}), (e) => e.status === 409 && /already has a brain \(starter_brain\)/.test(e.message));
    assert.deepStrictEqual(t.created, ['starter_brain'], 'nothing is overwritten');
  } finally {
    t.close();
    if (saved === undefined) delete process.env.MCRL_VAULT;
    else process.env.MCRL_VAULT = saved;
  }
  const busy = starterViewer();
  busy.viewer.manager.hasTrainer = () => true;
  await assert.rejects(busy.viewer._post('/api/models/starter', {}, {}), (e) => e.status === 409 && /Training is running/.test(e.message));
  busy.close();
  const leftover = starterViewer();
  fs.mkdirSync(path.join(leftover.modelsDir, 'starter_brain')); // a folder without weights.pt is not a brain, and is never reused
  process.env.MCRL_VAULT = 'off';
  try {
    assert.strictEqual((await leftover.viewer._post('/api/models/starter', {}, {})).starter, 'starter_brain_2');
  } finally {
    if (saved === undefined) delete process.env.MCRL_VAULT;
    else process.env.MCRL_VAULT = saved;
    leftover.close();
  }
});

test('Initialize Starter Brain restores your brains from the external backup first when it has any (temp vault)', async () => {
  const saved = process.env.MCRL_VAULT;
  const vaultDir = tmp();
  write(path.join(vaultDir, 'models', 'my_brain', 'weights.pt'), 'trained');
  write(path.join(vaultDir, 'models', 'my_brain', 'metadata.json'), JSON.stringify({ model_name: 'my_brain', elo: 1800 }));
  process.env.MCRL_VAULT = vaultDir;
  const t = starterViewer();
  try {
    const r = await t.viewer._post('/api/models/starter', {}, {});
    assert.deepStrictEqual(t.created, [], 'no blank brain when the backup has yours');
    assert.strictEqual(r.starter, 'my_brain');
    assert.strictEqual(fs.readFileSync(path.join(t.modelsDir, 'my_brain', 'weights.pt'), 'utf8'), 'trained');
    assert.match(r.message, /Restored 1 brain\(s\) from your external backup/);
  } finally {
    if (saved === undefined) delete process.env.MCRL_VAULT;
    else process.env.MCRL_VAULT = saved;
    t.close();
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});

test('Mode Guide: 3 read-only cards for the 3 top-bar modes (no second switcher), KPI tooltips, the starter button', () => {
  const PAGE = require('../../bot/ui/page');
  const APP = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
  const STYLE = require('../../bot/ui/style');
  const at = PAGE.indexOf('id="guide-panel"');
  assert.ok(at > PAGE.indexOf('id="stage-area"') && at < PAGE.indexOf('id="hud-left"'), 'a stage panel: it takes the place of the 3D view');
  assert.match(PAGE, /<section id="guide-panel" class="stage-panel"[^>]*hidden>/);
  const guide = PAGE.slice(at, PAGE.indexOf('</section>', at));
  const cards = [...guide.matchAll(/class="mg-card" data-guide="(\w+)"/g)].map((m) => m[1]);
  assert.deepStrictEqual(cards, ['train', 'match', 'screen']);
  assert.match(guide, /Me \(Human Player\)/, 'the 1v1 Match card says how to fight the AI yourself');
  for (const c of cards) assert.match(PAGE, new RegExp(`id="mode-go"[\\s\\S]*data-go="${c}"`), `${c} is a top-bar mode`);
  assert.doesNotMatch(guide, /data-go=|data-pick=|data-mode=|startMode\(/, 'the cards never start a mode: the top-bar switch is the only one');
  assert.match(guide, /id="btn-starter"[^>]*>Initialize Starter Brain</);
  assert.match(PAGE, /id="brains-starter"[^>]*>Initialize Starter Brain</, 'also in Brains');
  for (const k of ['elo', 'hit', 'sps', 'arenas']) assert.match(PAGE, new RegExp(`class="kpi" data-help="${k}" title="[^"]{40,}"`), `KPI tooltip ${k}`);
  assert.match(APP, /function refreshGuide\(\)[\s\S]*b\.dataset\.ui === 'simple' && b\.classList\.contains\('idle'\)/, 'Simple mode + idle only');
  assert.match(APP, /post\('\/api\/models\/starter', \{\}\)/);
  assert.match(APP, /document\.querySelectorAll\('button\[data-ui="simple"\]'\)/, 'only the Simple BUTTON re-opens the guide (body carries data-ui too)');
  assert.match(APP, /function showStarter\(d\)[\s\S]*d\.models\.length === 0/);
  assert.match(STYLE, /body\.guide-view #scene/, 'the 3D view is hidden, never covered');
});
