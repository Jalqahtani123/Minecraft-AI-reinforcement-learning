'use strict';
// The four root launchers and what they open:
//  - START.bat / start.sh: one click into http://localhost:3001 with NO terminal menu and NO question; the dashboard opens idle
//    (no PaperMC yet) with the one-click top-bar mode switch (Training, 1v1 Match, Screen Control)
//  - UPDATE_REPAIR.bat / update-repair.sh: the safe Update & Repair flow (`scripts/launcher.js --choice 3`: external vault
//    backup -> git pull --ff-only -> repair), the .bat pausing at the end so the status stays readable
//  - the complete MIT LICENSE, and the Screen Control "Raw Input: OFF" warning for options.txt rawMouseInput:true
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const LAUNCHERS = ['START.bat', 'start.sh', 'UPDATE_REPAIR.bat', 'update-repair.sh'];
const env = { ...process.env, MCRL_VAULT: 'off', VEXBOT_NO_BROWSER: '1' };
const py = process.platform === 'win32' ? 'python' : 'python3';

let chromium = null;
try {
  ({ chromium } = require('playwright'));
} catch (e) {
  /* optional: the live checks run where Playwright is installed */
}

test('exactly four root launchers: CRLF .bat, LF + executable .sh, pinned in .gitattributes and checked by npm test', () => {
  for (const f of LAUNCHERS) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} exists`);
  const roots = fs.readdirSync(ROOT).filter((f) => /\.(bat|sh|cmd|ps1)$/i.test(f)).sort();
  assert.deepStrictEqual(roots, [...LAUNCHERS].sort((a, b) => (a < b ? -1 : 1)), 'no other launcher in the root (setup scripts live in scripts/)');
  for (const f of ['START.bat', 'UPDATE_REPAIR.bat']) assert.ok(!/(^|[^\r])\n/.test(read(f)), `${f}: every line ends in CRLF`);
  for (const f of ['start.sh', 'update-repair.sh']) {
    assert.ok(!read(f).includes('\r'), `${f}: LF only`);
    assert.match(read(f), /^#!\/usr\/bin\/env bash\n/);
    assert.match(read(f), /set -euo pipefail\ncd "\$\(dirname "\$0"\)"/);
    if (process.platform !== 'win32') assert.strictEqual(spawnSync('bash', ['-n', path.join(ROOT, f)]).status, 0, `${f} parses`);
  }
  const ls = spawnSync('git', ['ls-files', '-s', 'start.sh', 'update-repair.sh'], { cwd: ROOT, encoding: 'utf8' });
  if (ls.status === 0 && ls.stdout.trim()) for (const line of ls.stdout.trim().split('\n')) assert.match(line, /^100755 /, `executable in git: ${line}`);
  if (process.platform !== 'win32') assert.ok(fs.statSync(path.join(ROOT, 'update-repair.sh')).mode & 0o111, 'update-repair.sh is executable here too');
  const attrs = read('.gitattributes');
  for (const [f, eol] of [['START.bat', 'crlf'], ['UPDATE_REPAIR.bat', 'crlf'], ['start.sh', 'lf'], ['update-repair.sh', 'lf']]) {
    assert.match(attrs, new RegExp(`^${f.replace('.', '\\.')} text eol=${eol}$`, 'm'), `.gitattributes pins ${f}`);
    const attr = spawnSync('git', ['check-attr', 'eol', '--', f], { cwd: ROOT, encoding: 'utf8' });
    if (attr.status === 0) assert.match(attr.stdout, new RegExp(`eol: ${eol}`));
  }
  const check = read('scripts/check.js');
  for (const f of LAUNCHERS) assert.ok(check.includes(`'${f}'`), `scripts/check.js checks ${f}`);
  for (const doc of ['README.md', 'CLAUDE.md']) for (const f of LAUNCHERS) assert.ok(read(doc).includes(f), `${doc} documents ${f}`);
});

test('START.bat / start.sh: straight into the dashboard - no menu, no --choice, no Update & Repair; the launcher prints no menu either', () => {
  const bat = read('START.bat');
  const sh = read('start.sh');
  assert.match(bat, /node "%~dp0scripts\\launcher\.js" %\*\r\n/);
  assert.match(sh, /\nexec node scripts\/launcher\.js "\$@"\n/);
  for (const [name, text] of [['START.bat', bat], ['start.sh', sh]]) {
    assert.ok(!/--choice|What do you want|set \/p|choice \/c|\bread -p\b/.test(text), `${name} asks nothing and picks no mode`);
    assert.ok(!/1\) Start Training|3\) Update/.test(text), `${name} documents no menu`);
    assert.match(text, /UPDATE_REPAIR\.bat|update-repair\.sh/, `${name} points to the Update & Repair file`);
  }
  const src = read('scripts/launcher.js');
  assert.ok(!/What do you want to do\?|Run Setup now\?|for \(const \[k, v\] of Object\.entries\(CHOICES\)\)/.test(src), 'no menu / setup question left in the launcher');
  if (process.platform === 'win32') return;
  const r = spawnSync('bash', [path.join(ROOT, 'start.sh'), '--skip-check', '--dry-run', '--no-browser'], { encoding: 'utf8', env, input: '' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /pick Training, Screen Control or 1v1 Match \(No Training; Me \(Human Player\) fights the bot\) at the top/);
  assert.match(r.stdout, /supervisor\.js --lazy-server --bot-early --bot --mode idle --standalone .*rl\.hub --request \{"mode":"idle"\}/);
  assert.ok(!/--local-server/.test(r.stdout), 'PaperMC is not booted by START.bat itself');
});

test('UPDATE_REPAIR.bat: runs from its folder, checks Node, runs --choice 3, explains exit 3 (bot running) and always pauses', () => {
  const bat = read('UPDATE_REPAIR.bat');
  assert.match(bat, /^@echo off\r\n/);
  assert.match(bat, /cd \/d "%~dp0"/);
  assert.match(bat, /where node/);
  assert.match(bat, /node "%~dp0scripts\\launcher\.js" --choice 3 %\*\r\n/);
  for (const m of bat.matchAll(/%~dp0([\w\\.]+)/g)) assert.ok(fs.existsSync(path.join(ROOT, m[1].replace(/\\/g, '/'))), `UPDATE_REPAIR.bat references missing ${m[1]}`);
  const after = bat.slice(bat.indexOf('--choice 3'));
  assert.match(after, /"%CODE%"=="3"/, 'exit 3 (the bot is running) gets its own message');
  assert.match(after, /\r\npause\r\nendlocal & exit \/b %CODE%\r\n$/, 'pause runs on success AND failure, before the window closes');
  for (const line of bat.split('\r\n').filter((l) => /^\s*echo /.test(l))) assert.ok(!/[()&|<>]/.test(line.replace(/^\s*echo /, '')), `cmd.exe-safe echo: ${line}`);
  for (const line of bat.split('\r\n').filter((l) => /^rem /.test(l))) assert.ok(!/[&|<>]/.test(line), `cmd.exe-safe rem: ${line}`);
  assert.ok(!/\bgit (clean|reset)\b/.test(bat));
});

test('update-repair.sh: the same safe Update & Repair as `launcher.js --choice 3` (vault backup first, pull, repair), never git clean', { skip: process.platform === 'win32' && 'bash script' }, () => {
  const sh = read('update-repair.sh');
  assert.match(sh, /\nexec node scripts\/launcher\.js --choice 3 "\$@"\n/);
  assert.match(sh, /command -v node >\/dev\/null 2>&1 \|\| exec bash scripts\/setup\.sh/);
  assert.ok(!/\bgit (clean|reset)\b|\brm -rf?\b/.test(sh));
  const viaFile = spawnSync('bash', [path.join(ROOT, 'update-repair.sh'), '--skip-check', '--dry-run'], { encoding: 'utf8', env });
  const direct = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'launcher.js'), '--choice', '3', '--skip-check', '--dry-run'], { encoding: 'utf8', env, cwd: os.tmpdir() });
  assert.strictEqual(viaFile.status, 0, viaFile.stderr);
  const steps = (o) => o.replace(/pre_update_\d{8}-\d{6}/g, 'pre_update_X');
  assert.strictEqual(steps(viaFile.stdout), steps(direct.stdout), 'update-repair.sh runs exactly launcher.js --choice 3 (from any folder)');
  assert.match(viaFile.stdout, /1\) back up to the external vault {2}2\) update the code {2}3\) repair dependencies, config and the local server/);
  assert.match(viaFile.stdout, /would run scripts\/setup\.sh/);
  assert.ok(!/Brain:|supervisor\.js/.test(viaFile.stdout), 'Update & Repair starts nothing and picks no brain');
});

test('help and error messages point to UPDATE_REPAIR.bat / update-repair.sh, never to a menu option', () => {
  const files = ['bot/models.js', 'bot/manager.js', 'bot/ui/errors.js', 'rl/config.py', 'rl/device.py', 'rl/screen_vision.py', 'rl/screen_control.py', 'scripts/setup.sh', 'scripts/setup.ps1', 'scripts/updater.js', 'scripts/launcher.js', 'START.bat', 'start.sh', 'README.md'];
  for (const f of files) {
    assert.ok(!/option [1-4]\b|options 1-3|choose (option )?[1-4]\b|Option 1 Training|and choose 1\b/i.test(read(f)), `${f} still mentions a launcher menu option`);
  }
  for (const f of ['bot/models.js', 'rl/config.py', 'rl/device.py', 'rl/screen_vision.py', 'scripts/setup.sh', 'scripts/setup.ps1', 'bot/ui/errors.js']) {
    assert.match(read(f), /UPDATE_REPAIR\.bat|update-repair\.sh/, `${f} names the Update & Repair file`);
  }
});

test('LICENSE: the complete, untruncated MIT License with the project copyright line', () => {
  const lic = read('LICENSE').replace(/\r\n/g, '\n');
  const MIT = `MIT License

Copyright (c) 2026 Jassem / GGKJassem & Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
  assert.ok(lic.startsWith(MIT), 'LICENSE starts with the full standard MIT text (conditions paragraph and the AS IS disclaimer)');
  for (const m of lic.matchAll(/\b((?:[\w-]+\/)+[\w.-]+\.LICENSE)\b/g)) assert.ok(fs.existsSync(path.join(ROOT, m[1])), `LICENSE points to an existing file: ${m[1]}`);
});

test('rawMouseInput:true in options.txt is detected (Python) and reaches the dashboard as raw_mouse_input', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-rawinput-'));
  try {
    const cases = [['rawMouseInput:true\nmouseSensitivity:0.5\n', true], ['rawMouseInput:false\n', false], ['mouseSensitivity:0.5\n', false], ['rawMouseInput: TRUE \n', true]];
    for (const [text, want] of cases) {
      const file = path.join(dir, 'options.txt');
      fs.writeFileSync(file, text);
      const r = spawnSync(py, ['-B', '-m', 'rl.keybinds'], { cwd: ROOT, encoding: 'utf8', env: { ...env, MCRL_OPTIONS_TXT: file } });
      assert.strictEqual(r.status, 0, r.stderr);
      const info = JSON.parse(r.stdout.trim().split('\n').pop());
      assert.strictEqual(info.found, true);
      assert.strictEqual(info.raw_mouse_input, want, JSON.stringify(text));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const page = require('../../bot/ui/page');
  assert.match(page, /id="screen-rawinput"[^>]*hidden/);
  assert.match(page, /Options &rarr; Controls &rarr; Mouse Settings &rarr; Raw Input: OFF/);
  assert.match(read('bot/ui/app.js'), /\$\('screen-rawinput'\)\.hidden = b\.raw_mouse_input !== true/);
});

/** A real dashboard (bot/viewer.js) on a scratch folder with a fake bot server: idle, nothing running, as START.bat opens it. */
async function idleDashboard(binds) {
  const R = fs.mkdtempSync(path.join(os.tmpdir(), 'mcrl-pick-'));
  for (const f of ['settings.default.json', 'rewards.default.json']) {
    fs.mkdirSync(path.join(R, 'config'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'config', f), path.join(R, 'config', f));
  }
  fs.copyFileSync(path.join(ROOT, 'config', 'settings.default.json'), path.join(R, 'config', 'settings.json'));
  const { Viewer } = require('../../bot/viewer');
  const { Models } = require('../../bot/models');
  const { SkillStore } = require('../../bot/skills');
  const { Access } = require('../../bot/access');
  const models = new Models({}, path.join(R, 'models'));
  fs.mkdirSync(models.dir, { recursive: true });
  const settingsFile = path.join(R, 'config', 'settings.json');
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), viewer: { enabled: true, port: 0, ws_port: 0, host: '127.0.0.1' } };
  const pushed = [];
  const manager = { push: (m) => pushed.push(m) > 0, arenas: [], setKit() {}, currentArena: () => null, arenaCount: () => 0, bridge: { control: true }, kit: 'sword', mode: 'idle', paused: false, play: null, screen: null, serverReady: true, localServer: 'off', standalone: false, launch: 'idle', speed: 1, teamSize: 1, watchIndex: 0 };
  const viewer = new Viewer(cfg, manager, { models, rewardsFile: path.join(R, 'config', 'rewards.json'), settingsFile, skills: new SkillStore({ settingsFile, models }), share: { pinHint: null, status: () => ({}), stop() {}, start: async () => {} }, access: new Access({ pin: '0000' }) });
  viewer.screenKeybinds = async () => binds;
  await viewer.start();
  return { viewer, manager, pushed, url: `http://127.0.0.1:${viewer.server.address().port}/`, close: async () => {
    await viewer.stop();
    fs.rmSync(R, { recursive: true, force: true });
  } };
}

const BINDS = (raw) => ({ found: true, path: '/home/me/.minecraft/options.txt', sensitivity: 0.5, raw_mouse_input: raw, keys: [{ label: 'Attack', display: 'Left Mouse', supported: true }] });

test('live dashboard: START.bat opens it idle; the top-bar switch is the only mode switcher (Training, 1v1 Match, Screen Control), Brains via Control Hub or the save chip', { skip: !chromium && 'playwright not installed' }, async () => {
  const d = await idleDashboard(BINDS(true));
  const browser = await chromium.launch();
  try {
    for (const [w, h, scale] of [[1920, 1080, 1], [1280, 720, 1], [1280, 720, 1.25], [1280, 720, 1.5]]) {
      const where = `${w}x${h}@${scale}`;
      const page = await browser.newPage({ viewport: { width: Math.round(w / scale), height: Math.round(h / scale) }, deviceScaleFactor: scale });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(d.url);
      await page.waitForSelector('body.idle #mode-go', { timeout: 15000 });
      const m = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const buttons = [...document.querySelectorAll('[data-go]')].map((b) => {
          const br = b.getBoundingClientRect();
          return { label: b.textContent.trim(), cut: b.scrollWidth > b.clientWidth + 1, off: br.left < -0.5 || br.right > vw + 0.5, visible: br.width > 0 && br.height > 0, inBar: b.closest('#topbar') !== null };
        });
        const arenas = getComputedStyle(document.getElementById('arenas'));
        return { buttons, switches: document.querySelectorAll('#mode-go').length,
          leftovers: [...document.querySelectorAll('#mode-pick, [data-pick], #btn-manage, [data-tab="deploy"], [data-pane="deploy"], #deploy-form, [data-tab="match"], [data-pane="match"]')].map((e) => e.id || e.outerHTML.slice(0, 60)),
          brainsButtons: [...document.querySelectorAll('button')].filter((b) => /^(Brains|Skills|Brains (&|and) Skills)$/.test(b.textContent.trim()) && !b.dataset.btab).map((b) => b.dataset.tab || b.id),
          scrollbar: [arenas.scrollbarWidth, arenas.scrollbarColor], stage: document.getElementById('stage-area').getBoundingClientRect().height, mode: document.getElementById('mode').textContent };
      });
      assert.deepStrictEqual(m.buttons.map((b) => b.label), ['Training', '1v1 Match', 'Screen Control'], where);
      for (const b of m.buttons) assert.ok(b.visible && !b.cut && !b.off && b.inBar, `${where}: ${JSON.stringify(b)}`);
      assert.strictEqual(m.switches, 1, 'one mode switcher');
      assert.deepStrictEqual(m.leftovers, [], `${where}: no second mode row, no Deploy tab, no 1v1 Match drawer tab, no quick-row Brains button`);
      assert.deepStrictEqual(m.brainsButtons, ['brains', 'skills'], 'Brains and Skills are only Control Hub drawer tabs');
      assert.strictEqual(m.scrollbar[0], 'thin', `${where}: the arena strip has a slim scrollbar`);
      assert.notStrictEqual(m.scrollbar[1], 'auto', `${where}: dark scrollbar colours, never the bright default`);
      assert.ok(m.stage >= (w / scale > 1180 ? 300 : 110), `${where}: the arena view keeps its room (${m.stage} px)`);
      assert.strictEqual(m.mode, 'READY');

      // Screen Control: the panel opens (no PaperMC, nothing posted), Raw Input ON -> the warning banner
      await page.click('#go-screen');
      await page.waitForSelector('#screen-panel:not([hidden])');
      await page.waitForSelector('#screen-rawinput:not([hidden])');
      assert.match(await page.textContent('#screen-rawinput'), /Raw Input is ON in Minecraft\.[\s\S]*Options → Controls → Mouse Settings → Raw Input: OFF/);
      assert.strictEqual(await page.getAttribute('#go-screen', 'aria-pressed'), 'true');
      await page.click('#screen-close');
      await page.waitForSelector('#screen-panel', { state: 'hidden' });

      // 1v1 Match: one click opens its own panel (no drawer tab) with both dropdowns filled with valid picks
      await page.click('#go-match');
      await page.waitForSelector('#match-panel:not([hidden])');
      await page.waitForFunction(() => document.getElementById('match-red').options.length >= 3 && /random|standing_dummy/.test(document.getElementById('match-red').value));
      const mt = await page.evaluate(() => ({
        drawerClosed: document.getElementById('drawer').classList.contains('closed'),
        pressed: document.getElementById('go-match').getAttribute('aria-pressed'),
        red: document.getElementById('match-red').value, blue: document.getElementById('match-blue').value,
        redText: document.getElementById('match-red').selectedOptions[0].textContent, blueText: document.getElementById('match-blue').selectedOptions[0].textContent,
        meta: document.getElementById('match-red-meta').textContent, canvas: getComputedStyle(document.querySelector('#stage-area canvas') || document.body).display,
      }));
      assert.ok(mt.drawerClosed && mt.pressed === 'true', `${where}: ${JSON.stringify(mt)}`);
      assert.deepStrictEqual([mt.red, mt.blue], ['random', 'standing_dummy'], 'models/ is empty: valid baselines are picked, never a blank');
      assert.ok(mt.redText.trim() && mt.blueText.trim() && mt.meta.trim(), JSON.stringify(mt));
      await page.keyboard.press('Escape');
      await page.waitForSelector('#match-panel', { state: 'hidden' });

      // no Fight Bot button or dialog: Me (Human Player) in 1v1 Match shows the Server Bot block (Bot Takeover [F7], Auto-Hunt)
      assert.strictEqual(await page.locator('#go-fight, #fight-dialog').count(), 0);
      await page.click('#go-match');
      await page.selectOption('#match-blue', 'human');
      assert.ok(await page.isVisible('#match-bot'), `${where}: Server Bot shows with Me (Human Player)`);
      assert.notStrictEqual(await page.inputValue('#match-red'), 'human', 'never two humans');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#match-panel', { state: 'hidden' });

      // Brains: the brain status chip and Control Hub open the drawer on it
      await page.click('#save-chip');
      await page.waitForSelector('#drawer:not(.closed) [data-pane="brains"]:not([hidden])');
      await page.click('#drawer-close');
      await page.waitForSelector('#drawer.closed');
      await page.click('#btn-drawer');
      await page.waitForSelector('#drawer:not(.closed) [data-tab="brains"].on');
      await page.click('#drawer-close');

      // Training: one click starts it (POST /api/start {mode: 'train'})
      const before = d.pushed.length;
      await page.click('#go-train');
      await page.waitForFunction(() => /Starting the learning cycle/.test(document.getElementById('quick-status').textContent));
      assert.deepStrictEqual(d.pushed.slice(before).map((p) => p.mode), ['train']);
      assert.deepStrictEqual(errors, [], where);
      await page.close();
    }
    // a match that starts closes the setup panel (the arena + score take over); idle again after Stop
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.goto(d.url);
    await page.waitForSelector('body.idle');
    await page.click('#go-match');
    await page.waitForSelector('#match-panel:not([hidden])');
    d.manager.mode = 'match';
    d.viewer.broadcast();
    await page.waitForSelector('#match-panel', { state: 'hidden' });
    assert.strictEqual(await page.evaluate(() => document.body.classList.contains('idle')), false);
    d.manager.mode = 'idle';
    d.viewer.broadcast();
    await page.waitForSelector('body.idle');
    await page.close();
  } finally {
    await browser.close();
    await d.close();
  }
});

test('live dashboard: Raw Input OFF (or no options.txt) shows no warning in the Screen Control panel', { skip: !chromium && 'playwright not installed' }, async () => {
  for (const binds of [BINDS(false), { found: false, path: null, sensitivity: 0.5, keys: [] }]) {
    const d = await idleDashboard(binds);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.goto(d.url);
      await page.waitForSelector('body.idle #mode-go');
      await page.click('#go-screen');
      await page.waitForSelector('#screen-panel:not([hidden])');
      await page.waitForFunction(() => !/Reading your Minecraft keybinds/.test(document.getElementById('screen-binds-src').textContent));
      assert.strictEqual(await page.isHidden('#screen-rawinput'), true, JSON.stringify(binds));
    } finally {
      await browser.close();
      await d.close();
    }
  }
});
