# Standing rules for this repository

1. **Tests first.** Run `npm test` (Node + Python tests) and confirm exit code 0 before committing or pushing.
2. **Protect user data.** Never delete, move, reset or create `.zip` files inside `models/` without asking. Never overwrite user-created `models/<name>/` folders (`weights.pt`, `metadata.json`, `rewards_snapshot.json`, `frozen_skills/`) or the local `config/settings.json` and `config/rewards.json`, including during repository updates (`update-repository.*`, launcher option 4).
3. **Keep it tidy and unified.**
   - Repository root stays clean: no stray scripts, logs or zips.
   - Shipped `skills/` stay focused on `sword_pvp`, `axe_pvp`, `shield_pvp` and `_template`.
   - `viewer/` served at `http://localhost:3001` is the only dashboard; no floating overlays over the 3D arena (Deploy, Brains & Skills and Control Hub live in the right-hand drawer).
4. **Training defaults.** The interactive parallel-arena prompt defaults to `20` on a blank Enter and accepts `1-60`. `weights.pt` is always saved so it loads cleanly on `xpu`, `cuda` and `cpu` (`map_location="cpu"`).
5. **Git.** Commit and push to `claude/relaxed-mccarthy-1rny88`, then fast-forward `main` to it and push `main` (never force-push), then return to `claude/relaxed-mccarthy-1rny88`.
