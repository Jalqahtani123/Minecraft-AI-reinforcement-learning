'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { offlineUuid, serverProperties, bukkitYml, opsJson, writeServerFiles } = require('../scripts/setup_local_server');

const settings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'settings.json'), 'utf8'));

// Known offline-mode UUIDs (UUID v3 of "OfflinePlayer:<name>").
assert.strictEqual(offlineUuid('Notch'), 'b50ad385-829d-3141-a216-7e7d7539ba7f');
assert.match(offlineUuid('Referee'), /^[0-9a-f]{8}-[0-9a-f]{4}-3[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

const props = Object.fromEntries(
  serverProperties(settings).split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split('=')),
);
assert.deepStrictEqual(
  {
    'server-port': props['server-port'], 'online-mode': props['online-mode'], 'max-players': props['max-players'],
    'level-type': props['level-type'], 'view-distance': props['view-distance'],
    'simulation-distance': props['simulation-distance'], 'spawn-protection': props['spawn-protection'],
    'generate-structures': props['generate-structures'],
  },
  {
    'server-port': '25565', 'online-mode': 'false', 'max-players': '250', 'level-type': 'minecraft:flat',
    'view-distance': '2', 'simulation-distance': '4', 'spawn-protection': '0', 'generate-structures': 'false',
  },
);
assert.strictEqual(props['server-ip'], '127.0.0.1'); // never reachable from outside the laptop

assert.match(bukkitYml(null), /connection-throttle: -1/);
assert.strictEqual(bukkitYml('settings:\n  connection-throttle: 4000\n  other: 1\n'), 'settings:\n  connection-throttle: -1\n  other: 1\n');

// ops.json: Referee at level 4, no duplicates, other ops kept, bad JSON tolerated.
const ops = JSON.parse(opsJson('Referee', JSON.stringify([{ uuid: 'x', name: 'Referee', level: 1 }, { uuid: 'y', name: 'Alex', level: 2 }])));
assert.strictEqual(ops.length, 2);
assert.deepStrictEqual(ops.find((o) => o.name === 'Referee'), { uuid: offlineUuid('Referee'), name: 'Referee', level: 4, bypassesPlayerLimit: false });
assert.strictEqual(JSON.parse(opsJson('Referee', 'not json')).length, 1);

// writeServerFiles creates every file and is idempotent.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-server-'));
try {
  writeServerFiles(dir, settings);
  writeServerFiles(dir, settings);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'eula.txt'), 'utf8'), 'eula=true\n');
  for (const f of ['server.properties', 'bukkit.yml', 'ops.json']) assert.ok(fs.existsSync(path.join(dir, f)), f);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'ops.json'), 'utf8')).length, 1);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// Config + scripts wiring.
assert.strictEqual(settings.server.host, '127.0.0.1');
assert.strictEqual(settings.local_server.jar, 'paper.jar');
assert.deepStrictEqual(settings.local_server.java_args, ['-Xms2G', '-Xmx3G']);
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
for (const f of ['scripts/train.bat', 'scripts/train.sh']) assert.ok(read(f).includes('--local-server'), f);
assert.ok(read('scripts/launcher.js').includes("'--nogui'"));
assert.ok(read('scripts/setup.ps1').includes('setup_local_server.js'));
assert.ok(read('scripts/setup.sh').includes('setup_local_server.js'));
assert.ok(read('.gitignore').includes('local_server/*'));
assert.ok(fs.existsSync(path.join(__dirname, '..', 'local_server', '.gitkeep')));
console.log('local_server tests passed');
