'use strict';

// One-click public link: `cloudflared tunnel --url http://localhost:3001` (a free trycloudflare.com
// quick tunnel, no account needed). cloudflared is installed with winget on first use when missing.
// Visitors on the link are read-only spectators unless they enter the Host PIN (see access.js).

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const log = require('./log');

const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const WINGET_ARGS = ['install', '--id', 'Cloudflare.cloudflared', '-e', '--accept-source-agreements', '--accept-package-agreements', '--silent'];
const START_TIMEOUT_MS = 60 * 1000;
const LIVE = new Set(); // never leave a tunnel running after this process exits
process.on('exit', () => LIVE.forEach((s) => s.kill()));

/** First trycloudflare.com URL in a chunk of cloudflared output, or null. */
function parseTunnelUrl(text) {
  const m = URL_RE.exec(String(text || ''));
  return m ? m[0] : null;
}

/** cloudflared on PATH or in the usual winget / MSI install folders (a fresh install is not on this window's PATH yet). */
function findCloudflared(env = process.env, platform = process.platform, exists = fs.existsSync, readdir = fs.readdirSync) {
  const win = platform === 'win32';
  const exe = win ? 'cloudflared.exe' : 'cloudflared';
  const sep = win ? ';' : ':';
  const join = win ? path.win32.join : path.posix.join;
  const candidates = String(env.PATH || env.Path || '')
    .split(sep)
    .filter(Boolean)
    .map((d) => join(d.replace(/^"|"$/g, ''), exe));
  if (win) {
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)']]) if (base) candidates.push(join(base, 'cloudflared', exe));
    if (env.LOCALAPPDATA) {
      candidates.push(join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', exe));
      const pkgs = join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
      try {
        for (const d of readdir(pkgs)) if (d.startsWith('Cloudflare.cloudflared')) candidates.push(join(pkgs, d, exe));
      } catch (_) {
        /* no winget packages folder */
      }
    }
  } else {
    candidates.push('/usr/local/bin/cloudflared', '/opt/homebrew/bin/cloudflared', '/usr/bin/cloudflared');
  }
  return candidates.find((c) => exists(c)) || null;
}

class Share {
  constructor(opts = {}) {
    this.port = opts.port || 3001;
    this.spawn = opts.spawn || spawn;
    this.find = opts.find || (() => findCloudflared());
    this.platform = opts.platform || process.platform;
    this.timeoutMs = opts.timeoutMs || START_TIMEOUT_MS;
    this.proc = null;
    this.state = 'off'; // off | installing | starting | online | error
    this.url = null;
    this.error = null;
    this._pending = null;
    LIVE.add(this);
  }

  status() {
    return { state: this.state, url: this.url, error: this.error };
  }

  _fail(message) {
    this.kill();
    this.state = 'error';
    this.error = message;
    this.url = null;
    log.warn(`Share Online: ${message}`);
    return this.status();
  }

  _install() {
    return new Promise((resolve) => {
      log.info('Share Online: installing cloudflared (winget install --id Cloudflare.cloudflared -e)...');
      let child;
      try {
        child = this.spawn('winget', WINGET_ARGS, { stdio: 'ignore', windowsHide: true });
      } catch (_) {
        resolve(false);
        return;
      }
      child.once('error', () => resolve(false));
      child.once('exit', (code) => resolve(code === 0));
    });
  }

  /** Start the tunnel (installing cloudflared first if needed). Resolves with the status. */
  start() {
    if (this.state === 'online' || this._pending) return this._pending || Promise.resolve(this.status());
    this._pending = this._start().finally(() => {
      this._pending = null;
    });
    return this._pending;
  }

  async _start() {
    this.error = null;
    this.url = null;
    let exe = this.find();
    if (!exe && this.platform === 'win32') {
      this.state = 'installing';
      await this._install();
      exe = this.find();
    }
    if (!exe) {
      return this._fail(
        this.platform === 'win32'
          ? 'cloudflared could not be installed automatically. Install it with: winget install --id Cloudflare.cloudflared -e'
          : 'cloudflared is not installed (https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)'
      );
    }
    this.state = 'starting';
    const args = ['tunnel', '--no-autoupdate', '--url', `http://localhost:${this.port}`];
    log.info(`Share Online: ${path.basename(exe)} ${args.join(' ')}`);
    let proc;
    try {
      proc = this.spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      return this._fail(`could not start cloudflared: ${e.message}`);
    }
    this.proc = proc;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(this._fail('cloudflared did not report a public link within 60 s (is the internet reachable?)')), this.timeoutMs);
      const onData = (chunk) => {
        if (this.url) return;
        const url = parseTunnelUrl(chunk.toString());
        if (!url) return;
        clearTimeout(timer);
        this.url = url;
        this.state = 'online';
        log.info(`Share Online: ${url}  (visitors spectate; ${this.pinHint ? `Host PIN ${this.pinHint}` : 'the Host PIN'} gives control)`);
        resolve(this.status());
      };
      if (proc.stdout) proc.stdout.on('data', onData);
      if (proc.stderr) proc.stderr.on('data', onData);
      proc.once('error', (e) => {
        clearTimeout(timer);
        resolve(this._fail(`cloudflared failed: ${e.message}`));
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        if (this.proc !== proc) return;
        this.proc = null;
        if (this.state === 'online' || this.state === 'starting') {
          resolve(this._fail(`cloudflared stopped (exit code ${code})`));
        }
      });
    });
  }

  kill() {
    const p = this.proc;
    this.proc = null;
    if (p && p.exitCode === null) {
      try {
        p.kill();
      } catch (_) {
        /* already gone */
      }
    }
  }

  stop() {
    this.kill();
    this.state = 'off';
    this.url = null;
    this.error = null;
    return this.status();
  }
}

module.exports = { Share, parseTunnelUrl, findCloudflared, WINGET_ARGS };
