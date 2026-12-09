// Plain-English Error Translator: technical connection / kick errors -> what happened and what to do.
// Pure function (no DOM), unit-tested in tests/viewer.test.js.

const RULES = [
  {
    test: /microsoft login: open/i,
    title: 'Sign the bot in with Microsoft',
    help: 'Open the link shown above in a browser, type the code, and sign in with the Minecraft account the bot should use. You only do this once: the login is remembered on this PC.',
  },
  {
    test: /using the cpu instead/i,
    title: "Your chosen hardware isn't available - using the CPU",
    help: 'Training and fights still work, just slower. Pick another option under Compute Hardware (top bar, or the Brain & Rewards drawer); the details below say what to install.',
  },
  {
    test: /online.?mode|invalid session|not authenticated|failed to verify username|premium|authenticat|microsoft (account|login)|session ?server/i,
    title: 'This server needs real Microsoft accounts',
    help: 'The server runs in online mode, so bots without a paid Minecraft account are refused. Vanilla Open-to-LAN worlds check accounts too. Pick Login: Microsoft in 1v1 Match > Server Bot (1v1, 1 bot per Minecraft account), set online-mode=false on a server you own, or use the bundled local server (offline, no account needed).',
  },
  {
    test: /server is full|full server|too many players|max.?players/i,
    title: 'The server is full',
    help: 'There are no free player slots. Pick a smaller team size, ask the owner to raise max-players, or use the bundled local server (250 slots).',
  },
  {
    test: /white.?list|not white-?listed/i,
    title: 'The bots are not on the whitelist',
    help: 'This server only lets in whitelisted players. In the server console run: whitelist add PvpBot (the account name MC-RL-bot uses; also PvpBot_2, PvpBot_3, ... for bigger teams).',
  },
  {
    test: /\bbanned\b/i,
    title: 'The bot is banned on this server',
    help: 'Ask the server owner to unban the bot (pardon PvpBot), or play on the bundled local server.',
  },
  {
    test: /outdated (client|server)|incompatible|unsupported (protocol|version)|version mismatch|wrong version|protocol version/i,
    title: 'Minecraft version mismatch',
    help: 'The bots speak Minecraft 1.21.11. Use a server on that version (the bundled local server is), or one with ViaVersion installed.',
  },
  {
    test: /already (logged|connected|online)|name.*(taken|in use)|same (name|username)|duplicate/i,
    title: 'A player with that name is already online',
    help: 'Another MC-RL-bot copy (or someone using the same name) is still connected. Wait 30 seconds and try again, or stop the other copy.',
  },
  {
    test: /ECONNREFUSED|connection refused/i,
    title: 'Nothing is answering at that address',
    help: 'Check that the server is running (or that your Singleplayer world is opened to LAN) and that the IP and port are right. For LAN worlds use the port Minecraft shows in chat, e.g. 127.0.0.1:55916.',
  },
  {
    test: /ENOTFOUND|EAI_AGAIN|getaddrinfo|could not be resolved/i,
    title: "That server address doesn't exist",
    help: 'Check the spelling of the server address (example: play.example.net or 192.168.1.20:25565).',
  },
  {
    test: /ETIMEDOUT|timed? ?out|EHOSTUNREACH|ENETUNREACH|unreachable/i,
    title: "The server didn't answer in time",
    help: 'Check the IP and port, that this PC and the server are on the same network (for LAN games), and that no firewall is blocking the port.',
  },
  {
    test: /ECONNRESET|socket hang up|end of stream|connection (was )?(closed|reset)|disconnected/i,
    title: 'The server closed the connection',
    help: 'The server dropped the bot. It may be restarting, protected by an anti-bot plugin, or kicking unknown players. Try again in a moment.',
  },
  {
    test: /flying|spam|cheat|anti.?bot|illegal|kicked for/i,
    title: 'The server kicked the bot (anti-cheat or anti-spam)',
    help: 'This server does not allow bots. Use the bundled local server or your own world opened to LAN.',
  },
  {
    test: /windows only/i,
    title: 'Screen control needs Windows',
    help: 'Screen Control sends real keyboard and mouse input and only works on a Windows PC. Use 1v1 Match with Me (Human Player) instead.',
  },
  {
    test: /only be started from this pc|moves the mouse and keyboard/i,
    title: 'Start screen control on the PC itself',
    help: 'Open http://localhost:3001 on the PC that runs Minecraft and click Start Screen Control there.',
  },
  {
    test: /cloudflared/i,
    title: "The public link couldn't be created",
    help: 'Check the internet connection. If cloudflared did not install by itself, run: winget install --id Cloudflare.cloudflared -e, then click Share Online again.',
  },
  {
    test: /spectator mode|host pin/i,
    title: "You're watching as a spectator",
    help: 'Only the host can control the bot. Ask them for the 4-digit Host PIN and enter it with the PIN button.',
  },
  {
    test: /ai brain is not running|no trainer connected|start scripts\/train/i,
    title: "The AI brain isn't running",
    help: 'Start the bot with START.bat and keep that black window open, then try again.',
  },
  {
    test: /no trained model/i,
    title: 'No trained brain yet',
    help: 'Click Training at the top of the dashboard first (the first training run starts from a fresh, untrained brain).',
  },
  {
    test: /could not reach the minecraft server/i,
    title: "The local Minecraft server didn't start",
    help: 'Java 21 may be missing or another program uses port 25565. Look at logs/local_server.log, or run UPDATE_REPAIR.bat / ./update-repair.sh (it repairs Java and the local server).',
  },
  {
    test: /stopped with f8/i,
    title: 'Screen control stopped',
    help: 'F8 / F9 released every key and mouse button, so you have manual control. Press F8 or F9 in Minecraft or click Start Screen Control to hand over control again.',
  },
];

/** {title, help, raw} for any error text. Unknown errors keep their original wording. */
export function translateError(text) {
  const raw = String(text === undefined || text === null ? '' : text).trim();
  for (const r of RULES) if (r.test.test(raw)) return { title: r.title, help: r.help, raw };
  return { title: 'Something went wrong', help: raw || 'Unknown error.', raw };
}

export const ERROR_RULES = RULES.length;

// Calm, non-error notices (Python / Node `level: 'info'`): a brain save is good news, never "Something went wrong".
const SAVED_RE = /^Saved models\/([^/]+)\/ on ([^:]+): (.*)$/;

/** {title, help, raw, tone} for the banner. tone: 'ok' (green: a save went through), 'info' (cyan) or 'error' (red, translated). */
export function describeNotice(text, level = 'error') {
  const raw = String(text === undefined || text === null ? '' : text).trim();
  const saved = SAVED_RE.exec(raw);
  if (saved) { // a brain save is good news whatever level it was sent at
    return { title: `Brain saved: ${saved[1]}`, help: `Saved on ${saved[2]}. ${saved[3]}`.trim(), raw: '', tone: 'ok' };
  }
  if (/^NOT saved/i.test(raw)) return { title: 'The brain was NOT saved', help: raw, raw: '', tone: 'error' };
  if (level === 'info' || level === 'ok') {
    for (const r of RULES) if (r.test.test(raw)) return { title: r.title, help: r.help, raw, tone: 'info' };
    return { title: 'Notice', help: raw, raw: '', tone: level === 'ok' ? 'ok' : 'info' };
  }
  return { ...translateError(raw), tone: 'error' };
}

/**
 * The compact connection badge of the top bar: "Local" for this PC (localhost, 127.x, ::1), "LAN" for a private network address
 * (10.x, 172.16-31.x, 192.168.x, 169.254.x, *.local, fc00::/7, fe80::), "Remote" for anything else (a shared tunnel link). The
 * full host:port goes into the badge's hover tooltip, so the text is never truncated.
 */
export function connScope(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h) || h === '0.0.0.0') return 'Local';
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h.endsWith('.local') || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)) return 'LAN';
  return 'Remote';
}
