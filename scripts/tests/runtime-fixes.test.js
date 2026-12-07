'use strict';
// Regressions from the full bug hunt: escaped player names in the dashboard, one report per refused join (mineflayer emits
// 'error' twice). The pending-brain launcher fix is covered in launcher-noprompt.test.js, the config one in config-selfheal.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const log = require('../../bot/log');
const { load } = require('../../bot/config');
const { Referee } = require('../../bot/referee');
const { Agent } = require('../../bot/agent');

const ROOT = path.resolve(__dirname, '..', '..');
const APP = fs.readFileSync(path.join(ROOT, 'bot', 'ui', 'app.js'), 'utf8');

test('dashboard: names and items from a Minecraft server are HTML-escaped before they reach innerHTML', () => {
  const line = APP.split('\n').find((l) => l.startsWith('const esc = '));
  assert.ok(line, 'app.js defines esc()');
  const esc = new Function(`${line}; return esc;`)();
  assert.strictEqual(esc('<img src=x onerror=alert(1)>&"\''), '&lt;img src=x onerror=alert(1)&gt;&amp;&quot;&#39;');
  assert.strictEqual(esc(null), '');
  assert.match(APP, /v\.label\.innerHTML = `\$\{esc\(f\.name\)\}/, '3D name labels');
  assert.match(APP, /\[\$\{esc\(item\)\}/, 'held-item badge');
  assert.match(APP, /<span class="name" title="\$\{esc\(f\.name\)\}">\$\{esc\(f\.name\)\}<\/span>/, 'TEAM A / TEAM B cards');
  for (const l of APP.split('\n').filter((x) => /innerHTML/.test(x))) assert.ok(!/\$\{f\.name\}|\$\{item\}/.test(l), `unescaped name in: ${l.trim()}`);
});

/** A local port with nothing listening, so every join is refused. */
async function closedPort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

test('a refused join is reported once (mineflayer emits "error" twice): referee log and arena-bot dashboard banner', async () => {
  const port = await closedPort();
  const cfg = load();
  cfg.server = { ...cfg.server, host: '127.0.0.1', port, version: cfg.server.version };
  const warnings = [];
  const warn = log.warn;
  log.warn = (...a) => warnings.push(a.join(' '));
  try {
    await assert.rejects(new Referee(cfg).connect(), /ECONNREFUSED/);
    const agent = new Agent('PvpProbe', cfg, null);
    const problems = [];
    agent.on('problem', (text) => problems.push(text));
    await assert.rejects(agent.connect(), /ECONNREFUSED/);
    await new Promise((r) => setTimeout(r, 500)); // the second 'error' arrives right after the first
    assert.strictEqual(warnings.filter((w) => /Referee error/.test(w)).length, 1, warnings.join('\n'));
    assert.strictEqual(warnings.filter((w) => /PvpProbe error/.test(w)).length, 1, warnings.join('\n'));
    assert.strictEqual(problems.length, 1, problems.join('\n'));
  } finally {
    log.warn = warn;
  }
});
