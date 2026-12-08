'use strict';
// Section 2 / 3 dashboard features: the 2-column Live Reward & Penalty Feed, the calm green brain-save banner, the Visual AI
// Smart Suggestion Advisor (Allow & Apply vs I'll Change Them Myself), the Tuning accordion (5 category cards, search, Show
// Modified Only), Skills as a top-row Control Hub tab with the Skill Selector Modal, and the <= 768 px compact layout.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RewardFeed, MAX_ITEMS } = require('../../bot/reward_feed');
const { rewardFeedEntries, FEED_LABELS, REWARD_CATEGORIES, DEFAULT_REWARDS } = require('../../bot/rewards');
const { suggestions, fixDiffs, impactSvg, ADVISOR_WHY } = require('../../bot/advisor');
const { Coach } = require('../../bot/coach');
const { SkillStore, SHIPPED_SKILLS } = require('../../bot/skills');
const combat = require('../../bot/combat');
const html = require('../../bot/ui/page');
const css = require('../../bot/ui/style');

const ROOT = path.resolve(__dirname, '..', '..');
let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* the live checks run where Playwright is installed */ }

// ---- Live Reward & Penalty Feed -------------------------------------------------------------------------------------
test('rewardFeedEntries labels every paid term ("-0.12 Missed Swing"), skips frozen keys and per-tick terms without a target', () => {
  const r = { ...DEFAULT_REWARDS };
  const miss = rewardFeedEntries({ miss: true }, r, new Set());
  assert.deepStrictEqual(miss.map((e) => [e.reason, e.delta]), [['Missed Swing', -0.12]]);
  const hit = rewardFeedEntries({ hit: true, combo: 3, ray_on_hitbox: true }, r, new Set()).map((e) => e.key);
  assert.ok(hit.includes('hit_landed') && hit.includes('combo_3_bonus') && hit.includes('on_target_hit_bonus'), hit.join());
  assert.deepStrictEqual(rewardFeedEntries({ miss: true }, r, new Set(['missed_swing_penalty'])), [], 'a frozen key pays nothing, so it is not listed');
  assert.deepStrictEqual(rewardFeedEntries({ ray_on_hitbox: true, angle_deg: 0 }, r, new Set()), [], 'no per-tick term without a distance');
  const lock = rewardFeedEntries({ ray_on_hitbox: true, angle_deg: 3, dist: 2.6 }, r, new Set()).map((e) => e.reason);
  assert.deepStrictEqual(lock, ['Crosshair Lock', 'Ideal Spacing']);
  for (const k of Object.keys(FEED_LABELS)) assert.ok(k in DEFAULT_REWARDS, `${k} is a reward key`);
});

test('RewardFeed: two columns, merged per-tick rows (xN), rolling 60 s counts, a new watched bot starts fresh', () => {
  const f = new RewardFeed();
  f.push('red', 'Red_01', [{ reason: 'Missed Swing', delta: -0.12 }], 1000);
  f.push('red', 'Red_01', [{ reason: 'Missed Swing', delta: -0.12 }], 1500);
  f.push('blue', 'Blue_01', [{ reason: 'Hit Landed', delta: 1.6 }], 1500);
  let s = f.snapshot();
  assert.strictEqual(s.red.items.length, 1);
  assert.deepStrictEqual([s.red.items[0].count, s.red.items[0].delta, s.red.items[0].good], [2, -0.24, false]);
  assert.deepStrictEqual(s.red.counts, [{ reason: 'Missed Swing', n: 2, total: -0.24, good: false }]);
  assert.strictEqual(s.blue.items[0].good, true);
  for (let k = 0; k < 30; k++) f.push('red', 'Red_01', [{ reason: `R${k}`, delta: 0.01 }], 2000 + k);
  assert.strictEqual(f.snapshot().red.items.length, MAX_ITEMS);
  f.push('red', 'Red_02', [{ reason: 'Hit Landed', delta: 1.6 }], 3000);
  s = f.snapshot();
  assert.deepStrictEqual([s.red.name, s.red.items.length, s.red.counts.length], ['Red_02', 1, 1]);
  f.push('red', 'Red_02', [{ reason: 'Hit Landed', delta: 1.6 }], 3000 + 61000);
  assert.strictEqual(f.snapshot().red.counts[0].n, 1, 'counts cover the last 60 s');
});

test('the feed is a docked row of #hud-left beneath the player cards, with a declutter toggle', () => {
  assert.match(html, /<div id="hud-left">\s*<section id="teams">[\s\S]*<\/section>\s*<div id="keys"[\s\S]*<div id="reward-feed"/);
  for (const id of ['rf-red', 'rf-blue', 'rf-red-title', 'rf-blue-title', 'rf-declutter']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(css, /body\.declutter #flashes\s*\{\s*display: none/);
  assert.match(css, /\.rf-badge\.good \{[^}]*var\(--green\)/);
  assert.match(css, /\.rf-badge\.bad \{[^}]*var\(--red\)/);
});

// ---- green save banner -------------------------------------------------------------------------------------------
test('"Saved models/<brain>/ on <reason>" is a calm green banner, never the red "Something went wrong"', async () => {
  const { describeNotice } = await import(path.join(ROOT, 'bot', 'ui', 'errors.js'));
  const text = 'Saved models/default_brain/ on restart: 4,405 steps, Elo 971';
  for (const level of ['info', 'error']) {
    const t = describeNotice(text, level);
    assert.strictEqual(t.tone, 'ok');
    assert.strictEqual(t.title, 'Brain saved: default_brain');
    assert.doesNotMatch(`${t.title} ${t.help}`, /Something went wrong/i);
  }
  assert.strictEqual(describeNotice('NOT saved: disk full').tone, 'error');
  assert.match(css, /\.banner\.ok \{[^}]*/);
});

// ---- Visual AI Smart Suggestion Advisor -------------------------------------------------------------------------
test('advisor: every coach finding with a fix gets a sentence, Current -> Suggested diffs, its Tuning sliders and an SVG', () => {
  const finding = { id: 'low_hit_pct', title: 'Low hit %', severity: 'high', detail: 'd',
    fix: { label: 'Fix', rewards: { missed_swing_penalty: -0.18 }, settings: { combat: { smart_swing_gate: true } } },
    metric: { label: 'Hit %', unit: '%', before: 22, target: 45, better: 'up', max: 100 } };
  const [s] = suggestions([finding, { id: 'x', title: 'no fix' }], { rewards: { missed_swing_penalty: -0.12 }, combat: { smart_swing_gate: false } });
  assert.strictEqual(s.sentence, ADVISOR_WHY.low_hit_pct);
  assert.deepStrictEqual(s.diffs.map((d) => [d.key, d.current, d.suggested]), [['missed_swing_penalty', -0.12, -0.18], ['combat.smart_swing_gate', false, true]]);
  assert.deepStrictEqual(s.tuning, ['missed_swing_penalty', 'combat.smart_swing_gate']);
  assert.match(s.svg, /^<svg class="adv-svg"[\s\S]*adv-before[\s\S]*adv-arrow good[\s\S]*adv-after good[\s\S]*<\/svg>$/);
  assert.match(impactSvg({ label: '<b>', before: 5, target: 9, better: 'down' }), /&lt;b&gt;[\s\S]*adv-arrow bad/, 'text is escaped; a worse target is red');
  assert.deepStrictEqual(fixDiffs({ auto_optimize: { start: 5 } }, { optimizer: { enabled: false } }).map((d) => [d.key, d.current, d.suggested, d.tuning]), [['auto_optimize.enabled', false, true, null]]);
  for (const id of Object.keys(ADVISOR_WHY)) assert.ok(ADVISOR_WHY[id].split(/[.!?](\s|$)/).filter((x) => x && x.trim()).length === 1, `${id}: one sentence`);
});

test('the advisor dialog has the graphic, the diff table and both buttons', () => {
  const dlg = html.slice(html.indexOf('id="advisor-dialog"'), html.indexOf('<!-- PIN dialog'));
  for (const id of ['advisor-graphic', 'advisor-diffs', 'advisor-sentence', 'advisor-apply', 'advisor-manual']) assert.match(dlg, new RegExp(`id="${id}"`));
  assert.match(dlg, />Allow &amp; Apply</);
  assert.match(dlg, />I'll Change Them Myself</);
});

// ---- Tuning accordion + Skills tab --------------------------------------------------------------------------------
test('every combat tunable sits in one of the 5 Tuning category cards', () => {
  for (const [k, spec] of Object.entries(combat.SPEC)) assert.ok(spec.category in REWARD_CATEGORIES, `${k}: ${spec.category}`);
  assert.deepStrictEqual(Object.values(REWARD_CATEGORIES).map((c) => c.label), ['Aim & Crosshair', 'Melee & Combos', 'Movement & Spacing', 'Shields & Utility', 'Survival & Match']);
  for (const id of ['rs-search', 'rs-modified', 'rs-toggle-all', 'rewards']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /Show Modified Only/);
});

function skillsCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-skills-'));
  for (const id of [...SHIPPED_SKILLS, '_template']) fs.cpSync(path.join(ROOT, 'skills', id), path.join(dir, id), { recursive: true });
  return dir;
}

test('SkillStore.save: creates a custom skill from _template (atomic), edits it, refuses to edit a shipped skill', () => {
  const dir = skillsCopy();
  const settingsFile = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsFile, '{}');
  const store = new SkillStore({ dir, settingsFile });
  const r = store.save({ id: 'pearl_chase', create: true, name: 'Pearl Chase', category: 'movement', rewards: ['pearl_play_bonus'], items: ['ender_pearl'] });
  assert.ok(r.created);
  const made = JSON.parse(fs.readFileSync(path.join(dir, 'pearl_chase', 'skill.json'), 'utf8'));
  assert.deepStrictEqual([made.id, made.name, made.category, made.rewards, made.items, made.enabled_by_default], ['pearl_chase', 'Pearl Chase', 'movement', ['pearl_play_bonus'], ['ender_pearl'], false]);
  assert.ok(fs.existsSync(path.join(dir, 'pearl_chase', 'hooks.py')));
  assert.strictEqual(r.modes.pearl_chase, 'off', 'a new skill starts off');
  assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.')), [], 'no temp folder left behind');
  store.save({ id: 'pearl_chase', description: 'edited' });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'pearl_chase', 'skill.json'), 'utf8')).description, 'edited');
  assert.throws(() => store.save({ id: 'pearl_chase', create: true, name: 'x' }), /already exists/);
  assert.throws(() => store.save({ id: 'sword_pvp', name: 'x' }), /shipped skill/);
  assert.throws(() => store.save({ id: 'Bad Id', create: true }), /lowercase/);
  assert.throws(() => store.save({ id: 'nope_skill', create: true, rewards: ['made_up'] }), /unknown reward/);
  assert.ok(!fs.existsSync(path.join(dir, 'nope_skill')), 'an invalid manifest creates nothing');
  assert.strictEqual(store.list().skills.find((k) => k.id === 'sword_pvp').shipped, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the shipped skills/ folder only holds the 3 core skills and the template', () => {
  const shipped = fs.readdirSync(path.join(ROOT, 'skills')).filter((f) => !f.startsWith('.')).sort();
  for (const id of ['axe_pvp', 'shield_pvp', 'sword_pvp', '_template']) assert.ok(shipped.includes(id));
  assert.ok(!shipped.includes('spearmace') && !shipped.includes('hotbar_switching'));
});

// ---- live dashboard ----------------------------------------------------------------------------------------------
/** A real dashboard (bot/viewer.js) on a scratch folder, a fake bot server in training mode and a scratch skills/ copy. */
async function liveDashboard() {
  const R = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-studio-'));
  fs.mkdirSync(path.join(R, 'config'), { recursive: true });
  for (const f of ['settings.default.json', 'rewards.default.json']) fs.copyFileSync(path.join(ROOT, 'config', f), path.join(R, 'config', f));
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.default.json'), path.join(R, 'config', 'settings.json'));
  fs.copyFileSync(path.join(ROOT, 'config', 'rewards.default.json'), path.join(R, 'config', 'rewards.json'));
  const skillsDir = path.join(R, 'skills');
  fs.mkdirSync(skillsDir);
  for (const id of [...SHIPPED_SKILLS, '_template']) fs.cpSync(path.join(ROOT, 'skills', id), path.join(skillsDir, id), { recursive: true });
  const { Viewer } = require('../../bot/viewer');
  const { Models } = require('../../bot/models');
  const { Access } = require('../../bot/access');
  const models = new Models({}, path.join(R, 'models'));
  fs.mkdirSync(models.dir, { recursive: true });
  const settingsFile = path.join(R, 'config', 'settings.json');
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), viewer: { enabled: true, port: 0, ws_port: 0, host: '127.0.0.1' } };
  const pushed = [];
  const coach = new Coach();
  const manager = { push: (m) => pushed.push(m) > 0, arenas: [], setKit() {}, currentArena: () => null, arenaCount: () => 1, bridge: { control: true }, kit: 'sword',
    mode: 'selfplay', paused: false, play: null, screen: null, serverReady: true, localServer: 'on', standalone: false, launch: 'train', speed: 1, teamSize: 1,
    watchIndex: 1, coach, hasTrainer: () => true, notice: null };
  const viewer = new Viewer(cfg, manager, { models, rewardsFile: path.join(R, 'config', 'rewards.json'), settingsFile, skills: new SkillStore({ dir: skillsDir, settingsFile, models }),
    share: { pinHint: null, status: () => ({}), stop() {}, start: async () => {} }, access: new Access({ pin: '0000' }) });
  await viewer.start();
  return { viewer, manager, coach, pushed, skillsDir, R, url: `http://127.0.0.1:${viewer.server.address().port}/`, close: async () => {
    await viewer.stop();
    fs.rmSync(R, { recursive: true, force: true });
  } };
}

test('live: the reward feed fills both columns, the save notice is a green banner, the advisor applies or highlights', { skip: !chromium && 'playwright not installed' }, async () => {
  const d = await liveDashboard();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('pvprl.ui', 'advanced'));
    await page.goto(d.url);
    d.viewer.feed.push('red', 'Red_01', [{ reason: 'Missed Swing', delta: -0.12 }, { reason: 'Missed Swing', delta: -0.12 }]);
    d.viewer.feed.push('blue', 'Blue_01', [{ reason: 'Hit Landed', delta: 1.6 }]);
    await page.waitForFunction(() => /Missed Swing/.test(document.querySelector('#rf-red .rf-items').textContent));
    const feed = await page.evaluate(() => ({
      red: document.getElementById('rf-red-title').textContent, blue: document.getElementById('rf-blue-title').textContent,
      badge: document.querySelector('#rf-red .rf-badge').className, text: document.querySelector('#rf-red .rf-items li').textContent,
      good: document.querySelector('#rf-blue .rf-badge').className, counts: document.querySelector('#rf-red .rf-counts').textContent,
    }));
    assert.deepStrictEqual([feed.red, feed.blue], ['TEAM A · Red_01', 'TEAM B · Blue_01']);
    assert.match(feed.badge, /bad/);
    assert.match(feed.good, /good/);
    assert.match(feed.text, /-0\.24\s*Missed Swing\s*x2/);
    assert.match(feed.counts, /Missed Swing 2/);
    await page.click('#rf-declutter');
    assert.ok(await page.evaluate(() => document.body.classList.contains('declutter') && localStorage.getItem('pvprl.declutter') === '1'));

    d.manager.notice = { level: 'info', text: 'Saved models/default_brain/ on restart: 4,405 steps, Elo 971', t: Date.now() };
    await page.waitForSelector('#banner:not([hidden])');
    const banner = await page.evaluate(() => ({ cls: document.getElementById('banner').className, role: document.getElementById('banner').getAttribute('role'), title: document.getElementById('banner-title').textContent }));
    assert.deepStrictEqual(banner, { cls: 'banner ok', role: 'status', title: 'Brain saved: default_brain' });
    assert.match(await page.evaluate(() => getComputedStyle(document.getElementById('banner')).borderColor + getComputedStyle(document.getElementById('banner')).backgroundColor), /52, 211, 153|46, 213, 115/);

    // the coach sees early swings: the advisor opens by itself while training (once per session)
    for (let k = 0; k < 25; k++) {
      const a = { index: 1 };
      const steps = [{ swing: true, early_swing: true }, { swing: true, early_swing: true }, { swing: true, hit: true }];
      steps.forEach((ev, n) => d.coach.record([a], [{ ready: true, done: n === 2, winner: n === 2 ? 'red' : null, red: [{ events: ev }], blue: [{ events: {} }] }]));
    }
    await page.evaluate(() => { document.getElementById('banner').hidden = true; });
    await page.waitForSelector('#advisor-dialog:not([hidden])', { timeout: 20000 });
    const adv = await page.evaluate(() => ({
      title: document.getElementById('advisor-title').textContent, sentence: document.getElementById('advisor-sentence').textContent,
      svg: !!document.querySelector('#advisor-graphic svg.adv-svg rect.adv-before') && !!document.querySelector('#advisor-graphic rect.adv-after'),
      rows: [...document.querySelectorAll('#advisor-diffs tbody tr')].map((tr) => [...tr.cells].map((c) => c.textContent)),
    }));
    assert.ok(adv.svg, 'before / after bars');
    assert.match(adv.sentence, /swings before its weapon is charged/);
    assert.deepStrictEqual(adv.rows[0].slice(1), ['-0.15', '→', '-0.3']);
    // I'll Change Them Myself: opens Tuning with the slider highlighted, nothing saved
    await page.click('#advisor-manual');
    await page.waitForSelector('#drawer:not(.closed) [data-pane="tuning"]:not([hidden]) [data-key="early_swing_penalty"].rs-hl');
    const hl = await page.evaluate(() => {
      const row = document.querySelector('[data-key="early_swing_penalty"]');
      return { open: row.closest('details').open, cat: row.closest('details').dataset.cat };
    });
    assert.deepStrictEqual(hl, { open: true, cat: 'melee_combos' });
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(d.R, 'config', 'rewards.json'), 'utf8')).early_swing_penalty, -0.15, 'nothing written');
    // Allow & Apply: the fix is saved
    await page.click('[data-tab="coach"]');
    await page.waitForSelector('#coach-findings button');
    await page.click('#coach-findings button');
    await page.waitForSelector('#advisor-dialog:not([hidden])');
    await page.click('#advisor-apply');
    await page.waitForFunction(() => /early-swing penalty/.test(document.getElementById('advisor-status').textContent));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(d.R, 'config', 'rewards.json'), 'utf8')).early_swing_penalty, -0.3);
    assert.deepStrictEqual(errors, []);
  } finally {
    await browser.close();
    await d.close();
  }
});

test('live: Tuning is 5 accordion cards with search + Show Modified Only; Skills tab opens the Skill Selector Modal', { skip: !chromium && 'playwright not installed' }, async () => {
  const d = await liveDashboard();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('pvprl.ui', 'advanced'));
    await page.goto(d.url);
    await page.click('#btn-drawer');
    assert.deepStrictEqual(await page.$$eval('#drawer [data-tab]', (b) => b.map((x) => x.textContent.trim())), ['Brains', 'Skills', 'Tuning', 'Telemetry', 'Charts', 'Share & View', 'Coach & Replays']);
    await page.click('[data-tab="tuning"]');
    await page.waitForSelector('#rewards details.rs-cat [data-key="crosshair_lock_per_tick"]', { state: 'attached' });
    const cards = await page.$$eval('#rewards details.rs-cat', (c) => c.map((x) => [x.querySelector('.rs-title').textContent, x.querySelectorAll('[data-key]').length]));
    assert.deepStrictEqual(cards.map((c) => c[0]), ['1. Aim & Crosshair', '2. Melee & Combos', '3. Movement & Spacing', '4. Shields & Utility', '5. Survival & Match']);
    assert.strictEqual(cards.reduce((n, c) => n + c[1], 0), Object.keys(DEFAULT_REWARDS).length + Object.keys(combat.SPEC).length, 'every slider in exactly one card');
    await page.fill('#rs-search', 'reach');
    const found = await page.$$eval('#rewards [data-key]:not([hidden])', (r) => r.map((x) => x.dataset.key));
    assert.ok(found.includes('combat.max_swing_reach'), found.join());
    assert.ok(!found.includes('kill_win'));
    await page.fill('#rs-search', '');
    await page.check('#rs-modified');
    assert.strictEqual(await page.$$eval('#rewards [data-key]:not([hidden])', (r) => r.length), 0, 'the defaults are unmodified');
    assert.ok(await page.isVisible('#rs-empty'));
    await page.uncheck('#rs-modified');
    await page.evaluate(() => {
      const card = document.querySelector('[data-key="kill_win"]').closest('details');
      card.open = true;
    });
    await page.fill('[data-key="kill_win"] input[type="number"]', '12');
    await page.dispatchEvent('[data-key="kill_win"] input[type="number"]', 'change');
    await page.check('#rs-modified');
    assert.deepStrictEqual(await page.$$eval('#rewards [data-key]:not([hidden])', (r) => r.map((x) => x.dataset.key)), ['kill_win']);
    await page.uncheck('#rs-modified');

    await page.click('[data-tab="skills"]');
    await page.waitForSelector('#skill-list li .nm');
    await page.click('#skill-edit');
    await page.waitForSelector('#skill-dialog:not([hidden])');
    assert.strictEqual(await page.textContent('#skill-dialog-title'), 'Which skill do you want to edit?');
    const names = ['axe_pvp', 'shield_pvp', 'sword_pvp'].map((id) => JSON.parse(fs.readFileSync(path.join(ROOT, 'skills', id, 'skill.json'), 'utf8')).name);
    assert.deepStrictEqual(await page.$$eval('#skill-pick .sk-pick b', (b) => b.map((x) => x.textContent)), [...names, '+ Create New Custom Skill']);
    await page.click('#skill-pick [data-skill="sword_pvp"]');
    assert.ok(await page.isDisabled('#sk-name'), 'a shipped skill.json is read-only');
    await page.click('#sk-back');
    await page.click('#skill-create');
    await page.fill('#sk-id', 'my_combo');
    await page.fill('#sk-name', 'My Combo');
    await page.check('#sk-rewards input[value="combo_2_bonus"]');
    await page.click('#sk-save');
    await page.waitForFunction(() => /Created skills\/my_combo/.test(document.getElementById('skill-form-status').textContent));
    const made = JSON.parse(fs.readFileSync(path.join(d.skillsDir, 'my_combo', 'skill.json'), 'utf8'));
    assert.deepStrictEqual([made.name, made.rewards], ['My Combo', ['combo_2_bonus']]);
    assert.ok(!fs.existsSync(path.join(ROOT, 'skills', 'my_combo')), 'the repository skills/ is untouched');
    assert.deepStrictEqual(errors, []);
  } finally {
    await browser.close();
    await d.close();
  }
});

test('live: at 390 px the top bar wraps, the KPIs are a 2 x 2 grid and nothing scrolls sideways; desktop is unchanged', { skip: !chromium && 'playwright not installed' }, async () => {
  const d = await liveDashboard();
  const browser = await chromium.launch();
  try {
    for (const [w, h] of [[390, 844], [1440, 900]]) {
      const page = await browser.newPage({ viewport: { width: w, height: h } });
      await page.goto(d.url);
      await page.waitForSelector('#mode-go');
      await page.waitForTimeout(400);
      const m = await page.evaluate(() => {
        const r = (q) => document.querySelector(q).getBoundingClientRect();
        const kpis = [...document.querySelectorAll('.kpis > *')].filter((k) => k.getBoundingClientRect().width > 0).slice(0, 4).map((k) => k.getBoundingClientRect());
        const wide = [...document.querySelectorAll('body *')].filter((e) => {
          const b = e.getBoundingClientRect();
          return b.width > 0 && b.right > document.documentElement.clientWidth + 1 && getComputedStyle(e).position !== 'fixed' && !e.closest('#drawer.closed, [hidden], #arenas');
        }).map((e) => e.id || e.className || e.tagName).slice(0, 5);
        return { scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, wrap: getComputedStyle(document.getElementById('topbar')).flexWrap,
          kpiCols: new Set(kpis.map((k) => Math.round(k.left))).size, kpiRows: new Set(kpis.map((k) => Math.round(k.top))).size,
          speed: r('#speed').width, arenas: r('#arena-ctl').width, hero: r('.hero, #hero').width, wide };
      });
      if (w === 390) {
        assert.ok(m.scroll <= m.client, `no horizontal overflow at 390 px (${m.scroll} > ${m.client}: ${m.wide.join(', ')})`);
        assert.strictEqual(m.wrap, 'wrap');
        assert.deepStrictEqual([m.kpiCols, m.kpiRows], [2, 2], 'KPIs in a 2 x 2 grid');
        assert.ok(m.speed <= m.client && m.arenas <= m.client, `SPEED ${m.speed} / ARENAS ${m.arenas} fit`);
      } else {
        assert.ok(m.scroll <= m.client);
        assert.strictEqual(m.wrap, 'wrap');
        assert.ok(m.speed < m.client / 2 && m.arenas < m.client / 2, `desktop: SPEED ${m.speed} / ARENAS ${m.arenas} keep their compact width`);
      }
      await page.close();
    }
  } finally {
    await browser.close();
    await d.close();
  }
});
