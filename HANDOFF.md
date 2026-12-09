# Handoff

Resume point for a fresh session. Rules live in `CLAUDE.md`; read it first.

## 1. Latest pushed commit
`9373c83` "1v1 Match: Copy button for the external Server Host / IP + Port"
(on `claude/relaxed-mccarthy-1rny88` and `main`; this HANDOFF update sits on top of it).
Earlier: `dc52508` reviewer subagent, `b0edcfd` 1v1 Match unification.

## 2. Completed
- 1v1 Match: `Me (Human Player)` in the Red and Blue Team Brain selects; the other
  side auto-switches to an AI brain; only the AI side joins the chosen server with
  the KIT and TEAM SIZE, Auto-Hunt on, plus the `Join <host:port> ...` line.
- Pasted `host:port` auto-splits into Server Host / IP + Port; Copy button next to
  `127.0.0.1:25565`.
- Server-bot controls inside 1v1 Match (`#match-bot`): AI Brain [F7] / Drive It
  Yourself, Auto-Hunt, Auto-Re-Match, Bot Username, Offline / Microsoft login,
  Learn From My Duels, Bot Spectator View.
- Fight Bot header button and modal removed; backend routes still work.
- 2v2 Auto-Hunt (`PlaySession.huntAll`), `play_brain` in `rl/play.py`.
- Checks at commit time: `npm test` exit 0, `npm run test:showcase` 141/141,
  `npm run doctor` OK, `test_contract.py` 7 OK, `py_compile rl/*.py` OK, 0 `.zip`
  in `models/`.

- Reviewer subagent `.claude/agents/reviewer.md` (`model: opus`, read-only tools
  `Read, Grep, Glob, Bash`): checks diff / status for regressions, the frozen 172-input
  contract, `.zip` / `models/` changes, root clutter, duplicate UI ids, floating overlays.
  Invoke it before the final `npm test` + push. It passed round 1 on its own change.

- `#match-copy-server` Copy button beside Server Host / IP + Port copies
  `<host>:<port>` (blank host = 127.0.0.1, port default 25565), same "Copied" feedback.

## 3. Files touched
9373c83: `bot/ui/match.js` (`serverAddress`), `page.js` (`#match-copy-server`), `app.js`,
`style.js`, `scripts/tests/match-human.test.js`, `CLAUDE.md`.
dc52508: `.claude/agents/reviewer.md` (new), `.gitignore` (`.claude/*`, `!.claude/agents/`),
`scripts/tests/repo.test.js` (`.claude` in allowedDirs), `CLAUDE.md` (root-clean clause).
b0edcfd (34 files):
- Docs: `CLAUDE.md`, `README.md`
- Launchers: `START.bat`, `start.sh`, `scripts/launcher.js`
- Node: `bot/manager.js`, `bot/play.js`, `bot/takeover.js`, `bot/viewer.js`
- UI: `bot/ui/app.js`, `errors.js`, `page.js`, `style.js`, `match.js` (new)
- Python: `rl/demos.py`, `hub.py`, `play.py`, `runner.py`, `screen_control.py`
- Tests: `scripts/e2e_showcase_test.js` (new Test L), `scripts/tests/match-human.test.js`
  (new), and selector updates in `best-optimization`, `brain-xray`, `dashboard`,
  `doctor`, `drawer-tabs`, `human-demos`, `launcher-noprompt`, `launchers`, `match`,
  `replay-vault`, `repo`, `server-bot`, `takeover` tests.
- e647ccd: `HANDOFF.md` (new), `scripts/tests/repo.test.js`, `CLAUDE.md`.

## 4. Single next step
No open work. Run `npm test` and confirm exit 0, then start the next feature on
`claude/relaxed-mccarthy-1rny88` (worker: sonnet; reviewer: the `reviewer` agent).

## Notes
- Commit on `claude/relaxed-mccarthy-1rny88`, fast-forward `main`, push both, no
  force-push, no PR unless asked.
- Never touch `models/` (no `.zip`), `config/settings.json` or `config/rewards.json`.
- Commit trailer: `Claude-Session:` line only; no model name in repo artifacts.
