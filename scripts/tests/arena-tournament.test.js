'use strict';
// Section 4 + 5: wider / higher arenas and the 4 terrain layouts (bot/arena_layout.js, referee build, /api/arena/layout), the
// 8-Brain Round-Robin Tournament Bracket endpoints (bot/tournament.js, /api/tournament), archetype-vs-archetype red_ctrl arenas
// and the Coach Anti-Overfit Warning. Temp folders only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { arenaGeometry, buildCommands, fillBox, forceloadArea, LAYOUT_IDS, FILL_LIMIT } = require('../../bot/arena_layout');
const { Referee } = require('../../bot/referee');
const { Arena } = require('../../bot/arena');
const { Coach, antiOverfit } = require('../../bot/coach');
const { Viewer } = require('../../bot/viewer');
const { Models } = require('../../bot/models');
const { tournamentOptions, validateParticipants } = require('../../bot/tournament');
const { ARCHETYPE_IDS } = require('../../bot/archetypes');
const { OBS_DIM } = require('../../bot/obs');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG = path.join(ROOT, 'config');
const DEF = JSON.parse(fs.readFileSync(path.join(CONFIG, 'settings.default.json'), 'utf8'));

// ---- geometry ---------------------------------------------------------------------------------------------
test('the shipped arena is a 33 x 33 Flat Standard floor with 20 blocks of headroom (~40 % wider than 25 x 25)', () => {
  const g = arenaGeometry(DEF.arenas);
  assert.deepStrictEqual([g.width, g.radius, g.height, g.layout, g.label], [33, 16, 20, 'flat', 'Flat Standard']);
  assert.ok(g.width >= 28 && g.width / 25 >= 1.3, 'about 40 % wider than the old 25 x 25');
  assert.ok(g.height >= 18);
  assert.deepStrictEqual(g.structures, []);
  assert.strictEqual(OBS_DIM * 4, 172, 'the observation contract is unchanged: the edge distance is normalised by the radius');
});

test('width is odd and clamped, height clamped, the sky layout has at least 24 blocks, spacing keeps arenas apart', () => {
  assert.strictEqual(arenaGeometry({ width: 28 }).width, 29);
  assert.strictEqual(arenaGeometry({ width: 500 }).width, 63);
  assert.strictEqual(arenaGeometry({ width: 2 }).width, 15);
  assert.strictEqual(arenaGeometry({ radius: 12 }).width, 25, 'an older settings.json with only a radius still works');
  assert.strictEqual(arenaGeometry({ height: 99 }).height, 40);
  assert.strictEqual(arenaGeometry({ layout: 'sky', height: 18 }).height, 24);
  assert.strictEqual(arenaGeometry({ layout: 'nope' }).layout, 'flat');
  assert.deepStrictEqual(LAYOUT_IDS, ['flat', 'pillars', 'cover', 'sky']);
  for (const width of [15, 33, 63]) {
    const g = arenaGeometry({ width, spacing: 10 });
    assert.ok(g.spacing >= g.width + 64, `width ${width}: neighbouring arenas (and their cleared border) never collide`);
    const a = forceloadArea({ x: 0, y: 64, z: 0 }, g);
    const b = forceloadArea({ x: g.spacing, y: 64, z: 0 }, g);
    assert.ok(a[2] < b[0], 'the cleared regions of two neighbours do not overlap');
  }
});

test('no layout ever builds on a spawn line', () => {
  for (const layout of LAYOUT_IDS) {
    for (const width of [15, 25, 33, 47, 63]) {
      const g = arenaGeometry({ ...DEF.arenas, layout, width });
      const sd = DEF.arenas.spawn_distance;
      for (const s of g.structures) {
        for (const z of [sd, -sd]) assert.ok(s.z2 < z - 2 || s.z1 > z + 2, `${layout} ${width}: a structure sits on the z=${z} spawn`);
        assert.ok(Math.max(Math.abs(s.x1), Math.abs(s.x2)) <= g.radius, 'inside the floor');
      }
    }
  }
  assert.ok(arenaGeometry({ layout: 'pillars' }).structures.length >= 2);
  assert.ok(arenaGeometry({ layout: 'cover' }).structures.length >= 3);
});

test('/fill commands are split into slabs under the vanilla block limit; floor, structures and a barrier ceiling', () => {
  const box = fillBox(0, 0, 0, 48, 30, 48, 'minecraft:air');
  assert.ok(box.length > 1);
  for (const c of box) {
    const [, x1, y1, z1, x2, y2, z2] = c.split(' ').map(Number);
    assert.ok((x2 - x1 + 1) * (y2 - y1 + 1) * (z2 - z1 + 1) <= FILL_LIMIT, c);
  }
  const g = arenaGeometry({ ...DEF.arenas, layout: 'pillars' });
  const cmds = buildCommands({ x: 0, y: 100, z: 0 }, g);
  assert.ok(cmds.some((c) => c === `fill -16 99 -16 16 99 16 minecraft:stone_bricks`), 'a 33 x 33 floor');
  assert.ok(cmds.some((c) => c.includes('polished_andesite')), 'the pillars');
  assert.ok(cmds.some((c) => c === `fill -17 120 -17 17 120 17 minecraft:barrier`), 'the ceiling 20 blocks above the floor');
  assert.ok(cmds[0].endsWith('minecraft:air'), 'the old arena is cleared first');
});

test('the referee builds the arena from its geometry (forceload, clear, floor, ceiling)', async () => {
  const ref = new Referee({ ...DEF, arenas: { ...DEF.arenas, layout: 'cover' } });
  const ran = [];
  ref.run = (c) => ran.push(c);
  ref.idle = async () => {};
  const arena = new Arena(1, { ...DEF, arenas: { ...DEF.arenas, layout: 'cover' } }, ref);
  await ref.buildArena(arena);
  assert.match(ran[0], /^forceload add /);
  assert.deepStrictEqual(ran.slice(1), buildCommands(arena.center, arena.geo));
  assert.strictEqual(arena.radius, 16);
  const second = new Arena(2, DEF, ref);
  assert.strictEqual(second.center.x - arena.center.x, arena.geo.spacing, 'arenas sit one spacing apart');
});

// ---- red_ctrl: archetype vs archetype ------------------------------------------------------------------------
test('setRedController lets a pro archetype play Red (tournament archetype vs archetype)', () => {
  const arena = new Arena(1, DEF, { run() {} });
  arena.isReady = () => true;
  arena.nearestEnemy = () => null;
  const got = { red: [], blue: [] };
  arena.red[0].act = (c) => got.red.push(c);
  arena.blue[0].act = (c) => got.blue.push(c);
  arena.setRedController(ARCHETYPE_IDS[0]);
  assert.strictEqual(arena.redCtrl, ARCHETYPE_IDS[0]);
  assert.strictEqual(arena.redArch.length, 1);
  arena.redArch[0] = { next: () => 'ARCH' };
  arena.applyActions([[0, 0, 0, 0, 0, 0, 0, 0, 0]], [[0, 0, 0, 0, 0, 0, 0, 0, 0]]);
  assert.strictEqual(got.red[0], 'ARCH');
  assert.notStrictEqual(got.blue[0], 'ARCH');
  arena.setRedController(null);
  assert.strictEqual(arena.redCtrl, null);
  arena.setRedController('Not_An_Archetype');
  assert.strictEqual(arena.redCtrl, null, 'an unknown id is ignored');
});

// ---- viewer: /api/arena/layout, tournament ---------------------------------------------------------------------
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-tourney-'));
  const settingsFile = path.join(dir, 'settings.json');
  const rewardsFile = path.join(dir, 'rewards.json');
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), settingsFile);
  fs.copyFileSync(path.join(CONFIG, 'rewards.default.json'), rewardsFile);
  const models = path.join(dir, 'models');
  for (const n of ['alpha', 'beta']) {
    fs.mkdirSync(path.join(models, n), { recursive: true });
    fs.writeFileSync(path.join(models, n, 'weights.pt'), 'w');
    fs.writeFileSync(path.join(models, n, 'metadata.json'), JSON.stringify({ elo: 1500 }));
  }
  fs.mkdirSync(path.join(models, 'alpha', 'best_peak'));
  fs.writeFileSync(path.join(models, 'alpha', 'best_peak', 'weights.pt'), 'p');
  const pushed = [];
  const geo = [];
  const manager = {
    mode: 'idle', arenas: [], coach: new Coach(), push: (m) => (pushed.push(m), true),
    setArenaGeometry: async (patch) => (geo.push(patch), { ...arenaGeometry(patch), rebuilt: 0 }),
  };
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { settingsFile, rewardsFile, share: { pinHint: null }, access: { pin: '0000' }, models: new Models(cfg, models) });
  return { dir, viewer, manager, pushed, geo, settingsFile, models };
}

test('POST /api/arena/layout saves width / height / layout and rebuilds; bad values are refused', async () => {
  const s = setup();
  try {
    const r = await s.viewer._post('/api/arena/layout', { layout: 'sky', width: 41, height: 20 }, {});
    assert.match(r.message, /High-Ceiling Wind-Charge, 41x41 floor, 24 blocks of headroom \(saved\)/);
    const saved = JSON.parse(fs.readFileSync(s.settingsFile, 'utf8')).arenas;
    assert.deepStrictEqual([saved.width, saved.height, saved.layout, saved.radius], [41, 24, 'sky', 20]);
    assert.deepStrictEqual(s.geo[0], { layout: 'sky', width: 41, height: 20 });
    await assert.rejects(s.viewer._post('/api/arena/layout', { layout: 'lava' }, {}), (e) => e.status === 400);
    await assert.rejects(s.viewer._post('/api/arena/layout', { width: 9 }, {}), (e) => e.status === 400);
    await assert.rejects(s.viewer._post('/api/arena/layout', { height: 99 }, {}), (e) => e.status === 400);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('tournament options: saved brains, best_peak snapshots, the 8 pro archetypes and the baselines', () => {
  const s = setup();
  try {
    const ids = tournamentOptions(s.viewer.models).map((o) => o.id);
    assert.deepStrictEqual(ids.slice(0, 3), ['alpha', 'alpha@best_peak', 'beta']);
    assert.ok(!ids.includes('beta@best_peak'), 'no snapshot, no entry');
    for (const a of ARCHETYPE_IDS) assert.ok(ids.includes(`arch:${a}`));
    assert.ok(ids.includes('standing_dummy') && ids.includes('random'));
    assert.deepStrictEqual(validateParticipants(['alpha', 'alpha', ' beta '], s.viewer.models), ['alpha', 'beta'], 'de-duplicated');
    for (const bad of [['alpha'], ['alpha', 'ghost'], ['alpha', 'beta@best_peak'], ['alpha', 'arch:Nope'], ids.slice(0, 9)]) {
      assert.throws(() => validateParticipants(bad, s.viewer.models), (e) => e.status === 400, JSON.stringify(bad));
    }
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('POST /api/tournament/start sends the tournament to the trainer; GET /api/tournament (HTTP)', async () => {
  const s = setup();
  const http = require('http');
  const server = http.createServer((req, res) => s.viewer._handle(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const get = (p) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: p }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body: body ? JSON.parse(body) : null }));
    }).on('error', reject);
  });
  try {
    const people = ['alpha', 'alpha@best_peak', 'beta', `arch:${ARCHETYPE_IDS[0]}`, 'standing_dummy'];
    const r = await s.viewer._post('/api/tournament/start', { participants: people, rounds_per_pair: 3 }, {});
    assert.match(r.message, /5-participant round-robin tournament \(10 pairings x 3 rounds/);
    assert.deepStrictEqual(s.pushed.pop(), { type: 'mode', mode: 'tournament', participants: people, rounds_per_pair: 3, source: 'dashboard' });
    await assert.rejects(s.viewer._post('/api/tournament/start', { participants: ['alpha'] }, {}), (e) => e.status === 400);
    s.viewer.info.tournament = { state: 'running', board: [], done: 1, pairings: 10 };
    const g = await get('/api/tournament');
    assert.strictEqual(g.status, 200);
    assert.strictEqual(g.body.max, 8);
    assert.strictEqual(g.body.live.state, 'running');
    assert.ok(g.body.options.some((o) => o.kind === 'peak'));
    const arena = await get('/api/arena');
    assert.strictEqual(arena.body.arena.width, 33);
    assert.strictEqual(arena.body.layouts.length, 4);
  } finally {
    server.close();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

// ---- Coach Anti-Overfit Warning ---------------------------------------------------------------------------------
test('Anti-Overfit: Elo +150 while the gauntlet win % drops 10 points raises a high warning with a 1-click league boost', async () => {
  assert.strictEqual(antiOverfit([{ elo: 2000, win_pct: 70 }]), null, 'one card: nothing to compare');
  assert.strictEqual(antiOverfit([{ elo: 2000, win_pct: 70 }, { elo: 2140, win_pct: 50 }]), null, 'Elo +140 is not enough');
  assert.strictEqual(antiOverfit([{ elo: 2000, win_pct: 70 }, { elo: 2200, win_pct: 62 }]), null, 'an 8-point drop is not enough');
  const f = antiOverfit([{ elo: 1900, win_pct: 90 }, { elo: 2000, win_pct: 70 }, { elo: 2200, win_pct: 55 }], { archetype_share: 0.35 });
  assert.strictEqual(f.id, 'anti_overfit');
  assert.strictEqual(f.severity, 'high');
  assert.deepStrictEqual(f.fix.settings, { league: { archetype_share: 0.5 } });
  const maxed = antiOverfit([{ elo: 2000, win_pct: 70 }, { elo: 2200, win_pct: 55 }], { archetype_share: 0.6 });
  assert.strictEqual(maxed.fix, null);

  const s = setup();
  try {
    const meta = path.join(s.models, 'alpha', 'metadata.json');
    fs.writeFileSync(meta, JSON.stringify({ elo: 2200, gauntlet_history: [{ elo: 2000, win_pct: 70, auto: true }, { elo: 2200, win_pct: 55, auto: true }] }));
    s.viewer.models.select('alpha');
    const st = s.viewer.coachState();
    assert.ok(st.findings.some((x) => x.id === 'anti_overfit'), 'the warning shows without any training engagements');
    const r = await s.viewer._post('/api/coach/fix', { id: 'anti_overfit' }, {});
    assert.match(r.message, /archetype sampling/);
    assert.strictEqual(JSON.parse(fs.readFileSync(s.settingsFile, 'utf8')).league.archetype_share, 0.5);
    assert.strictEqual(s.viewer.cfg.league.archetype_share, 0.5);
    assert.deepStrictEqual(s.pushed.pop(), { type: 'settings', source: 'coach' });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(meta, 'utf8')).gauntlet_history.length, 2, 'the brain is never written');
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('the dashboard has the Arena card in Tuning and the Tournament Bracket in Brains & Skills', () => {
  const html = require('../../bot/ui/page');
  const app = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');
  assert.match(html, /id="arena-layout"[\s\S]*id="arena-width"[\s\S]*id="arena-height"/);
  assert.match(html, /data-pane="brains"[\s\S]*id="tourney"[\s\S]*id="tourney-start"[\s\S]*id="brains-status"/);
  assert.match(app, /post\('\/api\/tournament\/start'/);
  assert.match(app, /CHAMPION/);
  assert.match(app, /updateTournament\(i\)/);
});
