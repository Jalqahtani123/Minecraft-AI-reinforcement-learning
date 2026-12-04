'use strict';

// Who may control the dashboard.
//   * This PC (loopback) and devices on the same home network (private LAN IPs) are the host:
//     full control, no PIN needed.
//   * Visitors arriving through the public `Share Online` link (cloudflared adds Cf-* headers and the
//     Host is *.trycloudflare.com) are read-only spectators until they enter the 4-digit Host PIN.
// The PIN is random per run, printed in the local terminal and shown only to the host.

const crypto = require('crypto');

const COOKIE = 'pvprl_pin';
const PER_CLIENT_FAILS = 5; // wrong PINs before one visitor is locked out for a minute
const CLIENT_LOCK_MS = 60 * 1000;
const GLOBAL_FAILS = 30; // wrong PINs from everyone before PIN login is frozen
const GLOBAL_WINDOW_MS = 15 * 60 * 1000;

function newPin() {
  return String(crypto.randomInt(0, 10000)).padStart(4, '0');
}

function normalizeIp(ip) {
  const s = String(ip || '');
  return s.startsWith('::ffff:') ? s.slice(7) : s;
}

/** Loopback or a private / link-local network address (the host's own home network). */
function isPrivateIp(raw) {
  const ip = normalizeIp(raw);
  if (ip === '::1' || ip === '127.0.0.1' || ip.startsWith('127.')) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  const low = ip.toLowerCase();
  return low.startsWith('fe80:') || low.startsWith('fc') || low.startsWith('fd');
}

/** Host header that a local browser would send: localhost or an IP literal (guards against DNS rebinding). */
function isLocalHostHeader(host) {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '');
  return h === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(h) || /^\[[0-9a-f:]+\]$/.test(h);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

class Access {
  constructor(opts = {}) {
    this.pin = opts.pin || newPin();
    this.now = opts.now || Date.now;
    this.tokens = new Set();
    this.clients = new Map(); // visitor ip -> {fails, lockedUntil}
    this.recentFails = [];
  }

  /** True for requests that came through the public tunnel (or from outside the home network). */
  isRemote(req) {
    const h = req.headers || {};
    if (h['cf-connecting-ip'] || h['cf-ray'] || h['cf-visitor']) return true;
    const host = String(h.host || '').toLowerCase();
    if (host.endsWith('.trycloudflare.com')) return true;
    if (!isLocalHostHeader(host)) return true;
    return !isPrivateIp(req.socket && req.socket.remoteAddress);
  }

  clientId(req) {
    const h = req.headers || {};
    return normalizeIp(h['cf-connecting-ip'] || (req.socket && req.socket.remoteAddress) || '?');
  }

  hasToken(req) {
    const t = parseCookies(req.headers && req.headers.cookie)[COOKIE];
    return !!t && this.tokens.has(t);
  }

  /** 'host' (this PC / home network), 'pin' (remote visitor who entered the PIN) or 'spectator'. */
  role(req) {
    if (!this.isRemote(req)) return 'host';
    return this.hasToken(req) ? 'pin' : 'spectator';
  }

  canControl(req) {
    return this.role(req) !== 'spectator';
  }

  _lockedGlobally() {
    const now = this.now();
    this.recentFails = this.recentFails.filter((t) => now - t < GLOBAL_WINDOW_MS);
    return this.recentFails.length >= GLOBAL_FAILS;
  }

  /** Check a PIN. Returns {ok, token?, error?}; wrong guesses are rate limited per visitor and overall. */
  login(req, pin) {
    const now = this.now();
    const id = this.clientId(req);
    const c = this.clients.get(id) || { fails: 0, lockedUntil: 0 };
    if (c.lockedUntil > now) return { ok: false, error: 'Too many wrong PINs. Wait a minute and try again.' };
    if (this._lockedGlobally()) return { ok: false, error: 'PIN login is paused for a few minutes after too many wrong guesses.' };
    const given = Buffer.from(String(pin || '').trim().padEnd(4, ' ').slice(0, 8));
    const want = Buffer.from(this.pin.padEnd(4, ' '));
    const ok = given.length === want.length && crypto.timingSafeEqual(given, want);
    if (!ok) {
      c.fails += 1;
      if (c.fails >= PER_CLIENT_FAILS) {
        c.fails = 0;
        c.lockedUntil = now + CLIENT_LOCK_MS;
      }
      this.clients.set(id, c);
      this.recentFails.push(now);
      return { ok: false, error: 'Wrong PIN.' };
    }
    this.clients.delete(id);
    const token = crypto.randomBytes(24).toString('hex');
    this.tokens.add(token);
    return { ok: true, token };
  }

  cookieFor(token, secure) {
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
  }

  /** Cross-site request guard for POSTs: JSON only, and the Origin (when sent) must be this site. */
  static sameOrigin(req) {
    const h = req.headers || {};
    const type = String(h['content-type'] || '').toLowerCase();
    // JSON, or a raw .zip brain upload: the custom X-Filename header forces a CORS preflight, so other sites cannot send it.
    const upload = type.startsWith('application/octet-stream') && !!h['x-filename'];
    if (!type.startsWith('application/json') && !upload) return false;
    if (!h.origin) return true;
    try {
      return new URL(h.origin).host.toLowerCase() === String(h.host || '').toLowerCase();
    } catch (_) {
      return false;
    }
  }
}

module.exports = { Access, newPin, isPrivateIp, isLocalHostHeader, parseCookies, COOKIE };
