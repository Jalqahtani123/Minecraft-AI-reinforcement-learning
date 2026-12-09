// 1v1 Match form helpers (pure, no DOM): served at /match.js and imported by app.js and scripts/tests/match-human.test.js.
//   splitHostPort  "192.168.1.20:25565" pasted into Server Host / IP -> {host: "192.168.1.20", port: 25565}
//   serverAddress  Server Host / IP + Port -> "host:port" for the Copy button (127.0.0.1 / 25565 when empty)
//   resolveSides   Me (Human Player) on one side keeps the other side an AI brain (never two humans, never a baseline vs you)
//   humanPlan      what Start Match does when one side is you: the AI team that joins, Auto-Hunt, Bot Takeover, the join line

/** The value of the "Me (Human Player)" option in the Red / Blue Team Brain dropdowns (bot/viewer.js HUMAN). */
export const HUMAN = 'human';
export const HUMAN_LABEL = 'Me (Human Player)';
/** The local PaperMC address the Copy button puts on the clipboard. */
export const LOCAL_ADDRESS = '127.0.0.1:25565';
export const BASELINES = ['standing_dummy', 'random'];

/**
 * "host:port" (or "[v6]:port", or a bare host) -> {host, port|null}. A port is split off only when it is 1-65535; anything
 * else (no colon, a bare IPv6 address, a bad port) keeps the text as the host and returns port null (the Port box stays).
 * A pasted "minecraft://" / "http://" prefix and a trailing "/" are dropped.
 */
export function splitHostPort(text) {
  let s = String(text === undefined || text === null ? '' : text).trim();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/+$/, '');
  const v6 = /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/i.exec(s);
  if (v6) return { host: v6[1], port: okPort(v6[2]) };
  const i = s.lastIndexOf(':');
  if (i > 0 && s.indexOf(':') === i) {
    const port = okPort(s.slice(i + 1));
    if (port !== null) return { host: s.slice(0, i), port };
  }
  return { host: s, port: null };
}

/** The host:port the external server Copy button puts on the clipboard: trimmed host (127.0.0.1 when empty), port 1-65535 (25565 otherwise). */
export function serverAddress(host, port) {
  const h = String(host === undefined || host === null ? '' : host).trim() || '127.0.0.1';
  return `${h}:${okPort(String(port === undefined || port === null ? '' : port).trim()) || 25565}`;
}

function okPort(p) {
  if (p === undefined || !/^\d{1,5}$/.test(String(p))) return null;
  const n = Number(p);
  return n >= 1 && n <= 65535 ? n : null;
}

/**
 * Red / Blue picks after `changed` ('red' | 'blue') was set. When that side is now you, the other side must be an AI brain:
 * another "Me (Human Player)" or a baseline (standing_dummy / random cannot join a server) becomes `ai` (the active brain "",
 * or the first saved brain while the active one is untrained). Returns {red, blue, switched: side | null}.
 */
export function resolveSides(red, blue, changed, ai = '') {
  const out = { red, blue, switched: null };
  const other = changed === 'red' ? 'blue' : 'red';
  if (out[changed] === HUMAN && (out[other] === HUMAN || BASELINES.includes(out[other]))) {
    out[other] = ai;
    out.switched = other;
  }
  return out;
}

/** Which side is you: 'red' | 'blue' | null. */
export function humanSide(red, blue) {
  return red === HUMAN ? 'red' : blue === HUMAN ? 'blue' : null;
}

/**
 * Start Match with you on one side: one Bot Takeover bot (1v1: F7 switches AI Brain / Drive It Yourself, Auto-Hunt hunts you)
 * or an AI team that hunts (2v2). `brainName` is the display name of the AI side's brain.
 */
export function humanPlan({ red, blue, target = 'local', host = '', port = 25565, teamSize = 1, brainName = 'the AI brain' } = {}) {
  const side = humanSide(red, blue);
  if (!side) return null;
  const where = target === 'server' && String(host).trim() ? `${String(host).trim()}:${Number(port) || 25565}` : LOCAL_ADDRESS;
  const n = Number(teamSize) === 2 ? 2 : 1;
  return {
    human: side,
    ai: side === 'red' ? 'blue' : 'red',
    brain: side === 'red' ? blue : red,
    bots: n,
    takeover: n === 1, // Bot Takeover drives ONE bot: [F7] AI Brain / Drive It Yourself
    where,
    join: `Join ${where} in Minecraft to fight ${brainName}`,
  };
}
