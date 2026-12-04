# Minecraft PvP RL Bot — 20x self-play on an Intel Arc iGPU

Rocket-League-style (RLGym) reinforcement learning for Minecraft 1v1 PvP:

* **20 parallel 1v1 arenas** (`Arena01`…`Arena20`, 500 blocks apart) of lightweight headless
  [mineflayer](https://github.com/PrismarineJS/mineflayer) packet clients,
* a vectorised **gymnasium** environment (`n_envs=20`) trained with **Stable-Baselines3 PPO** on the
  **Intel Arc integrated GPU** via native `torch.xpu` (no `intel-extension-for-pytorch`),
* exactly **one third-person spectator window** (`prismarine-viewer`, `http://localhost:3000`) that shows
  Red vs Blue fighting live. Arenas 2–20 never render anything.

```
 Minecraft server (192.168.100.236:25575)
        ▲  packets
        │
 Node.js  bot/  ── Referee (op) · 20 × (Red_NN, Blue_NN) · DriftAI · ONE viewer on Arena01
        ▲  ws://127.0.0.1:8765
        │
 Python  rl/    ── MineflayerVecEnv(n_envs=20) · PPO on torch.xpu · dashboard
```

## Requirements

* Windows 11 with current Intel Arc graphics drivers (Linux/WSL also works via the `.sh` helpers)
* Python 3.10–3.12 and Node.js 18+
* A Java Minecraft server you control (the bots are cracked/offline accounts)

## 1. Prepare the server

In `server.properties`:

```properties
online-mode=false            # REQUIRED: bot accounts are offline-mode
enforce-secure-profile=false
max-players=50               # 40 fighters + Referee + DriftAI + you
spawn-protection=0
player-idle-timeout=0
```

* Paper/Spigot: set `settings.connection-throttle: -1` in `bukkit.yml`, otherwise joins from one IP are throttled.
* Run `op Referee` in the server console. The Referee builds the arenas, teleports/heals fighters and
  listens for `!bot` chat; ops are exempt from vanilla's chat-spam kick, which it would otherwise hit.
* Adjust the host/port/version in `config/settings.json` if your server differs (`server.version: null` = auto-detect).

## 2. Install

```bat
scripts\setup.bat
```

This creates `.venv`, installs native PyTorch with Intel XPU support
(`pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/xpu`),
then `gymnasium`, `stable-baselines3`, `websockets` (`rl/requirements.txt`), and the Node dependencies
(`npm install`). Linux/WSL: `scripts/setup.sh`.

## 3. Launch

| Mode | Windows | Linux/WSL | In-game chat |
|------|---------|-----------|--------------|
| **A — Mannequin target training** | `scripts\train_mannequin.bat [stand\|strafe\|jump]` | `scripts/train_mannequin.sh` | `!bot mannequin [stand\|strafe\|jump]` |
| **B — 20x parallel self-play** | `scripts\train_20x.bat` | `scripts/train_20x.sh` | `!bot train` |
| **C — Pure real-match (`DriftAI`)** | `scripts\play.bat` | `scripts/play.sh` | `!bot play` |
| Pause cleanly | `Ctrl+C` | `Ctrl+C` | `!bot stop` |
| Switch viewed arena | — | — | `!bot watch 1` … `!bot watch 20` |

Open **http://localhost:3000** for the single spectator window (Arena 1 by default). The training
terminal shows one live line:

```
GPU: Intel Arc iGPU (xpu) | Arenas: 20/20 | Mode: selfplay | Steps/s: 412 | Reward: +3.21 | Hit: 41.2% | Win: 55.0% | Watch: A01
```

On startup both `rl/train.py` and `rl/play.py` print `Active Compute Device: Intel Arc iGPU (xpu)`
(if `torch.xpu.is_available()` is false they warn and fall back to CPU).

### Modes

* **A — Mannequin:** each arena's Blue bot becomes a scripted practice target (standing, strafing or
  jumping, never attacking). The fighter learns to lock aim, hold 2.4–3.2 block spacing and land critical hits.
* **B — Self-play:** Red is the learner, Blue is a frozen in-RAM snapshot of the policy refreshed every
  `opponent_update_steps`, so both sides keep improving. After every kill (or `max_steps` timeout) the
  arena auto-respawns, heals and resets positions.
* **C — Real match:** a single bot `DriftAI` joins the world and duels the nearest human. Strict
  inference only: `deterministic=True`, `learn` is never called, the rollout buffer is dropped, no
  experience is stored and nothing is written to disk. Chat `!bot train` / `!bot mannequin` leave play mode.
  `rl/play.py` run on its own cannot train at all.

## Editing rewards — `config/rewards.json`

Hot-reloaded at the end of every rollout, no restart needed.

| Event | Default |
|-------|---------|
| Melee hit landed | `+3.0` (`+2.0` more for a falling/critical hit) |
| Win duel (kill) | `+25.0` |
| Optimal spacing `2.4–3.2` blocks while facing target | `+0.1` / tick |
| Taking damage | `-2.5` |
| Lose duel (death) | `-25.0` |
| Missed swing | `-0.2` |
| Facing away (`> 45°`) | `-0.1` / tick |

## Strict data cap — `config/settings.json`

* `storage.max_checkpoints: 2` rolling checkpoints in `models/`, and `storage.max_total_mb: 10`
  (the MLP policy is well under 1 MB, so this stays far below the cap).
* `training.n_steps: 512` rollout buffers live only in RAM; logging goes to the terminal, never to disk.

## Project layout

```
bot/        Node.js: referee, arenas, agents, viewer, chat commands, ws bridge
rl/         Python: device, vec env, rewards, PPO training, inference, dashboard
config/     settings.json (arenas, training, caps) and rewards.json
scripts/    setup / train_mannequin / train_20x / play  (.bat .sh) + setup.ps1
tests/      offline unit tests (npm test)
```

## Tests

`npm test` validates the JSON configs, syntax-checks all JavaScript and Python, and runs offline unit
tests (rewards, checkpoint cap, stats, geometry/action decoding, mannequins). It never starts Minecraft,
a server or a GPU job.

## Troubleshooting

* **`XPU NOT available`** – update the Intel Arc graphics driver, use a supported Python (3.10–3.12), re-run setup.
* **Bots kicked for spamming / nothing gets built** – the `Referee` is not op.
* **Joins time out** – set `connection-throttle: -1` and raise `max-players`.
* **Blank spectator page** – the watched bot must be connected; try `!bot watch 1`. The viewer needs a
  `server.version` supported by `prismarine-viewer`.
* `config/settings.json` `arenas.count` and `training.n_envs` must match.

> Status: syntax and offline unit tests only. The code has not been run against a live Minecraft
> server or Intel hardware yet, so expect to tune `episode.step_ms` and arena settings on first run.
