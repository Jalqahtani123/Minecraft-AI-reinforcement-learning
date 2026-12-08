'use strict';
// Section 4: the Screen Control profile picker (Tournament Pro / Human-Like Pro), saved to config/settings.json and sent live to a
// running Screen Control session; the Esc kill switch and the latency read-out are on the panel.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Viewer } = require('../../bot/viewer');

const CONFIG = path.resolve(__dirname, '..', '..', 'config');

test('POST /api/screen/profile saves screen.profile and reaches a running session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-screen-'));
  const settingsFile = path.join(dir, 'settings.json');
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), settingsFile);
  const pushed = [];
  const manager = { push: (m) => (pushed.push(m), true), arenas: [], setKit() {}, mode: 'screen' };
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { settingsFile, rewardsFile: path.join(dir, 'rewards.json'), share: { pinHint: null }, access: { pin: '0000' } });
  assert.strictEqual(cfg.screen.profile, 'tournament', 'Tournament Pro is the default');
  const r = await viewer._post('/api/screen/profile', { profile: 'human' }, {});
  assert.match(r.message, /Human-Like Pro \(65-85ms \+ GCD mouse curve\)/);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).screen.profile, 'human');
  assert.deepStrictEqual(pushed, [{ type: 'screen_profile', profile: 'human', source: 'dashboard' }]);
  await assert.rejects(viewer._post('/api/screen/profile', { profile: 'aimbot' }, {}), /profile must be one of: tournament, human/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the Screen Control panel has the profile picker, the Esc kill switch note and the latency pill', () => {
  const html = require('../../bot/ui/page');
  const panel = html.slice(html.indexOf('<section id="screen-panel"'), html.indexOf('</section>', html.indexOf('<section id="screen-panel"')));
  assert.match(panel, /<option value="tournament">Tournament Pro \(50ms \/ 1-tick\)<\/option>/);
  assert.match(panel, /<option value="human">Human-Like Pro \(65-85ms \+ GCD mouse curve\)<\/option>/);
  assert.match(panel, /Esc<\/kbd> is the kill switch/);
  assert.match(panel, /id="screen-latency"/);
});

test('POST /api/screen/fps saves screen.fps (30 / 60 / 120 / 144 / 240) and reaches a running session; the panel has the selector', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexbot-fps-'));
  const settingsFile = path.join(dir, 'settings.json');
  fs.copyFileSync(path.join(CONFIG, 'settings.default.json'), settingsFile);
  const pushed = [];
  const manager = { push: (m) => (pushed.push(m), true), arenas: [], setKit() {}, mode: 'screen' };
  const cfg = { ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), viewer: { enabled: false, port: 0, ws_port: 0 } };
  const viewer = new Viewer(cfg, manager, { settingsFile, rewardsFile: path.join(dir, 'rewards.json'), share: { pinHint: null }, access: { pin: '0000' } });
  assert.strictEqual(cfg.screen.fps, 120, '120 FPS is the default');
  const r = await viewer._post('/api/screen/fps', { fps: 240 }, {});
  assert.match(r.message, /240 FPS \(12 mouse slices per 50 ms brain tick, saved\)/);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).screen.fps, 240);
  assert.deepStrictEqual(pushed, [{ type: 'screen_fps', fps: 240, source: 'dashboard' }]);
  for (const bad of [0, 59, 300, 'x', null]) await assert.rejects(viewer._post('/api/screen/fps', { fps: bad }, {}), /fps must be one of: 30, 60, 120, 144, 240/);
  const html = require('../../bot/ui/page');
  assert.match(html, /<select id="screen-fps"/);
  for (const n of [30, 60, 120, 144, 240]) assert.match(html, new RegExp(`<option value="${n}"`));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an untouched legacy screen.fps 30 migrates to 120, a hand-picked value is kept', () => {
  const { migrateLegacySettings } = require('../../bot/defaults');
  const old = { screen: { fps: 30 } };
  assert.strictEqual(migrateLegacySettings(old), 1);
  assert.strictEqual(old.screen.fps, 120);
  const picked = { screen: { fps: 60 } };
  migrateLegacySettings(picked);
  assert.strictEqual(picked.screen.fps, 60);
});
