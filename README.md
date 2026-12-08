# MC-RL-bot

**A human-like Minecraft 1.21.11 PvP AI that you train yourself, 100 % locally, on an Intel Arc laptop, an NVIDIA gaming PC, a Mac or any plain CPU.**

MC-PvP-RL-Bot does reinforcement learning for Minecraft PvP in the style of RLGym and RLViser:

* **The bots:** mineflayer bots fight in many parallel arenas (Node.js).
* **The brain:** a Stable-Baselines3 PPO network learns from all of them at once, in `float32`, on the hardware you pick: Intel Arc iGPU (`device="xpu"`), NVIDIA (`cuda`), Apple / AMD / custom, or the CPU. `Auto` picks the fastest one.
* **The dashboard:** a wireframe view at **http://localhost:3001** shows every fighter as an articulated rig, with reach rings, aim rays, keystrokes and reward sliders.

Pro PvP game sense, **no Mace**:

* **Aim and timing:** predictive aim with a human mouse model (GCD `f³ × 1.2`, acceleration, snap clamp, 1-tick simulated ping), and the 1.9+ attack cooldown: the Smart Swing Gate only lets a click through inside reach, on aim and at **≥ 85 %** charge, and swings under 90 % (the vanilla crit / sprint-knockback threshold), air swings and spam-clicking are penalised.
* **Melee and movement:** sprint-crits (`vy < −0.08`), W-tap / S-tap sprint resets, jump-resets on damage ticks, hit-selecting and A/D strafing.
* **Items and healing:** axe shield-stuns, wind charges, cobwebs, ender pearls, bow / crossbow, and smart golden apple / splash potion healing (below 12 HP; healing at 18 HP or more is penalised).
* **Teams:** `TeamA` vs `TeamB` with `friendlyFire false`, 1v1 up to 10v10, all stepped in **one batched call per 50 ms tick**.
* **Self-contained brains:** every brain is a plain folder `models/<name>/` with `weights.pt`, `metadata.json` and `rewards_snapshot.json`. No `.zip`, no size cap, no folder-count cap. Rollouts and the opponent pool (2 snapshots) stay in RAM.

> **License:** released under the **MIT License**, see [`LICENSE`](LICENSE). **Responsible use:** MC-RL-bot is built for local arena training, private test servers and other authorized environments. If you connect it to an external server, you must follow that server's rules and Terms of Service (most public servers forbid automated clients). It is not affiliated with Mojang Studios or Microsoft: see [section 6](#6-license-non-affiliation-and-disclaimer).

**Repository layout** (the root holds only the four launchers (`START.bat`, `start.sh`, `UPDATE_REPAIR.bat`, `update-repair.sh`), `README.md`, `CLAUDE.md` (the repository's standing rules), `LICENSE`, `.gitignore`, and `package.json` / `package-lock.json`, which npm needs there):
```
START.bat / start.sh                    one click: opens the dashboard at http://localhost:3001 (no terminal menu)
UPDATE_REPAIR.bat / update-repair.sh    Update & Repair: back up, update the code, repair dependencies + config
README.md  LICENSE  .gitignore
bot/        Node: referee, arenas, fighters, dashboard server, brain / skill managers
rl/         Python: environment, PPO training, device selector, brain folders, skills, screen control (+ rl/tests)
bot/ui/     dashboard served by bot/viewer.js (page.js, style.js, app.js, vendor/three r187); no viewer/ folder, no .html file
config/     settings.default.json + rewards.default.json (tracked)  |  settings.json + rewards.json (yours, git-ignored)
models/     your brains, one folder each (git-ignored)  |  models/trash_backups/ (soft deletes, legacy zips, update backups)
skills/     one folder per skill: skill.json (+ optional hooks.py)
scripts/    setup (.ps1 / .sh / .js), launcher, supervisor, updater, doctor, e2e showcase test, tests
```

---

## 1. Quick Start and setup

| You need | Version | Why | Install |
|---|---|---|---|
| **Java** | **21 or newer** | runs the local Minecraft (PaperMC) server | Windows: `winget install -e --id EclipseAdoptium.Temurin.21.JRE` (the setup tries this for you when `winget` exists) or https://adoptium.net. macOS: `brew install --cask temurin@21`. Linux: `sudo apt install openjdk-21-jre` |
| **Python** | **3.10 or newer** (3.10 - 3.14) | the reinforcement-learning trainer | Windows: `winget install -e --id Python.Python.3.12` or https://www.python.org/downloads/ (**tick "Add python.exe to PATH"**; the Microsoft Store `python.exe` stub is ignored). macOS: `brew install python`. Linux: `sudo apt install python3 python3-venv` |
| **Node.js + npm** | **Node 18 or newer** (LTS) | launcher, web dashboard, Mineflayer bot bridge | Windows: `winget install -e --id OpenJS.NodeJS.LTS` or https://nodejs.org/en/download. macOS: `brew install node`. Linux: your package manager or nodejs.org |
| Minecraft Java 1.21.11 | to fight the bot yourself | not needed for training | |

The launcher and every setup script check **all three upfront**, before creating a virtual environment, downloading anything or starting a service. Everything that is missing is listed together; after installing, **close the terminal completely, open a new one** (so the new `PATH` is loaded) and run it again.

1. Download the project (or `git clone` it), then double-click **`START.bat`** (Windows) or run **`./start.sh`** (Linux / macOS). There is **no terminal menu and no question**: the first run sets everything up by itself (a few minutes): a `.venv` with the right PyTorch for your GPU, the Node packages and a local PaperMC 1.21.11 server in `local_server/`.
   Every start then, in this order: repairs `config/` (`settings.json`, `settings.default.json`, `rewards.default.json`, `rewards.json`), restores your brains, custom skills and settings from the external backup vault if this folder has no brain at all (a moved or re-cloned folder) and refreshes that backup, starts the lightweight dashboard backend on **http://localhost:3001** in its idle "choose a mode" state (**no PaperMC yet**, nothing to type) and opens it in your browser. `START.bat` runs from its own folder (works from any location, with spaces in the path), checks Node first (listing anything missing and pausing so the message stays readable) and pauses with the exit code only if something failed. A missing Java only prints a note: Screen Control works without it, Training / Fight Bot / a localhost match need it.
2. **Pick the mode on the dashboard** (the **Training / 1v1 Match / Fight Bot / Screen Control** switch in the top bar, one click; it changes mode at any time later):
   * **Training** - starts the local PaperMC server on demand, then the bot bridge, the multi-arena environment (1 - 60 arenas, the **Arenas** dropdown with **-** / **+** steppers, default 20, saved to `config/settings.json`) and the PPO trainer. It trains the brain you last selected (`models/.active.json`; else `default_brain` or the first brain in `models/`, and a new `default_brain` only when `models/` is empty). Pick, create, rename or switch brains with the **BRAIN** dropdown and Control Hub > **Brains**. Sparring opponents, skills and rewards are changed live on the dashboard.
   * **Screen Control** - opens the **Screen Control panel** (F8 / F9 status, live vision preview and target lock, keybinds, Start / Test Move / Stop) without starting PaperMC. Your keybinds are read from Minecraft's `options.txt` automatically; focus the Minecraft window and press **F8** (or click **Start Screen Control**) and the active brain drives your mouse and keyboard in real time. **F8** again (or **Stop**) releases every key, stops mouse movement and gives manual control back. On standby the detector already runs, so you see the preview and the lock before pressing F8, but nothing is pressed until you do. If `options.txt` has `rawMouseInput:true`, the panel shows a warning to set **Options → Controls → Mouse Settings → Raw Input: OFF** in Minecraft.
   * **1v1 Match (No Training)** - opens the Red vs Blue inference-only match setup (**Localhost Only** or **Connect to Server**), see below.
   * **Fight Bot (1v1 Me)** - opens the dialog to fight your trained brain 1v1 on localhost or send it to an external server.
   The picker is part of the top bar (never an overlay over the arena); it steps aside while a mode runs, while the Screen Control panel or the Control Hub drawer is open, and comes back after **Stop**. Add `--no-browser`, set `VEXBOT_NO_BROWSER=1` or `viewer.open_browser=false` to skip opening the browser.
   **Updating or repairing** is its own file: double-click **`UPDATE_REPAIR.bat`** (Windows) or run **`./update-repair.sh`** (Linux / macOS), with MC-RL-bot stopped. One run, in this order: (a) copies your brains (`models/`), your own skills (`skills/<id>/`) and `config/settings.json` / `rewards.json` into the external backup vault **`~/.mc-rl-bot-backups/`** (`%USERPROFILE%\.mc-rl-bot-backups\` on Windows) before any git or setup command, (b) pulls the latest code safely (`git pull --ff-only`, see [Updating](#updating)), (c) repairs the environment: prerequisite check, `.venv`, the PyTorch build for your hardware, the Python and Node packages, `config/` self-heal and the local PaperMC server (`scripts/setup_local_server.js`). A folder that is not a git clone is still repaired. `UPDATE_REPAIR.bat` keeps its window open at the end so you can read the result.
   For scripts and tests: `node scripts/launcher.js --mode train|screen|match` opens the dashboard straight into that mode (`--choice 1` = train, `--choice 2` = Screen Control), with `--arenas N`, `--brain my_bot`, `--new-brain name`, `--opponent name`, `--server-ram 4G|6G|8G|12G` (PaperMC max RAM, saved); `--choice 3` is Update & Repair (`--choice 4` is an alias); add `--dry-run` to only print what would run (a dry run never touches `models/` or the backup vault). Only an explicit `--choice 1` / `--mode train` typed in a terminal without `--arenas` asks one question, **`How many parallel arenas? (1-60, Enter = 20)`** (blank Enter = 20, saved to `config/settings.json`); `START.bat` / `start.sh` never ask anything.
   **First open: the Mode Guide.** In **Simple** mode the idle dashboard shows a read-only Mode Guide in place of the 3D view: four cards (Training, 1v1 Match, Fight Bot, Screen Control) that light up the matching top-bar button when you point at them (the top bar stays the only mode switch), what the four KPI numbers mean, and **Initialize Starter Brain** while you have no brain yet. **Hide guide** remembers that in your browser; clicking **Simple** brings it back.
   **Doctor.** `npm run doctor` checks and repairs the folder in one go: creates `models/`, `config/`, `replays/` and `replays/human_demos/`, self-heals `config/` (your values kept), reports any `.zip` inside `models/` (it is never moved, extracted or deleted), moves interrupted saves (`*.tmp` older than 15 minutes) to `replays/quarantine/<time>/`, sets the PaperMC view distance for your arena width (below) and shows your CPU, RAM and what PyTorch can use (CUDA / Intel XPU / Apple MPS / DirectML) with a suggested PaperMC heap. `npm run doctor -- --check` only reports, `--json` prints a machine-readable report. Every `START.bat` / `start.sh` runs the quick form (no PyTorch probe) before loading the settings.
3. Keep the window open. **Ctrl+C** (SIGINT) or SIGTERM saves the active brain (`weights.pt`, `metadata.json`, `rewards_snapshot.json` and its `frozen_skills/` snapshots, then prints `Saved models/<name>/ ... N steps, Elo E` and shows it in the dashboard banner) and stops the trainer, the bot bridge and the Minecraft server, so no process or port is left behind.

No starter or pre-trained brain ships with the repository and no `.zip` is ever kept in `models/`: the first training run starts from a freshly initialised model and creates `models/default_brain/` at its first save. While `models/` has no brain, the dashboard offers **Initialize Starter Brain** (in the Mode Guide and in Brains, `POST /api/models/starter`): it first brings back the brains of your external backup vault if it has any, otherwise it creates a fresh, untrained `starter_brain` (never named `default_brain`) and makes it active; it is refused once any brain exists. **Create New Brain** and `--no-resume` always start from scratch too (`--no-resume` writes a new `<brain>-fresh` folder, it never overwrites a trained brain). Old `checkpoint_*.zip` files from earlier versions are converted into brain folders automatically and the original `.zip` is moved to `models/trash_backups/legacy_zips/`; the old shipped `checkpoint_starter.zip` is only set aside, never turned into a brain.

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

**Portable brains.** `weights.pt` is always written from CPU tensors and read with `map_location="cpu"`, so a brain trained on an Intel Arc / Core Ultra iGPU (`xpu`) loads on `cuda` or `cpu` and vice versa. `metadata.json` records which backend saved it last.

**Requirement check.** Before installing anything, `scripts/setup.ps1`, `scripts/setup.sh` and `node scripts/setup.js` verify Java 21+ (both `21.x` and `1.x` version strings are understood), Python 3.10+ (`py -3`, `python3`, `python` and the standard install folders; the Microsoft Store stub that exits with 9009 is ignored) and Node.js 18+ with a working `npm`. Java is installed with `winget` when it is available (never fatal if it is not). Everything still missing is listed together with its download URL and `winget` command, followed by "The project will not work until the requirement(s) above are installed.", and the script exits with a non-zero code and no stack trace.

**First-time installer.** `scripts/setup.ps1` detects your GPU and installs the matching PyTorch: NVIDIA (`nvidia-smi`) → CUDA, Intel Arc / Iris → XPU, anything else → CPU. `scripts/setup.sh` adds AMD ROCm and macOS (MPS). Force a build with the `MCPVP_TORCH` environment variable (`cu128`, `cu126`, `xpu`, `cpu`; Linux also `rocm6.4`, `default`), delete `.venv` and run START.bat again. `.venv\Scripts\python -m rl.device` shows what each option would use. AMD on Windows: `.venv\Scripts\pip install torch-directml`, then pick **Other GPU** (experimental).

---

## 2. The learning cycle and the dashboard

### The 6-stage curriculum

**1. Start Learning Cycle** trains in parallel arenas (default 20) and climbs these stages when the rolling win rate is **above 75 % over at least 100 rounds**. It resumes where it left off (stage and Elo are in `models/<brain>/metadata.json`).

| # | Stage | Opponent | What the bot learns |
|---|---|---|---|
| 1 | `standing_dummy` (LEARN 1/6) | sparring partner (`Blue_01`): turns to face Red and walks up to sparring range, never swings | aim tracking, reach, charged hits. Once the rolling **Hit %** reaches **15%** (or the curriculum promotes to LEARN 2/6, which has its own opponents) the partner is replaced by neural self-play |
| 2 | `strafing_dummy` | mannequin strafing A/D | tracking with predictive aim |
| 3 | `jump_dummy` | jumping and strafing mannequin | vertical aim, crit timing |
| 4 | `scripted_pvp_bot` | rule-based fighter | trading hits, shields, healing |
| 5 | `parallel_selfplay` | itself, 1v1 (latest snapshot + 2 older ones in 20 % of arenas) | real PvP |
| 6 | `team_selfplay` | itself, **TeamA vs TeamB** (2v2 or bigger) | allies, focus fire, retreating when outnumbered |

**Manual Curriculum Stage Selector.** The **Stage** control on the training bar (both views; also in Control Hub > Brains) jumps straight to any stage, **1/6 Aim** to **6/6 Teams**, without first winning 100 rounds at more than 75 % (`POST /api/curriculum/stage {"stage": 1-6, "auto": true | false}`). Its **Auto** button keeps automatic promotion on from the picked stage; Auto off pins the stage (saved as `curriculum.enabled`). While training runs the jump happens at once (the trainer gets it live); otherwise it is used at the next Start Training.

### Rewards: one source of truth

`config/rewards.default.json` holds every default weight; the Python trainer and the dashboard both read it (the dashboard adds only slider ranges and labels). `config/rewards.json` is your editable copy: **Save & Apply** writes it atomically (all-or-nothing, values outside the slider range, such as a *positive* `missed_swing_penalty`, are refused) and **Apply Best Optimization** (top of the Tuning tab) restores it from the default file; the trainer picks it up at the next rollout. The anti-pacifist defaults are `optimal_spacing_per_tick` 0.03 (paused after a 200-tick stall without hits), `facing_away_per_tick` -0.05, `missed_swing_penalty` -0.12, `early_swing_penalty` -0.15, and no skill claims them, so they stay on in every skill mode. If your old `config/rewards.json` still has pre-update values, press **Apply Best Optimization**.

### Reading the dashboard

* **Connection badge (top bar):** shows **Connecting...** (amber), **Connected - localhost:3001** (green) or **Backend offline** (red, with a banner explaining how to start it). It pings `/api/ping` every few seconds and follows the live telemetry socket, so a restart of the backend is picked up automatically, no refresh needed. START.bat / start.sh start the backend on `http://localhost:3001` and open it for you. There is no HTML file to open from disk: the dashboard only exists inside the backend. Every route (state, PIN, brains, `/api/ping`) and every POST stays same-origin, so other web pages cannot read or control the bot.
* **Look and feel:** dark, card-based layout, tabular numerals for Elo / steps / timers, one consistent control style and styled confirmation dialogs (Reset Skill, Delete forever). **Simple** shows the essentials: KPI cards, Start / Save, brain, arenas, the three **Sword / Axe / Shield** skill selectors (Train / Freeze / Off) and a **save status chip** (`Saved 8:06 PM - <brain> - 12,345 steps - Elo 1042`, red `NOT saved ...` if a save was refused). **Advanced** adds the deeper parameters.

* **Simple / Advanced toggle (top bar, remembered in your browser):**
  * **Simple** (default): the live 3D arena with **Team A vs Team B** health, status and Elo, four KPI cards (**Elo**, **Hit %**, **Steps/s**, **Active Arenas**), **Start / Pause**, **Save Brain**, a **Brain** selector, a **Behavior** preset (**Best Optimization (Recommended)** / Aggressive Combo / Smart Tactical; it shows **Custom** once you edit a value in Tuning), **Speed**, the **Arenas** control (a `1` - `60` dropdown, **-** / **+** steppers and the **Auto** toggle), a **Kit** selector, the three skill selectors and the **save status chip**. Click the chip (or **Control Hub**) to open **Brains** (create, rename, duplicate, delete / restore, export / import brains); the **Skills** tab next to it switches skills. Nothing floats over the 3D arena.
  * **Mode switch (top bar, both views; the only one):** **Training** / **1v1 Match** / **Fight Bot** / **Screen Control**, one click each, highlighting the current mode. `START.bat` / `start.sh` open the dashboard idle on the arena view with the switch lit up; there is no second "choose a mode" row, no welcome card and no terminal question. `--mode train` opens the dashboard in Training, `--mode screen` in the Screen Control panel, `--mode match` in the 1v1 Match panel. Training starts or resumes the learning cycle (PaperMC starts on demand), **1v1 Match** opens the match setup in place of the 3D view (below), **Fight Bot** opens the server / team size / kit dialog (it is also how you send the bot to another server: there is no separate Deploy tab), **Screen Control** shows the Screen Control panel in place of the 3D view. **Arena view** (or Escape) goes back.
  * **1v1 Match (No Training)** (top-bar **1v1 Match**, its own panel): a **Red Team Brain** fights a **Blue Team Brain**, 1v1 or 2v2, with the kit (Sword / Axe + Shield / Full Utility). Each selector always lists the active brain, every brain in `models/` (with its Elo, steps and rounds under the selector) and the built-in baselines `standing_dummy` (stands still) and `random` (random buttons), and always has a valid choice pre-selected (`match_picks` in `/api/models`): your saved choice while it exists, else Red = the active brain (or, while it has no saved weights yet, your newest saved brain or `random`) and Blue = `standing_dummy`. A newly initialized active brain is listed as "(not trained yet)" until its first checkpoint. A match is strictly deterministic inference: no weights, Elo, metadata or files are changed, no learning stage (LEARN 1/6 warm-up) runs and the dashboard shows **MATCH**, never "Training started". Server target: **Localhost Only (Test)** runs one arena on the local PaperMC server (127.0.0.1:25565, started if it is not running yet; join it in Minecraft to watch), **Connect to Server** shows **Server Host / IP** and **Port** (default 25565) and the `PvpRed` / `PvpBlue` bots join that server directly without starting the local PaperMC (the server must allow offline-mode / cracked logins, or be a LAN world; deaths count as the score). The HUD shows `RED: <brain> (Elo ...)` vs `BLUE: <brain> (Elo ...)` and the score. Your last choice is saved in `config/settings.json` under `match` (`target`, `host`, `port`, `team_size`, `red_brain`, `blue_brain`).
  * **Advanced** adds the full telemetry, **Stop** and the **Control Hub** drawer: the arena inspector (`Arena 1` - `60`), the **Compute Hardware** selector (`auto` / `xpu` / `cuda` / `cpu`), arena count and simulation speed, and every reward and combat slider in the **Rewards Studio** (see [Reward category switches](#reward-category-switches--help-and-relentless-rush)). **Save & Apply** writes `config/rewards.json` and `config/settings.json` and hot-applies them at the next rollout; the **Best Optimization (Recommended)** card at the top of Tuning restores and saves both from `config/rewards.default.json` / `settings.default.json` in one click (see below). Also: charts (Elo, Steps/s, Win %, Hit %) and Share & View.
* **Arena strip (40 px):** pick `Arena 01 … N` to watch. Switching arenas immediately disposes every fighter mesh, health bar, label, ray, arrow and floating text of the previous arena (and ignores its late frames) before the new arena is drawn, so no ghost bots remain, even while the new arena is idle or resetting.
* **Fighter rigs:** each player is an articulated wireframe humanoid: head with a glowing visor, tapered torso, shoulder-pivot arms, hip-pivot legs. **TeamA is red `#ff4757`** (accent `#ff8fa3`), **TeamB is blue `#38bdf8`** (accent `#7dd3fc`), and the rig **flashes white** when hurt.
  * Legs stride with horizontal speed, and the torso leans forward while sprinting.
  * An attack snaps the main arm forward with a glowing **slash arc**.
  * Blocking projects a **hexagonal shield** in front of the off-hand.
* **Telemetry:** a halo ring under the feet and a **3.0-block reach circle**. An eye-level (Y + 1.62) **laser ray** turns **green `#2ed573`** when it is locked on an enemy hitbox. Arrows show velocity / knockback. The outer `0.6 × 1.8 × 0.6` collision box is hidden by default; tick **Hitboxes** in the drawer to show it.
* **Bottom bar (docked along the bottom edge of the arena view):** **TEAM A** | **TEAM B** HP cards (with attack-cooldown bars) and, beside them at the same height, the live **W A S D / SPRINT JUMP / LMB RMB** keystrokes. The **Red_01 | Blue_01** toggle next to the keys switches whose inputs are shown (it also works on phones). In screen-control mode they show your own keyboard.
* **Control Hub drawer (one collapsible panel on the right, closed by default, always docked beside the arena):** tabs, in this order, **Brains**, **Skills**, Tuning, Telemetry, Charts, Share & View and **Coach & Replays** (Brains, Skills and Coach & Replays also in Simple mode; the rest in Advanced mode). Telemetry has (with a live **reward breakdown**: `optimal_spacing_per_tick`, `facing_away_per_tick`, `damage_dealt`, `missed_swing` (paid by `missed_swing_penalty`), `early_swing_penalty`, `close_engagement`, rolling per round and for the live round; also in `/api/state` as `info.reward_breakdown`); Share & View has Compute Hardware, Team size (1v1 – 10v10), Share & Access and the camera / layer toggles.
* **Live reward feed (two columns):** **TEAM A** on the left, **TEAM B** on the right; a reward that repeats collapses into one line with `x N`, and the most frequent rewards of the last 60 s sit under each column. **Declutter 3D labels** hides the floating +/- labels over the 3D arena while the feed keeps every event (remembered in your browser).
* **Errors** appear in plain English in a red banner, with the raw message underneath. A successful save shows a calm **green** banner instead ("Saved ..."), which fades after 8 s.
* **Visual AI Smart Suggestion Advisor:** when the AI Combat Coach sees the bot repeating a mistake that has a 1-click fix, a card pops up (during training, once per finding; untick **Show new suggestions automatically while training** to stop that) with a before / after graphic (an estimate, not a promise), the exact **Current -> Suggested** values and one plain sentence. **Allow & Apply** saves the fix to `config/rewards.json` / `config/settings.json` (never a brain file); **I'll Change Them Myself** opens Control Hub > Tuning with those sliders expanded and highlighted.
* **Phones and small windows (768 px wide or less):** the top bar wraps, the four KPI cards form a 2 x 2 grid and Speed / Arenas / Stage wrap inside the screen; nothing scrolls sideways, also on a 390 px phone.
* **Bot Eye View (first-person POV).** Click either fighter box (**TEAM A** / **TEAM B**, or one bot's row) or use the **Camera: Orbit | 1st-Person POV | Split PiP** switch at the top left of the arena, and the camera locks into that bot's eyes: eye height 1.62 blocks, a smooth yaw / pitch that equals the angles the network acts on, the held sword / axe with its swing and cooldown animation, and a red vignette when it takes damage. The **Red_01 / Blue_01** buttons switch the eyes with one click; **Split PiP** shows the POV as a picture-in-picture next to the orbit view (it fits a 390 px phone without sideways scrolling), **Orbit** brings the spectator camera back. On top of the POV, **What the AI Sees** draws a dynamic crosshair, the 20 degree aim cone (`combat.swing_aim_cone_deg`) and the 3.15-block reach ring (`combat.max_swing_reach`): **green** when the crosshair is on the enemy hitbox and in reach, **amber** when in reach but off the hitbox, **red** out of reach. The live strip shows Distance, Yaw Err, Pitch Err, Charge % and Enemy Velocity and the **Smart Swing Gate** decision: `SWING READY`, `HELD: OUT OF REACH`, `HELD: OFF CONE` or `HELD: CHARGING`. It is a viewer-only render: the network inputs, training and the frozen 172-input contract are untouched.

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

### Brains: self-contained folders (never a `.zip`)

```
models/<name>/weights.pt             policy + optimizer state + RunningMeanStd (uncompressed, saved from CPU tensors, loaded with map_location="cpu")
models/<name>/metadata.json          model_name, display_name, elo, total_steps, episodes, device (backend of the last save), skills (enabled skill ids),
                                     kit_preset, stage, created_at, last_updated, tensor-shape signature
models/<name>/rewards_snapshot.json  the exact reward configuration active when the checkpoint was saved
models/<name>/league/                LEARN 6/6 Pro League checkpoint pool (index.json + <id>.pt; never weights.pt / metadata.json)
models/trash_backups/<name>_<timestamp>/   brains you deleted (soft delete, restorable)
models/trash_backups/legacy_zips/          old .zip checkpoints and the pre-refactor backup, moved out of the active list after migration
models/trash_backups/update_backups/       what the updater (UPDATE_REPAIR.bat / update-repair.sh) backed up before pulling
~/.mc-rl-bot-backups/                      the external backup vault OUTSIDE the repository (see below)
```

**External backup vault (`~/.mc-rl-bot-backups/`, `%USERPROFILE%\.mc-rl-bot-backups\` on Windows).** Your brains can never be lost by moving, updating, deleting or re-cloning the repository folder: every brain folder (with `frozen_skills/`), `models/.active.json`, your own skill folders and `config/settings.json` / `config/rewards.json` are also copied to a folder in your user profile. The copy is refreshed on every brain save (autosave, **Stop** / **Ctrl+C**, a new brain), on **Duplicate**, **Rename**, **Delete** and **Restore**, whenever skills are switched or frozen, on every launcher start and first thing in Update & Repair (`UPDATE_REPAIR.bat` / `update-repair.sh`). Only changed files are copied (temp file, then rename), and nothing in the vault is ever deleted: a renamed or deleted brain's old copy moves to the vault's `trash/`. **Automatic restore:** when the launcher or the dashboard starts and `models/` has no brain at all (a moved or fresh clone) while the vault has some, the brains, custom skills, the active-brain selection and your settings come back before anything starts (a `settings.json` you already edited is never replaced; new default keys are merged in). **Brains > Restore From External Backup** on the dashboard copies back whatever this folder is missing at any time, and never overwrites a brain, skill or setting you have. `MCRL_VAULT=<folder>` moves the vault (it must be outside the repository), `MCRL_VAULT=off` turns it off; `node bot/vault.js status | sync | restore` does the same by hand. Several clones on one PC share the vault, so give brains in different clones different names.

Copy a folder into `models/` to add a brain, copy it out to share it: it is discovered automatically. In the dashboard open **Brains** (the Control Hub drawer tab, or click the save status chip):

* **Create New Brain** - a genuinely fresh, untrained policy (random weights, 0 steps). It never copies another brain.
* **Duplicate** - clones `models/<source>/` into `models/<copy>/`; **Clone Brain** does the same in one click as `<source>_pro`. Both copy through a hidden temp folder and only read the source.
* **Compare Brains** - two brains side by side (Elo, steps, Hit %, Win %, Early-Swing %, Avg Combo, Pro Gauntlet tier) with a radar chart.
* **Rename** - renames the folder and updates `metadata.json` and the active / sparring selection.
* **Set Active Brain** - switches live (the outgoing brain is saved first; each brain keeps its own Elo, rounds and skill set). **Set Sparring Opponent** makes Team B play a frozen copy.
* **Delete (Move to Trash)** - soft delete into `models/trash_backups/`; the **Trash / Restore** tab has **Restore** (never overwrites a brain with the same name) and **Delete Forever** for one entry.
* **Export Brain / Import as New Brain** - portable sharing without ever touching `models/` and without a `.zip`: **Export Brain** writes `exports/<brain>-<YYYYMMDD-HHMMSS>/` (git-ignored, next to `models/`) with `weights.pt`, `metadata.json`, `rewards_snapshot.json`, `frozen_skills/` and a `brain.json` manifest (the network contract and a SHA-256 checksum per file). Send that folder to a friend; they drop it into their own `exports/` folder, and **Shared Brains > Import as New Brain** checks every checksum and creates a **new** brain (`<name>-imported` if the name is taken; nothing is ever overwritten). `POST /api/models/export {name}`, `POST /api/models/import {id, name}`.

A brain trained with a different observation layout is rejected with a message. `python -m rl.brains inspect default_brain` strict-loads a brain against the frozen network contract (172 inputs, action heads `[3,3,2,2,2,9,7,2,10]`, `[256, 256]` layers) and prints its steps, Elo and shape check without changing anything. `metadata.json` also keeps `training_history` (one point per autosave) and `gauntlet_history` (Pro Gauntlet scorecards); saves never drop keys they do not own. Autosave overwrites only the active brain's folder.

**Peak-Elo & Best-Gauntlet Snapshot Guard (`models/<name>/best_peak/`).** Self-play Elo goes up and down, so the best weights a brain ever had are kept apart: when a save reaches a new highest Elo after at least 50,000 steps, or a Pro Gauntlet scores a better win % than every earlier one, `weights.pt` and a `metadata.json` are copied (temp file, then rename) into `best_peak/` and made read-only. A dip never touches it. The first save of a brain that has weights but no `best_peak/` yet (for example `default_brain` from an older version) first keeps its saved weights there, so training can never lose them. `metadata.json` `best_peak` records the Elo, the gauntlet win %, the reason and the time, and the Brains tab shows it. `python -m rl.brains peak <brain> [new name]` copies the snapshot into a new brain (`<brain>-peak`; nothing is overwritten) that you can select, duplicate or match. Command line: `python -m rl.brains list|create|select|rename|duplicate|delete|restore|purge|verify|migrate|peak|skills|skill-mode|skill-reset` (`select <brain>` also loads that brain's skill modes into `config/settings.json`; `verify` checks every brain's `weights.pt` (CPU-loadable), `metadata.json`, `rewards_snapshot.json` and `frozen_skills/`, and warns about `.zip` files in `models/` and skill modes that differ from `config/settings.json`). Pausing the trainer drops queued swings, and a swing with no opponent in melee range does nothing (no missed-swing penalty). API: `GET /api/models` (read-only alias `GET /api/brains`), `POST /api/models/select | create | rename | duplicate | clone | delete | restore | purge | export | import`.

### Skills: add your own in `skills/`

Every folder in `skills/` with a valid `skill.json` is a toggleable skill. Skills are discovered at startup (and when the folder changes), with no hard-coded list. **Shipped starter set (deliberately small): `sword_pvp`** (sprint-crits, W-tap combos, hit-selecting, cooldown discipline; item `sword`), **`axe_pvp`** (item `axe`; paid for disabling the enemy's shield) and **`shield_pvp`** (paid for blocked hits). `skills/_template/` is a copy-me starting point and is ignored. Core mechanics that no skill claims (spacing, facing the enemy, missed swings, jump-reset, winning / dying, damage taken) are always on, so a brain can never learn to avoid fighting just by switching a skill off. Drop any new folder into `skills/` and it is discovered without a restart of the code (no hard-coded list).

A skill **claims** reward keys (`config/rewards.json`) and item actions. While it is off (or frozen, for rewards), the rewards it claims are not paid and its items become "keep the current item", so you can train or deploy a brain with only the skills you want. Rewards and items that no skill claims (winning, dying, `hit_landed`, `damage_taken`, ...) stay on. Switch skills in the **Skills** tab of the Control Hub; the choice is stored per brain in `models/<name>/metadata.json` (`skills`, `skill_modes`) and as the session value in `config/settings.json` (`"skills": {"enabled": [...], "disabled": [...]}`). A skill in neither list uses its `enabled_by_default`.

**Skill Selector.** **+ Edit / Add Skill** in the Skills tab asks **"Which skill do you want to edit?"**: the shipped `sword_pvp`, `axe_pvp` and `shield_pvp` are shown read-only (their `skill.json` stays as shipped; set their mode and tune their rewards in Tuning), and **+ Create New Custom Skill** creates `skills/<id>/` from `skills/_template/` (your own folder: git-ignored, off until you set it to Train, backed up to the vault) or edits one you made (`POST /api/skills/save`).

#### Freeze (Keep & Use): protection against catastrophic forgetting

Each skill has three modes, chosen per skill in the **Skills** tab (Simple and Advanced) and saved in `models/<name>/metadata.json` (`skill_modes`) and `config/settings.json` (`skills.modes`):

| Mode (dashboard label) | `mode` | What happens |
|---|---|---|
| **Train (Editable)** | `active` | The bot uses the skill and its rewards are paid, so the policy keeps changing. Use this to teach a skill, or to retrain it on new reward rules (for example from a positive to a negative reward). |
| **Freeze (Keep & Use)** | `frozen` | The bot keeps using the skill, but its rewards are no longer paid and the learned behaviour is protected from being overwritten. |
| **Off** | `off` | No rewards, no item actions. Its saved snapshot stays on disk. |

The network is one shared MLP, so a skill cannot be isolated by freezing "its" weights. When you freeze a skill, the policy is saved to `models/<name>/frozen_skills/<skill_id>/` (`policy.pt` + `skill_snapshot.json`). From then on, every PPO update is followed by a few **behavioural-cloning (KL) steps** that pull the current policy back toward that snapshot on the states of the latest rollout, restricted to the action heads the skill owns (`"heads": [..]` in `skill.json`; empty = all heads). Training other skills can still move the policy, but not away from what the frozen skill does. Tune it with `training.frozen_kl_coef` (default `1.0`; `0` disables the guard) and `training.frozen_kl_steps` (default `16`).

Typical multi-skill workflow: train `sword_pvp` as **Train**, switch it to **Freeze (Keep & Use)**, then train `axe_pvp` and `shield_pvp` as **Train**; the frozen skill is still used and is not forgotten. The snapshot is created the moment you freeze (a copy of the saved weights, replaced by a snapshot of the live model on the trainer's next rollout). Switching a frozen skill to **Off** and back keeps the snapshot; switching to **Train** unlocks it for retraining but also keeps the old snapshot. Only **Reset Skill** (with a confirmation) deletes it. Snapshots travel with the brain when you rename, duplicate or trash it. Command line: `python -m rl.brains skills <brain>`, `skill-mode <brain> <skill> active|frozen|off`, `skill-reset <brain> <skill>`; API: `POST /api/skills {id, mode}` and `POST /api/skills/reset {id}`. This is a soft guarantee (a distillation penalty, not a hard weight lock): a very large reward signal on other skills can still pull the policy a little.

**Create a skill:** copy `skills/_template/` to `skills/<your_id>/` (lowercase letters, digits, `_`; the folder name must equal `id`) and edit `skill.json`:

```json
{
  "id": "my_skill",
  "name": "My Skill",
  "description": "What it teaches",
  "category": "combat",            // combat | movement | utility | team
  "enabled_by_default": true,
  "rewards": ["hit_select_bonus"],  // reward keys from config/rewards.default.json that this skill owns
  "heads": [8],                    // optional: action heads a frozen skill protects (empty = all)
  "items": ["bow"],                 // sword, axe, bow, wind_charge, ender_pearl, cobweb, golden_apple, heal_potion, buff_potion
  "observation_hooks": [], "action_hooks": [], "reward_hooks": [],   // optional documentation of what the skill touches
  "hooks": { "python": "hooks.py" }  // optional
}
```

`hooks.py` may define `adjust_reward(reward, ev, values)` (return the new reward) and `mask_action(actions)` (return a modified numpy copy); both are optional, only run while the skill is on, and an exception in them is reported once and skipped. Folders starting with `_` are ignored; an invalid `skill.json` is skipped and shown in the Skills tab. The updater backs up the whole `skills/` folder and never overwrites your own skill folders.

### Rewards: anti-pacifist tuning

`config/rewards.default.json` ships these combat defaults so the bot attacks instead of stalling:

| Key | Default | Meaning |
|---|---|---|
| `optimal_spacing_per_tick` | `0.03` | small reward per tick at the ideal 2.35 - 2.95 block distance (`spacing_min` / `spacing_max`); it stops after 200 engaged ticks (10 s) in which the bot neither landed nor took a hit and resumes after the next hit, so it cannot be farmed without fighting |
| `facing_away_per_tick` | `-0.05` | penalty per tick for looking away from the enemy |
| `missed_swing_penalty` | `-0.12` | a melee swing in reach that misses completely: firm enough that a clean miss costs more than waiting a tick for the crosshair (renamed from `missed_swing`; a value you tuned yourself moves over, an untouched old default -0.18 or -0.05 becomes -0.12) |
| `close_engagement_bonus` | `0.06` | per tick while facing the enemy and closing in at 1.8 - 3.2 blocks: the bot hunts instead of backing up (stops after a 200-tick stall without hits, like spacing) |
| `early_swing_penalty` | `-0.15` | penalty for swinging before the weapon is 90 % charged (`combat.min_attack_cooldown`); always below `missed_swing_penalty` |
| `passive_stall_per_s` | `-0.15` | per second of standing off without hitting or being hit, after a `stall_grace_s` (2.5 s) grace; capped per round |
| `empty_jump_penalty` | `-0.02` | a jump that is neither a jump-reset, a falling-crit set-up nor a gap close (light: jumping is part of moving) |
| `crosshair_lock_per_tick` | `0.04` | per tick while the crosshair is on the enemy's hitbox, swing or not: aim is paid for directly |
| `on_target_hit_bonus` | `0.85` | on top of `hit_landed` for a hit landed with the crosshair on the hitbox |
| `facing_away_angle_deg` | `25` | how far (degrees) the view may drift off the enemy before `facing_away_per_tick` applies |

Positive engagement rewards: `hit_landed`, `sprint_crit_bonus`, `w_tap_combo_bonus`, `hit_select_bonus`, `jump_reset_bonus`, `kill_win`. Penalties: `damage_taken`, `death_loss`, `ring_out_penalty`, `missed_swing_penalty`, `early_swing_penalty`, `facing_away_per_tick`. All are sliders in Advanced mode, in the five accordion cards of the Rewards Studio (each slider still names its skill / item profile: Outcome, Melee, Sword, Axe & Shield, Bow & Crossbow, Pearls & Wind Charges, Cobwebs, Potions & Golden Apples, Movement, Team, Spacing & Aim), and editable in `config/rewards.json`.

### Smart Swing Gate: hit %, not air swings

Without a gate a policy clicks about 2.5 times a second even 5 - 12 blocks away: every air swing resets the weapon cooldown, so it arrives with an empty charge and HIT % sinks to about 12 %. With **`combat.smart_swing_gate`** on (the default; Control Hub > Tuning > 1. Aim & Crosshair) a melee click only becomes a swing when it can land:

* the enemy is within **`combat.max_swing_reach`** (3.15 blocks), measured now and one tick ahead with both players' velocity, so a sprinting bot swings on the exact tick it arrives;
* the crosshair is within **`combat.swing_aim_cone_deg`** (20°) of the enemy, sideways and up / down;
* the weapon is at **`combat.min_attack_charge`** (0.90) or more, except when an axe breaks a raised shield.

A held click does nothing (no swing, no cooldown reset, no penalty), so the weapon stays at 1.00 for the first tick in reach. Inside reach, on aim and charged, every click swings at once: a full-charge sword hit every ~0.625 s, chained with the W-tap sprint reset. Together with `missed_swing_penalty` (-0.12), the crosshair rewards (`crosshair_lock_per_tick` 0.04, `on_target_hit_bonus` 0.85) and the bigger hit / combo / pressure rewards the target is **50 - 75 % HIT %** and **18+ HITS/MIN**. The Hit % card shows both (HITS/MIN = the learner's landed hits per minute of game time per arena, so 20x training does not inflate it), and so does the Coach & Replays tab. The **AI Combat Coach** flags **Excessive Out-of-Range Swings (Low Hit %)** (HIT % < 30 over the last 20 rounds; 1 click turns the gate on and sets `missed_swing_penalty` -0.18) and **Too Passive (Low Hits/Min)** (HITS/MIN < 18 while HIT % > 50; 1 click raises `forward_pressure_bonus` and the combo chain bonuses). The gate is part of Best Optimization; `"smart_swing_gate": false` gives the brain every click back. `combat.crit_timing_assist` (renamed from `crit_assist`) is off by default: holding a swing for the falling crit let knockback carry the enemy out of reach.

### Reward category switches, "?" help and Relentless Rush

**Category Reward Freeze Switches** (Control Hub > Tuning, `POST /api/rewards/categories`) group all 37 rewards into five categories: **Aim & Crosshair**, **Melee & Combos**, **Movement & Spacing**, **Shields & Utility** and **Survival & Match**. Switching a category off pays 0 for every reward in it from the next rollout (the trainer's `SkillSet.blocked_rewards` and the dashboard's reward flashes both follow it), while the slider values in `config/rewards.json` stay as they are; the choice is saved in `config/settings.json` `rewards_enabled`. An amber warning shows while **Survival & Match** (the win / loss signal) is off.

**Rewards Studio.** Control Hub > Tuning shows the same five categories as numbered, collapsible accordion cards (**1. Aim & Crosshair**, **2. Melee & Combos**, **3. Movement & Spacing**, **4. Shields & Utility**, **5. Survival & Match**); each card holds the rewards and penalties of that behaviour plus the combat tunables that shape it (the swing gate and aim in card 1, swing charge and crit timing in card 2, sprint reset in card 3, the axe and healing in card 4, round length and kit in card 5). **Search** filters by name, key or help text and **Show Modified Only** lists just the values that differ from Best Optimization.

Every reward slider and every combat tunable has a **"?"** button (keyboard and touch friendly; Escape or a tap outside closes it) that explains what it does, the recommended value, and what happens when it is too low or too high.

**Relentless Rush** (one-click card in Tuning, `POST /api/tuning/rush`) lays the calibrated inside-reach values over your current tuning, every other slider keeps its value: swing the moment the enemy steps into 3.15 blocks within a 20° cone at 90 % charge, an ideal band of 2.35 - 2.95 blocks, a crosshair locked on the hitbox (+0.04 a tick), on-target hits (+0.85), `hit_landed` 1.6, `forward_pressure_bonus` 0.80, `close_engagement_bonus` 0.06, clean misses -0.12 and spam clicks -0.15 (crit timing assist off, facing-away angle 25°, empty jump -0.02, falling crit 1.0, jump-reset 0.75). These are also the shipped defaults; an install that still has the untouched previous defaults is moved to them on start, values you tuned yourself are kept.

### Best Optimization (Recommended)

The shipped defaults are a tuned 1.21.11 PvP setup, and the **Best Optimization (Recommended)** card at the top of the Tuning tab (also the first **Behavior** preset in Simple mode) restores and saves all of them in one click: the 37 rewards in `config/rewards.json` and every combat / aim / round value in `config/settings.json` (`POST /api/tuning/best`). Your kit and every other setting are kept. The card shows **Active** while everything matches and **Custom** (with the number of differences) after an edit. Existing installs keep their own `config/*.json` values until you click it.

| Setting | Before | Best | Why |
|---|---|---|---|
| `combat.min_attack_cooldown` | 0.88 | **0.90** | vanilla crits, sprint knockback and sweeps need more than 90 % charge |
| `combat.smart_swing_gate` / `max_swing_reach` / `min_attack_charge` / `swing_aim_cone_deg` | on / 3.65 / 0.85 / 52° | **on / 3.15 / 0.90 / 20°** | swing only inside real reach, on the hitbox and fully charged, yet the moment the enemy steps inside it |
| `combat.crit_timing_assist` (was `crit_assist`) | on | **off** | holding a swing for the falling crit let knockback carry the enemy out of reach |
| `missed_swing_penalty` / `early_swing_penalty` / `empty_jump_penalty` | -0.05 / -0.10 / -0.1 | **-0.12 / -0.15 / -0.02** | a clean miss and a spam click cost more than one tick of waiting; an ordinary jump costs almost nothing |
| `crosshair_lock_per_tick` / `on_target_hit_bonus` / `facing_away_angle_deg` | (new) / (new) / 45° | **0.04 / 0.85 / 25°** | aim is paid for directly; drifting more than 25° off the enemy counts as facing away |
| `falling_crit_bonus` / `jump_reset_bonus` | 1.8 / 0.5 | **1.0 / 0.75** | crits stay worth it without baiting jumps out of reach; a good jump-reset keeps the bot in the trade |
| combos x2 x3 x4+ / `forward_pressure_bonus` | 0.6 1.0 1.4 / 0.45 | **0.85 1.35 1.85 / 0.80** | relentless chained pressure |
| `hit_landed` / `close_engagement_bonus` / spacing | 1.3 / 0.03 / 2.75 - 3.15 | **1.6 / 0.06 / 2.35 - 2.95** | Relentless Rush: hunt inside reach instead of hovering at its edge |
| `combat.axe_cooldown_ticks` | 20 | **22.22** | the kit's iron axe swings 0.9 times a second (20 / 0.9 ticks), so early axe swings are now caught |
| `reaction_delay_ticks` | 1 | 1 | 50 ms, a good connection (the Python fallback is now 1 too) |
| `humanize_aim` + aim | 0.5 / 0.55 / 35° / 25° | **Snappy: 0.65 / 0.8 / 50° / 35°** | GCD-aligned flicks fast enough for a strafing target; 50° never cuts the brain's 30° turn |
| `episode.max_steps` / `stalemate_s` | 2400 / 20 | 2400 / **15** | a Full Utility fight fits in 120 s; stalling for 15 s ends the round |
| `kill_win` / `death_loss` | 12 / -8 | **15 / -10** | the result outweighs every farmable bonus |
| `ring_out_penalty` | -5 | **-22** | falling out was cheaper than dying, an escape hatch |
| `damage_taken` | -0.5 | **-0.8** | an even trade still nets ≥ 0, losing one 1-for-2 is negative |
| `pearl_play_bonus` | 0.7 | **1.3** | a pearl costs 5 HP (`damage_taken`), so a good one used to be net negative |
| `wind_charge_play_bonus` | 1 | **0.5** | a stack of 16 can no longer out-pay a win |
| `shield_disable_bonus` | 1.4 | **1.8** | breaking a shield with the axe opens 5 s of free hits |
| `hit_select_bonus` / `bow_hit_bonus` / `smart_heal_bonus` | 0.3 / 0.6 / 0.6 | **0.5 / 1 / 0.8** | worth learning without beating a clean melee combo |

The pro combat rewards (falling crit 1.0, the combo chain x2 / x3 / x4+ 0.85 / 1.35 / 1.85 within 1.25 s, forward pressure 0.80 inside 3.2 blocks or while closing after a hit, close engagement 0.06, missed swing -0.12, empty jump -0.02, passive stall -0.15 per second) shape real 1.21.11 PvP habits, and the other rewards (hit 1.6, crit 2, W-tap 1.1, jump-reset 0.75, strafe 0.05, block 0.3, cobweb 0.6, wasted heal -0.5, retreat 0.1) and the two per-tick anti-pacifist values (spacing 0.03, facing away -0.05) are unchanged. A test (`scripts/tests/best-optimization.test.js`) checks every preset against these rules: ring-out ≤ death, a good pearl pays more than its 5 HP, an even trade is never negative, and wind charges, heals and cobwebs can never out-pay a win. These values are principled from the game mechanics, not measured on a long training run: if a brain trains better with your own values, keep them. Crystal and Mace PvP are not part of the kit or the action space, so there are no rewards for them.

**Defaults vs. your files.** `config/settings.default.json` and `config/rewards.default.json` are tracked. `config/settings.json` and `config/rewards.json` are your local copies (git-ignored): they are created from the defaults when missing, new default keys are merged in on start and after updates, your values are never overwritten, and **Apply Best Optimization** restores them from the `.default.json` files. **Self-healing:** the shipped defaults are also built into the code (`bot/defaults.js`, kept identical to the two `.default.json` files by a test), so deleting or corrupting `config/settings.json`, `settings.default.json`, `rewards.default.json` (or the whole `config/` folder) never stops `START.bat` / `start.sh`, `UPDATE_REPAIR.bat` / `update-repair.sh`, `scripts/setup_local_server.js`, the bot server or the Python trainer: every entry point recreates the missing files on start (Python asks `node bot/defaults.js`), and an unreadable file is first kept next to it as `<name>.broken` (git-ignored). `node bot/defaults.js` repairs the folder by hand.

### Anti-forgetting: `last_good/` rollback and PPO stability

Long self-play runs can quietly get worse. Every `stability.benchmark_every_steps` (125,000) steps training plays a fixed-seed benchmark (6 rounds against each of the 5 core pro archetypes, seed 1234). A good result is kept in **`models/<brain>/last_good/`** (weights, the Adam optimizer, the LR state and the scores; separate from `best_peak/`). If the win % or the composite score drops by more than 12 % (`stability.max_drop`), or early swings / stalling jump, training **rolls weights and optimizer back** to `last_good/` and scales the learning rate x0.75 (`stability.lr_backoff`, never below 5e-5). Every rollback is logged in `metadata.json` `rollback_history` and shown in **Advanced > Telemetry > Training Stability** and by the Coach.

PPO itself is kept steady: a cosine learning rate from 3e-4 to 8e-5, `target_kl` 0.03, an entropy floor `rl.min_ent_coef` (0.008) that even a 3,000+ Elo brain keeps, reward weights reloaded only between rollouts, filler steps of arenas that are not ready left out of every minibatch, and the opponent pool saved to `models/<brain>/pool/` so a restart keeps it. At least 25 % of the arenas spar against pinned pro archetypes in every stage (unrated), and after a promotion 20 % of the arenas keep the previous stage's opponent, fading out over 100,000 steps.

### Training speed: 1x / 5x / 20x / Max (lockstep)

The **Speed** buttons (quick controls under the KPI cards, `POST /api/speed {"preset": 1|5|20|"max"}`) sets the local PaperMC tick rate: **1x** = 20 TPS (real time), **5x** = 100 TPS, **20x** = lockstep turbo toward 400 TPS, **Max** = adaptive 20 - 200 TPS. A faster server alone does not speed training up, because the bots' own physics and the step loop used to run on the wall clock. With `pacer.lockstep` on (the default) the whole loop runs on **game time** instead (`bot/clock.js`):

* every server's `GameClock` advances at the measured `server TPS / 20` (from the `ticking_state` / `update_time` packets), so one 50 ms game tick lasts 2.5 ms of wall time at 400 TPS;
* the Mineflayer physics of every bot is driven by that clock (mineflayer's own unmodified `physics.js`, run with an injected clock and one shared scheduler), so a bot moves 20 physics ticks per 50 ms of wall time at 20x instead of 1;
* the Node step loop waits one game tick (`50 ms / multiplier`) instead of 50 ms, and combat timers (attack cooldown, stalemate, hurt time) count game time, so a full-charge swing is still 12.5 server ticks at any speed;
* dashboard stats, the training log and replay frames are handed off after the step is sent (`setImmediate`), never in its way.

**20x is adaptive:** it starts at 200 TPS and climbs +40 TPS after two healthy 2 s windows up to `pacer.turbo_tps` (400). Lost Step-Acks, a server that cannot keep its rate, or game ticks per step above `pacer.lockstep_tolerance` (1.25) cut the rate (backpressure) and remember a lower ceiling for 30 s, so a slower PC settles on the fastest rate it can actually keep. The **Steps/s** card shows the effective multiplier, the TPS and the live PaperMC tick time, for example `18.8x real time · 20x 376/400 TPS · 1.9 ms MSPT`, and **Advanced > Telemetry > Tick pacer** shows the rate, the target, `speed_x` and the game ticks per step (≈ 1 is lockstep). What you get depends on your CPU, the Python round trip and the number of arenas; with fewer arenas each step is shorter. Lockstep also makes 5x and Max advance one game tick per step (the same as real 20 TPS play in Fight Bot and Screen Control); `"pacer": {"lockstep": false}` in `config/settings.json` brings back the old wall-clock behaviour.

**How to try 20x:** start `START.bat` / `./start.sh`, click **Training**, then **Speed 20x** (quick controls under the KPI cards). Within about 10 s the Steps/s card should read well above `1x real time` and Tick pacer `ticks/step` should stay near 1. If the rate keeps dropping, lower the **Arenas** count with the dropdown or **-** (or turn on **Auto**).

### PaperMC server: 8 GB RAM, ultra-low-pause JVM and MSPT tuning (< 2.5 ms per tick)

At 400 TPS (20x) every server tick has 2.5 ms. The local server starts with **`-Xms2G -Xmx8G`** and these flags (`local_server.max_ram` / `min_ram` / `java_args` in `config/settings.json`):

```
java -Xms2G -Xmx8G -XX:+UseG1GC -XX:+AlwaysPreTouch -XX:+PerfDisableSharedMem -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=15 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M -XX:G1ReservePercent=15 -XX:InitiatingHeapOccupancyPercent=20 -Dio.netty.eventLoopThreads=4 -jar paper.jar --nogui
```

`-XX:+AlwaysPreTouch` maps every page of the initial heap at start-up (no page faults mid-tick), `-XX:+PerfDisableSharedMem` drops the `hsperfdata` shared-memory file (Windows / antivirus stalls on every GC), G1 aims for 15 ms pauses with early concurrent marking, and Netty gets a fixed pool of 4 threads. Pick **4G, 6G, 8G or 12G** with `node scripts/launcher.js --server-ram 6G` (saved to `local_server.max_ram`; `MCRL_SERVER_RAM=6G` for one run) or edit `config/settings.json`; use less than your PC's free RAM. `-Xms` is never above `-Xmx`, an `-Xmx` / `-Xms` in your own `java_args` is replaced by these values, a flag you set yourself wins over the built-in one, and only the G1 flags are left out when your `java_args` choose another collector (for example ZGC). A `config/settings.json` that still lists the previous default flags exactly is moved to the new list on start; a list you edited stays as it is.

Every server start also tunes `local_server/` (only the keys below, each checked against the files Paper 1.21.11 generates, so Paper logs no unknown keys; your other lines stay and a second start changes nothing):

| File | Keys |
|---|---|
| `server.properties` | `network-compression-threshold=-1`, `sync-chunk-writes=false`, `rate-limit=0`, `pause-when-empty-seconds=-1`, `spawn-protection=0`, `allow-nether=false`, `generate-structures=false`, `view-distance` = max(2, ceil(`arenas.width` x 1.45 / 16)) (3 for the default 33-block arena, 6 for 63; `npm run doctor` re-applies it), `simulation-distance=2`, no mob / animal / NPC spawns, `max-tick-time=-1`, `entity-broadcast-range-percentage=100` |
| `bukkit.yml` | `spawn-limits` (monsters, animals, water-animals, water-ambient, water-underground-creature, axolotls, ambient) `0`; `ticks-per` autosave and every `*-spawns` `0`; `settings.warn-on-overload: false` (no "Can't keep up!" spam) |
| `spigot.yml` | `moved-wrongly-threshold: 100.0`, `moved-too-quickly-multiplier: 100.0` (no rubber-banding or log spam at 20x or after Wind Charge launches), `save-user-cache-on-stop-only: true`, `commands.log: false`, `nerf-spawner-mobs: true`, `entity-activation-range` 1 block for every non-player type and `tick-inactive-villagers: false`, `entity-tracking-range` players 48 (more for floors wider than 33, so the whole arena stays visible), misc / other / animals / monsters / display 16, stats / advancements not saved |
| `config/paper-world-defaults.yml` | `chunks.auto-save-interval: -1`, `chunks.delay-chunk-unloads-by: 0s`, `chunks.max-auto-save-chunks-per-tick: 0`, `collisions.max-entity-collisions: 1`, `environment.optimize-explosions: true`, `misc.update-pathfinding-on-block-update: false`, `misc.redstone-implementation: ALTERNATE_CURRENT` |
| `config/paper-global.yml` | `watchdog.early-warning-delay` / `early-warning-every` `30000` (no thread dumps during 60-arena rebuilds or 20x burst resets; Paper 1.21.11 has no spike-detector setting) |

Two values differ on purpose from common tuning guides: `ticks-per.*-spawns` is `0`, not `-1` (Bukkit replaces a negative value with the vanilla spawn interval, so `-1` turns spawning back on), and `entity-broadcast-range-percentage` stays `100` (Paper multiplies every `spigot.yml` tracking range by it: `25` would shrink the 48-block players range to 12 blocks and fighters would lose sight of each other). The referee turns off world saving (`save-off`, back on at shutdown), drops chunks an older arena layout forceloaded (`forceload remove all`, then each arena forceloads only while it is built), weather, the daylight cycle, random ticks, mob spawning and the other per-tick game rules the arenas do not need.

**Live MSPT.** Every 2 s (`pacer.mspt_poll_ms`) the referee asks Paper `/mspt`; the 5 s average (smoothed) appears in the **Steps/s** card (`18.8x real time · 20x 376/400 TPS · 1.9 ms MSPT`) and in **Advanced > Telemetry > Tick pacer**. Without a reply it is estimated from the measured TPS while the server falls behind (shown as `~4.1 ms`). 20x climbs toward 400 TPS only while MSPT is under `pacer.mspt_ramp_ms` (2.2 ms), holds between 2.2 and `pacer.mspt_throttle_ms` (3.5 ms), and above 3.5 ms (when the tick no longer fits its budget) eases off by at most 15 % per 2 s window to the rate those ticks sustain, so lockstep keeps one decision per server tick.

**Compact arena grid.** Arenas sit on an 8-column grid (60 arenas = 8 rows), 128 blocks apart (`arenas.spacing` `0` = compact; the widest 63-block floor plus a 64-block gap, in whole chunks), so 60 arenas fit in about 944 x 944 blocks instead of a 29,500-block line. At the default 33-block width (view-distance 3) the 95 empty blocks between floors are more than the players tracking range (48) and the (3 + 1) chunks a fighter is sent, so no fighter is sent another arena's entities or chunks; the pitch does not change with the arena width, so resizing never moves an arena. An old `"spacing": 500` in `config/settings.json` moves to `0`; a spacing you chose (at least the width + 64) is kept.

### Pro League, Auto Arena Optimizer, Pro Gauntlet, Coach and Replays

**LEARN 6/6 8-Archetype Pro League.** Once a brain reaches the last stage (`team_selfplay`, LEARN 6/6), each arena's opponent is picked by prioritized fictitious self-play (PFSP): about 35 % of arenas play the current brain (self-play), about 35 % play one of 8 scripted pro archetypes (W-Tap Rusher, Hit-Select Baiter, Crit Jump-Reset, Strafe Mix-up, Shield-Axe Breaker, Aggro Punisher, Utility Duelist, Adaptive Hybrid) and the rest play saved checkpoints of the brain itself (taken every 204,800 steps and at 2000 / 2500 / 2800 / 3100 Elo, kept in `models/<brain>/league/`, at most 6). Opponents the brain beats less often are picked more often. Rounds against archetypes are **unrated**: they never move Elo or the rolling win rate, so a scripted bot cannot inflate the rating. Watch it in **Advanced > Telemetry > Pro League**: games, live win % (last 10), rolling win % (last 50), pick chance and arenas per opponent. Nothing to switch on: train as usual (`league.enabled`, `self_play_share`, `archetype_share` in `config/settings.json`). It is off while a sparring brain is pinned.

**Arenas dropdown.** The hero **Arenas** control is a `1` - `60` dropdown with **-** / **+** steppers (34 px touch targets) and the **Auto** toggle. Picking a number (or clicking **-** / **+**; quick clicks are sent as one change) calls `POST /api/arenas {"n": N}`: it switches the Auto Arena Optimizer off, saves `parallel_arenas` (and `auto_optimize.enabled: false`) to `config/settings.json` and is never refused for a count from 1 to 60. While idle the count is only remembered (**Active Arenas** reads `0/N`, toast *Arenas set to N*); while training, the trainer saves the brain and resizes to N arenas on the local PaperMC arena grid (picking the count that is already running just unparks every arena). Counts outside 1 - 60 get a plain 400.

**Auto Arena Optimizer.** Click **Auto** next to the **Arenas** dropdown (or `POST /api/arenas/auto {"enabled": true}`). Every 15 s it measures EQT = learner steps per second x share of swings at >= 0.90 charge and moves the number of active arenas (2 - 60, never more than are running; `auto_optimize.max_arenas`, an old saved default of 16 is raised to 60 on start) up or down to the best value for this PC. Extra arenas are parked, not restarted: their round ends as a truncation and they come back instantly. The choice is saved (`auto_optimize.enabled`); **Advanced > Telemetry > Arena optimizer** shows active arenas, EQT and the best so far. Click **Auto** again to use every arena. The speed preset **Max** paces the local server between 20 and 200 TPS by itself, **20x** climbs toward 400 TPS (see below); 1x and 5x stay fixed.

**50-Match Pro Gauntlet.** Pick the brain you want graded as the active brain (Brains), then click **Run 50-Match Pro Gauntlet** (Brains or Advanced > Telemetry). The brain plays 10 deterministic rounds against each of W-Tap Rusher, Hit-Select Baiter, Crit Jump-Reset, Strafe Mix-up and Shield-Axe Breaker on 5 local arenas at once (PaperMC starts on demand; the trainer must be running, as with every mode). Progress shows live; at the end you get a tier (**F** < 20 %, **D** 20 - 35 %, **C** 35 - 50 %, **B** 50 - 65 %, **A** 65 - 80 %, **S** 80 - 92 %, **S+** >= 92 % with >= 90 % cooldown accuracy), overall and per-archetype win %, average combo, max combo streak, falling-crit rate, damage dealt / taken, cooldown accuracy and shield-break conversion. It is inference only: weights and Elo never change; the scorecard is added to `metadata.json` `gauntlet_history` (last 20), shown in the brain list and in **Compare Brains**. Stop (or any other mode) cancels it and saves nothing.

**Scheduled auto-gauntlet (LEARN 6/6).** Every `gauntlet.auto_interval_steps` (250,000) training steps in the last stage, training saves, runs a **15-match gauntlet** (3 rounds x the 5 core archetypes, `gauntlet.auto_matches_per_archetype`), records the card in `metadata.json` `gauntlet_history` (marked `auto`), refreshes `best_peak/` on a new win % record and resumes training by itself. Set `auto_interval_steps` to `0` to turn it off; it never runs with a pinned sparring brain.

**8-Brain Round-Robin Tournament Bracket (Brains).** Tick 2 - 8 participants (saved brains, `<brain> (best_peak)` snapshots, the 8 pro archetypes, `standing_dummy` / `random`), pick the rounds per pairing (`tournament.rounds_per_pair`, default 2) and click **Start Tournament** (`POST /api/tournament/start`). Everyone plays everyone on up to `tournament.arenas` (4) local arenas at once, argmax only (two archetypes can meet: Node drives both sides). A live leaderboard ranks Wins, Losses, Draws, Avg Combo and Damage Trade Ratio (dealt / taken) and crowns a **CHAMPION**. Nothing is written: no weights, Elo or metadata change. `GET /api/tournament` gives the options and the live board.

**Live AI Combat Coach (Coach & Replays tab).** While training, it reads the last 100 finished rounds and flags early swings, retreating after landing a hit, few falling crits, combo-locks and, at 20+ arenas, tick jitter. The fixes are **root-cause diagnoses** from the round telemetry (why swings miss, how often the bot jumps, swings while still rising, jump-resets the hits it takes or backs off):

| Finding | Root cause it looks for | 1-click fix |
| --- | --- | --- |
| Low Crit Conversion | **jump-freeze**: `empty_jump_penalty` <= -0.15 or < 10 empty jumps | soften `empty_jump_penalty` to -0.04, `falling_crit_bonus` 2.5 |
| | jumps (>= 10) but swings before falling | `empty_jump_penalty` kept gentle (-0.06), `min_attack_charge` 0.92, `falling_crit_bonus` +0.5 (max 3.0) |
| Low Hit % (< 30 %) | always | Smart Swing Gate on + `missed_swing_penalty` -0.18 |
| | aim drift (off-cone misses) | `swing_aim_cone_deg` 20 + `crosshair_lock_per_tick` 0.06 |
| | reach clipping (out-of-reach misses / held clicks) | `max_swing_reach` 3.15 + ideal distance (farthest, `spacing_max`) 2.8 |
| | hurtTime spam (clicks into hit immunity) | `w_tap_combo_bonus` 1.65 |
| Combo-Locked (damage ratio < 0.75) | few jump-resets | `jump_reset_bonus` 1.15 + `strafe_switch_bonus` 0.09 |
| | backing off too often | taking-damage penalty (`damage_taken`) -0.4 + `forward_pressure_bonus` >= 0.75 |

The coach never pushes `empty_jump_penalty` harsher than -0.12. A value that is already set is never offered again (no "5 -> 5" rows: anything within 1e-6 is stripped, and a suggestion that would change nothing shows no card at all). What the coach applied is recorded in `config/settings.json` `coach_pins`, so a restart / Update & Repair never migrates it back (e.g. `missed_swing_penalty` -0.18 stays -0.18). It also raises an **Anti-Overfit Warning** when self-play Elo rose by more than 150 between the two latest gauntlet cards while the gauntlet win % fell by more than 10 points (the brain is learning to beat itself, not real fighters); its 1-click fix raises the Pro League archetype sampling share (`league.archetype_share`, up to 0.6). Fixes only change `config/rewards.json` / `config/settings.json` (used from the next rollout), never a brain.

**Replay Studio (Coach & Replays tab).** The last **25** 1v1 Match and Fight Bot duels are saved in **`replays/`** at the repository root (git-ignored, outside `models/`; one atomic `<time>-<id>.json` per duel plus `index.json`, the oldest is removed when a 26th arrives; `replay.keep` / `replay.persist` / `replay.dir`): they survive a dashboard restart. A top-down view with 3-block reach rings, the arena box and its structures at their real size, damage and reward tags, both fighters' HP, attack charge and W A S D / SPRINT / JUMP / LMB / RMB keys, a scrub bar, 0.25x / 0.5x / 1x / 2x and frame-by-frame stepping. **Highlights** are tagged automatically and shown as clickable markers on the scrub bar (a click jumps to the moment and plays it at 0.25x): **Combo Streak** (4+ hits within 1.5 s), **Falling-Crit Finish** (the final hit of a round is a falling crit) and **Shield-Break Stun** (an axe disables a shield and a sword hit lands within 1.5 s).

**Learn From My Duels / Fine-Tune on My Duels.** Tick **Learn From My Duels** in the Fight Bot dialog (off by default, saved as `demos.learn_from_duels`): while you fight the bot, your own moves are recorded as the same 43-field observation the brain sees plus the 9 action heads you pressed (movement, jump, sprint, attack, aim, shield, weapon), one atomic file per duel in `replays/human_demos/`. Then press **Fine-Tune on My Duels** on a brain in Control Hub > Brains: behaviour cloning on your duels (a KL term keeps it close to what it already knew; `demos.finetune_epochs` / `finetune_lr` / `finetune_kl_coef`), optionally followed by a self-play polish (Training on that brain). Clone the brain first (**Clone Brain**): `default_brain` itself needs an explicit confirmation. The network shape never changes (172 inputs, `[256, 256]`, heads `[3,3,2,2,2,9,7,2,10]`), Elo and steps stay, `best_peak/` keeps the pre-fine-tune weights and each run is logged in `metadata.json` `finetune_history`. CLI: `python -m rl.demos list`, `python -m rl.demos finetune <brain> [--epochs N] [--confirm]`.

**Clone, Compare and history.** **Clone Brain** copies a brain to `<name>_pro` (then `_pro2` ...) to experiment on; the original is only read. **Compare Brains** puts two brains side by side (Elo, steps, Hit %, Win %, Early-Swing %, Avg Combo, Gauntlet tier, radar chart). **Advanced > Charts > Training History** plots Elo, Win %, Hit %, Early-Swing % and Avg Combo from every autosave (`metadata.json` `training_history`). The top bar's **Access** pill shows how you are connected: Local host, Host (LAN), Host PIN or Spectator (tap it to enter the PIN).

### Fresh brains, Tuning Diff, simulated ping, Raw Input fix and warm-starts

* **+ Fresh Brain (0 Steps)** (Control Hub > Brains): random weights, 0 steps, and the rewards + combat tuning it starts with saved in `metadata.json` `tuning_snapshot`.
* **Compare Brains > Tuning Diff**: only the rewards / combat values that differ between the two brains (`tuning_snapshot`, or `rewards_snapshot.json` for older brains; `GET /api/models/tuning-diff?a=&b=`).
* **Simulated ping** (`combat.simulated_ping_ms`, 0-120 ms, Tuning > Aim & Crosshair, default 0): the brain's controls reach the server that many ms later (whole 50 ms ticks), so a brain can be trained for laggy public servers.
* **Fix Raw Input in options.txt** (Screen Control Raw Input banner, `POST /api/screen/rawinput/fix`, `python -m rl.keybinds --fix-raw-input`): writes `rawMouseInput:false` into Minecraft's `options.txt` on this PC; the original is kept once as `options.txt.mcrl-backup`. Close Minecraft first (it re-saves options.txt when it closes).
* **Warm-Start Fresh Brain from Replays** (Brains, `POST /api/models/warmstart {name}`): a new 0-step brain behaviour-cloned on your recorded duels in `replays/human_demos/` (Learn From My Duels / Record Takeover), so self-play starts from your moves. No existing brain changes; a failed warm-start moves the new brain to the trash.

### Bot Takeover: drive the bot yourself, F7 hands it to the brain

**Fight Bot > BOT TAKEOVER** sends one bot to the server in the dialog (127.0.0.1:25565 by default) and opens the **Bot Takeover** panel in place of the 3D view: the **Virtual Controller**. You drive the bot: **W A S D**, **Space** (jump), **Shift** (sneak), **R** (sprint; not Ctrl, because Ctrl+W closes the browser tab), click the pad for pointer-lock mouse look (`takeover.mouse_deg_per_px` 0.15), left click attacks the target in the crosshair, right click raises the shield / uses the item, **1 - 9** pick the hotbar slot, **T** or **Enter** opens the chat line. **F7** (or **Turn On AI Brain [F7]**) hands the bot to the active brain: the normal Fight Bot step (the 172-input observation, deterministic, Smart Swing Gate) while your keys are ignored; **F7** again (**Take Back Control [F7]**) gives it back and releases every key the brain held. A lost window focus releases your keys too. **Record Takeover Into My Duels** (off by default, `takeover.record`) saves the bot's own observation and your action per step to `replays/human_demos/`, the format **Fine-Tune on My Duels** reads. Routes: `GET /api/takeover`, `POST /api/takeover/input`, `/api/takeover/control` (`brain` / `human` / `toggle`), `/api/takeover/record`; the dashboard gets 50 frames a second during a takeover.

**Standalone Server Bot.** The bot can join any server on its own, without you joining it: in the Fight Bot dialog set the server, a **Bot username** (3 - 16 letters, digits or _; blank = `PvpBot`; saved as `takeover.username`) and the login (**Offline** for cracked / local servers, **Microsoft** for online-mode servers and LAN worlds, one bot per account; `takeover.auth`). Two switches (in the dialog and on the takeover panel, saved, applied live):

* **Auto-Hunt Nearest Player** (`takeover.auto_hunt`, `POST /api/takeover/hunt {"enabled": true}`): the AI brain drives. While the nearest real player within `takeover.hunt_radius` (64 blocks) is farther than `takeover.engage_distance` (6 blocks) the bot walks, sprints and jumps toward them; inside that distance the brain fights. **F7** still takes back control.
* **Auto-Queue & Re-Match** (`takeover.auto_requeue`, `POST /api/takeover/requeue`): after a death or a finished duel the bot waits `takeover.requeue_delay_s` (3 s) and runs `takeover.requeue_macro`, up to 12 steps `{"type": "chat", "text": "/queue sword"}`, `{"type": "hotbar", "slot": 9}`, `{"type": "use"}`, `{"type": "click", "slot": 13}` or `{"type": "wait", "s": 1}`, `takeover.requeue_step_gap_s` (0.6 s) apart; without a macro it sends `takeover.requeue_command`. A kick or a lost connection reconnects after `takeover.reconnect_delay_s` (10 s, doubling up to 60 s).

The **Bot Spectator View** on the takeover panel shows a top-down radar of the players around the bot (real players red, other bots grey, the bot as an arrow pointing where it looks), the nearby players and the chat log, and the server GUI the bot has open (a queue menu or chest; click a slot to click it in game, the slot numbers are the ones `click` steps use). Only use it on servers that allow bots (see [Playing on a multiplayer server](#4-playing-on-a-multiplayer-server)).

The spectator switch **Radar | 1st-Person Bot Eye View | Both** adds a light real-time Three.js first-person view of what the bot really sees on the server: the nearby solid, hazard (lava, fire, cactus, cobweb) and water blocks of its own world state (refreshed about twice a second), the opponent's bounding box with a name and health bar, the other players, the held hotbar item (and the whole hotbar), and the same live AI crosshair, reach ring, feature strip and Smart Swing Gate decision as the arena POV, with `AI brain (PPO policy) drives` / `You drive` and the Auto-Hunt phase underneath. It only reads: it never moves the bot, and it renders only while the takeover panel is open.

### Arenas: size, headroom and 4 layouts

Every arena is a **33 x 33** stone-brick floor (about 40 % wider than the old 25 x 25) with **20 blocks of headroom** under an invisible barrier ceiling that keeps pearls and wind charges inside. Change it in **Control Hub > Tuning > Arena** (or `POST /api/arena/layout {"layout", "width", "height"}`, saved to `arenas.width` 15 - 63 (odd), `arenas.height` 8 - 40, `arenas.layout`); running arenas are rebuilt at once. Arenas sit on the compact 128-block grid (see above), so neighbours never collide whatever the width, the 3D wireframe and the Replay Studio box follow the real size, and the observation is unchanged (172 inputs; the edge distance is normalised by the radius). Layouts:

* **Flat Standard** (default): a wide, open duel floor.
* **Pillar / Void Ring-Out**: cover pillars on the centre line and near the edges for knockback positioning and pearl recoveries.
* **Obstacle Cover**: low stone / wood cover for strafe angles and bow / crossbow / wind-charge repositioning.
* **High-Ceiling Wind-Charge**: at least 24 blocks of headroom for vertical wind-charge launches and falling crits.

Nothing is ever built on a spawn line. Big `/fill` commands are split into slabs under Minecraft's block limit, and a rebuild clears the old arena first.

### Speed internals: viewer rate, inference buffer, server tuning

* **The frame rate follows what the dashboard shows.** With no dashboard open, no frame is built at all (0 Hz). While every open dashboard hides its 3D view (a stage panel such as Screen Control or the Mode Guide, a background tab) or nothing runs, only small HUD frames go out, 4 a second (`viewer.hud_interval_ms` 250), and the page pauses its WebGL loop. Otherwise the 3D view gets **5 updates a second** while training at 20x / Max (`viewer.turbo_interval_ms` 200: the trainer's CPU goes to the step loop), 20 at 1x / 5x (`interval_ms` 50), 30 in 1v1 Match, Fight Bot, the gauntlet and the tournament (`duel_interval_ms` 33) and 50 during a Bot Takeover (`takeover_interval_ms` 20); live rates always stay between 20 and 60 Hz. Each page tells the server `{"view": "3d" | "hidden"}`, so a phone watching the HUD costs almost nothing.
* PyTorch uses `rl.cpu_threads` (4) CPU threads and `rl.matmul_precision` (`"high"`) on every device, so the trainer leaves cores for PaperMC and the bots; the frame stack swaps two pre-allocated buffers instead of copying every tick, and the training statistics never stop training on a malformed event.
* Inference outside training (`rl/inference.py`) copies observations into one **pre-allocated `torch.float32` buffer** (pinned host staging on CUDA) inside `torch.inference_mode()`, so no tensor is allocated per tick. `"inference": {"compile": true}` adds `torch.compile(mode="reduce-overhead")`, with a silent fallback to eager when the backend (a C++ compiler / Triton) is missing.
* PaperMC also gets `network-compression-threshold=-1` (no zlib on localhost), `spigot.yml` stats and advancements saving off, and the referee sets `max_entity_cramming 0`.

### Screen Control: 120 FPS vision and the HUD

Screen Control captures the Minecraft window at **`screen.fps` 120** (30 / 60 / 120 / 144 / 240, live selector in the panel, `POST /api/screen/fps`; Desktop Duplication via `dxcam` on Windows with an `mss` fallback) and feeds every frame to a constant-velocity **Kalman tracker** (`screen.tracking` `kalman` / `ema` / `off`), so the brain, which still decides 20 times a second, reads a smoothed, latency-compensated target. Each decision's camera turn is sent as fps / 20 small mouse steps. All 43 observation fields are filled: your own movement, jumps, blocking, hotbar slot and item cooldowns are dead-reckoned from the keys the bot pressed. Only windows that are really the game match (the Minecraft Launcher, browser tabs about Minecraft and other Minecraft apps are rejected), and the JPEG preview is only encoded while the panel shows it.

While it runs, a transparent, click-through **HUD** covers Minecraft's client area (`screen.overlay.mode` `full`): status, brain and Elo, FPS and latency, the target box with its confidence and distance, an aim line, the cooldown bar and the pressed keys; `mode: "pill"` keeps the small corner pill (**ACTIVE** / **PAUSED [F8]**, brain, **LOCKED** / **SEARCHING**, cooldown bar). It never takes the focus or a click and a drawing error never stops control. Settings `screen.overlay` (`enabled` true, `mode`, `corner`, `opacity` 0.88); it is skipped silently without tkinter, without a display or on macOS (`MCRL_OVERLAY=off` also turns it off).

**Roam / Hunter mode.** With **Auto Search** on (`screen.auto_search`, default on) the bot does not idle when nobody is on screen. Once the target has been gone for longer than the **350 ms** lock hysteresis (`screen.lock_hysteresis_ms`; a target that flickers out for a frame or two stays locked), the camera sweeps the yaw **±85°** (`search_sweep_deg`) at **~140°/s** (`search_speed_deg_s`) with a level pitch while the bot runs forward (**W + Sprint**) and jumps every 1.6 s (`search_jump_every_s`). When the ground in front stops moving for 0.45 s (`search_stall_s`: a wall), it jumps and then turns 110° (`search_turn_deg`). A detection cancels the search inside the same captured frame (well under 8 ms) and hands the camera and keys back to the brain.

Aim and detection limits: at most **6.5°** of camera turn per captured frame (`screen.max_turn_deg_per_frame`, so a decision is spread over fps / 20 frames and never snaps), aim smoothing **0.38** (`screen.aim_smoothing`), and a **static-block filter** (`screen.static_filter`) that skips motionless, fully filled, straight-sided shapes such as glass towers and fences. Every hotbar slot **1 - 9** is used. Before F8 the detector and one brain inference are run once (pre-warm), so control starts in under 150 ms; capture runs on its own thread at 120+ FPS (`dxcam` / `mss`). **Creator HUD** (`screen.creator_hud`, default on) adds a recording-friendly lower third (LOCKED ON / ROAMING, brain + Elo, hits / swings, session clock) and a sweep gauge to the transparent overlay. Both switches are in the Screen Control panel (`POST /api/screen/roam {"auto_search": true, "creator_hud": true}`, saved and applied live); the panel shows the roam phase and the last cancel time. The wall detection and the static-block filter are heuristics tested on synthetic frames, not on real Minecraft footage.

### Updating

Close MC-RL-bot, then double-click **`UPDATE_REPAIR.bat`** (Windows) or run **`./update-repair.sh`** (Linux / macOS); both run `node scripts/launcher.js --choice 3` (`--choice 4` still works). It first copies your brains, custom skills and settings to the external backup vault `~/.mc-rl-bot-backups/` (if that fails, nothing is updated), then the updater (`scripts/updater.js`) never runs `git clean` or `git reset`, so git-ignored and untracked `models/`, your `skills/<id>/` folders, `config/settings.json`, `config/rewards.json` and `local_server/` are never deleted or overwritten. It backs up `models/*/`, `config/*.json` and the whole `skills/` folder into `models/trash_backups/update_backups/pre_update_<timestamp>/`, runs `git pull --ff-only` (a failed pull changes nothing), merges keys that are new in `config/*.default.json` into your `config/*.json` without changing your values, runs `npm install` / `pip install -r rl/requirements.txt` only if those files changed, and checks that every brain still loads. It refuses to run while the bot server / trainer is up (the trainer autosaves brains; `--force` overrides). **Brains are never lost:** `git pull` deletes files the new version no longer tracks (for example the old tracked `models/checkpoint_starter.zip`, which is shipped content and deliberately not restored), so before pulling the updater fingerprints every `models/<name>/` file (`weights.pt`, `metadata.json`, `rewards_snapshot.json`, `frozen_skills/`), every legacy `models/*.zip` and `.active.json`; afterwards it copies back anything that went missing, converts legacy zips into brain folders, and verifies each file is byte-identical. Only then are the redundant brain copies removed from the backup (it keeps config and skills), so nothing is left stranded in a backup folder; if verification fails, the full backup is kept and named in the output. Your brains, your own skill folders, `config/settings.json` and `config/rewards.json` are git-ignored and never overwritten. After the pull, the same run repairs the environment (dependencies, config self-heal with new default keys merged in, local PaperMC server) and refreshes the vault.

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

**Screen Control** (Windows only) lets the bot play through **your own** Minecraft window with real keyboard and mouse input (`SendInput`), using your own bindings: `options.txt` is found in `%APPDATA%\.minecraft`, Lunar Client / Fabric launcher profiles (Prism, MultiMC, Modrinth, CurseForge) or `~/.minecraft` / `~/Library/Application Support/minecraft` (override with `screen.options_path`), and `key_key.forward/back/left/right/jump/sprint/sneak/attack/use`, `key_key.hotbar.1-9` and `mouseSensitivity` are mapped (clean defaults when it is missing; the Screen Control panel shows the detected map). Mouse look uses relative `SendInput` deltas (never cursor warping) and input is only sent while the focused window's title starts with "Minecraft" (change `screen.window_title` for Lunar Client) AND the mouse is grabbed (not paused on Esc, no menu or chat open), otherwise the panel says `Focus Minecraft (unpaused) to begin`; set **Raw Input: OFF** in Minecraft's Mouse Settings so the camera follows `SendInput` (the panel shows a warning banner when `options.txt` has `rawMouseInput:true`); a lost focus, a blocked `SendInput` (Minecraft running as administrator) and a 0-step brain are all reported in the terminal and the panel. **Test Move** in the panel nudges the camera for 1 second and taps jump so you can check injection before training anything (click into Minecraft after pressing it). **F8** or **F9** (many laptops bind F8 to Airplane Mode while Fn Lock is off; both keys are polled globally) starts it, pressing either again (or **Stop**) releases everything at once. Nothing is read from a server: `rl/screen_vision.py` (missing `mss` / `opencv-python-headless` are pip-installed automatically at startup) captures your Minecraft window (`screen.fps` 120 by default, see [Screen Control: 120 FPS vision and the HUD](#screen-control-120-fps-vision-and-the-hud)) when you start Screen Control, finds a humanoid silhouette in the picture (OpenCV, several cues combined: edges, faint vertical gradients in the central 60 % of the view, skin/face colour patches, frame-to-frame motion and an optional nameplate; your own hand/weapon in the bottom-right corner is masked out, so a target standing exactly there is missed). The process is made per-monitor DPI aware first (`SetProcessDpiAwareness(2)`, fallback `SetProcessDPIAware`) so the captured client area is the exact physical-pixel window at 125-200 % display scaling, also for small windowed Minecraft. Window titles that start with "Minecraft" match, including the asterisk of modded/Fabric launches (`Minecraft* 1.21.11 - Singleplayer`). F8/F9 pressed while Minecraft is already focused starts control instantly (the `screen.countdown_s` delay only applies to a dashboard start while the game is not in front). Only the central 70 % of the view is searched, for upright blobs 1.3-3.8x taller than wide and 8-75 % of the frame high that cross the grass/sky line or stand out from grass and sky in hue/saturation (skin, hair, armour, clothing, trousers), plus motion; a stationary player 2-10 blocks away locks without a nameplate. The Screen Control panel shows a live preview (`/api/screen/debug.jpg`, about 5 FPS) of the exact captured frame with the crosshair, the search band, the masked hand area and the detected box with its confidence, so you can see what the detector sees. The dashboard shows `TARGET LOCKED` with confidence, yaw offset and distance, and turns its position and box height into yaw offset, pitch offset and distance (using the `fov` from `options.txt`). Those numbers fill the same 43-value observation the arenas produce, so any brain in `models/<name>/` loads without shape errors. With no figure in the crosshair view the panel shows "No target visible in crosshair view" and the bot idles. Screen Control starts no PaperMC and joins no world: it works in Singleplayer and on any server (PaperMC only starts if you launch Training or Fight Bot from the dashboard). **Limits, honestly:** the detector is a classical heuristic, not a trained network, and has only been tested on synthetic frames (a green shirt on green grass is covered by tests, real skins, lighting and shaders are not); busy terrain, mobs or unusual skins can fool it. Your own health and the target's facing / blocking / hurt state cannot be seen and use neutral defaults (your own movement, blocking, hotbar slot and item cooldowns are dead-reckoned from the keys pressed), so a brain trained on full server state plays worse here than in the arenas. Capture runs at up to 240 FPS (120 by default) while the policy decides at 20 Hz. Input injection needs Windows. The **Require Nameplate** toggle (default OFF, `screen.require_nameplate`, applied live) only accepts figures with a visible name tag.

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
6. **One bot on its own:** **Fight Bot > BOT TAKEOVER** with a **Bot username** and **Offline** / **Microsoft** login sends a single bot that you can drive or hand to the brain, with **Auto-Hunt Nearest Player** and **Auto-Queue & Re-Match** for queue-based duel servers (see [Standalone Server Bot](#bot-takeover-drive-the-bot-yourself-f7-hands-it-to-the-brain)).

---

## 5. How to edit the code

| Change… | Edit | Notes |
|---|---|---|
| Reward weights | `config/rewards.json` (created from `rewards.default.json`) or the sliders | Hot-reloaded. Keys, labels and presets are in `bot/rewards.js` and must match `rl/rewards.py`. |
| Training, arenas, aim, curriculum, hardware | `config/settings.json` (created from `settings.default.json`) | `parallel_arenas`, `team_size`, `humanize_aim`, `reaction_delay_ticks`, `combat.min_attack_cooldown` (0.90), `combat.crit_fall_vy` (−0.08), `curriculum.stages`, `storage.checkpoint_every_steps`, `compute_device`, `custom_device`, `training.*`. |
| Dashboard | `bot/ui/page.js` (HTML), `bot/ui/style.js` (CSS), `bot/ui/app.js` (Three.js rigs), `bot/ui/errors.js` | Served by `bot/viewer.js`; brain folders are managed by `bot/models.js` (Node) and `rl/brains.py` (Python). |
| How a bot fights | `bot/agent.js` | Actions, aim (`bot/aim.js`), mechanics (`bot/mechanics.js`), items, observations (`bot/obs.js`); rounds and teams in `bot/arena.js`, `bot/referee.js`. |
| The RL environment | `rl/env.py` | One batched `step_all` per tick, rewards. Training: `rl/train.py`; curriculum: `rl/curriculum.py`; hardware: `rl/device.py`; screen control: `rl/screen_control.py`. |
| Kits | `bot/kit.js` | Sword, Axe+Shield, Full Utility. |
| Skills | `skills/<id>/skill.json`, `rl/skills.py`, `bot/skills.js` | Discovery, validation and gating; see [Skills](#skills-add-your-own-in-skills). |
| Pro League | `bot/archetypes.js`, `rl/league.py`, `config/settings.json` `league` | The 8 scripted archetypes (ids must match in both files) and PFSP. |
| Speed, Auto Arena Optimizer | `bot/pacer.js`, `bot/optimizer.js`, `pacer` / `auto_optimize` in `config/settings.json` | 1x / 5x / 20x / Max pacing, arena hill-climbing, soft parking. |
| Lockstep game clock | `bot/clock.js`, `pacer.lockstep` / `turbo_tps` / `lockstep_tolerance` | Game-time clock per server, mineflayer physics and step loop at the server's tick rate. |
| PaperMC launch and tuning | `scripts/setup_local_server.js` (`javaArgs`, `PAPER_JVM_FLAGS`, `tuneServerFiles`), `scripts/supervisor.js`, `local_server` in `config/settings.json` | RAM (4G / 6G / 8G / 12G), JVM flags, MSPT server files. |
| Live MSPT | `bot/referee.js` (`pollMspt`), `bot/pacer.js` (`MsptTracker`, `parseMspt`), `pacer.mspt_*` | `/mspt` polling, 20x ramp / throttle. |
| Best weights snapshot | `rl/brains.py` (`BEST_PEAK`, `PEAK_MIN_STEPS`) | When `best_peak/` is refreshed. |
| Pro Gauntlet | `rl/gauntlet.py`, `gauntlet` in `config/settings.json` | Archetypes, rounds per archetype, tiers and KPIs. |
| Coach, Replay Studio | `bot/coach.js`, `bot/replays.js` | Coach thresholds (incl. anti-overfit) and 1-click fixes; replays in `replays/` (`replay.keep` 25) and highlight rules. |
| Learn From My Duels, Fine-Tune | `bot/demos.js`, `rl/demos.py`, `demos` in `config/settings.json` | Human action / observation recording and behaviour cloning. |
| Arena size and layouts | `bot/arena_layout.js`, `arenas.width` / `height` / `layout` / `spacing` | Floor, ceiling, structures, the compact 8-column grid (`arenaCenter`). |
| Tournament Bracket | `rl/tournament.py`, `bot/tournament.js`, `tournament` in `config/settings.json` | Round-robin schedule and leaderboard ranking. |
| Screen Control HUD | `rl/overlay.py`, `screen.overlay` | The full-client HUD or the corner pill. |
| Screen Control tracking | `rl/screen_track.py`, `rl/screen_vision.py`, `screen.fps` / `screen.tracking` | Kalman tracker, dead-reckoned self state, detector. |
| Reward categories, Relentless Rush | `bot/rewards.js` (`REWARD_CATEGORIES`, `RELENTLESS_RUSH`), `bot/reward_help.js`, `rl/skills.py` | The 5 categories (mirrored in Python), the "?" help texts, the Rush values. |
| Rollback and PPO stability | `rl/stability.py`, `stability` / `rl` in `config/settings.json` | Benchmark, `last_good/`, LR back-off, entropy floor. |
| Bot Takeover | `bot/takeover.js`, `takeover` in `config/settings.json` | Virtual Controller input, F7 hand-over, recording. |
| Doctor | `scripts/doctor.js` | Folders, `models/` scan, config self-heal, view distance, hardware probe. |

```
 local_server/paper.jar  127.0.0.1:25565   (PaperMC 1.21.11, started / stopped by scripts/supervisor.js)
        ▲ Minecraft protocol
 Node.js  bot/   Referee (TeamA / TeamB, friendlyFire off) · N arenas × (K vs K) · dashboard :3001
        ▲ ws://127.0.0.1:8765 - ONE step_all per 50 ms tick with every bot's action and observation
 Python   rl/    ArenaVecEnv → reaction delay → VecFrameStack(4) → PPO on xpu / cuda / mps / cpu (float32)
```

The observation has 43 values per tick (4 ticks stacked). If you change its layout, start a new brain (`N` in the launcher) and train from scratch: saved brains depend on it.

**Checking your edits:** `npm test` syntax-checks every JavaScript, Python, shell and JSON file (including each `skills/*/skill.json`) and runs the unit tests: `node --test scripts/tests` (brain folders, skills, repository cleanliness, launcher plans, prerequisite messages, reward defaults) and `python -m unittest discover -s rl/tests -t .` (brain save / load / create / rename / duplicate / trash / legacy migration, skills, reward gating; the PyTorch tests skip themselves if PyTorch is missing).

**Doctor extras:** `npm run doctor` also clamps `parallel_arenas` / `auto_optimize.max_arenas` to 1-60 and checks every brain's `metadata.json` against the frozen 172 / `[3,3,2,2,2,9,7,2,10]` / `[256, 256]` contract (read only: a mismatch is reported, never repaired). **Auto** arena scaling also watches live MSPT: above 2.8 ms it drops arenas at once, above 2.2 ms one at a time, and adds arenas only under 1.8 ms (`auto_optimize.mspt_*`). Arenas resetting on the same tick send their referee commands as one interleaved batch.

**End-to-end showcase:** `npm run test:showcase` (`scripts/e2e_showcase_test.js`, about 20 s) runs the product end to end in temp folders and prints a PASS / FAIL table with timings: **A** cold start (the doctor on an empty folder, view distance for widths 33 / 64, the PyTorch probe, **Initialize Starter Brain** over HTTP with real Python and a strict load against the 172 / `[3,3,2,2,2,9,7,2,10]` / `[256, 256]` contract), **B** tuning over HTTP (all five categories frozen pay 0 in Python, the 37 "?" help entries, Relentless Rush keeping your other values, Arenas 1 / 20 / 60 switching Auto off, 0 / 61 refused), **C** Bot Takeover in headless Chromium (W, hotbar, F7 to the brain and back, 50 Hz frames), **D** Screen Control on synthetic frames (`MCPVP_FAKE_SCREEN=1`: 120 FPS, detector speed, 43 fields, window titles, HUD), **E** a real short PPO run with a rollback (LR x0.75), the entropy floor, 1 / 20 / 60 arena throughput and the 0 Hz idle dashboard, **F** this update's features (the Curriculum Stage Selector, Best Optimization sync, the Standalone Server Bot with Auto-Hunt and Auto-Queue over HTTP, an `exports/` round trip, Roam / Hunter Screen Control, and in headless Chromium the two-column reward feed, the green save banner, the Advisor's **Allow & Apply** / **I'll Change Them Myself**, the accordion Rewards Studio, the Skills modal and a 390 px phone with no sideways scrolling). Its Python half is `python -m rl.showcase categories|ppo|throughput|screen|roam`. The external backup vault is off (`MCRL_VAULT=off`) and a final check proves your `models/` folder is byte-for-byte unchanged and holds no `.zip`. Options after `--`: `--json`, `--only A,C`, `--no-browser`.

**Troubleshooting:**
* **"Your chosen hardware isn't available":** update the graphics driver; if setup installed the wrong PyTorch, delete `.venv` and run START.bat again.
* **Java / server problems:** see `logs/local_server.log`; port 25565 may be in use.
* **Dashboard from your phone:** same Wi-Fi, allow Node.js through the Windows firewall, open the LAN URL printed in the black window.
* **Share Online** makes a public `trycloudflare.com` link; visitors can only watch unless you give them the 4-digit Host PIN.

**Tested:** syntax checks and real Linux / CPU runs against PaperMC 1.21.11. **Not tested here:** the Windows scripts, real Intel Arc / NVIDIA / Apple GPUs, `SendInput`, a cloudflared tunnel and Microsoft login.

---

## 6. License, non-affiliation and disclaimer

**MIT License, Copyright (c) 2026 Jassem / GGKJassem & Contributors.** See [`LICENSE`](LICENSE). You may use, copy, modify, merge, publish and distribute this software, and you are welcome to submit improvements, as long as the copyright notice stays included.

**Non-affiliation.** MC-PvP-RL-Bot is **not affiliated with, endorsed by, sponsored by, or associated with Mojang Studios, Microsoft Corporation**, or any third-party server, server staff, or anti-cheat developer. "Minecraft" is a trademark of Mojang Studios / Microsoft.

**Use at your own risk.** This software is for educational purposes, offline research, local arena training and authorized testing on private servers. **Follow the rules and Terms of Service of every external server you connect to.** **Users are solely responsible for their own actions**, and the authors accept no liability for any account bans, server suspensions, IP blocks or other consequences of using it.

Third-party parts keep their own licenses: Three.js (MIT, `bot/ui/vendor/three.LICENSE`) and the packages in `package.json` and `rl/requirements.txt`. PaperMC is downloaded on your PC by the setup script and is not part of this repository.

**Saving is atomic and safe.** Weights are written to a temporary file and renamed, so a crash mid-save keeps the previous save; weights containing NaN / inf are refused rather than overwriting a good brain. Declining setup, pressing `q` or an unknown answer starts nothing and writes nothing. Fight / Screen / Live-server modes never write to `models/`.

## Repository rules

The standing rules for working on this repository (run `npm test` before every commit, never touch `models/` brains, zips or your local `config/*.json`, keep the root clean and `skills/` focused, one dashboard with no floating overlays, `Enter = 20` arenas, the git flow) are in [`CLAUDE.md`](CLAUDE.md).
