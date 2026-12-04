# Minecraft PvP RL Bot — N parallel arenas on an Intel Arc iGPU

Rocket-League-style (RLGym) reinforcement learning for Minecraft 1v1 PvP:

* **Any number of parallel 1v1 arenas** (1, 4, 10, 20, 40 …): `Arena01`…`Arena<N>`, 500 blocks apart, each a pair
  of lightweight headless [mineflayer](https://github.com/PrismarineJS/mineflayer) packet clients.
* **Stable-Baselines3 PPO** on the **Intel Arc integrated GPU** via native `torch.xpu` (no `intel-extension-for-pytorch`),
  4-tick frame stacking (`VecFrameStack(n_stack=4)` = 200 ms of velocity/knockback history).
* **Auto-curriculum:** `standing_dummy → strafing_dummy → scripted_pvp_bot → parallel_selfplay`, promoted when the rolling win rate exceeds 75 %.
* **1.21.11 PvP kit:** offhand shield blocking, axe shield-breaks (target shield cooldown is observed), mace + wind-charge aerial smashes, golden-apple healing.
* **One** third-person spectator window (`prismarine-viewer`, `http://localhost:3000`) with a Rocket-League-style HUD overlay. Every other arena is 100 % headless.

```
 Minecraft server (192.168.100.236:25575)
        ▲  packets
 Node.js  bot/  ── Referee (op) · N × (Red_NN, Blue_NN) · DriftAI · ONE viewer + HUD on :3000
        ▲  ws://127.0.0.1:8765   (1 control socket + 1 socket per arena env)
 Python  rl/    ── N × ArenaEnv → DummyVecEnv (N ≤ 8) / SubprocVecEnv (N > 8) → VecFrameStack → PPO on torch.xpu
```

## Requirements

* Windows 11 with current Intel Arc graphics drivers (Linux/WSL also works via the `.sh` helpers)
* Python 3.10–3.12 and Node.js 18+
* A Java Minecraft server you control (the bots are offline-mode accounts)

## 1. Prepare the server

In `server.properties`:

```properties
online-mode=false            # REQUIRED: bot accounts are offline-mode
enforce-secure-profile=false
max-players=100              # 2 fighters per arena + Referee + DriftAI + you (40 arenas = 80+)
spawn-protection=0
player-idle-timeout=0
```

* Paper/Spigot: set `settings.connection-throttle: -1` in `bukkit.yml`, otherwise joins from one IP are throttled.
* Run `op Referee` in the server console. The Referee builds arenas, teleports/heals fighters, hands out the PvP kit and listens for `!bot` chat; ops are exempt from the chat-spam kick it would otherwise hit.
* The kit needs 1.21+ items (`mace`, `wind_charge`). `server.version: null` in `config/settings.json` auto-detects; set it if your mineflayer build needs a pin.

## 2. Install

```bat
scripts\setup.bat
```

Creates `.venv`, installs native PyTorch with Intel XPU support
(`pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/xpu`), then `gymnasium`,
`stable-baselines3`, `websockets` (`rl/requirements.txt`) and the Node dependencies. Linux/WSL: `scripts/setup.sh`.

## 3. Launch

| Mode | Windows | Linux/WSL | In-game chat |
|------|---------|-----------|--------------|
| **Train (curriculum, N arenas)** | `scripts\train.bat [--arenas N]` | `scripts/train.sh [--arenas N]` | `!bot train [stage]` |
| Shortcut for 20 arenas | `scripts\train_20x.bat` | `scripts/train_20x.sh` | |
| **A — Mannequin target training** | `scripts\train_mannequin.bat [stand\|strafe\|jump]` | `scripts/train_mannequin.sh` | `!bot mannequin [stand\|strafe\|jump]` |
| **C — Pure real match (`DriftAI`)** | `scripts\play.bat` | `scripts/play.sh` | `!bot play` |
| Difficulty slider (play mode) | | | `!bot skill <1-10>` |
| Pause cleanly | `Ctrl+C` | `Ctrl+C` | `!bot stop` |
| Switch viewed arena | | | `!bot watch <1..N>` (or click the HUD buttons) |
| Change arena count live | | | `!bot arenas <N>` |

`train.bat` / `train.sh` without `--arenas` ask `Enter number of parallel arenas [default 20]: ` (Enter keeps the
`parallel_arenas` default from `config/settings.json`). Extra flags pass through to `python -m rl.train`
(`--stage scripted_pvp_bot`, `--no-curriculum`, `--no-resume`, `--mode selfplay`).

### How many arenas?

| Arenas | Use it for |
|--------|-----------|
| `1` | debugging, watching one fight |
| `4–8` | light testing and laptops (in-process `DummyVecEnv`) |
| `16–24` | fast training (`SubprocVecEnv` worker processes) |
| `32+` | max speed — needs a strong server (2 bots per arena, e.g. 40 arenas = 80 bots) and plenty of RAM |

Any `N ≥ 1` works: PPO's `batch_size` is automatically reduced to the largest divisor of `n_steps × N` that is ≤ the
configured target (1024), so there are never shape errors. `N ≤ 8` uses `DummyVecEnv` (pipelined so all arenas still
step concurrently); `N > 8` uses `SubprocVecEnv`, started under `if __name__ == "__main__":`.

`!bot arenas <N>` resizes live: the trainer saves a checkpoint, the bot server starts/stops arenas, and training resumes
with the new count. `!bot watch <1..N>` always follows the current N.

### The single spectator window + HUD

Open **http://localhost:3000**. `prismarine-viewer` (`firstPerson: false`, `viewDistance: 4`) is attached **only** to the
watched arena's Red bot (Arena 1 by default), no matter how large N is. A lightweight HTML/WebSocket overlay is injected
into the same page: live **Elo**, curriculum stage and win %, clickable **arena buttons 1..N**, **HP bars**, an **attack
cooldown bar**, shield/weapon tags and floating `+`/`-` **reward flashes** (values come from `config/rewards.json`).
Switching arenas reloads the page automatically.

The terminal shows one live line:

```
GPU: Intel Arc iGPU (xpu) | Arenas: 20/20 | Mode: strafing_dummy | Steps/s: 412 | Reward: +3.21 | Hit: 41.2% | Win: 55.0% | Elo: 1043 | Watch: A01
```

`rl/train.py` and `rl/play.py` print `Active Compute Device: Intel Arc iGPU (xpu)` on startup (they warn and fall back to CPU if `torch.xpu.is_available()` is false).

### Curriculum (`config/settings.json → curriculum`)

| Stage | Opponent |
|-------|----------|
| `standing_dummy` | motionless mannequin |
| `strafing_dummy` | strafing mannequin |
| `scripted_pvp_bot` | scripted sword fighter |
| `parallel_selfplay` | frozen in-RAM snapshot of the policy, refreshed every `opponent_update_steps` |

Promotion needs a rolling win rate **above `promote_win_rate` (75 %)** over at least `min_episodes`. The current stage
and Elo are stored in `models/meta.json` so training resumes where it stopped. `!bot mannequin …` pins a dummy stage
(curriculum paused); `!bot train` re-enables it.

### The 1.21.11 PvP kit

Each fighter gets a sword, axe, mace, 64 wind charges, 16 golden apples, an offhand shield and iron armor. The policy has
nine discrete action heads: forward/back, strafe, jump, sprint, attack, yaw, pitch, **block**, and **item**
(`none/sword/axe/mace/wind charge/golden apple`). The 20-value observation adds own/target shield state and the target's
shield-disable cooldown, held weapon, wind-charge readiness, apples, fall distance and eating state. Mace smashes need
fall distance > 1.5 blocks; wind charges are thrown at your feet to launch you; axes disable a blocking target's shield
for 5 s. Blocking detection on *human* opponents is best-effort (entity metadata).

### Mode C — real match, difficulty slider

`DriftAI` joins the world and duels the nearest human. Strict inference only: `deterministic=True`, learning is never
called, the rollout buffer is dropped, nothing is stored and nothing is written to disk. `!bot skill <1-10>` only
post-processes actions in memory (reaction delay of up to 300 ms and aim smoothing); 10 = full strength, the saved model
is never altered.

## Editing rewards — `config/rewards.json`

Hot-reloaded (no restart).

| Event | Default |
|-------|---------|
| Melee hit landed | `+3.0` (`+2.0` more for a falling/critical hit) |
| Win duel (kill) | `+25.0` |
| Optimal spacing `2.4–3.2` blocks while facing target | `+0.1` / tick |
| Taking damage | `-2.5` |
| Lose duel (death) | `-25.0` |
| Missed swing | `-0.2` |
| Facing away (`> 45°`) | `-0.1` / tick |
| Mace smash / shield block / shield break | `+4.0` / `+0.5` / `+2.0` |
| Golden apple at HP < 8 / wasted apple | `+2.0` / `-0.5` |

## Strict data cap — `config/settings.json → storage`

* `max_checkpoints: 3` rolling checkpoints in `models/` with `max_total_mb: 15` (the MLP is well under 1 MB per file,
  so a full set is a few MB). `models/meta.json` (stage + Elo) is a few dozen bytes.
* `training.n_steps: 512` rollout buffers live only in RAM; logging goes to the terminal, never to disk.

## Project layout

```
bot/        Node.js: referee, manager (N arenas), agents, kit, viewer + HUD, chat commands, ws bridge
rl/         Python: device, ArenaEnv + vec envs, curriculum, rewards, PPO training, inference, skill slider
config/     settings.json (arenas, curriculum, caps) and rewards.json
scripts/    setup / train / train_20x / train_mannequin / play (.bat .sh) + setup.ps1
tests/      offline unit tests (npm test)
```

## Tests

`npm test` validates the JSON configs, syntax-checks all JavaScript and Python and runs offline unit tests (rewards,
checkpoint cap, batch sizing for any N, curriculum promotion, skill slider, numpy opponent, geometry/action decoding,
kit commands, HUD flashes). It never starts Minecraft, a server or a GPU job.

## Troubleshooting

* **`XPU NOT available`** – update the Intel Arc graphics driver, use a supported Python (3.10–3.12), re-run setup.
* **Bots kicked for spamming / nothing gets built** – the `Referee` is not op.
* **Joins time out** – set `connection-throttle: -1` and raise `max-players`.
* **Blank spectator page** – the watched bot must be connected; try `!bot watch 1`. If no viewer can attach, a HUD-only page is served on port 3001.
* **Old checkpoint ignored** – the observation/action layout changed (frame stack, kit); training starts a fresh model and the old files are pruned by the cap.

> Status: syntax, offline unit tests and a mock-server run of the Python trainer (N=1, 3, 10; curriculum, resize, inference
> play) have been verified. The code has not been run against a live Minecraft server or Intel hardware yet, so expect to
> tune `episode.step_ms`, aim tolerances and arena settings on first run.
