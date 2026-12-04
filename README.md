# DRIFTPVP-RL-Bot

**A human-like Minecraft 1.21.11 PvP AI that you train yourself, 100 % locally, on an Intel Arc laptop.**

DRIFTPVP-RL-Bot does reinforcement learning for Minecraft PvP in the style of RLGym and RLViser:

* **The bots:** mineflayer bots fight in many parallel arenas.
* **The brain:** a Stable-Baselines3 PPO network learns from all of them at once on the Intel Arc iGPU (`device="xpu"`, `float32`).
* **The dashboard:** a wireframe dashboard in your browser shows every hitbox, reach ring, aim ray and keystroke live.

* **Pro PvP, no Mace.** The bot learns these techniques:
  * **Aim and timing:** predictive aim with a human mouse model (GCD `f³ × 1.2`, acceleration, snap clamp, 1-tick reaction delay), and the 1.9+ attack cooldown (it swings at **≥ 88 %**; spam-clicking and air swings are penalised).
  * **Melee and movement:** sprint-crits (`vy < −0.08`), W-tap / S-tap, jump-resets, hit-selecting and A/D strafing.
  * **Items and healing:** axe shield-stuns, wind charges, cobwebs, ender pearls, bow / crossbow, and smart healing (below 12 HP; healing at 18 HP or more is wasted and penalised).
* **Teams.** TeamA vs TeamB with `friendlyFire false`, from 1v1 up to 10v10. Every bot in every arena goes through the network in **one batched call per 50 ms tick**.
* **Tiny on disk.** At most **2 checkpoints / 10 MB** in `models/`. Rollouts and the opponent pool (2 snapshots) live in RAM only.
* **Works offline.** It bundles PaperMC 1.21.11 (downloaded on first run) and Three.js. No CDN and no cloud are needed.

> DRIFTPVP-RL-Bot is not affiliated with Mojang Studios or Microsoft. Use it at your own risk: see [License & disclaimer](#6-license-non-affiliation-and-disclaimer).

---

## 1. Quick Start and setup

**You need:**

| | Version | Notes |
|---|---|---|
| Windows 10/11 | with a current **Intel Arc** graphics driver | Other GPUs or no GPU: training falls back to the CPU (slower). Linux/macOS: use the `scripts/*.sh` helpers. |
| **Python** | **3.10 – 3.14** | Tick "Add python.exe to PATH" in the installer. |
| **Node.js** | **18 or newer** (LTS recommended) | Tested here with Node.js 22. Newer versions such as v26 should work but were not tested. |
| **Java 21** | installed **automatically** | On the first run START.bat installs Temurin 21 with `winget` if `java` is missing. |
| Minecraft Java 1.21.11 | to watch or fight the bot in-game | Not needed for training. |

**Three steps:**

1. Download the ZIP (GitHub → **Code → Download ZIP**), unzip it, and double-click **`START.bat`**.
   The first run installs everything by itself, which takes a few minutes:
   * Java 21, if it is missing.
   * `.venv` with PyTorch XPU (`--index-url https://download.pytorch.org/whl/xpu`), `stable-baselines3`, `gymnasium` and `websockets`.
   * The Node packages.
   * The local PaperMC 1.21.11 server in `local_server/`.
2. Your browser opens **http://localhost:3001** by itself, and three big cards appear:
   **1. Start Learning Cycle**, **2. Fight Bot (1v1 / Team Battle)** and **3. Control My Screen [F8 Stop]**.
3. Keep the black START.bat window open. Press **Ctrl+C** in that window to save the brain and stop everything cleanly.

The status badges at the top of the dashboard show:
* **GPU:** `Intel Arc XPU`, or `CPU (fallback)` if the XPU is not available.
* **Stage:** the current learning-cycle stage.
* **Elo**
* **Steps/sec**

If anything goes wrong, a red banner explains it in plain English, for example "This server needs real Microsoft accounts" or "Nothing is answering at that address", and shows the raw error underneath.

**Other entry points:**
* `train.bat`, `train_mannequin.bat` and `play.bat` (terminal-only shortcuts).
* `scripts\setup.bat` (re-run setup).
* `scripts/start.sh` (Linux/macOS).

A small warm-up brain, `models/starter_pro.zip` (≈ 0.9 MB), ships with the project, so **Fight Bot** works right away. Be warned: it is only a 2,500-step warm-up and does not land hits yet. Real skill comes from the learning cycle.

---

## 2. The learning cycle and the dashboard

### The 6-stage curriculum

Click **1. Start Learning Cycle**. DriftAI trains in parallel arenas (default 20) and climbs these stages automatically. It moves to the next stage when its rolling win rate is **above 75 % over at least 100 rounds**. It resumes at the stage it reached last time; stage and Elo are kept in `models/meta.json`.

| # | Stage | Opponent | What the bot learns |
|---|---|---|---|
| 1 | `standing_dummy` | motionless mannequin | aim tracking, reach, timing a charged hit |
| 2 | `strafing_dummy` | mannequin strafing A/D | tracking a moving target with predictive aim |
| 3 | `jump_dummy` | mannequin jumping and strafing | vertical aim, crit timing |
| 4 | `scripted_pvp_bot` | rule-based fighter (strafes, W-taps, blocks, eats apples) | trading hits, shields, healing |
| 5 | `parallel_selfplay` | itself, 1v1 (latest snapshot, plus 2 older ones in 20 % of arenas) | real PvP against an equal |
| 6 | `team_selfplay` | itself, **TeamA vs TeamB** (2v2 or larger) | allies, focus fire, retreating when outnumbered |

When stage 6 starts, the arenas are rebuilt automatically as 2v2 (`curriculum.team_stage_size`) and the same brain carries on.

### Reading the wireframe

The view is in the style of RLViser: a `#090d16` background, thin lines and no block textures.

* **Boxes:** each player is a **0.6 × 1.8 × 0.6 hitbox**. **TeamA is red `#ff4757`**, **TeamB is blue `#38bdf8`**, and a box **flashes white** when that player takes damage. The small cube on top is the head; it shows where the bot looks.
* **Rings:** the circle around each player is the **3.0-block reach**.
* **Aim ray:** the line from eye level (Y + 1.62) turns **green `#2ed573`** when it is locked on an enemy hitbox.
* **Arrows:** they show velocity (where each player is moving).
* **Floating text:** reward events such as `+1.5 SPRINT CRIT`, `-0.3 EARLY SWING` or `+0.6 JUMP RESET`.
* **Keystrokes panel** (bottom right): live **W A S D SPRINT JUMP LMB RMB** of the followed fighter. In screen-control mode it shows your own keyboard.
* **Camera:** **Follow**, **Side** or **Top** (drag to orbit, pinch to zoom). The **arena selector 01 … N** at the top picks the arena you watch. The layer toggles hide or show the cage, grid, hitboxes, rings, rays, arrows and labels.
* **HP bars:** shown per team, with a thin attack-cooldown bar under each.

### Brain & Rewards drawer (right side)

* **Controls:** Save Checkpoint, Pause/Resume, Duel/Train, kit (Sword / Axe+Shield / Full Utility) and team size.
* **Presets:** three one-click presets:
  * **Balanced Pro:** the defaults.
  * **Aggressive Combo:** bigger rewards for hits, crits and combos.
  * **Smart Tactical:** hit-selecting, shields, traps and well-timed healing.
* **Sliders:** every reward has a slider with a plain-English name, such as "Spam-clicking (swing before 88% attack cooldown)". Green rows are behaviour the bot wants more of; red rows are behaviour it avoids.
* **Saving:** changes are written atomically to `config/rewards.json` (`POST /api/rewards`). The trainer hot-reloads them at the next rollout, with no restart.

### Save, pause, duel and Ctrl+C

The same commands work three ways: typed in the black window, as dashboard buttons, or in Minecraft chat as `!bot <command>`.

| Command | Effect |
|---|---|
| `save [tag]` | writes `models/latest.zip` (or `models/driftai_<tag>.zip`). Max 2 files / 10 MB; the oldest tag is pruned first. |
| `pause` / `resume` | holds training; every bot releases all keys |
| `duel` / `train` | `deterministic=True` evaluation (learns nothing) / back to training |
| `watch N`, `kit sword\|axe\|utility`, `team K`, `status` | arena to watch, kit preset, KvK rebuild, full status |
| **Ctrl+C** (once) | finishes the step, releases all keys, saves `latest.zip`, stops Paper cleanly |
| **Ctrl+C** (twice) | forces the exit (the launcher still stops the servers) |

**Stop & Menu** on the dashboard goes back to the three cards; training saves first.

---

## 3. Playing in Singleplayer / Survival (Open to LAN)

1. In Minecraft Java **1.21.11**, open your Singleplayer world, which can be Survival.
2. Press **Esc → Open to LAN**. Turn **Allow Cheats: ON** (needed to give the bot items), then press **Start LAN World**.
3. Note the **port** from the chat message, for example `Local game hosted on port 55916`.
4. Start DriftAI against that port, either way:
   * **Dashboard:** click **2. Fight Bot** and enter the Server IP **`127.0.0.1:55916`**. Pick **1v1**, tick **Microsoft login**, and press **JOIN & FIGHT**.
   * **Terminal:** run `play.bat --lan 55916 --bots 1 --microsoft`, or run `play.bat` with no arguments and answer the menu.
5. **About accounts:** vanilla LAN worlds **check Minecraft accounts** (online mode), just like public servers. So the bot needs **its own** Minecraft Java account, separate from yours, signed in with Microsoft. On the first join the dashboard banner shows `Microsoft login: open https://microsoft.com/link and enter code XXXX`. Open that page, type the code and sign in with the bot's account. The login is remembered on your PC.
   * One account = one bot. Without a second account, use the bundled offline server instead (`127.0.0.1:25565`, any number of bots, no accounts), or a LAN mod that turns online mode off.
6. **Equip the bot.** It uses whatever is in its hotbar. Hotbar layout: 1 sword, 2 axe, 3 bow, 4 wind charges, 5 pearls, 6 cobwebs, 7 golden apples, 8 healing potions, 9 buff potion; shield in the off-hand. For example (replace `BotName` with the bot account's name):
   ```
   /give BotName minecraft:iron_sword
   /give BotName minecraft:iron_axe
   /item replace entity BotName weapon.offhand with minecraft:shield
   /give BotName minecraft:golden_apple 6
   ```
7. Fight it. **Stop & Menu** (or Ctrl+C) makes the bot release every key and leave. Play mode never learns and never writes to disk.

**Control My Screen** (Windows only) is the opposite: DriftAI plays through **your own** Minecraft window.
* **How it plays:** it uses real keyboard and mouse input (`SendInput`), with a 5-second countdown. Input only goes to a focused window titled "Minecraft", and **F8 stops it instantly**.
* **Helper bot:** an invisible helper called `DriftEyes` watches the match in spectator mode, so this mode runs on the bundled offline server (`127.0.0.1:25565`) or any server that lets it join.
* **Setup:** set Minecraft mouse sensitivity to 100 %.

---

## 4. Playing on a multiplayer server

**Only use DriftAI on a server you own, or where the owner allows bots.** Most public servers forbid automated clients.

1. **Online mode and bot accounts**
   * If the server has `online-mode=true` (most do), every bot needs its **own** Minecraft account. Use **Microsoft login** in the Fight Bot card, or `play.bat --server host:port --microsoft`, with 1 bot per account.
   * On a server you own you can set `online-mode=false` in `server.properties` instead. Then any number of bots join with offline names (`DriftAI`, `DriftAI_2`, …). Only do this on private or test servers.
2. **Teams.** The bots treat players on their own scoreboard team as allies and everyone else as targets. Set up teams in the server console:
   ```
   /team add TeamA
   /team add TeamB
   /team modify TeamA friendlyFire false
   /team modify TeamB friendlyFire false
   /team modify TeamA color red
   /team modify TeamB color blue
   /team join TeamA DriftAI DriftAI_2
   /team join TeamB YourName FriendName
   ```
3. **Anti-cheat and anti-bot plugins.** Plugins such as **Grim**, **Vulcan** or **AntiBot**-style join filters may flag, kick or block the bots. That behaviour is the plugin doing its job.
   * On **your own** server, exempt the bot accounts with the plugin's own bypass / exemption feature (usually a permission node or an exempt list), and allow several joins from one IP. Check the plugin's documentation for the exact setting.
   * Never try to get around anti-cheat on servers you don't run.
4. **Whitelist:** if the server uses one, run `whitelist add DriftAI` (and `DriftAI_2`, …).
5. **Version:** the bots speak **1.21.11**. Other versions need ViaVersion on the server.

---

## 5. How to edit the code

| Want to change… | Edit | Notes |
|---|---|---|
| **Reward weights** | `config/rewards.json`, or the dashboard sliders | Hot-reloaded at the next rollout. Keys and defaults live in `bot/rewards.js` (with labels and presets) and must match `rl/rewards.py` (a test checks this). |
| **Training, arenas, aim, curriculum, disk cap** | `config/settings.json` | `parallel_arenas`, `team_size`, `humanize_aim`, `reaction_delay_ticks`, `combat.min_attack_cooldown` (0.88), `combat.crit_fall_vy` (−0.08), `curriculum.stages`, `storage.max_checkpoints` (2) / `max_total_mb` (10), `training.*` (PPO). |
| **The dashboard** | `viewer/index.html`, `viewer/style.css`, `viewer/app.js` (Three.js scene), `viewer/errors.js` (plain-English errors) | Served by `bot/viewer.js` on :3001. Three.js r187 is vendored in `viewer/vendor/`. |
| **How a bot fights** | `bot/agent.js` | Applies actions, aim (`bot/aim.js`), mechanics detection (`bot/mechanics.js`), items and abilities, and builds observations (`bot/obs.js`). |
| **The RL environment** | `rl/env.py` | `ArenaVecEnv`: one batched `step_all` per tick, rewards, done handling. Training loop: `rl/train.py`. Curriculum: `rl/curriculum.py`. |
| **Screen control** | `rl/screen_control.py` (Python, `SendInput`, F8) and `bot/screen.js` (DriftEyes observer) | |
| **Kits** | `bot/kit.js` | Sword, Axe+Shield and Full Utility. No Mace by design (a test enforces it). |

**How the parts fit together:**

```
 local_server/paper.jar  127.0.0.1:25565   (PaperMC 1.21.11, started / stopped by scripts/launcher.js)
        ▲ Minecraft protocol
 Node.js  bot/   Referee (TeamA red / TeamB blue, friendlyFire off) · N arenas × (K vs K bots) · dashboard :3001
        ▲ ws://127.0.0.1:8765 - ONE step_all per 50 ms tick with every bot's action and observation
 Python   rl/    ArenaVecEnv [N·K bots] → reaction delay → VecFrameStack(4) → PPO on torch.xpu (float32)
                 self-play opponents: latest policy + 2 RAM snapshots, batched on the same device
```

**Design notes:**
* **Observation:** 43 values per tick, 4 ticks stacked, delayed by `reaction_delay_ticks` (default 1 = 50 ms). Aim features: yaw/pitch error, line-of-sight angular velocity, target velocity in the bot's view frame (forward/right/vertical), distance, and eye-ray-on-hitbox. Also self/target/kit/arena state, plus nearby allies and enemies.
* **Changing the observation layout:** the shipped starter brain depends on it. If you change it, delete `models/*.zip` and train from scratch.
* **Actions:** 9 discrete heads: W/S, A/D, jump, sprint, attack, yaw delta, pitch delta, shield and item.

**Tests:** run **`npm test`**. It validates the configs, syntax-checks every JS/Python file, and runs the offline Node and Python unit tests, including a full fake-server training run. It never starts Minecraft or a GPU job.

**Training flags** (`train.bat` / `python -m rl.train`): `--arenas N`, `--team-size K`, `--kit sword|axe|utility`, `--stage <stage>`, `--no-curriculum`, `--no-resume`, `--mode mannequin --variant stand|strafe|jump`.

**Troubleshooting:**
* **`XPU NOT available`:** update the Intel Arc driver, then re-run `scripts\setup.bat`. Training still works on the CPU.
* **Java / server problems:** see `logs/local_server.log`. Port 25565 may already be in use.
* **Dashboard not reachable from your phone:** use the same Wi-Fi, allow Node.js through the Windows firewall, and open the LAN URL printed in the black window.
* **Share Online:** creates a public `trycloudflare.com` link. Visitors can only watch unless you give them the 4-digit Host PIN.

**What was tested:**
* **Tested:** `npm test` and real Linux/CPU runs against PaperMC 1.21.11.
* **Not tested in this environment:** Windows `.bat` scripts, Intel Arc XPU, real `SendInput`, a real cloudflared tunnel, and Microsoft login. Those are covered only by offline tests with fakes.

---

## 6. License, non-affiliation and disclaimer

**MIT License: Copyright (c) 2026 Jassem (DRIFTPVP).** See [`LICENSE`](LICENSE). You may use, copy, modify, merge, publish and distribute this software, and you are welcome to submit improvements, as long as the copyright notice stays included.

**Non-affiliation.** DRIFTPVP-RL-Bot is an independent project. It is **not affiliated with, endorsed by, sponsored by, or associated with Mojang Studios, Microsoft Corporation**, or any third-party server, server staff or supervisor, or anti-cheat developer. "Minecraft" is a trademark of Mojang Studios / Microsoft.

**Use at your own risk.** This software is for **educational purposes, offline research, and authorized testing on private servers**. The author (**Jassem / DRIFTPVP**) takes zero responsibility for how users deploy this software, and is **not liable for any account bans, server suspensions, IP blocks, or other consequences** resulting from its use. Users assume 100 % responsibility for their own actions, including following the Minecraft EULA and every server's rules.

Third-party parts keep their own licenses: Three.js (MIT, `viewer/vendor/three.LICENSE`), and the npm and PyPI packages listed in `package.json` and `rl/requirements.txt`. PaperMC is downloaded on your PC by the setup script and is not part of this repository.
