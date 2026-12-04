# DRIFTPVP-RL-Bot: human-like Minecraft 1.21.11 PvP AI, trained 100 % locally on an Intel Arc laptop

## Quick Start

1. Download and unzip the project, then double-click **`START.bat`**. The first run installs everything (a few minutes).
2. Your browser opens **http://localhost:3001**. Pick **TRAIN MY BOT**, **FIGHT THE BOT** or **CONTROL MY SCREEN**.
3. Keep the black window open while you play; press **Ctrl+C** there to save and stop everything.

Rocket-League-style (RLGym / RLViser) reinforcement learning for Minecraft PvP:

* **Team A vs Team B in any number of parallel arenas.** Each arena can be 1v1 up to 10v10 (`team_size`). All learner
  bots of all arenas are stepped in **one batched request per 50 ms tick**, so the policy runs on a single
  `[total_bots, obs]` tensor on the **Intel Arc iGPU** (`device="xpu"`, `float32`).
* **Human-like aim and movement.** Predictive aim features, mouse acceleration, snap clamping and sensitivity-GCD
  quantisation; W-tap/S-tap, sprint-crits, jump-resets, hit-selecting and A/D strafe switching are detected and rewarded.
* **1.21.11 utility kit, no Mace.** Sword, Axe+Shield and Full Utility presets: shield + auto-axe stun, wind charges,
  ender pearls, cobwebs, smart healing (golden apples / splash potions), bow/crossbow beyond 4.5 blocks.
* **RLViser-style wireframe dashboard** on `http://<LAN-IP>:3001`. It is a line-only Three.js scene that works on a
  phone, with a live reward editor and control buttons.
* **Interactive terminal with safe Ctrl+C.** Type `save`, `pause`, `duel`, `kit axe`, `team 2`... The first Ctrl+C
  saves `models/latest.zip` and stops the server cleanly; a second Ctrl+C forces the exit.
* **Self-play with memory.** Two older policy snapshots stay in RAM; 20 % of the arenas spar against them, so the bot
  does not forget how to beat its past selves.
* **Strict disk cap:** at most **2 checkpoints and 10 MB** in `models/`. Rollouts live in RAM only.
* **Fully local.** Setup downloads PaperMC 1.21.11 into `local_server/`; `train.bat` starts it, trains, then stops it.
* **Beginner layer.** `START.bat` opens a 3-card welcome wizard, a plain-English error banner, a one-click **Share
  Online** link (spectators + Host PIN), an offline copy of Three.js, and a ready-made starter brain.

```
 local_server/paper.jar  127.0.0.1:25565 (started / stopped by scripts/launcher.js)
        ▲ packets
 Node.js bot/   Referee (op, TeamA red / TeamB blue, friendlyFire off) · N arenas × (team_size Red + team_size Blue)
                Dashboard :3001 (HTTP + API) / :3002 (telemetry WS) · DriftAI play bots
        ▲ ws://127.0.0.1:8765: ONE step_all per 50 ms tick carrying every bot's action and observation
 Python rl/     ArenaVecEnv [N×team_size bots] → reaction-delay buffer → VecFrameStack(4) → PPO on torch.xpu
                Team B in self-play: OpponentPool (latest + 2 RAM snapshots), one batch per tick on the same device
                Terminal (stdin thread + SIGINT) · dashboard / chat commands
```

## Requirements

* Windows 11 with current Intel Arc graphics drivers (Linux/WSL also works via the `.sh` helpers)
* Python 3.10–3.12 and Node.js 18+; **Java 21+** is installed automatically on Windows (winget Temurin 21 JRE)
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
| `server.properties` | `server-port=25565`, `online-mode=false`, `max-players=250`, `level-type=minecraft:flat`, `view-distance=2`, `simulation-distance=4`, `spawn-protection=0`, `generate-structures=false` (+ loopback-only `server-ip`, no mobs, no idle kick) |
| `bukkit.yml` | `connection-throttle: -1` (bots join from one IP) |
| `ops.json` | `Referee` pre-opped at level 4, so no manual `op Referee` |

Everything in `local_server/` except `.gitkeep` is git-ignored. The kit needs 1.21+ items (`wind_charge`, item components);
`server.version: null` in `config/settings.json` lets mineflayer auto-detect, set it if your build needs a pin.

## 2. Train (one click)

```bat
train.bat                                   :: asks for the arena count (default 20)
scripts\train.bat --arenas 8 --team-size 2  :: 8 arenas of 2v2 = 16 learner bots per tick
```

`scripts/launcher.js`:

1. starts `java -Xms2G -Xmx3G -jar paper.jar --nogui` in the background (log: `logs/local_server.log`),
2. waits until `127.0.0.1:25565` accepts connections (the first start generates the world, about 20–60 s),
3. starts the bot server (Referee, arenas, dashboard) and runs the trainer on `device="xpu"`,
4. on exit stops the bot server and sends `stop` to Paper so the world saves cleanly.

The trainer prints the dashboard links, including the phone one:

```
Active Compute Device: Intel Arc iGPU (xpu)
20 arena(s) x 1v1 -> one [20, 172] tensor per 50 ms tick on Intel Arc iGPU (xpu); rollout 10240 steps, batch_size 1024; reaction delay 1 tick(s)
Dashboard: http://localhost:3001  |  iPhone/phone on the same Wi-Fi: http://192.168.1.23:3001
GPU: Intel Arc iGPU (xpu) | Arenas: 20/20 | Team: 1v1 | Mode: strafing_dummy | Steps/s: 380 | Reward: +3.21 | Hit: 41.2% | Win: 55.0% | Elo: 1043
```

| Flag (`train.bat` / `python -m rl.train`) | Meaning |
|---|---|
| `--arenas N` | parallel arenas, any N ≥ 1 (default `parallel_arenas` = 20) |
| `--team-size K` | bots per team, 1–10 (default `team_size` = 1) |
| `--kit sword\|axe\|utility` | kit preset (default `kit.preset` = utility) |
| `--mode train\|mannequin\|selfplay`, `--variant stand\|strafe\|jump` | fixed stages |
| `--stage <stage>`, `--no-curriculum`, `--no-resume` | curriculum start / pin / fresh model |

`train_mannequin.bat [stand|strafe|jump]` trains against dummies only. `--no-server` skips the local server.

### Terminal commands (type while it trains)

| Command | Effect |
|---|---|
| `save [tag]` | writes `models/latest.zip`, or `models/driftai_<tag>.zip` with a tag (cap: 2 files / 10 MB, the oldest tag is pruned) |
| `pause` / `resume` | holds training; every bot's keys are released while paused |
| `duel` / `train` | `deterministic=True` evaluation (nothing learned) / back to stochastic training |
| `watch N` | the dashboard follows arena N |
| `kit sword\|axe\|utility` | preset from the next round |
| `team K` | saves, rebuilds every arena as KvK and resumes from `latest.zip` |
| `status` | stage, steps, Elo, win rate, opponent pool, disk usage |
| `quit` / **Ctrl+C** | finish the current step → `release_all_inputs` → save `models/latest.zip` → stop Paper → exit |
| **Ctrl+C twice** | immediate `os._exit(1)` (the launcher still stops the servers; a third Ctrl+C kills them) |

The same commands are available from the dashboard buttons and in-game chat (`!bot save`, `!bot team 2`, …, plus
`!bot skill <1-10>`, `!bot arenas <N>`, `!bot mannequin [variant]`, `!bot status`). Paper and the bot server run
detached (no console window, no Ctrl+C), so only Python sees the first Ctrl+C and can save before anything stops.

## 3. The dashboard (`http://localhost:3001`, phone: `http://<LAN-IP>:3001`)

An RLViser-style **wireframe** view of the watched arena. There is no prismarine-viewer and no `canvas` package: the
browser draws only lines with Three.js `0.187.0`, bundled in `viewer/vendor/` (`three.module.js`, `three.core.js`,
`OrbitControls.js`), so it works 100 % offline with no CDN. The background is `#090d16` and telemetry arrives at
10 Hz over the same-origin WebSocket `/ws` (port 3002 serves the same frames).

### Welcome wizard (`START.bat`)

`START.bat` starts the local server, the bot server and `rl/hub.py`, then opens the dashboard as soon as it answers.
While nothing is running, three cards are shown:

| Card | What one click does |
|---|---|
| **TRAIN MY BOT** | Parallel self-play training (`parallel_arenas` arenas). It saves to `models/latest.zip` as usual. |
| **FIGHT THE BOT** | One form: **Server IP** (default `127.0.0.1:25565`, the bundled server), **Team Size** 1v1–10v10, **Kit** Sword / Axe+Shield / Full Utility, then **JOIN & FIGHT**. |
| **CONTROL MY SCREEN** | A 3-step guide, then **START SCREEN CONTROL**. DriftAI plays through *your* Minecraft window with your keyboard and mouse. **F8 = emergency stop.** |

**Stop & Menu** returns to the cards; training saves first. Connection and kick errors are shown in a **Plain-English
Error Translator** banner, for example: "This server needs real Microsoft accounts (online mode)", "Nothing is
answering at that address", "The server is full", "Minecraft version mismatch". The raw message stays visible under
each translation.

**Screen control (Windows only).**
* **How it works:** an invisible helper bot, `DriftEyes`, joins the same world in spectator mode and reports your
  position, aim and nearest opponent. The policy's actions become real `SendInput` key presses and mouse moves:
  W/A/S/D, Space, Ctrl sprint, left click, right-click shield, and hotbar 1/2 for sword/axe. Utility items are not used.
* **Safety:** input starts after a 5 s countdown. It pauses whenever the focused window is not Minecraft, and F8
  releases every key at once. It can only be started from the PC itself (`localhost`).
* **Sensitivity:** mouse speed assumes Minecraft sensitivity 100 % (`screen.mc_sensitivity: 0.5`).

### Share Online + Host PIN

The **Share Online** button runs `cloudflared tunnel --url http://localhost:3001`. If cloudflared is missing, it is
installed once with `winget install --id Cloudflare.cloudflared -e`. The panel then shows the
`https://….trycloudflare.com` link with a **Copy Link** button.

* **Remote visitors** (tunnel traffic, recognised by Cloudflare's headers and the trycloudflare host) are read-only
  **spectators**.
* **The Host PIN** is a random 4-digit code, printed in the START.bat window at each start and shown only to you.
  Visitors who enter it get control, but cannot start screen control or turn sharing on or off.
* **This PC and devices on your home Wi-Fi** keep full control without a PIN.
* **Protections:** wrong PINs are rate-limited (5 per visitor per minute, 30 overall per 15 minutes), and POSTs must be
  same-origin JSON.

* **Arena:** `EdgesGeometry` cage and floor grid.
* **Players:** 0.6 × 1.8 × 0.6 hitboxes (Team A `#ff4757`, Team B `#38bdf8`, flashing `#ffffff` when hurt), a head
  box that shows where the bot is looking, and a held-item badge.
* **Aim overlays:** 3.0-block reach ring, eye-level (Y+1.62) look ray that turns `#2ed573` when it is on the enemy
  hitbox, and velocity arrows.
* **HUD:** Elo / stage / win rate / steps-per-second, team HP bars and floating reward flashes (`+1.5 SPRINT CRIT`…).
* **Camera:** orbit / pinch-zoom (touch works), presets **Follow / Side / Top**, the arena selector and layer toggles.
* **Rewards & Controls drawer:** Save Checkpoint, Pause/Resume, Duel/Train, Kit preset, Team size 1v1/2v2/3v3/5v5
  (`POST /api/command`), plus the **live reward editor**: every weight as a slider + number. `POST /api/rewards`
  validates and saves `config/rewards.json` atomically (temp file + rename); the trainer picks the change up at the
  next rollout.

API: `GET /api/state`, `GET/POST /api/rewards`, `POST /api/command {cmd, arg}`, `POST /api/watch {arena}`,
`POST /api/start {mode: train|fight|screen}`, `POST /api/stop`, `POST /api/share/start|stop`, `POST /api/auth {pin}`. The dashboard
listens on `0.0.0.0` so a phone on the same Wi-Fi can open it (set `viewer.host` to `127.0.0.1` to keep it local;
Windows may ask to allow Node.js through the firewall).

## 4. Teams

The Referee creates `TeamA` (red) and `TeamB` (blue) with `friendlyFire false`. Bots are named `Red_01`/`Blue_01` in
1v1 arenas and `Red03_1`, `Red03_2`, … in team arenas. Targets are always `entity.team !== self.team` (the nearest
living enemy). The observation carries `nearby_allies / 10` and `nearby_enemies / 10`. A round ends when a whole team
is eliminated (death or ring-out → spectator), on the time limit, or after **20 s without damage** (stalemate
watchdog). Rewards are per bot, plus `kill_win` for every bot of the winning team.

| Arenas × team size | Learner bots per tick | Server players |
|---|---|---|
| 20 × 1v1 | 20 | 41 |
| 10 × 2v2 | 20 | 41 |
| 6 × 3v3 | 18 | 37 |
| 4 × 5v5 | 20 | 41 |

The local server allows `max-players=250` (re-run setup on an older install); the trainer warns when
`arenas × 2 × team_size + 1` would exceed it. Each bot is a full client, so RAM and CPU, not the GPU, set the
practical limit (≈ 40–60 bots on a laptop).

## 5. Human aim, mechanics and abilities

**Observation (43 values per tick, 4 ticks stacked, delayed by `reaction_delay_ticks`, default 1 = 50 ms):**

* **Aim:** `yaw_err`, `pitch_err`, line-of-sight angular velocity `d_yaw` / `d_pitch`, target velocity (forward / right
  / vertical relative to the bot), distance, and `ray_on_hitbox` (eye ray vs the 0.6 × 1.8 box + 0.1 margin).
* **Self, target, kit and arena state:** HP, ground / sprint / hurt, attack cooldown, fall distance, webs, blocking,
  shield cooldowns, item readiness, edge distance, allies / enemies nearby.

**Actions:** 9 discrete heads: W/S, A/D, jump, sprint, attack, yaw delta (9 bins up to ±30°), pitch delta, shield, and
item (keep, sword, axe, bow, wind charge, pearl, cobweb, golden apple, healing potion, buff potion).

**`"humanize_aim": true`** passes every look through:

* **Mouse acceleration:** speed eases toward the request (factor 0.55).
* **Snap clamp:** at most 35° yaw / 25° pitch per tick.
* **GCD quantisation:** vanilla `f³ × 1.2` degree steps with `f = sens × 0.6 + 0.2`. The remainder is carried over, so
  slow tracking still works and the rotations look like a real mouse.

**Mechanics** (`bot/mechanics.js`, unit-tested):

| Technique | Detected when | Reward |
|---|---|---|
| Sprint-crit | falling crit (sprint released, as vanilla requires) within 600 ms of sprinting | `sprint_crit_bonus` |
| W-tap / S-tap | W released or S tapped after a sprint hit, then the next sprint hit within 1.2 s | `w_tap_combo_bonus` |
| Jump-reset | jump on the ground within 2 ticks of taking a hit | `jump_reset_bonus` |
| Hit-select | no swing for 250 ms while the enemy whiffs, then a hit within 600 ms | `hit_select_bonus` |
| A/D strafe switch | direction change near an enemy after holding a side ≥ 150 ms | `strafe_switch_bonus` |

**Kit presets** (`kit sword|axe|utility`; iron armor in all):

* **Sword:** iron sword only.
* **Axe+Shield:** sword and axe, shield in the offhand.
* **Full Utility:** the default; adds a bow and 32 arrows, 16 wind charges, 4 ender pearls, 8 cobwebs, 6 golden apples,
  3 healing II splash potions, and a strength or swiftness splash.

Abilities:

* **Shield + auto-axe:** attacking a blocking target switches to the axe and disables the shield for 5 s.
* **Wind charge:** rewarded when it closes a gap of more than 5 blocks, escapes while low, or launches a nearby enemy.
* **Ender pearl:** rewarded for chasing down a low-HP enemy or escaping while low.
* **Cobweb:** placed at the target's feet; rewarded when they get trapped.
* **Smart healing:** apples / splash potions below 12 HP and away from the enemy earn `smart_heal_bonus`; healing at
  ≥ 18 HP is penalised.
* **Bow / crossbow:** used beyond 4.5 blocks.

## 6. Curriculum and self-play

| Stage | Team B |
|---|---|
| `standing_dummy` | motionless mannequins |
| `strafing_dummy` | strafing mannequins |
| `scripted_pvp_bot` | scripted fighters (strafing, W-taps, blocks, low-HP apples) |
| `parallel_selfplay` | the policy itself: frozen latest snapshot in 80 % of arenas, 2 older snapshots in 20 % |

Promotion needs a rolling win rate **above 75 %** over at least 100 decisive rounds. Opponent snapshots refresh every
`opponent_pool.update_steps` and stay in RAM only. Stage and Elo are kept in `models/meta.json`.

## 7. Rewards: `config/rewards.json` (edit live in the dashboard)

| Key | Default | | Key | Default |
|---|---|---|---|---|
| `hit_landed` | +1.0 | | `smart_heal_bonus` | +1.0 |
| `sprint_crit_bonus` | +1.5 | | `wasted_heal_penalty` | −0.5 |
| `w_tap_combo_bonus` | +0.7 | | `outnumbered_retreat_bonus` | +0.4 |
| `jump_reset_bonus` | +0.6 | | `kill_win` | +10.0 |
| `shield_disable_bonus` | +1.4 | | `death_loss` | −10.0 |
| `wind_charge_play_bonus` | +0.8 | | `damage_taken` | −0.8 |
| `ring_out_penalty` | −5.0 | | | |

Shaping extras:

* Technique bonuses: `hit_select_bonus` +0.5, `strafe_switch_bonus` +0.05, `shield_block_bonus` +0.3,
  `pearl_play_bonus` +0.5, `cobweb_trap_bonus` +0.6, `bow_hit_bonus` +0.6.
* `missed_swing` −0.1.
* +0.02 per tick at 2.5–3.0 blocks while facing the target; −0.02 per tick facing more than 45° away.

`bot/rewards.js` and `rl/rewards.py` share the same keys (a test checks it). The trainer re-reads the file when it
changes (between rollouts); a half-written or invalid file is ignored and the previous weights stay.

## 8. Disk cap: `config/settings.json → storage`

* `models/latest.zip` (autosave every `checkpoint_every_steps`, `team K` restarts, and quit / Ctrl+C) plus at most one
  tagged `driftai_<tag>.zip`. That is **`max_checkpoints: 2`** files and **`max_total_mb: 10`**; the oldest tag is
  deleted first and `latest.zip` never is. A checkpoint (256×256 MLP + optimizer state) is about 2.7 MB.
* Writes are atomic (temp file + rename). Rollout buffers, opponent snapshots and telemetry stay in RAM; nothing
  else is logged to disk except the server / bot logs in `logs/`.
* **Starter brain:** `models/starter_pro.zip` (about 0.9 MB) ships with the project. It holds weights only, with an
  empty optimizer state. `train.py` and `play.py` load the newest checkpoint automatically, in this order: `latest.zip`,
  then a tagged save, then `starter_pro.zip`. The starter counts toward the 2-file / 10 MB cap and is the first file
  pruned once you have saves of your own.
  * **How it was built:** `python -m rl.starter` (default 2,500 steps on 4 standing-dummy arenas), run inside
    `node scripts/launcher.js --local-server --bot "--arenas 4 --mode idle" -- …`.
  * **Limits:** 2,500 steps is a *warm-up*, not a trained fighter. It had not started landing hits yet; real skill
    comes from **TRAIN MY BOT**.

## 9. Play: `play.bat`

```
Where should DriftAI play?            Match format:
  [1] Singleplayer World (Open to LAN)   [1] 1v1  [2] 2v2  [3] 3v3  [4] Custom NvN
  [2] Multiplayer Server
```

* **Bots:** 1–10 `DriftAI` bots (`DriftAI`, `DriftAI_2`, …) join as one team and are driven by one batched policy call
  per tick. On servers with scoreboard teams, players on the bots' team are allies; everyone else is a target.
* **Inference only:** `deterministic=True` by default (`train` switches to stochastic sampling, `duel` back). Nothing
  is learned or written to disk, and Ctrl+C releases every input before disconnecting.
* **Items:** there is no Referee on someone else's server, so the bots use whatever kit items are in their hotbar
  (give them some with cheats on).
* **Chat:** `!bot skill <1-10>` adds reaction delay / aim smoothing in memory only.
* **Flags:** `play.bat --lan 55916 --bots 2`, or `play.bat --server mc.example.com:25565 --bots 3 [--microsoft]`.

## Project layout

```
bot/      Node: referee (TeamA/TeamB), manager (arenas, commands), arena (rounds, eliminations, stalemate), agent
          (aim, mechanics, abilities, observations), aim.js, mechanics.js, kit.js, rewards.js, viewer.js, bridge, play
          + access.js (Host PIN / spectators), share.js (cloudflared tunnel), screen.js (DriftEyes observer)
viewer/   dashboard frontend: index.html, style.css, app.js (Three.js wireframe + wizard), errors.js (error translator),
          vendor/ (three@0.187.0, offline)
rl/       Python: env (batched VecEnv), delay, opponent pool, train, terminal, checkpoints, rewards, curriculum, play,
          hub (START.bat), screen (SendInput + F8), starter (starter_pro.zip builder)
config/   settings.json, rewards.json
models/   starter_pro.zip (shipped warm-up brain); your latest.zip / driftai_<tag>.zip appear here
START.bat one double-click entry point (scripts/start.bat; Linux/macOS: scripts/start.sh)
scripts/  setup / train / train_mannequin / play / start (.bat .sh), launcher.js, setup_local_server.js, run_tests.js
tests/    offline tests (npm test)
```

## Tests

`npm test` validates the JSON configs, syntax-checks every JavaScript / Python file and runs the offline tests. It never
starts Minecraft or a GPU job. Covered:

* **Observations and actions:** observation layout, eye-ray vs hitbox, action decoding.
* **Aim and mechanics:** GCD / acceleration / clamp, and every mechanic detector.
* **Kits:** presets, no Mace.
* **Rewards:** required values, Node/Python/JSON parity, validation and atomic save.
* **Dashboard:** frontend checks (offline Three.js, wizard markup) and a live API test on free ports, including
  spectator / PIN / CSRF / DNS-rebinding rules and the wizard's start / stop requests.
* **Beginner layer:** Host PIN rate limits, the Share Online tunnel (fake cloudflared + winget), the error translator,
  kick-reason parsing, screen-control observer features, and the screen controller against a fake keyboard/mouse
  (countdown, focus loss, F8, mouse direction and sensitivity). A screen-mode inference loop and the starter brain
  (< 2 MB, loads) are tested too.
* **Commands:** command routing and terminal parsing, Ctrl+C staging.
* **Training internals:** the 2-file / 10 MB cap, reaction delay, opponent pool and the batched env.
* **End to end:** a full train → duel → pause → save → 1v1→2v2 restart → quit run against a fake bot server.

## Troubleshooting

* **`XPU NOT available`:** update the Intel Arc graphics driver, use Python 3.10–3.12, re-run setup.
* **`java` not found / server exits early:** install Java 21+; see `logs/local_server.log`.
* **Joins time out or players are refused:** too many bots for `max-players`; use fewer arenas or a smaller team size,
  or re-run setup (`max-players=250`, `connection-throttle: -1`).
* **Dashboard not reachable from the phone:** same Wi-Fi, allow Node.js in the Windows firewall, use the printed LAN URL.
* **Browser did not open:** go to http://localhost:3001 yourself (START.bat waits up to ~2 minutes for the dashboard).
* **Share Online fails:** check the internet connection, or install cloudflared manually
  (`winget install --id Cloudflare.cloudflared -e`) and click the button again.
* **Screen control does nothing:** click into the Minecraft window (input only goes to a window titled "Minecraft"),
  type your exact in-game name, and use Minecraft sensitivity 100 %. Run Minecraft windowed or borderless.
* **Old checkpoint ignored:** the observation/action layout changed (43 values, 9 heads). Training starts a fresh model;
  the cap prunes the old files.
* **Gamerules:** 1.21.11 uses snake_case game rules (`immediate_respawn`, `keep_inventory`, `advance_time`,
  `spawn_mobs`, …); the referee already uses them.

> **Tested:**
> * Offline: `npm test`.
> * Real Linux/CPU run against PaperMC 1.21.11: two arenas training as 1v1, then switched to 2v2 from the dashboard;
>   every dashboard command; the live reward editor; Ctrl+C saving `latest.zip` and stopping Paper cleanly; play
>   mode with 2 DriftAI bots against a test client.
>
> * `models/starter_pro.zip` was built here with the real 2,500-step warm-up against PaperMC 1.21.11 (CPU).
>
> **Not tested yet:** the Windows `.bat` scripts (including `START.bat`), Intel Arc (`xpu`), screen control's real
> keyboard/mouse input, and a real cloudflared tunnel. All of these need real Windows hardware and internet access, and
> are covered here only by offline tests with fakes. The new wizard flows have not been run against a live server yet.
> Expect to tune `episode.step_ms`, the aim settings and reward weights on the first run.
