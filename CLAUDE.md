# Standing rules for this repository

1. **Tests first.** Run `npm test` (Node + Python tests) and confirm exit code 0 before committing or pushing.
2. **Protect user data.** Never delete, move, reset or create `.zip` files inside `models/` without asking. Never overwrite user-created `models/<name>/` folders (`weights.pt`, `metadata.json`, `rewards_snapshot.json`, `frozen_skills/`) or the local `config/settings.json` and `config/rewards.json`, including during repository updates (launcher option 4, `update-repository.sh`).
3. **Keep it tidy and unified.**
   - Repository root stays clean: no stray scripts, logs or zips.
   - Shipped `skills/` stay focused on `sword_pvp`, `axe_pvp`, `shield_pvp` and `_template`.
   - The dashboard is served by `bot/viewer.js` at `http://localhost:3001` from `bot/ui/` (HTML and CSS live in `page.js` / `style.js`); there is no `viewer/` folder and no `.html` file; no floating overlays over the 3D arena (Deploy, Brains & Skills and Control Hub live in the right-hand drawer).
4. **Training defaults.** The interactive parallel-arena prompt defaults to `20` on a blank Enter and accepts `1-60`. `weights.pt` is always saved so it loads cleanly on `xpu`, `cuda` and `cpu` (`map_location="cpu"`).
5. **Git.** Commit and push to `claude/relaxed-mccarthy-1rny88`, then fast-forward `main` to it and push `main` (never force-push), then return to `claude/relaxed-mccarthy-1rny88`.

## Where things are (keep these in sync when you change them)

- Defaults live only in `config/settings.default.json` and `config/rewards.default.json` (arenas `20`, cap `60`; anti-pacifist rewards `0.003`, `-0.05`, `-0.25`, `-0.25`); `bot/` (including `bot/ui/`) and `rl/` read them. `config/settings.json` / `config/rewards.json` are the user's git-ignored copies: created from the defaults when missing, only missing keys merged, a broken file is copied aside, never overwritten.
- Launcher: 4 options (Start Training, Screen Control Mode, Setup / Repair, Update Repository; START.bat option 4 is the only Windows updater entry, no `update-repository.bat`). Start Training asks `How many parallel arenas? (1-60, Enter = 20)` and saves the answer (and the dashboard Arenas slider) to `config/settings.json`.
- Skills: 3 core skills (`sword_pvp`, `axe_pvp`, `shield_pvp`) with 3 modes (`active`, `frozen`, `off`), stored in `models/<brain>/metadata.json` and `config/settings.json`; freezing snapshots to `models/<brain>/frozen_skills/`.
- Saving: Ctrl+C / stop saves the active brain atomically (`weights.pt`, `metadata.json`, `rewards_snapshot.json`, `frozen_skills/`); `python -m rl.brains verify` checks every brain.
- Curriculum: LEARN 1/6 (`standing_dummy`) uses the face-and-approach `SparPartner` (`bot/opponents.js`, node mode `scripted`/variant `spar`); `rl/curriculum.py` `warmup_done` swaps in neural self-play at rolling Hit % >= 15. Reward totals per term come from `RewardCalculator.breakdown()` and reach the dashboard in `/api/state` `info.reward_breakdown`.
- Screen Control: launcher option 2 has no host / port prompts; `rl/keybinds.py` reads Minecraft's `options.txt` (also `python -m rl.keybinds`, served at `/api/screen/keybinds`); F8 (or the dashboard Start / Stop buttons) starts and stops control and releases every input.
- Screen Control is standalone: launcher option 2 passes `--lazy-server` to `scripts/supervisor.js` and `--standalone` to `bot/index.js` (no PaperMC until Training / Fight Bot is started from the dashboard, via IPC `start-local-server`); `--no-browser` / `VEXBOT_NO_BROWSER=1` / `viewer.open_browser` skip the browser; there is no observer bot and no server lookup: `rl/screen_vision.py` captures the Minecraft window (`screen.fps`, `screen.detect_width`), detects a humanoid silhouette and builds the same 43-field observation as `bot/obs.js` (`build_obs` is parity-tested); `screen.require_nameplate` (default off) is applied live.
