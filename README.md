# MC-PvP-RL-Bot

**A human-like Minecraft 1.21.11 PvP AI that you train yourself, 100 % locally, on an Intel Arc laptop, an NVIDIA gaming PC, a Mac or any plain CPU.**

MC-PvP-RL-Bot does reinforcement learning for Minecraft PvP in the style of RLGym and RLViser:

* **The bots:** mineflayer bots fight in many parallel arenas (Node.js).
* **The brain:** a Stable-Baselines3 PPO network learns from all of them at once, in `float32`, on the hardware you pick: Intel Arc iGPU (`device="xpu"`), NVIDIA (`cuda`), Apple / AMD / custom, or the CPU. `Auto` picks the fastest one.
* **The dashboard:** a wireframe view at **http://localhost:3001** shows every fighter as an articulated rig, with reach rings, aim rays, keystrokes and reward sliders.

Pro PvP game sense, **no Mace**:

* **Aim and timing:** predictive aim with a human mouse model (GCD `f³ × 1.2`, acceleration, snap clamp, 1-tick simulated ping), and the 1.9+ attack cooldown: the bot only swings at **≥ 88 %**, and air swings and spam-clicking are penalised.
* **Melee and movement:** sprint-crits (`vy < −0.08`), W-tap / S-tap sprint resets, jump-resets on damage ticks, hit-selecting and A/D strafing.
* **Items and healing:** axe shield-stuns, wind charges, cobwebs, ender pearls, bow / crossbow, and smart golden apple / splash potion healing (below 12 HP; healing at 18 HP or more is penalised).
* **Teams:** `TeamA` vs `TeamB` with `friendlyFire false`, 1v1 up to 10v10, all stepped in **one batched call per 50 ms tick**.
* **Self-contained brains:** every brain is a plain folder `models/<name>/` with `weights.pt`, `metadata.json` and `rewards_snapshot.json`. No `.zip`, no size cap, no folder-count cap. Rollouts and the opponent pool (2 snapshots) stay in RAM.

> MC-PvP-RL-Bot is not affiliated with Mojang Studios or Microsoft. Use it at your own risk: see [section 6](#6-license-non-affiliation-and-disclaimer).

**Repository layout:**
```
START.bat / start.sh  interactive launcher        viewer/   dashboard (index.html, style.css, app.js, vendor/three r187)
update-repository.bat / .sh  one-click updater
bot/        Node: referee, arenas, fighters     rl/       Python: environment, PPO training, device selector, screen control
config/     *.default.json (tracked) + your      models/   your brains (one folder each)
            settings.json / rewards.json
scripts/    setup, launcher, supervisor, updater LICENSE   MIT
```

---

## 1. Quick Start and setup

| You need | Version | Notes |
|---|---|---|
| Windows 10/11 | current graphics driver | Intel Arc, NVIDIA, or none (CPU). Linux / macOS: `scripts/setup.sh`. |
| **Python** | **3.10 – 3.14** | Tick "Add python.exe to PATH" in the installer. |
| **Node.js** | **18 or newer** (LTS recommended) | Tested with Node.js 22. Newer versions such as v26 should work but were not tested. |
| **Java 21** | installed **automatically** | START.bat installs Temurin 21 with `winget` if `java` is missing. |
| Minecraft Java 1.21.11 | to fight the bot yourself | Not needed for training. |

1. Download and unzip the project, then double-click **`START.bat`**. The first run installs everything (a few minutes): Java 21, a `.venv` with the right PyTorch for your GPU, the Node packages, and a local PaperMC 1.21.11 server in `local_server/`.
2. The window asks what to do and which brain to use (Elo and steps are listed for each):
   1. **Train / Continue Learning** - pick the active brain (or `N` for a new one) and, optionally, a sparring opponent brain.
   2. **Fight Against a Brain** - a 1v1 duel against the chosen brain on the local server (`127.0.0.1:25565`).
   3. **Control / Live Dashboard** - opens the viewer; active / sparring brains can be switched live under **Brains**.
   4. **Deploy to Server** - connects the chosen brain to an external 1.21.11 server (`host:port`, optional Microsoft login).

   The browser opens **http://localhost:3001**. On Linux / macOS use `./start.sh`. For scripts: `node scripts/launcher.js --choice 1 --brain my_bot`.
3. Keep the black START.bat window open. Press **Ctrl+C** there to save the brain and stop everything cleanly.

A small warm-up checkpoint, `models/checkpoint_starter.zip` (≈ 0.9 MB), ships with the project. On first start it is converted into the folder `models/default_brain/` (old `checkpoint_latest.zip` / `checkpoint_<tag>.zip` files from earlier versions are converted too; the originals and a SHA-256-verified copy in `models/backup_pre_refactor/` are kept), so **Fight Bot** works right away. It is only a 2,500-step warm-up and does not land hits yet; real skill comes from the learning cycle.

### Compute hardware (5 options)

Choose where the brain runs in **Rewards & Hardware → Compute Hardware**. It is saved to `config/settings.json` (`"compute_device"`, `"custom_device"`) and switches **live, at the next training round, with no restart**. The drawer shows what is really used, e.g. `Active: Intel(R) Arc(TM) 140V GPU (xpu)`.

| Option | `compute_device` | What it uses |
|---|---|---|
| **Auto (Fastest Available)** | `auto` (default) | The first one found: NVIDIA CUDA (or AMD ROCm), Intel Arc XPU, Apple MPS, DirectML (if `torch-directml` is installed), else the CPU. |
| **CPU (Any PC)** | `cpu` | The processor. Works everywhere, slowest. |
| **Integrated Graphics [Intel Arc XPU]** | `xpu` | `torch.xpu`. On Windows, DirectML is used if XPU is missing and `torch-directml` is installed. |
| **NVIDIA GPU [CUDA]** | `cuda` | Any NVIDIA card with a current driver. |
| **Other GPU (AMD / Apple / Custom)** | `other` | Apple `mps`, then AMD ROCm, then DirectML, or a custom device typed in the text box: `mps`, `cuda:1`, `xpu:0`, `privateuseone:0`. |

If the chosen hardware is not available, the bot **falls back to the CPU** (never crashes) and a banner explains what to install.

**Requirement check.** Before installing anything, `scripts/setup.ps1`, `scripts/setup.sh` (also `setup.bat` / `setup.sh` in the project root) and `node scripts/setup.js` verify Java 21+, Python 3.10+ (the Microsoft Store `python.exe` stub is ignored) and Node.js 18+ with npm, list everything that is missing with download links, and stop cleanly; install what they name, reopen the terminal and run again.

**First-time installer.** `scripts/setup.ps1` detects your GPU and installs the matching PyTorch: NVIDIA (`nvidia-smi`) → CUDA, Intel Arc / Iris → XPU, anything else → CPU. `scripts/setup.sh` adds AMD ROCm and macOS (MPS). Force a build with the `MCPVP_TORCH` environment variable (`cu128`, `cu126`, `xpu`, `cpu`; Linux also `rocm6.4`, `default`), delete `.venv` and run START.bat again. `.venv\Scripts\python -m rl.device` shows what each option would use. AMD on Windows: `.venv\Scripts\pip install torch-directml`, then pick **Other GPU** (experimental).

---

## 2. The learning cycle and the dashboard

### The 6-stage curriculum

**1. Start Learning Cycle** trains in parallel arenas (default 20) and climbs these stages when the rolling win rate is **above 75 % over at least 100 rounds**. It resumes where it left off (stage and Elo are in `models/meta.json`).

| # | Stage | Opponent | What the bot learns |
|---|---|---|---|
| 1 | `standing_dummy` | motionless mannequin | aim tracking, reach, charged hits |
| 2 | `strafing_dummy` | mannequin strafing A/D | tracking with predictive aim |
| 3 | `jump_dummy` | jumping and strafing mannequin | vertical aim, crit timing |
| 4 | `scripted_pvp_bot` | rule-based fighter | trading hits, shields, healing |
| 5 | `parallel_selfplay` | itself, 1v1 (latest snapshot + 2 older ones in 20 % of arenas) | real PvP |
| 6 | `team_selfplay` | itself, **TeamA vs TeamB** (2v2 or bigger) | allies, focus fire, retreating when outnumbered |

### Reading the dashboard

* **Simple / Advanced toggle (top bar, remembered in your browser):**
  * **Simple** (default): four KPI cards (**Elo**, **Hit %**, **Steps/s** with the measured speed vs. real time, **Active Arenas** `X/X`), **Start / Pause**, **Save Brain**, **Speed** `1x / 5x / 20x+`, an **Arenas** slider, a **Kit** selector, the live 3D arena and a **Deploy to Server** card. The speed preset sets the local server's `/tick rate` (20 x preset) and is experimental: bot physics stays at 20 Hz, so cooldown timing can drift at 5x and above.
  * **Advanced** adds **Fight Bot**, **Screen Control [F8]**, **Stop**, **Brains** and the **Control Hub** drawer: *Tuning* (live reward sliders **and** combat settings: min swing charge, reaction delay, humanize aim, max steps, stalemate timeout, kit, aim presets; **Save** writes `config/rewards.json` and `config/settings.json` and Python reloads them at the next rollout without resetting the sliders), *Telemetry* (backend, precision, VRAM / RAM, per-arena worker health, PaperMC TPS), *Charts* (Elo, Steps/s, Win %, Hit % over the last 2 minutes) and *Share & View*.
* **Arena strip (40 px):** pick `Arena 01 … N` to watch. Switching tabs clears every fighter, ring, arrow, label and floating text of the previous arena in the same frame.
* **Fighter rigs:** each player is an articulated wireframe humanoid: head with a glowing visor, tapered torso, shoulder-pivot arms, hip-pivot legs. **TeamA is red `#ff4757`** (accent `#ff8fa3`), **TeamB is blue `#38bdf8`** (accent `#7dd3fc`), and the rig **flashes white** when hurt.
  * Legs stride with horizontal speed, and the torso leans forward while sprinting.
  * An attack snaps the main arm forward with a glowing **slash arc**.
  * Blocking projects a **hexagonal shield** in front of the off-hand.
* **Telemetry:** a halo ring under the feet and a **3.0-block reach circle**. An eye-level (Y + 1.62) **laser ray** turns **green `#2ed573`** when it is locked on an enemy hitbox. Arrows show velocity / knockback. The outer `0.6 × 1.8 × 0.6` collision box is hidden by default; tick **Hitboxes** in the drawer to show it.
* **Bottom left:** team HP bars (with attack-cooldown bars) and the live **W A S D SPRINT JUMP LMB RMB** keystrokes of the followed fighter. In screen-control mode they show your own keyboard.
* **Control Hub drawer (Advanced, closed by default):** see above, plus Compute Hardware, Team size (1v1 – 10v10), Share & Access and the camera / layer toggles.
* **Errors** appear in plain English in a banner, with the raw message underneath.

### Save, pause, duel and Ctrl+C

Commands work from the dashboard buttons, typed in the black window, or in Minecraft chat as `!bot <command>`:

| Command | Effect |
|---|---|
| `save [tag]` | writes the active brain folder `models/<brain>/` (or a new folder `models/<tag>/`). No size or count limit. |
| `pause` / `resume` | holds training; every bot releases all keys |
| `duel` / `train` | `deterministic=True` evaluation (learns nothing) / back to training |
| `watch N`, `kit sword\|axe\|utility`, `team K`, `status` | arena to watch, kit, KvK rebuild, full status |
| **Ctrl+C** (once) | releases all keys, saves the active brain folder, stops the Minecraft server cleanly |
| **Ctrl+C** (twice) | forces the exit |

### Brains: self-contained folders

```
models/<name>/weights.pt             policy + optimizer state + RunningMeanStd (uncompressed, saved with map_location="cpu")
models/<name>/metadata.json          name, Elo, total steps, kit preset, timestamps, tensor-shape signature
models/<name>/rewards_snapshot.json  reward weights used for that brain
```

Copy a folder into `models/` to add a brain, copy it out to share it: it is discovered automatically. Click **Brains** in the top bar to **Use** a brain (switches live; the outgoing brain is saved first), pick a **Spar against** opponent (a frozen copy; Team B plays it instead of your own past selves) or **Delete**. Delete is a soft delete into `models/trash_backups/<name>_<timestamp>/` and the **Recently deleted** list has a one-click **Restore**. A brain trained with a different observation layout is rejected with a message. Autosave overwrites only the active brain's folder. API: `GET /api/models` (Brains modal: Set Active Brain / Set Sparring Opponent / Delete (Move to Trash) / Trash + Restore), `POST /api/models/select {name?, opponent?}`, `/api/models/delete {name}`, `/api/models/restore {id}`.

### Updating

Double-click **`update-repository.bat`** (Windows) or run `./update-repository.sh`. It backs up `models/*/`, `config/*.json` and `skills/custom_*.py` into `backups/pre_update_<timestamp>/`, runs `git pull --ff-only`, merges keys that are new in `config/settings.default.json` / `rewards.default.json` into your `config/*.json` without changing your values, runs `npm install` / `pip install -r rl/requirements.txt` only if those files changed, and checks that every brain still loads. Your brains, `config/settings.json`, `config/rewards.json`, `backups/` and `skills/custom_*.py` are git-ignored and never overwritten.

---

## 3. Playing in Singleplayer / Survival (Open to LAN)

1. In Minecraft Java **1.21.11**, open your Singleplayer world (Survival is fine).
2. **Esc → Open to LAN**, turn **Allow Cheats: ON** (needed to give the bot items), then **Start LAN World**.
3. Note the **port** from the chat message, e.g. `Local game hosted on port 55916`.
4. Start the bot against that port:
   * **Dashboard:** **Fight Bot**, Server IP **`127.0.0.1:55916`**, **1v1**, tick **Microsoft login**, **JOIN & FIGHT**.
   * **Terminal:** `.venv\Scripts\python -m rl.play --lan 55916 --bots 1 --microsoft`, or `python -m rl.play` with no arguments to answer a menu.
5. **Accounts:** vanilla LAN worlds check Minecraft accounts (online mode), so the bot needs **its own** Minecraft Java account, signed in with Microsoft. On the first join the dashboard banner shows `Microsoft login: open https://microsoft.com/link and enter code XXXX`; sign in there once and the login is remembered. One account = one bot. Without a second account use the bundled offline server (`127.0.0.1:25565`, no accounts) or a LAN mod that turns online mode off.
6. **Equip the bot.** It uses what is in its hotbar: 1 sword, 2 axe, 3 bow, 4 wind charges, 5 pearls, 6 cobwebs, 7 golden apples, 8 healing potions, 9 buff potion, shield in the off-hand. Example (replace `BotName`):
   ```
   /give BotName minecraft:iron_sword
   /give BotName minecraft:iron_axe
   /item replace entity BotName weapon.offhand with minecraft:shield
   /give BotName minecraft:golden_apple 6
   ```
7. Fight it. **Stop** (or Ctrl+C) releases every key and disconnects the bot. Fight mode never learns and never writes to disk.

**Control My Screen** (Windows only) lets the bot play through **your own** Minecraft window with real keyboard and mouse input (`SendInput`): a 5-second countdown, input only while a window titled "Minecraft" has focus, and **F8 stops it instantly**. A hidden helper called `PvpEyes` watches in spectator mode. Set Minecraft mouse sensitivity to 100 %.

---

## 4. Playing on a multiplayer server

**Only use the bot on a server you own, or where the owner allows bots.** Most public servers forbid automated clients.

1. **Online mode and bot accounts.** With `online-mode=true` every bot needs its **own** Microsoft account: tick **Microsoft login** (1 bot per account) or run `python -m rl.play --server host:port --microsoft`. On a private test server you can set `online-mode=false`; then any number of bots join with offline names (`PvpBot`, `PvpBot_2`, …).
2. **Teams.** The bots treat players on their own scoreboard team as allies. In the server console:
   ```
   /team add TeamA
   /team add TeamB
   /team modify TeamA friendlyFire false
   /team modify TeamB friendlyFire false
   /team join TeamA PvpBot PvpBot_2
   /team join TeamB YourName FriendName
   ```
3. **Anti-cheat / anti-bot plugins** (Grim, Vulcan, AntiBot-style join filters) may flag or kick the bots. On **your own** server, exempt the bot accounts with the plugin's own bypass or exemption feature and allow several joins from one IP; see the plugin's documentation. Never try to get around anti-cheat on servers you don't run.
4. **Whitelist:** run `whitelist add PvpBot` (and `PvpBot_2`, …) if the server uses one.
5. **Version:** the bots speak 1.21.11. Other versions need ViaVersion on the server.

---

## 5. How to edit the code

| Change… | Edit | Notes |
|---|---|---|
| Reward weights | `config/rewards.json` (created from `rewards.default.json`) or the sliders | Hot-reloaded. Keys, labels and presets are in `bot/rewards.js` and must match `rl/rewards.py`. |
| Training, arenas, aim, curriculum, hardware | `config/settings.json` (created from `settings.default.json`) | `parallel_arenas`, `team_size`, `humanize_aim`, `reaction_delay_ticks`, `combat.min_attack_cooldown` (0.88), `combat.crit_fall_vy` (−0.08), `curriculum.stages`, `storage.checkpoint_every_steps`, `compute_device`, `custom_device`, `training.*`. |
| Dashboard | `viewer/index.html`, `viewer/style.css`, `viewer/app.js` (Three.js rigs), `viewer/errors.js` | Served by `bot/viewer.js`; brain folders are managed by `bot/models.js` (Node) and `rl/brains.py` (Python). |
| How a bot fights | `bot/agent.js` | Actions, aim (`bot/aim.js`), mechanics (`bot/mechanics.js`), items, observations (`bot/obs.js`); rounds and teams in `bot/arena.js`, `bot/referee.js`. |
| The RL environment | `rl/env.py` | One batched `step_all` per tick, rewards. Training: `rl/train.py`; curriculum: `rl/curriculum.py`; hardware: `rl/device.py`; screen control: `rl/screen_control.py`. |
| Kits | `bot/kit.js` | Sword, Axe+Shield, Full Utility. |

```
 local_server/paper.jar  127.0.0.1:25565   (PaperMC 1.21.11, started / stopped by scripts/supervisor.js)
        ▲ Minecraft protocol
 Node.js  bot/   Referee (TeamA / TeamB, friendlyFire off) · N arenas × (K vs K) · dashboard :3001
        ▲ ws://127.0.0.1:8765 - ONE step_all per 50 ms tick with every bot's action and observation
 Python   rl/    ArenaVecEnv → reaction delay → VecFrameStack(4) → PPO on xpu / cuda / mps / cpu (float32)
```

The observation has 43 values per tick (4 ticks stacked). If you change its layout, start a new brain (`N` in the launcher) and train from scratch: the shipped starter brain depends on it.

**Checking your edits:** `npm test` runs `node --check` on every JavaScript file and `py_compile` on every Python file. There is no test suite; start the dashboard to try a change.

**Troubleshooting:**
* **"Your chosen hardware isn't available":** update the graphics driver; if setup installed the wrong PyTorch, delete `.venv` and run START.bat again.
* **Java / server problems:** see `logs/local_server.log`; port 25565 may be in use.
* **Dashboard from your phone:** same Wi-Fi, allow Node.js through the Windows firewall, open the LAN URL printed in the black window.
* **Share Online** makes a public `trycloudflare.com` link; visitors can only watch unless you give them the 4-digit Host PIN.

**Tested:** syntax checks and real Linux / CPU runs against PaperMC 1.21.11. **Not tested here:** the Windows scripts, real Intel Arc / NVIDIA / Apple GPUs, `SendInput`, a cloudflared tunnel and Microsoft login.

---

## 6. License, non-affiliation and disclaimer

**MIT License, Copyright (c) 2026 MC-PvP-RL-Bot Contributors.** See [`LICENSE`](LICENSE). You may use, copy, modify, merge, publish and distribute this software, and you are welcome to submit improvements, as long as the copyright notice stays included.

**Non-affiliation.** MC-PvP-RL-Bot is **not affiliated with, endorsed by, sponsored by, or associated with Mojang Studios, Microsoft Corporation**, or any third-party server, server staff, or anti-cheat developer. "Minecraft" is a trademark of Mojang Studios / Microsoft.

**Use at your own risk.** This software is for educational purposes, offline research and authorized testing on private servers. **Users are solely responsible for their own actions**, and the authors accept no liability for any account bans, server suspensions, IP blocks or other consequences of using it.

Third-party parts keep their own licenses: Three.js (MIT, `viewer/vendor/three.LICENSE`) and the packages in `package.json` and `rl/requirements.txt`. PaperMC is downloaded on your PC by the setup script and is not part of this repository.
