# Handoff

Resume point for a fresh session. Rules live in `CLAUDE.md`; read it first.

## 1. Latest pushed commit
`2345c53` "Harden Phase 1 drills after review" (on top of `ce92c76` Phase 1 drills, the roadmap and `docs/MASTER_ROADMAP.md`).
This HANDOFF update sits on top. Earlier: `a29f0ef` 3-model setup, `2f3d4d2` scout agent.

## 2. Completed: Phase 1 (#1-10), micro-skill drills
- `docs/MASTER_ROADMAP.md`: all 350 features, Phases 1-35, Phase 1 ticked.
- `rl/drills.py` + `bot/drills.js` (a test keeps them equal): 8 drills, 7-toggle head-lock matrix,
  mastery ladder. Lock applied in `ArenaVecEnv.step_async`; HUD `info.drills`; `GET/POST /api/drills`;
  Control Hub > Brains card `#hub-drills`; `drills` section in both default files.
- Drill rounds are unrated; curriculum, pinned pros and blend pause while a drill runs.
- Limits: `cooldown_gate` is enforced by the Smart Swing Gate (verifies, does not teach); no spear in
  the item head, so `mace_swap` = Wind Charge -> Mace; PPO still stores sampled actions for locked heads.
- Minor open: a user drill pick racing a ladder step can be overwritten; a kit change during a kit drill is lost.
- Checks: `npm test` 0, showcase 141/141, doctor OK, test_contract 7 OK, py_compile OK, 0 .zip in `models/`.

## 3. Single next step
Phase 2 (#11-20, Anti-Forgetting Engine) with the CLAUDE.md rule 6 pipeline. Reuse `rl/stability.py`
(`last_good/`, rollback, `best_peak/`); do not duplicate it. Tick Phase 2 in `docs/MASTER_ROADMAP.md`.

## Notes
- Needs `npm ci` and `pip install -r rl/requirements.txt` in a fresh cloud checkout.
- `claude/relaxed-mccarthy-1rny88` is not in this clone; work was committed on `ccr-d2c7823d-npgi5y`.
- Never touch `models/` (no `.zip`), `config/settings.json` or `config/rewards.json`. No force-push, no PR unless asked.
- Commit trailer: `Claude-Session:` line only.
