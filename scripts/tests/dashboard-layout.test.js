'use strict';
// Compact dashboard HUD at http://localhost:3001: the KPI cards (Elo, Hit %, Steps/s, Active Arenas) sit 8-10 px under the top
// bar, the Arena 01 | Arena 02 ... strip sits 8-10 px under the hero, and nothing in the top bar or the quick controls is clipped
// ("Figh...", "default_brai...", "Aggressiv...") at 1280 px or with 125-150 % Windows display scaling.
const test = require('node:test');
const assert = require('node:assert');
const html = require('../../bot/ui/page');
const css = require('../../bot/ui/style');

let chromium = null;
try {
  ({ chromium } = require('playwright'));
} catch (e) {
  /* optional: the live layout check runs where Playwright is installed */
}

test('compact HUD rules: top-aligned grid hero (no centred KPI band), 8 px gaps, wrapping controls, selects sized to their text', () => {
  const compact = css.slice(css.indexOf('/* Compact HUD'));
  assert.ok(compact.length > 100, 'the compact HUD section exists');
  assert.match(compact, /@media \(min-width: 761px\) \{/);
  assert.match(compact, /#hero \{ display: grid; [^}]*grid-template-areas: "kpis quick" "kpis core";[^}]*align-items: start; gap: 8px 10px; padding: 8px 10px; max-height: none; overflow: visible; \}/);
  assert.match(compact, /#hero > \.kpis \{ grid-area: kpis; align-self: stretch;/, 'the KPI cards fill their column: no empty band above or below');
  assert.match(compact, /#hero > \.coreline \{ grid-area: core; margin-top: 0;/);
  assert.match(compact, /\.quick select, \.coreskill select \{ field-sizing: content;/, 'a brain / behavior name is never cut');
  assert.match(compact, /\.actions \{ flex: 0 1 auto; flex-wrap: wrap;/, 'the mode switch wraps instead of clipping');
  assert.match(compact, /#mode-go \{ flex-wrap: wrap; \}/);
  assert.match(compact, /#arenas \{ height: 34px;/);
  assert.match(compact, /#app \{ grid-template-rows: auto auto 34px minmax\(0, 1fr\); \}/);
  assert.match(compact, /@media \(min-width: 761px\) and \(max-width: 1180px\) \{\s*#hero \{ grid-template-columns: minmax\(0, 1fr\); grid-template-areas: "kpis" "quick" "core"; \}/);
  for (const id of ['kpi-elo', 'kpi-hit', 'kpi-sps', 'kpi-arenas']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /<section id="hero"[\s\S]*<div class="kpis">[\s\S]*<div class="quick"[\s\S]*<div class="coreline"[\s\S]*<\/section>\s*<!-- row 3: arena selector strip/);
});

/** The page as the user sees it while training: long brain / behavior names, 3 skills, 5 arenas, Advanced mode. */
async function trainingPage(browser, width, height, scale) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  await page.route('**/*', (r) => {
    const u = new URL(r.request().url());
    if (u.pathname === '/style.css') return r.fulfill({ body: css, contentType: 'text/css' });
    if (u.pathname === '/') return r.fulfill({ body: html.replace(/<script type="module"[^>]*><\/script>/, ''), contentType: 'text/html' });
    return r.fulfill({ status: 204, body: '' });
  });
  await page.goto('http://127.0.0.1:3999/');
  await page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    document.body.dataset.ui = 'advanced';
    $('mode').textContent = 'LEARN 1/6';
    $('gpu').textContent = 'CPU';
    $('win').textContent = '0';
    $('conn-text').textContent = 'Connected - localhost:3001';
    $('btn-stop').hidden = false;
    $('btn-run').textContent = 'Pause';
    $('kpi-elo').textContent = '928';
    $('kpi-hit').textContent = '2%';
    $('kpi-hit-sub').textContent = '31/1573 swings, last 60 s';
    $('kpi-sps').textContent = '71';
    $('kpi-speed').textContent = 'x0.7 real time (preset 1x)';
    $('kpi-arenas').textContent = '5/5';
    $('arena-select').value = '5';
    $('brain-select').append(new Option('default_brain (Elo 971)', 'default_brain'));
    $('preset-select').append(new Option('Aggressive Combo', 'aggressive', true, true));
    $('core-skills').innerHTML = ['Sword', 'Axe', 'Shield'].map((n) => `<div class="coreskill"><span>${n}</span><select><option>Train (Editable)</option></select></div>`).join('');
    $('save-chip').querySelector('span').textContent = 'Saved 1:22:04 PM - default_brain - 4,405 steps - Elo 971';
    $('arenas').innerHTML = [1, 2, 3, 4, 5].map((n) => `<button>Arena 0${n}</button>`).join('');
  });
  await page.waitForTimeout(150);
  return page;
}

test('live layout: KPI cards 8-10 px under the top bar, arena strip 8-10 px under the hero, nothing clipped (1280 px, 125 %, 150 %)', { skip: !chromium && 'playwright not installed' }, async () => {
  const browser = await chromium.launch();
  try {
    // a 1280 px window at 100 / 125 / 150 % Windows scaling = 1280 / 1024 / 853 CSS px; plus 1920 px at 125 % (1536 CSS px)
    for (const [w, h, scale] of [[1280, 720, 1], [1024, 640, 1.25], [853, 560, 1.5], [1536, 864, 1.25]]) {
      const page = await trainingPage(browser, w, h, scale);
      const m = await page.evaluate(() => {
        const rect = (el) => el.getBoundingClientRect();
        const vw = document.documentElement.clientWidth;
        const top = rect(document.getElementById('topbar'));
        const kids = ['.kpis', '.quick', '.coreline'].map((q) => rect(document.querySelector(`#hero > ${q}`)));
        const kpis = kids[0];
        const sorted = [...kids].sort((a, b) => a.top - b.top);
        let innerGap = 0;
        for (let i = 1; i < sorted.length; i++) innerGap = Math.max(innerGap, sorted[i].top - Math.max(...sorted.slice(0, i).map((k) => k.bottom)));
        const ctx = document.createElement('canvas').getContext('2d');
        const clipped = [];
        for (const el of document.querySelectorAll('#topbar button, #topbar .pill, #topbar .conn, #hero button, #hero select, #hero .slider, #hero .kpi, #hero .seg, #arenas button')) {
          if (!el.offsetParent) continue;
          const b = rect(el);
          const label = el.id || el.textContent.trim().slice(0, 24);
          if (b.right > vw + 0.5 || b.left < -0.5) clipped.push(`${label} off-screen (${Math.round(b.left)}-${Math.round(b.right)} of ${vw})`);
          if (el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 1) clipped.push(`${label} text cut`);
          if (el.tagName === 'SELECT' && el.selectedOptions[0]) {
            const cs = getComputedStyle(el);
            ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
            const need = ctx.measureText(el.selectedOptions[0].text).width + parseFloat(cs.paddingLeft) + 14;
            if (need > el.clientWidth + 1) clipped.push(`${label}: "${el.selectedOptions[0].text}" needs ${Math.round(need)} px, has ${el.clientWidth}`);
          }
        }
        for (const el of document.querySelectorAll('#hero .kpi label, #hero .kpi b')) if (el.scrollWidth > el.clientWidth + 1) clipped.push(`KPI "${el.textContent}" cut`);
        const hero = document.getElementById('hero');
        return {
          topToKpis: kpis.top - top.bottom,
          heroToArenas: rect(document.getElementById('arenas')).top - Math.max(...kids.map((k) => k.bottom)),
          innerGap,
          heroScrolls: hero.scrollHeight > hero.clientHeight + 1,
          appScrollsSideways: document.getElementById('app').scrollWidth > vw,
          clipped,
        };
      });
      const where = `${w}px @ ${scale * 100}%`;
      assert.ok(m.topToKpis >= 6 && m.topToKpis <= 10, `${where}: KPI cards ${m.topToKpis.toFixed(1)} px under the top bar`);
      assert.ok(m.heroToArenas >= 6 && m.heroToArenas <= 10, `${where}: arena strip ${m.heroToArenas.toFixed(1)} px under the hero`);
      assert.ok(m.innerGap <= 10, `${where}: an empty band of ${m.innerGap.toFixed(1)} px inside the hero`);
      assert.ok(!m.heroScrolls, `${where}: the hero must not hide controls behind a scrollbar`);
      assert.ok(!m.appScrollsSideways, `${where}: the page scrolls sideways`);
      assert.deepStrictEqual(m.clipped, [], `${where}: ${m.clipped.join('; ')}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('bottom HUD rules: TEAM A | TEAM B | keys docked as one strip, the keys panel a 3 x 2 block, clear of the open drawer', () => {
  assert.match(css, /#hud-left \{ position: absolute; left: 10px; bottom: 10px; display: flex; flex-wrap: wrap; align-items: stretch;/);
  assert.match(css, /#stage-area:has\(#drawer:not\(\.closed\)\) #hud-left \{ max-width: calc\(100% - 412px\); \}/);
  assert.match(css, /#keys \{ display: grid; grid-template-rows: auto auto; grid-auto-flow: column;/, 'never a tall column floating up into the arena');
  assert.match(html, /<div id="hud-left">\s*<section id="teams">[\s\S]*<\/section>\s*<div id="keys"/);
});

test('live layout: bottom HUD aligned on one baseline, same height, no overlap or clipping (1080p at 100 / 125 / 150 %, drawer open or closed)', { skip: !chromium && 'playwright not installed' }, async () => {
  const browser = await chromium.launch();
  try {
    for (const [w, h, scale] of [[1920, 1080, 1], [1536, 864, 1.25], [1280, 720, 1.5]]) {
      for (const [perTeam, drawer] of [[1, false], [1, true], [2, false]]) {
        const page = await trainingPage(browser, w, h, scale);
        await page.evaluate(([n, open]) => {
          const row = (name, hp) => `<div class="hp"><span class="name">${name}</span><div><div class="bar"><i style="width:${hp * 5}%"></i></div><div class="cd" style="width:100%"></div></div><span class="num">${hp.toFixed(1)}</span></div>`;
          document.getElementById('team-a').innerHTML = Array.from({ length: n }, (_, k) => row(`Red_0${k + 1}`, 17)).join('');
          document.getElementById('team-b').innerHTML = Array.from({ length: n }, (_, k) => row(`Blue_0${k + 1}`, 20)).join('');
          document.getElementById('keys-who').textContent = 'Red_01';
          document.getElementById('drawer').classList.toggle('closed', !open);
        }, [perTeam, drawer]);
        await page.waitForTimeout(300); // the drawer slides in over 180 ms
        const m = await page.evaluate(() => {
          const r = (q) => document.querySelector(q).getBoundingClientRect();
          const boxes = { a: r('.team.a'), b: r('.team.b'), keys: r('#keys') };
          const feed = r('#reward-feed'); // the 2-column Live Reward & Penalty Feed docks beneath the player cards
          const stage = r('#stage-area');
          const drawerEl = document.getElementById('drawer');
          const drawerLeft = drawerEl.classList.contains('closed') ? Infinity : drawerEl.getBoundingClientRect().left;
          const list = Object.entries(boxes);
          const all = [...list, ['feed', feed]];
          const overlaps = [];
          for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
            const [n1, p] = all[i];
            const [n2, q] = all[j];
            if (p.left < q.right - 0.5 && q.left < p.right - 0.5 && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5) overlaps.push(`${n1}/${n2}`);
          }
          const cut = [...document.querySelectorAll('#hud-left kbd, #hud-left button, #hud-left .name, #hud-left h4')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
          return {
            sameRow: Math.abs(boxes.keys.top - boxes.a.top) < 1,
            bottoms: list.map(([, b]) => Math.round(b.bottom)),
            heights: list.map(([, b]) => Math.round(b.height)),
            keysH: boxes.keys.height,
            gapToStageBottom: stage.bottom - Math.max(...all.map(([, b]) => b.bottom)),
            feedBelow: feed.top >= Math.max(...list.map(([, b]) => b.bottom)) - 0.5 && Math.abs(feed.left - boxes.a.left) < 1,
            feedH: feed.height,
            underDrawer: all.filter(([, b]) => b.right > drawerLeft + 0.5).map(([n]) => n),
            overlaps,
            cut,
          };
        });
        const where = `${w}px @ ${scale * 100}%, ${perTeam}v${perTeam}${drawer ? ', drawer open' : ''}`;
        assert.deepStrictEqual(m.overlaps, [], `${where}: overlap`);
        assert.deepStrictEqual(m.cut, [], `${where}: clipped text`);
        assert.deepStrictEqual(m.underDrawer, [], `${where}: hidden under the drawer`);
        assert.ok(m.keysH <= 72, `${where}: the keys panel is ${m.keysH} px tall (a floating column again?)`);
        assert.ok(m.gapToStageBottom >= 8 && m.gapToStageBottom <= 12, `${where}: docked ${m.gapToStageBottom} px above the bottom edge`);
        assert.ok(m.feedBelow, `${where}: the reward feed sits beneath the player cards, left-aligned with TEAM A`);
        assert.ok(m.feedH <= 150, `${where}: the reward feed is ${m.feedH} px tall`);
        if (m.sameRow) {
          assert.ok(Math.max(...m.bottoms) - Math.min(...m.bottoms) <= 1, `${where}: bottoms ${m.bottoms}`);
          assert.ok(Math.max(...m.heights) - Math.min(...m.heights) <= 1, `${where}: heights ${m.heights}`);
        } else assert.ok(drawer, `${where}: the strip only wraps when the drawer takes the room`);
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
});
