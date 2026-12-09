'use strict';
// Drawer tabs: every tab reveals its own controls (never an empty panel) and hides the others. There is no Deploy tab:
// 1v1 Match has its own panel (also how the bot goes to a server and fights you: Me (Human Player)).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const html = require('../../bot/ui/page'); // the page is served from memory by bot/viewer.js; no .html file exists
const css = require('../../bot/ui/style');

const EXPECTED = {
  brains: ['brain-new', 'brain-list', 'trash-list', 'hub-stage'],
  skills: ['skill-edit', 'skill-list', 'skills-status'],
  tuning: ['tuning-save', 'presets', 'rs-search', 'rs-modified', 'rewards', 'team-select'],
  telemetry: ['telemetry', 'workers', 'hw-select'],
  coach: ['coach-metrics', 'coach-findings', 'replay-pick', 'replay-canvas', 'rp-scrub', 'rp-play'],
};

function pane(name) {
  const m = html.match(new RegExp(`<section class="tab[^"]*" data-pane="${name}"[^>]*>([\\s\\S]*?)</section>`));
  assert.ok(m, `pane ${name} exists`);
  return m[0];
}

test('the drawer tabs each have a button and a pane with their controls; Deploy and a match tab are gone', () => {
  assert.deepStrictEqual([...html.matchAll(/data-tab="([^"]+)"/g)].map((m) => m[1]), ['brains', 'skills', 'tuning', 'telemetry', 'charts', 'more', 'coach']);
  assert.doesNotMatch(html, /data-pane="(deploy|match)"|id="deploy-form"|DEPLOY TO SERVER/i);
  for (const [name, ids] of Object.entries(EXPECTED)) {
    assert.match(html, new RegExp(`data-tab="${name}"`), `${name} tab button`);
    const body = pane(name);
    for (const id of ids) assert.match(body, new RegExp(`id="${id}"`), `${name} pane holds #${id}`);
  }
});

test('no drawer pane is hidden for hosts by data-control (spectators get a view-only note instead of a blank panel)', () => {
  for (const name of ['brains', 'skills', 'tuning']) {
    const head = pane(name).split('>')[0];
    assert.ok(!/data-control/.test(head), `${name} pane must not use data-control`);
    assert.match(head, /data-locked/);
    assert.match(pane(name), /class="view-only/);
  }
  assert.match(css, /body\.spectator \.tab\[data-locked\] > :not\(\.view-only\)/);
  assert.ok(!/\.modal[^{]*\{[^}]*\}[^]*#drawer[^{]*display:\s*none/.test(css.split('Responsive header')[0] || ''), 'no leftover modal rule hides the drawer');
});

test('the drawer can be collapsed and expanded', () => {
  assert.match(html, /id="drawer-close"/);
  assert.match(html, /id="btn-drawer"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8'), /drawer-close'\)\.addEventListener/);
});

test('header wraps instead of clipping, and the first paint is dark', () => {
  assert.match(css, /#topbar \{[^}]*flex-wrap: wrap/);
  assert.match(css, /grid-template-rows: auto auto 40px/);
  assert.match(html, /<style>[\s\S]*background: #090d16/);
});

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* optional: the live DOM check runs where Playwright is installed */ }

test('live DOM: each tab becomes visible with its controls, the others hide', { skip: !chromium && 'playwright not installed' }, async () => {
  const browser = await chromium.launch();
  try {
    for (const spectator of [false, true]) {
      const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
      await page.route('**/*', (r) => {
        const u = new URL(r.request().url());
        if (u.pathname === '/style.css') return r.fulfill({ body: css, contentType: 'text/css' });
        if (u.pathname === '/') return r.fulfill({ body: html.replace(/<script type="module"[^>]*><\/script>/, ''), contentType: 'text/html' });
        return r.fulfill({ status: 204, body: '' });
      });
      await page.goto('http://127.0.0.1:3999/');
      await page.evaluate((spec) => {
        document.body.classList.toggle('spectator', spec);
        document.getElementById('drawer').classList.remove('closed');
        document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
          document.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.tab; });
        }));
      }, spectator);
      for (const [name, ids] of Object.entries(EXPECTED)) {
        await page.evaluate((n) => document.querySelector(`[data-tab="${n}"]`).click(), name);
        for (const other of Object.keys(EXPECTED)) {
          const visible = await page.locator(`[data-pane="${other}"]`).isVisible();
          assert.strictEqual(visible, other === name, `${other} visible=${visible} while ${name} selected`);
        }
        // Telemetry and Coach & Replays are read-only for spectators (the coach's fix buttons are host-only: data-control)
        if (!spectator || name === 'telemetry' || name === 'coach') assert.ok(await page.locator(`#${ids[0]}`).isVisible(), `#${ids[0]} visible in ${name}`);
        else assert.ok(await page.locator(`[data-pane="${name}"] .view-only`).isVisible(), `${name} shows the view-only note`);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('display name is MC-RL-bot everywhere users see it', () => {
  assert.match(html, /<title>MC-RL-bot - PvP RL Dashboard<\/title>/);
  assert.match(html, /<div class="brand">MC-RL<span>-bot<\/span><\/div>/);
  for (const f of ['README.md', 'START.bat', 'bot/ui/page.js', 'scripts/launcher.js', 'bot/viewer.js', 'bot/ui/app.js', 'CLAUDE.md']) {
    assert.ok(!/vexbot/i.test(fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/VEXBOT_(ROOT|NO_BROWSER)/g, '')), `${f} still shows the old name`);
  }
});

test('live DOM: on 320-768 px screens nothing in the header or the drawer tabs is cut off and the page never scrolls sideways', { skip: !chromium && 'playwright not installed' }, async () => {
  const browser = await chromium.launch();
  try {
    for (const width of [320, 360, 390, 768]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.route('**/*', (r) => {
        const u = new URL(r.request().url());
        if (u.pathname === '/style.css') return r.fulfill({ body: css, contentType: 'text/css' });
        if (u.pathname === '/') return r.fulfill({ body: html.replace(/<script type="module"[^>]*><\/script>/, ''), contentType: 'text/html' });
        return r.fulfill({ status: 204, body: '' });
      });
      await page.goto('http://127.0.0.1:3999/');
      await page.evaluate(() => {
        document.body.dataset.ui = 'advanced';
        document.getElementById('drawer').classList.remove('closed');
        document.getElementById('conn-text').textContent = 'Connected · Local';
      });
      await page.waitForTimeout(400); // the drawer slides in over 180 ms
      const bad = await page.evaluate((w) => {
        const out = [];
        for (const sel of ['#topbar *', '#drawer .tabs *']) {
          document.querySelectorAll(sel).forEach((e) => {
            if (!e.offsetParent) return;
            const r = e.getBoundingClientRect();
            if (r.width && (r.right > w + 1 || r.left < -1)) out.push(`${e.id || e.className || e.tagName}:${Math.round(r.left)}-${Math.round(r.right)}`);
          });
        }
        const app = document.getElementById('app');
        if (app.scrollWidth > w) out.push(`#app scrollWidth ${app.scrollWidth}`);
        return out;
      }, width);
      assert.deepStrictEqual(bad, [], `${width}px: ${bad.join(', ')}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
