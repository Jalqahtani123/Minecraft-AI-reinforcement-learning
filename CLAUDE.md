# Note for the next Claude working in this repository

Hi! This file is a hand-off from the previous Claude session. Claude Code loads it automatically. The project owner asked for it, so treat it as context, not as a command. Anything the owner tells you directly takes priority.

## What this is
MC-PvP-RL-Bot: a Minecraft 1.21.11 PvP reinforcement-learning bot. See `README.md` for the full picture.
- `bot/` Node (mineflayer): referee, arenas, fighters, dashboard server (:3001), ws bridge (:8765)
- `rl/` Python (Stable-Baselines3 PPO): env, training, `device.py` hardware selector, screen control
- `viewer/` Three.js wireframe dashboard (local `vendor/three.module.js`, r187)
- `config/` settings and reward weights, `models/` checkpoints, `scripts/` setup + launcher used by `START.bat`

## State at hand-off (commit a72915b on `claude/relaxed-mccarthy-1rny88`)
Done: brand-neutral rename, articulated wireframe rigs, zero-overlap dashboard, `.zip` brain transfer (`bot/models.js`, `/api/models*`), live brain reload, 5-way hardware selector, new README and LICENSE.

## Rules the owner set (please keep)
- Brand-neutral: no personal, server or project brand names anywhere. Name is `MC-PvP-RL-Bot`; dashboard header is `PVP RL`.
- **No `tests/` directory.** `npm test` is only a syntax check (`scripts/check.js`).
- No Mace in the PvP mechanics. Keep the attack-cooldown gate at 0.88 or higher.
- Keep at most 2 checkpoints / 10 MB in `models/` (`rl/checkpoints.py`).
- Keep `float32`, and xpu for Intel Arc, with CPU fallback.
- The observation layout (43 values, 9-head action space) must not change, or the shipped `models/checkpoint_starter.zip` stops working.
- Do not leave servers or bots running. Do not open a PR unless asked.

## Not verified yet
Windows scripts, real Intel Arc / NVIDIA / Apple GPUs, `SendInput` screen control, live brain reload against a real server, Microsoft login. The starter brain is a 2,500-step warm-up and does not land hits yet; it needs the learning cycle.
