# Minecraft PvP RL Bot — 100 % local training on an Intel Arc laptop

Rocket-League-style (RLGym) reinforcement learning for Minecraft 1v1 PvP:

* **Any number of parallel 1v1 arenas** (1, 4, 10, 20, 40 …): `Arena01`…`Arena<N>`, 500 blocks apart, each a pair
  of lightweight headless [mineflayer](https://github.com/PrismarineJS/mineflayer) packet clients.
* **Stable-Baselines3 PPO** on the **Intel Arc integrated GPU** via native `torch.xpu` (no `intel-extension-for-pytorch`),
  4-tick frame stacking (`VecFrameStack(n_stack=4)` = 200 ms of velocity/knockback history).
* **Auto-curriculum:** `standing_dummy → strafing_dummy → scripted_pvp_bot → parallel_selfplay`, promoted when the rolling win rate exceeds 75 %.
* **1.21.11 PvP kit:** offhand shield blocking, axe shield-breaks (target shield cooldown is observed), mace + wind-charge aerial smashes, golden-apple healing.
* **Fully local:** setup downloads the latest PaperMC 1.21.11 into `local_server/`; `train.bat` starts it, trains, and stops
  it again. No external server, no manual `op`, nothing leaves the laptop (the server only listens on `127.0.0.1`).
* **Play anywhere:** `play.bat` puts one trained bot (`DriftAI`) into your Singleplayer LAN world or a Multiplayer server.
* **One** third-person spectator window (`prismarine-viewer`, `http://localhost:3000`) with a Rocket-League-style HUD overlay. Every other arena is 100 % headless.

```
 local_server/paper.jar  (127.0.0.1:25565, started/stopped by scripts/launcher.js)
        ▲  packets
 Node.js  bot/  ── Referee (op) · N × (Red_NN, Blue_NN) · DriftAI · ONE viewer + HUD on :3000
        ▲  ws://127.0.0.1:8765   (1 control socket + 1 socket per arena env)
 Python  rl/    ── N × ArenaEnv → DummyVecEnv (N ≤ 8) / SubprocVecEnv (N > 8) → VecFrameStack → PPO on torch.xpu
```

## Requirements

* Windows 11 with current Intel Arc graphics drivers (Linux/WSL also works via the `.sh` helpers)
* Python 3.10–3.12, Node.js 18+ and **Java 21+** ([Adoptium](https://adoptium.net)) for the local Paper server
* About 3 GB of free RAM for the server (`-Xms2G -Xmx3G`) plus the trainer

## 1. Install (also sets up the local server)

Using the ready-made ZIP? Unzip it and double-click **`train.bat`** (or `train_mannequin.bat` / `play.bat`) in the
folder root: on first run it installs everything automatically (Java 21 via `winget` if missing, `.venv`, PyTorch XPU,
Node modules) and then starts straight away. Python 3.10–3.12 and Node.js 18+ must already be installed. Running
`scripts\setup.bat` by hand still works.

```bat
scripts\setup.bat
```

Creates `.venv`, installs native PyTorch with Intel XPU support
(`pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/xpu`), then `gymnasium`,
`stable-baselines3`, `websockets` (`rl/requirements.txt`) and the Node dependencies. Linux/WSL: `scripts/setup.sh`.

The same script runs `scripts/setup_local_server.js`, which builds **`local_server/`**:

| File | Content |
|------|---------|
| `paper.jar` | latest PaperMC build for 1.21.11 (Fill API, SHA-256 verified; re-run setup to update) |
| `eula.txt` | `eula=true` |
| `server.properties` | `server-port=25565`, `online-mode=false`, `max-players=60`, `level-type=minecraft:flat`, `view-distance=2`, `simulation-distance=4`, `spawn-protection=0`, `generate-structures=false` (+ loopback-only `server-ip`, no mobs, no idle kick) |
| `bukkit.yml` | `connection-throttle: -1` (bots join from one IP) |
| `ops.json` | `Referee` pre-opped at level 4, so no manual `op Referee` |

Everything in `local_server/` except `.gitkeep` is git-ignored. The kit needs 1.21+ items (`mace`, `wind_charge`);
`server.version: null` in `config/settings.json` lets mineflayer auto-detect, set it if your build needs a pin.

## 2. Train (one click)

```bat
scripts\train.bat
```

Asks `Enter number of parallel arenas [default 20]: `, then `scripts/launcher.js`:

1. starts `java -Xms2G -Xmx3G -jar paper.jar --nogui` in the background (log: `logs/local_server.log`),
2. waits until `127.0.0.1:25565` accepts connections (the first start generates the world, about 20–60 s),
3. starts the bot server (`Referee`, N arenas, spectator window) and runs the trainer on `device="xpu"`,
4. on exit (training finished, `Ctrl+C`, or an error) stops the bot server and sends `stop` to Paper so the world saves cleanly.

If something already listens on port 25565 it is reused and left running. `--no-server` skips the local server
(point `server.host`/`server.port` in `config/settings.json` at your own).

## 3. All launch options

| Mode | Windows | Linux/WSL | In-game chat |
|------|---------|-----------|--------------|
| **Train (curriculum, N arenas, local server)** | `scripts\train.bat [--arenas N]` | `scripts/train.sh [--arenas N]` | `!bot train [stage]` |
| Shortcut for 20 arenas | `scripts\train_20x.bat` | `scripts/train_20x.sh` | |
| **A — Mannequin target training** | `scripts\train_mannequin.bat [stand\|strafe\|jump]` | `scripts/train_mannequin.sh` | `!bot mannequin [stand\|strafe\|jump]` |
| **C — Real match (`DriftAI`, one bot)** | `scripts\play.bat` | `scripts/play.sh` | `!bot skill <1-10>`, `!bot stop` |
| Pause cleanly | `Ctrl+C` | `Ctrl+C` | `!bot stop` |
| Switch viewed arena | | | `!bot watch <1..N>` (or click the HUD buttons) |
| Change arena count live | | | `!bot arenas <N>` |

`train.bat` / `train.sh` / `train_mannequin.bat` without `--arenas` ask `Enter number of parallel arenas [default 20]: ` (Enter keeps the
`parallel_arenas` default from `config/settings.json`). Extra flags pass through to `python -m rl.train`
(`--stage scripted_pvp_bot`, `--no-curriculum`, `--no-resume`, `--mode selfplay`).

### How many arenas?

| Arenas | Use it for |
|--------|-----------|
| `1` | debugging, watching one fight |
| `4–8` | light testing and laptops (in-process `DummyVecEnv`) |
| `16–24` | fast training (`SubprocVecEnv` worker processes) |
| `29` | the most the default local server allows (`max-players=60` = 2 bots per arena + Referee; 3 GB heap is also tight) |
| `32+` | needs `max-players` raised in `scripts/setup_local_server.js`, more `-Xmx` in `config/settings.json → local_server.java_args`, and plenty of RAM |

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

### Mode C — play against DriftAI (`scripts\play.bat`)

```
Where should DriftAI play?
  [1] Singleplayer World (Open to LAN)
  [2] Multiplayer Server
```

* **[1] Singleplayer:** in your world press `Esc → Open to LAN → Start LAN World`, read the port from the chat message
  (e.g. `55916`) and type it. `DriftAI` connects to `127.0.0.1:<port>` (LAN worlds accept offline accounts).
* **[2] Multiplayer:** type `host:port` (port defaults to 25565). You are then asked whether to log in with a Microsoft
  account (the `--microsoft` flag, for `online-mode=true` servers): a device-code prompt appears in the terminal.
  The login token cache is managed by the auth library, nothing of the model or its play is stored.
* Skip the menu with flags: `play.bat --lan 55916`, `play.bat --server mc.example.com:25565 [--microsoft]`.

Exactly **one** bot joins. Strict inference only: `deterministic=True`, learning is never called, the rollout buffer is
dropped, nothing is stored and nothing is written to disk. There is no `Referee` on someone else's server, so no arenas,
teleports or kit commands: DriftAI uses the swords/axes/mace/wind charges/golden apples it finds in its hotbar (give
it some, e.g. `/give DriftAI iron_sword` with cheats on), and duels the nearest other player. Type `!bot skill <1-10>`,
`!bot stop`, `!bot status` in chat to adjust it: the slider only post-processes actions in memory (reaction delay up to
300 ms and aim smoothing; 10 = full strength) and never alters the saved model. Train first, otherwise `play` reports
that no model exists in `models/`.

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
scripts/    setup / train / train_20x / train_mannequin / play (.bat .sh), setup.ps1, launcher.js, setup_local_server.js
local_server/  generated Paper server (git-ignored)
tests/      offline unit tests (npm test)
```

## Tests

`npm test` validates the JSON configs, syntax-checks all JavaScript and Python and runs offline unit tests (rewards,
checkpoint cap, batch sizing for any N, curriculum promotion, skill slider, numpy opponent, geometry/action decoding,
kit commands, HUD flashes). It never starts Minecraft, a server or a GPU job.

## Troubleshooting

* **`XPU NOT available`** – update the Intel Arc graphics driver, use a supported Python (3.10–3.12), re-run setup.
* **`java` not found / server exits early** – install Java 21+; see `logs/local_server.log`.
* **Port 25565 busy** – another server is running; it is reused. Stop it or change `server.port` and re-run setup.
* **Bots kicked for spamming / nothing gets built** – `local_server/ops.json` lost the `Referee`; re-run `scripts/setup`.
* **Joins time out** – re-run setup (restores `connection-throttle: -1`, `max-players=60`: 2 fighters per arena + Referee, so up to 29 arenas).
* **`play`: "The bot server stopped"** – the LAN port is stale (re-open the world to LAN) or the server is unreachable.
* **Blank spectator page** – the watched bot must be connected; try `!bot watch 1`. If no viewer can attach, a HUD-only page is served on port 3001.
* **Old checkpoint ignored** – the observation/action layout changed (frame stack, kit); training starts a fresh model and the old files are pruned by the cap.

> Status: syntax, offline unit tests, a real PaperMC 1.21.11 server (download, launch, readiness wait, clean stop, Referee
> op, arena build, bots joining) and DriftAI inference play over `--lan` have been verified on Linux/CPU. The Windows
> `.bat` scripts and Intel Arc (`xpu`) have not been run on real hardware yet, so expect to tune `episode.step_ms`, aim
> tolerances and arena settings on first run.
