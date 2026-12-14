'use strict';
// The dashboard page, served from memory by bot/viewer.js at http://localhost:3001 (no .html file exists on disk).
module.exports = String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#090d16">
  <meta name="color-scheme" content="dark">
  <title>MC-RL-bot - PvP RL Dashboard</title>
  <link rel="stylesheet" href="/style.css">
  <style>
    /* critical dark theme: first paint is never white, even before style.css loads */
    html, body { margin: 0; background: #090d16; color: #cbd5e1; color-scheme: dark; font: 13px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    [hidden] { display: none !important; }
  </style>
  <!-- three@0.187.0 is bundled in bot/ui/vendor/: the wireframe view works 100% offline, no CDN. -->
  <script type="importmap">
    { "imports": { "three": "/vendor/three.module.js", "three/addons/": "/vendor/" } }
  </script>
</head>
<body>
<div id="app">

  <!-- row 1: top bar. The mode switch (#mode-go) is the ONE place where a mode is picked: Training, 1v1 Match, Screen Control. Fighting a bot yourself
       (Me (Human Player)), Bot Takeover [F7] and server bots all live in the 1v1 Match panel: there is no separate Fight Bot button. -->
  <header id="topbar">
    <div class="brand">MC-RL<span>-bot</span></div>
    <div class="modeswitch" role="group" aria-label="Dashboard mode">
      <button type="button" data-ui="simple" title="Clean view: KPIs, start / pause, save, speed, arenas, brain, behavior and kit">Simple</button>
      <button type="button" data-ui="advanced" title="Adds live tuning (Best Optimization), hardware telemetry, charts and sharing to the Control Hub">Advanced</button>
    </div>
    <div class="pills">
      <div class="pill"><label>Mode</label><b id="mode">--</b></div>
      <div class="pill adv" id="pill-hw" title="Hardware the AI brain runs on"><label>Hardware</label><b id="gpu">--</b></div>
      <div class="pill adv"><label>Win %</label><b id="win">--</b></div>
      <button type="button" class="pill access" id="pill-access" title="How you are connected: Local host = this PC; Host (LAN) = another device on your network; Host PIN = a remote visitor who entered the PIN; Spectator = view only (click to enter the Host PIN)"><label>Access</label><b id="access-text">--</b></button>
      <div id="conn" class="conn connecting" role="status" aria-live="polite" title="Connection to the backend"><i></i><span id="conn-text">Connecting...</span></div>
    </div>
    <div class="actions">
      <div class="modeswitch go" id="mode-go" role="group" aria-label="Pick a mode">
        <button type="button" id="go-train" data-go="train" data-control title="Start (or resume) the learning cycle: the local PaperMC server starts on demand">Training</button>
        <button type="button" id="go-match" data-go="match" data-control title="Opens the 1v1 Match setup: Red Team Brain vs Blue Team Brain (or Me (Human Player) to fight the AI yourself on localhost or a server, with Bot Takeover [F7] and Auto-Hunt), deterministic, inference only - nothing is learned or saved">1v1 Match</button>
        <button type="button" id="go-screen" data-go="screen" data-thispc title="Let the brain play through your own Minecraft window (F8 / F9 start / stop)">Screen Control</button>
      </div>
      <button id="btn-stop" data-control hidden>Stop</button>
      <button id="btn-drawer" aria-expanded="false" aria-controls="drawer" title="Brains, skills, coach, tuning, telemetry, charts and sharing: one collapsible panel on the right">Control Hub</button>
    </div>
  </header>

  <!-- row 2: hero KPIs + quick controls -->
  <section id="hero" aria-label="Key numbers and quick controls">
    <div class="kpis">
      <div class="kpi" data-help="elo" title="Elo: the active brain's skill rating against its own past versions. A new brain starts at 1000; +100 Elo means it wins about 64 % of rounds against the version 100 points lower."><label>Elo</label><b id="kpi-elo">--</b><small id="kpi-elo-sub">&nbsp;</small></div>
      <div class="kpi" data-help="hit" title="Hit %: landed / swung melee hits in the last 60 s. 50-75 % = well-timed, well-aimed swings; HITS/MIN below shows how often it lands one."><label>Hit %</label><b id="kpi-hit">--</b><small id="kpi-hit-sub" title="Landed / swung melee hits in the last 60 s; HITS/MIN = the learner's landed hits per minute of game time per arena (target 50-75 % and 18+ hits/min)">last 60 s</small></div>
      <div class="kpi" data-help="sps" title="Steps/s: decisions per second over every arena. 20 per learner bot = real time (1x); the line below compares it with the server tick rate."><label>Steps/s</label><b id="kpi-sps">--</b><small id="kpi-speed" title="Measured speed vs. real time (20 env steps/s per learner bot = 1x) and the local server's target / current tick rate">--</small></div>
      <div class="kpi" data-help="arenas" title="Active Arenas: arenas fighting right now / the Arenas setting (1-60). Idle shows 0/N; parked arenas (Auto) stay connected but do not count."><label>Active Arenas</label><b id="kpi-arenas">--</b><small>running / total</small></div>
    </div>
    <div class="quick" data-control>
      <button id="btn-run" class="primary" disabled>Start</button>
      <button id="btn-save" data-cmd="save">Save Brain</button>
      <button type="button" id="controls-toggle" class="ctl-toggle" aria-expanded="false" aria-controls="speed" title="Show / hide Speed, Arenas, Stage, Brain and Kit (phones: tucked into one thin bar while you watch)">Controls &#9662;</button>
      <div class="seg ctl-fold" id="speed" role="group" aria-label="Speed preset" title="Local server tick rate. 1x = 20 TPS, 5x = 100 TPS, Max = adaptive Step-Ack pacing (20-200 TPS: climbs while 99 %+ of the arenas keep up, backs off on lag). Bot physics stays at 20 Hz, so more arenas, not more TPS, is what adds steps per second.">
        <span>Speed</span><button type="button" data-speed="1">1x</button><button type="button" data-speed="5">5x</button><button type="button" data-speed="20" title="Lockstep turbo: the local server toward 400 TPS (2.5 ms ticks), the bots' physics and every combat timer in step with it; throttles itself when the PC cannot keep up">20x</button><button type="button" data-speed="max">Max</button>
      </div>
      <div class="slider arena-ctl" id="arena-ctl" role="group" aria-label="Parallel arenas" title="Parallel arenas, 1-60 (saved to config/settings.json; while training the arenas are resized, the brain is saved first). Picking a number switches Auto off.">Arenas
        <button type="button" id="arena-dec" class="step" aria-label="One arena fewer" title="One arena fewer (min 1)">-</button>
        <select id="arena-select" aria-label="Number of parallel arenas (1-60)">${Array.from({ length: 60 }, (_, i) => `<option value="${i + 1}"${i + 1 === 20 ? ' selected' : ''}>${i + 1}</option>`).join('')}</select>
        <button type="button" id="arena-inc" class="step" aria-label="One arena more" title="One arena more (max 60)">+</button>
        <button type="button" id="btn-auto-arenas" class="step auto" aria-pressed="false" title="Auto Arena Optimizer: every 15 s it tries more or fewer ACTIVE arenas (2-60, never more than are running) and keeps what gives the most valid training (steps/s x share of swings at 0.90+ charge). Extra arenas stay connected but parked: no restart. Picking a number turns it off.">Auto</button></div>
      <!-- Manual Curriculum Stage Selector: jump straight to LEARN 1/6-6/6 (no 100 rounds at > 75 % first); Auto keeps promoting -->
      <div class="slider stage-ctl ctl-fold" id="stage-ctl" role="group" aria-label="Curriculum stage" title="Learning stage. Pick 1/6-6/6 to jump there at once (moving targets, the PvP bot, self-play) without waiting for 100 rounds at more than 75 % wins. Auto on: the bot still promotes itself from there; Auto off: the stage is pinned. POST /api/curriculum/stage">Stage
        <select id="stage-select" class="stage-select" aria-label="Curriculum stage (1/6-6/6)"><option value="1">1/6 Aim</option><option value="2">2/6 Tracking</option><option value="3">3/6 Jumping</option><option value="4">4/6 PvP bot</option><option value="5">5/6 1v1</option><option value="6">6/6 Teams</option></select>
        <button type="button" id="stage-auto" class="step auto stage-auto on" aria-pressed="true" title="Automatic stage promotion (100 rounds at more than 75 % wins). Off = stay on the picked stage.">Auto</button></div>
      <div class="slider league-ctl ctl-fold" id="league-ctl" role="group" aria-label="League Mix" title="League Mix: saved milestone checkpoints (last_good + prior league snapshots) join the arena opponents next to the scripted pro archetypes in every self-play stage, so a fresh brain keeps its sharp aim while it adapts to different styles. Saved; a running trainer picks it up at the next rollout.">League
        <button type="button" id="league-mix" class="step auto" aria-pressed="false">Mix</button></div>
      <label class="slider ctl-fold" title="Which brain trains / fights (switches live; the current one is saved first). Create, rename or delete brains in Control Hub > Brains.">Brain <select id="brain-select" aria-label="Active brain"></select></label>
      <label class="slider ctl-fold" title="One-click reward style. Best Optimization (Recommended) restores the tuned combat + reward values; every value stays editable in Advanced > Tuning.">Behavior <select id="preset-select" aria-label="Behavior preset"><option value="best">Best Optimization (Recommended)</option></select></label>
      <label class="slider ctl-fold">Kit
        <select id="kit-select" aria-label="Kit preset" title="Style presets (1.21.11) set the kit, the hotbar loadout, the reward weights and the combat values in one click; the plain kits below only change the items.">
          <optgroup label="1.21.11 style presets (kit + rewards)" id="kit-styles"><option value="style:sword_classic">Sword Classic</option><option value="style:axe_shield">Axe &amp; Shield</option><option value="style:mace_wind">Mace + Wind Charge</option><option value="style:potpvp">PotPvP</option></optgroup>
          <optgroup label="Kit only"><option value="sword">Sword</option><option value="axe_shield">Axe + Shield</option><option value="utility">Full Utility</option><option value="uhc">UHC / Diamond</option><option value="smp">SMP / Utility</option><option value="mace">Mace &amp; Wind</option><option value="potpvp">PotPvP kit</option></optgroup>
        </select>
      </label>
      <span id="quick-status" class="status" role="status"></span>
    </div>
    <!-- Poisoned tuning (bot/rewards.js POISON_RULES): custom rewards that freeze 1v1 combat; 1 click restores Best Optimization -->
    <p id="poison-bar" class="poison-warn" role="alert" hidden><span><b>Custom rewards may freeze 1v1 combat</b> &mdash; Reset to Best Optimization. <small class="poison-why"></small></span>
      <button type="button" class="primary poison-fix" data-control title="POST /api/tuning/best: restores and saves every reward and combat value to Best Optimization (your kit is kept)">Restore Best Optimization</button></p>
    <div class="coreline" data-control>
      <div id="core-skills" class="coreskills" aria-label="Core combat skills"></div>
      <!-- brain status shortcut: the active brain's last save; a click opens Control Hub > Brains -->
      <button type="button" id="save-chip" class="savechip" aria-live="polite" title="Last save of the active brain (weights.pt, metadata.json, rewards_snapshot.json, frozen_skills/). Click: Control Hub &gt; Brains"><i></i><span>No save yet</span></button>
    </div>
  </section>

  <!-- row 3: the stage toolbar, the ONE place for the watched arena, the camera (Orbit | 1st-Person POV | Split PiP), the fighter
       (Red_01 | Blue_01: the live keys AND the 1st-Person POV follow it; a TEAM A / TEAM B box picks it too) and Theater (Esc leaves).
       One row on desktop, a tight 2-row grid on phones; docked above the arena view, never floating over it. -->
  <nav id="arenas" class="stagebar" aria-label="Stage toolbar">
    <label class="sb-arena" id="sb-arena" title="The arena the 3D view, the keys, the POV and the reward log follow. Ready: pick Training, 1v1 Match or Screen Control in the top bar">
      <span class="sb-label">Arena</span><select id="arena-pick" aria-label="Watched arena"><option value="" disabled selected>Ready</option></select></label>
    <div id="pov-switch" class="pov-switch" role="group" aria-label="Camera">
      <span class="pov-label">Camera:</span>
      <button type="button" data-pov-mode="orbit" class="on" aria-pressed="true" title="The orbit spectator view (drag to rotate, wheel to zoom)">Orbit</button>
      <button type="button" data-pov-mode="pov" aria-pressed="false" title="Lock the camera into the selected fighter's eyes (eye height 1.62, the exact yaw / pitch the neural network acts on)">1st-Person POV</button>
      <button type="button" data-pov-mode="pip" aria-pressed="false" title="The selected fighter's first-person view as a picture-in-picture next to the orbit spectator view">Split PiP</button>
    </div>
    <span class="pov-eyes" id="pov-eyes" role="group" aria-label="Fighter: the live keys and the 1st-Person POV follow it">
      <button type="button" data-pov-eye="red" class="on" aria-pressed="true" title="Follow TEAM A's first bot: keys + 1st-Person POV">Red_01</button><button type="button" data-pov-eye="blue" aria-pressed="false" title="Follow TEAM B's first bot: keys + 1st-Person POV">Blue_01</button>
    </span>
    <button type="button" id="theater-btn" class="pov-tool" aria-pressed="false" title="Theater: hides the KPI cards, the controls, the Control Hub and the reward log so Orbit or the 1st-Person POV fills the screen (Esc leaves it)"><span aria-hidden="true">&#9974;</span> Theater</button>
  </nav>

  <!-- row 4: 3D view with its overlays -->
  <main id="stage-area">
    <div id="scene"></div>
    <div id="labels"></div>
    <div id="flashes"></div>

    <div id="pov-frame" data-reticle="red" hidden>
      <div id="pov-view">
        <canvas id="pov-mirror" aria-hidden="true"></canvas>
        <svg id="pov-hud" aria-label="What the AI sees: crosshair, aim cone and reach ring">
          <g id="pov-g">
            <circle id="povh-cone" class="povh" r="60" fill="none" stroke-width="1.5" stroke-dasharray="6 5"></circle>
            <circle id="povh-reach" class="povh" r="17" fill="none" stroke-width="3.5" transform="rotate(-90)"></circle>
            <circle id="povh-charge" class="povh dim" r="23" fill="none" stroke-width="2" transform="rotate(-90)"></circle>
            <path id="povh-cross" class="povh" d="M-9 0H-4M4 0H9M0 -9V-4M0 4V9" stroke-width="2" fill="none"></path>
          </g>
        </svg>
        <div id="pov-vignette" aria-hidden="true"></div>
        <div id="pov-eyename" class="pov-eyename"></div>
      </div>
      <div id="pov-strip" class="pov-strip" role="status" aria-label="Live features the policy reacts to">
        <span id="pov-chips" class="pov-chips"></span><b id="pov-gate" class="pov-gate" data-tone="idle">Waiting for match...</b>
        <span id="pov-pill" class="pov-pill" data-tone="idle">Waiting for match...</span>
        <button type="button" id="xray-btn" class="xr-btn" aria-pressed="true" title="Brain X-Ray: the policy's Win-Confidence (its critic's value estimate) and the most likely choice of each action head (Move, Strafe, Sprint, Jump, Attack, Use/Shield)">X-Ray</button>
        <div id="pov-xray" class="xray" hidden></div>
      </div>
    </div>

    <div id="notices">
      <div id="banner" class="banner" hidden role="alert">
        <div><b id="banner-title"></b><p id="banner-help"></p><small id="banner-raw"></small></div>
        <button id="banner-close" class="ghost" aria-label="Dismiss">&times;</button>
      </div>
      <div id="offline" class="banner" hidden role="alert">
        <div><b>Waiting for the backend</b><p id="offline-help">The dashboard cannot reach <code id="offline-url">http://localhost:3001</code>. Start it with START.bat (Windows) or ./start.sh - this page reconnects by itself, nothing to refresh.</p></div>
      </div>
      <div id="spectator-note" class="banner info" hidden>You're watching as a <b>spectator</b>. Ask the host for the 4-digit PIN to take control.</div>
      <div id="boot" class="banner info" hidden>Starting your local Minecraft server... (the first start builds the world, about a minute)</div>
    </div>

    <!-- Mode Guide (Simple mode, while idle): what each mode of the top-bar switch does and what its numbers mean. Read-only:
         nothing here starts a mode (the top-bar switch is the only mode switcher); it takes the place of the empty 3D view. -->
    <section id="guide-panel" class="stage-panel" aria-labelledby="guide-title" hidden>
      <div class="screen-head">
        <h2 id="guide-title">Mode Guide</h2>
        <p class="hint mg-lead">Every mode starts from the switch at the top of the page. Point at a card to light up its button.</p>
        <button type="button" class="ghost" id="guide-close" title="Hide the Mode Guide (click Simple in the top bar to show it again)">Hide guide</button>
      </div>
      <div id="starter-box" class="starter" hidden>
        <div><b>No brain in models/ yet.</b> <span>One click makes a starter brain (fresh, untrained weights in the 172-input format every mode uses), or brings your brains back from the external backup when it has any.</span></div>
        <button type="button" class="primary btn-starter" id="btn-starter" data-control>Initialize Starter Brain</button>
        <span class="status starter-status" role="status"></span>
      </div>
      <div class="mg-grid">
        <article class="mg-card" data-guide="train" tabindex="0">
          <h3>Training</h3>
          <p>The brain fights copies of itself in 1-60 parallel arenas on a local PaperMC server and learns from every round. It saves by itself; Stop or Ctrl+C saves too.</p>
          <dl><dt>Needs</dt><dd>Java 21 (the local server starts on demand)</dd><dt>Watch</dt><dd>Elo climbing, Hit % 50-75 %, Steps/s</dd></dl>
        </article>
        <article class="mg-card" data-guide="match" tabindex="0">
          <h3>1v1 Match</h3>
          <p>Red Team Brain vs Blue Team Brain: any saved brain or a baseline, best move every tick. Pick <b>Me (Human Player)</b> on one side to fight the AI yourself on localhost or any server (Auto-Hunt, Bot Takeover [F7]). Nothing is learned or saved.</p>
          <dl><dt>Needs</dt><dd>One trained brain (or a baseline)</dd><dt>Watch</dt><dd>Score, both Elo ratings, HP and combos</dd></dl>
        </article>
        <article class="mg-card" data-guide="screen" tabindex="0">
          <h3>Screen Control</h3>
          <p>The brain plays through your own Minecraft window: screen capture up to 240 FPS, then mouse and keyboard. F8 / F9 start and stop; Esc lets go of everything.</p>
          <dl><dt>Needs</dt><dd>Minecraft open on this PC</dd><dt>Watch</dt><dd>FPS and LOCKED / SEARCHING</dd></dl>
        </article>
      </div>
      <div class="mg-metrics">
        <h3>The four numbers at the top</h3>
        <dl>
          <dt>Elo</dt><dd>Skill rating against its own past versions. A new brain starts at 1000; +100 = wins about 64 % against the older self.</dd>
          <dt>Hit %</dt><dd>Landed / swung melee hits in the last 60 s. 50-75 % = clean, well-timed swings.</dd>
          <dt>Steps/s</dt><dd>Decisions per second over all arenas. 20 per learner bot = real time (1x).</dd>
          <dt>Active Arenas</dt><dd>Arenas fighting right now / the Arenas setting (1-60).</dd>
        </dl>
      </div>
    </section>

    <!-- Screen Control panel: the top-bar switch / --mode screen open it; it takes the place of the 3D view (never on top of it) -->
    <section id="screen-panel" class="stage-panel" aria-label="Screen Control" hidden>
      <div class="screen-head">
        <h2>Screen Control</h2>
        <div class="screen-live">
          <div class="pill"><label>F8 / F9</label><b id="screen-state">not running</b></div>
          <div class="pill"><label>Target</label><b id="screen-vision">waiting for Minecraft</b></div>
          <div class="pill"><label>Latency</label><b id="screen-latency" title="Reaction (1-tick observation delay + profile delay), window capture and detector time per frame, own health read from your hearts">--</b></div>
        </div>
        <button type="button" class="ghost" id="screen-close" title="Back to the 3D arena view (Screen Control keeps its state)">Arena view</button>
      </div>
      <div class="screen-body">
        <figure class="screen-preview">
          <img id="screen-debug" alt="What the detector sees: the Minecraft frame with the target box, confidence and crosshair" hidden>
          <figcaption id="screen-preview-note">Live vision preview (<code>/api/screen/debug.jpg</code>) appears here as soon as the Minecraft window is captured.</figcaption>
        </figure>
        <form id="screen-form" class="panel" autocomplete="off">
          <!-- shown when Minecraft's options.txt has rawMouseInput:true (rl.keybinds raw_mouse_input) -->
          <p id="screen-rawinput" class="screen-warn" role="alert" hidden><b>Raw Input is ON in Minecraft.</b> It can make the camera ignore or
            misread the mouse movement Screen Control sends. In Minecraft set <b>Options &rarr; Controls &rarr; Mouse Settings &rarr; Raw Input: OFF</b>,
            then start Screen Control. <button type="button" id="screen-rawinput-fix" class="primary" data-control title="Writes rawMouseInput:false into Minecraft's options.txt on this PC (the original is kept once as options.txt.mcrl-backup). Close Minecraft first: it re-saves options.txt when it closes.">Fix Raw Input in options.txt</button>
            <span id="screen-rawinput-status" class="status" role="status"></span></p>
          <ol class="steps">
            <li><b>1</b><span>Open Minecraft 1.21.11 and join your world. Use the arena hotbar: 1 sword, 2 axe, 3 bow, 4 wind charge, 5 pearl, 6 cobweb, 7 golden apple, 8 healing, 9 buff potion (shield in your off-hand); only the items you carry are used.</span></li>
            <li><b>2</b><span>Click <b>Start Screen Control</b> here, or focus the Minecraft window and press <kbd class="f8k">F8</kbd> or <kbd class="f8k">F9</kbd>. The brain drives your mouse and keyboard in real time.</span></li>
            <li><b>3</b><span>Press <kbd class="f8k">F8</kbd> / <kbd class="f8k">F9</kbd> again (or <b>Stop</b>) to release every key and take over.</span></li>
          </ol>
          <div class="binds" id="screen-binds-box">
            <p class="hint" id="screen-binds-src">Reading your Minecraft keybinds...</p>
            <table id="screen-binds" aria-label="Detected Minecraft keybinds"></table>
          </div>
          <label class="field">Profile
            <select id="screen-profile" aria-label="Screen Control profile">
              <option value="tournament">Tournament Pro (50ms / 1-tick)</option>
              <option value="human">Human-Like Pro (65-85ms + GCD mouse curve)</option>
            </select>
          </label>
          <label class="field">Capture FPS
            <select id="screen-fps" aria-label="Screen Control capture FPS" title="How often your Minecraft window is captured and tracked. The brain still decides 20 times a second; higher FPS = smoother mouse slices and fresher target tracking (dxcam on Windows when installed).">
              <option value="30">30 FPS</option>
              <option value="60">60 FPS</option>
              <option value="120" selected>120 FPS (recommended)</option>
              <option value="144">144 FPS</option>
              <option value="240">240 FPS</option>
            </select>
          </label>
          <label class="check"><input type="checkbox" id="screen-nameplate"> Require Nameplate (OFF = track any humanoid silhouette on screen, e.g. Singleplayer or custom skins; ON = only targets with a visible nameplate above them)</label>
          <label class="check"><input type="checkbox" id="screen-search" checked> Auto Search (Roam / Hunter): with nobody on screen for 350 ms the camera sweeps &plusmn;85&deg; at ~140&deg;/s while it runs forward (W + Sprint) with jumps and gets out of wall stalls; the frame a player appears stops it and the brain fights</label>
          <label class="check"><input type="checkbox" id="screen-creator" checked> Creator HUD: a recording-friendly lower third on the overlay (LOCKED ON / ROAMING, brain + Elo, hits / swings, session clock, sweep gauge)</label>
          <p class="hint" id="screen-roam">Roam / Hunter: anti-snap aim (6.5&deg; per frame, smoothing 0.38), glass towers and fences are ignored.</p>
          <button type="submit" class="giant" id="btn-screen-start">Start Screen Control</button>
          <button type="button" class="ghost" id="btn-screen-test" title="A safe 1-second camera nudge and jump tap in Minecraft">Test Move</button>
          <button type="button" class="ghost" id="btn-screen-stop">Stop</button>
          <p class="f8"><kbd class="f8k">F8</kbd> / <kbd class="f8k">F9</kbd> = start / stop: every key and mouse button is released instantly and mouse movement stops.
            <kbd class="f8k">Esc</kbd> is the kill switch: it stops control and releases everything at once (F8 / F9 starts again). Switching away from
            the Minecraft window also pauses all input. Actions are deterministic (the brain's best move every tick).</p>
        </form>
      </div>
      <div id="screen-status" class="status" role="status"></div>
    </section>

    <!-- Bot Takeover: a 1v1 Match with Me (Human Player) on one side (1v1) opens it. Like Screen Control it takes the place of the 3D view while open (never on
         top of it). You drive the bot with the Virtual Controller; F7 hands it to the AI brain and takes it back. -->
    <section id="takeover-panel" class="stage-panel" aria-labelledby="takeover-title" hidden>
      <div class="screen-head">
        <h2 id="takeover-title">Bot Takeover</h2>
        <div class="screen-live">
          <div class="pill"><label>F7</label><b id="tk-who">not connected</b></div>
          <div class="pill"><label>Target</label><b id="tk-target">--</b></div>
          <div class="pill"><label>Bot</label><b id="tk-bot">--</b></div>
        </div>
        <button type="button" class="ghost" id="takeover-close" title="Back to the 3D arena view (the takeover keeps running)">Arena view</button>
      </div>
      <p class="view-only hint">View-only: you are watching as a spectator. Enter the Host PIN in <b>Share &amp; View</b> to drive the bot.</p>
      <div class="tk-body">
        <div class="tk-left">
          <div id="tk-pad" class="tk-pad" tabindex="0" role="application" aria-label="Virtual Controller mouse pad: click to capture the mouse">
            <i class="tk-cross" aria-hidden="true"></i>
            <p id="tk-pad-note">Click here to drive: the mouse looks around, left click attacks, right click raises the shield / uses the item. Esc frees the mouse.</p>
          </div>
          <div class="tk-hotbar" id="tk-hotbar" role="group" aria-label="Hotbar slots 1-9">
            <button type="button" class="tk-slot" data-slot="1" title="Hotbar 1: Sword (key 1)">1<small>Sword</small></button>
            <button type="button" class="tk-slot" data-slot="2" title="Hotbar 2: Axe (key 2)">2<small>Axe</small></button>
            <button type="button" class="tk-slot" data-slot="3" title="Hotbar 3: Bow (key 3)">3<small>Bow</small></button>
            <button type="button" class="tk-slot" data-slot="4" title="Hotbar 4: Wind (key 4)">4<small>Wind</small></button>
            <button type="button" class="tk-slot" data-slot="5" title="Hotbar 5: Pearl (key 5)">5<small>Pearl</small></button>
            <button type="button" class="tk-slot" data-slot="6" title="Hotbar 6: Web (key 6)">6<small>Web</small></button>
            <button type="button" class="tk-slot" data-slot="7" title="Hotbar 7: Apple (key 7)">7<small>Apple</small></button>
            <button type="button" class="tk-slot" data-slot="8" title="Hotbar 8: Heal (key 8)">8<small>Heal</small></button>
            <button type="button" class="tk-slot" data-slot="9" title="Hotbar 9: Buff (key 9)">9<small>Buff</small></button>
          </div>
        </div>
        <div class="tk-right panel">
          <button type="button" class="giant" id="tk-toggle" aria-keyshortcuts="F7">Turn On AI Brain [F7]</button>
          <label class="check"><input type="checkbox" id="tk-record"> Record Takeover Into My Duels (the bot's view + your moves to replays/human_demos/ for Fine-Tune on My Duels)</label>
          <div class="tk-auto-row">
            <label class="check" title="The AI brain drives and walks to the nearest real player before it fights (takeover.auto_hunt)"><input type="checkbox" id="tk-hunt"> Auto-Hunt Nearest Player</label>
            <label class="check" title="Re-queue after a death, reconnect after a kick (takeover.auto_requeue; macro in config/settings.json takeover.requeue_macro)"><input type="checkbox" id="tk-requeue"> Auto-Queue &amp; Re-Match</label>
            <span id="tk-hunt-state" class="meta"></span>
          </div>
          <div class="tk-keys" role="group" aria-label="Movement keys">
            <button type="button" class="tk-key" data-key="forward" aria-pressed="false">W</button>
            <button type="button" class="tk-key" data-key="left" aria-pressed="false">A</button>
            <button type="button" class="tk-key" data-key="back" aria-pressed="false">S</button>
            <button type="button" class="tk-key" data-key="right" aria-pressed="false">D</button>
            <button type="button" class="tk-key" data-key="jump" aria-pressed="false">Space</button>
            <button type="button" class="tk-key" data-key="sneak" aria-pressed="false">Shift</button>
            <button type="button" class="tk-key" data-key="sprint" aria-pressed="false" title="Sprint is R here: Ctrl+W would close the browser tab">R sprint</button>
            <span class="tk-mouse" aria-label="Mouse buttons"><b id="tk-lmb">LMB</b><b id="tk-rmb">RMB</b></span>
          </div>
          <form id="tk-chat-form" class="tk-chat" autocomplete="off">
            <input id="tk-chat" maxlength="256" spellcheck="false" placeholder="Chat as the bot (T or Enter to type)" aria-label="Chat message">
            <button type="submit" class="ghost">Send</button>
          </form>
          <button type="button" class="ghost" id="tk-stop">Stop (the bot leaves)</button>
          <p class="hint">W A S D move &middot; Space jump &middot; Shift sneak &middot; R sprint (hold) &middot; 1-9 hotbar &middot; <kbd class="f8k">F7</kbd> AI brain on / off &middot; T chat. While the AI brain drives, your keys are ignored (chat still works).</p>
          <div id="takeover-status" class="status" role="status"></div>
        </div>
      </div>
      <!-- Bot Spectator View: what the bot sees on the server, without you joining it -->
      <div class="tk-specbar" id="tk-specbar" role="group" aria-label="Bot Spectator View">
        <span class="meta">Spectator view:</span>
        <button type="button" data-tk-view="radar" class="on" aria-pressed="true" title="Top-down radar of the nearby players">Radar</button>
        <button type="button" data-tk-view="eye" aria-pressed="false" title="What the bot really sees on the server, first person: nearby blocks, the opponent's hitbox and health, the held hotbar item and the live AI crosshair">1st-Person Bot Eye View</button>
        <button type="button" data-tk-view="both" aria-pressed="false" title="Radar and the first-person eye view side by side">Both</button>
      </div>
      <div class="tk-spec" id="tk-spec" data-view="radar" aria-label="Bot Spectator View">
        <div class="tk-spec-card" id="tk-radar-card">
          <h4>Radar <small id="tk-pos" class="meta">--</small></h4>
          <canvas id="tk-radar" width="220" height="220" aria-label="Top-down radar: nearby players around the bot (up = where it looks)"></canvas>
          <ul id="tk-players" class="tk-players"></ul>
        </div>
        <div class="tk-spec-card tk-eye-card" id="tk-eye-card" hidden>
          <h4>1st-Person Bot Eye View <small id="tk-eye-sub" class="meta">waiting for the bot</small></h4>
          <div id="tk-eye" class="tk-eye" aria-label="First-person view from the bot's eyes on the server">
            <svg id="tk-eye-hud" aria-label="What the AI sees: crosshair, aim cone and reach ring">
              <g id="tke-g">
                <circle id="tkeh-cone" class="povh" r="60" fill="none" stroke-width="1.5" stroke-dasharray="6 5"></circle>
                <circle id="tkeh-reach" class="povh" r="17" fill="none" stroke-width="3.5" transform="rotate(-90)"></circle>
                <circle id="tkeh-charge" class="povh dim" r="23" fill="none" stroke-width="2" transform="rotate(-90)"></circle>
                <path id="tkeh-cross" class="povh" d="M-9 0H-4M4 0H9M0 -9V-4M0 4V9" stroke-width="2" fill="none"></path>
              </g>
            </svg>
            <div id="tk-eye-tag" class="tk-eye-tag" hidden><b></b><i><u></u></i></div>
          </div>
          <div class="pov-strip" id="tk-eye-strip" role="status" aria-label="Live features the policy reacts to">
            <span id="tk-eye-chips" class="pov-chips"></span><b id="tk-eye-gate" class="pov-gate" data-tone="idle">NO OPPONENT</b>
            <div id="tk-eye-xray" class="xray" hidden></div>
          </div>
          <div id="tk-eye-state" class="meta tk-eye-state"></div>
          <div id="tk-eye-hotbar" class="eye-hotbar" role="group" aria-label="Hotbar (the highlighted slot is held)"></div>
        </div>
        <div class="tk-spec-card">
          <h4>Chat <small class="meta">server chat seen by the bot</small></h4>
          <ol id="tk-chatlog" class="tk-chatlog" aria-live="polite"></ol>
        </div>
        <div class="tk-spec-card">
          <h4>Server GUI <small id="tk-gui-title" class="meta">no window open</small></h4>
          <div id="tk-gui" class="tk-gui" role="group" aria-label="Open server GUI slots: click to click them in game"></div>
          <button type="button" class="ghost" id="tk-gui-close" hidden>Close window</button>
        </div>
      </div>
    </section>

    <!-- 1v1 Match setup: the top-bar 1v1 Match button (or --mode match) opens it straight away. Like Screen Control it takes the
         place of the 3D view while open (never on top of it); the match itself plays in the arena view with the score in the HUD. -->
    <section id="match-panel" class="stage-panel" aria-labelledby="match-title" hidden>
      <div class="screen-head">
        <h2 id="match-title">1v1 Match <span class="tag">No Training</span></h2>
        <p class="panel-sub">Red Team Brain vs Blue Team Brain, or <b>Me (Human Player)</b> vs an AI brain: deterministic, inference only. No weights, Elo or files change and no learning stage runs.</p>
        <button type="button" class="ghost" id="match-close" title="Back to the 3D arena view">Arena view</button>
      </div>
      <p class="view-only hint">View-only: you are watching as a spectator. Open <b>Share &amp; View</b> and enter the Host PIN to start a match.</p>
      <form id="match-form" class="match-form" autocomplete="off" data-control>
        <div class="versus">
          <label class="side red">
            <span class="side-tag">Red Team</span>
            <span class="side-name">Red Team Brain</span>
            <select name="red_brain" id="match-red" aria-label="Red Team Brain">
              <optgroup label="You"><option value="human">Me (Human Player)</option></optgroup>
              <optgroup label="Brains in models/"><option value="" selected>Active brain</option></optgroup>
              <optgroup label="Built-in baselines"><option value="standing_dummy">standing_dummy (stands still)</option><option value="random">random (random buttons)</option></optgroup>
            </select>
            <small class="side-meta" id="match-red-meta">Plays its best move every tick</small>
          </label>
          <div class="vs" aria-hidden="true">VS</div>
          <label class="side blue">
            <span class="side-tag">Blue Team</span>
            <span class="side-name">Blue Team Brain</span>
            <select name="blue_brain" id="match-blue" aria-label="Blue Team Brain">
              <optgroup label="You"><option value="human">Me (Human Player)</option></optgroup>
              <optgroup label="Brains in models/"><option value="">Active brain</option></optgroup>
              <optgroup label="Built-in baselines"><option value="standing_dummy" selected>standing_dummy (stands still)</option><option value="random">random (random buttons)</option></optgroup>
            </select>
            <small class="side-meta" id="match-blue-meta">Plays its best move every tick</small>
          </label>
        </div>
        <div class="match-grid">
          <fieldset id="match-target" class="choice targets">
            <legend>Server</legend>
            <div class="opt-row"><label class="opt"><input type="radio" name="target" value="local" checked><span><b>Localhost Only (Test)</b><small>One arena on the local PaperMC server (started if needed). Join it in Minecraft to watch, or to fight with Me (Human Player).</small></span></label>
              <span class="addr-copy"><code id="match-local-addr">127.0.0.1:25565</code><button type="button" class="mini" id="match-copy" title="Copy 127.0.0.1:25565 for Minecraft &gt; Multiplayer &gt; Direct Connection">Copy</button></span></div>
            <label class="opt"><input type="radio" name="target" value="server"><span><b>Connect to Server</b><small>The Red and Blue bots join your server or LAN world directly; no local PaperMC is started.</small></span></label>
          </fieldset>
          <div class="match-side">
            <div id="match-server" class="pair" hidden>
              <label class="field">Server Host / IP <input name="host" id="match-host" spellcheck="false" placeholder="play.example.net or 192.168.1.20:25565" aria-label="Server host or IP" title="Paste host:port (192.168.1.20:25565): the port moves to Port by itself"></label>
              <label class="field">Port <input name="port" id="match-port" type="number" min="1" max="65535" value="25565" aria-label="Server port"></label>
              <button type="button" class="mini" id="match-copy-server" title="Copy host:port (127.0.0.1 and 25565 when empty)">Copy</button>
            </div>
            <fieldset class="choice chips">
              <legend>Team Size</legend>
              <label class="chip"><input type="radio" name="team_size" value="1" checked><span>1v1</span></label>
              <label class="chip"><input type="radio" name="team_size" value="2"><span>2v2</span></label>
            </fieldset>
            <fieldset class="choice chips">
              <legend>Kit</legend>
              <label class="chip"><input type="radio" name="kit" value="sword"><span>Sword</span></label>
              <label class="chip"><input type="radio" name="kit" value="axe"><span>Axe + Shield</span></label>
              <label class="chip"><input type="radio" name="kit" value="utility" checked><span>Full Utility</span></label>
              <label class="chip"><input type="radio" name="kit" value="uhc"><span>UHC</span></label>
              <label class="chip"><input type="radio" name="kit" value="smp"><span>SMP</span></label>
              <label class="chip"><input type="radio" name="kit" value="mace"><span>Mace</span></label>
              <label class="chip"><input type="radio" name="kit" value="potpvp"><span>PotPvP</span></label>
            </fieldset>
          </div>
        </div>
        <!-- Server Bot (shown with Me (Human Player) or Connect to Server): Bot Takeover [F7], Auto-Hunt, Auto-Re-Match, the bot's
             username / login and Learn From My Duels. These were the Fight Bot dialog; there is no separate Fight Bot button. -->
        <fieldset id="match-bot" class="match-bot" hidden>
          <legend>Server Bot <small id="match-bot-sub">the AI bot that joins to fight you</small></legend>
          <div class="mb-row">
            <div class="drive-seg" id="match-drive" role="radiogroup" aria-label="Bot Takeover: who drives the bot" title="Bot Takeover: the AI brain drives, or you drive it from the dashboard's Virtual Controller. F7 (or this switch) swaps at any moment while it runs.">
              <label class="drive-opt"><input type="radio" name="controller" value="brain" checked><span>AI Brain [F7]</span></label>
              <label class="drive-opt"><input type="radio" name="controller" value="human"><span>Drive It Yourself</span></label>
            </div>
            <label class="check" title="The AI brain walks / sprints / jumps to the nearest player (takeover.hunt_radius 64), then fights within takeover.engage_distance. On by default when you fight it."><input type="checkbox" name="auto_hunt" id="match-hunt" checked> Auto-Hunt Nearest Player</label>
            <label class="check" title="After a death the re-queue macro (takeover.requeue_command / requeue_macro) runs; a kick or lost connection reconnects (takeover.reconnect_delay_s)."><input type="checkbox" name="auto_requeue" id="match-requeue"> Auto-Re-Match</label>
          </div>
          <div class="mb-row">
            <label class="field">Bot Username <input name="username" id="match-username" maxlength="16" pattern="[A-Za-z0-9_]{3,16}" placeholder="PvpBot" spellcheck="false" title="3-16 letters, digits or _ (blank = PvpBot). With a Microsoft login the account's own name is used."></label>
            <label class="field">Login
              <select name="auth" id="match-auth" title="Offline: cracked / local servers (no account). Microsoft: Open-to-LAN worlds and online-mode servers, 1 bot per Minecraft account (a sign-in code appears in the banner).">
                <option value="offline">Offline (no account)</option>
                <option value="microsoft">Microsoft</option>
              </select>
            </label>
            <label class="check" title="Off by default, so a test fight stays a pure test. On: every duel against you is recorded (your observations and moves, in the brain's own format) to replays/human_demos/ - outside models/; no brain changes until you click Fine-Tune on My Duels in Control Hub &gt; Brains."><input type="checkbox" id="match-learn"> Learn From My Duels</label>
          </div>
          <p class="hint" id="match-bot-hint">Bot Takeover drives one bot: with 2v2 both AI bots hunt you and the brain fights.</p>
          <div class="mb-live" id="match-live" hidden>
            <span id="match-live-state" class="tk-state"></span>
            <button type="button" class="ghost" id="match-takeover-open" title="Open the Bot Takeover panel: Virtual Controller, Radar and the 1st-Person Bot Eye View">Bot Spectator View [F7]</button>
          </div>
        </fieldset>
        <p id="match-join" class="match-join" role="status" hidden></p>
        <div class="match-actions">
          <button type="submit" class="giant" id="match-start">Start Match</button>
          <button type="button" class="ghost" id="match-stop">Stop Match</button>
          <button type="button" class="ghost" id="tape-open" hidden title="Tale of the Tape: the scorecard of the last 1v1 Match / Pro Gauntlet">Tale of the Tape</button>
        </div>
        <div id="match-status" class="status" role="status"></div>
      </form>
    </section>

    <div id="hud-left">
      <section id="teams">
        <div id="match-score" class="matchscore" hidden></div>
        <div class="team a" data-eye="red" role="button" tabindex="0" title="Click to see through this team's first bot (1st-Person POV)"><h4 id="team-a-title">TEAM A</h4><div id="team-a"></div></div>
        <div class="team b" data-eye="blue" role="button" tabindex="0" title="Click to see through this team's first bot (1st-Person POV)"><h4 id="team-b-title">TEAM B</h4><div id="team-b"></div></div>
      </section>
      <div id="keys" aria-label="Live keystrokes">
        <div class="row"><kbd data-key="w">W</kbd></div>
        <div class="row"><kbd data-key="a">A</kbd><kbd data-key="s">S</kbd><kbd data-key="d">D</kbd></div>
        <div class="row"><kbd data-key="sprint" class="wide">SPRINT</kbd><kbd data-key="jump" class="wide">JUMP</kbd></div>
        <div class="row"><kbd data-key="lmb" class="wide">LMB</kbd><kbd data-key="rmb" class="wide">RMB</kbd></div>
        <small id="keys-who">--</small>
      </div>
      <!-- 2-column Live Reward & Penalty Feed: what the trainer pays each team's first bot, newest first, with rolling counts -->
      <div id="reward-feed" class="rfeed" aria-label="Live reward and penalty feed">
        <div class="rf-head"><b>Live Rewards &amp; Penalties</b>
          <label class="rf-toggle" title="Hide the floating +/- reward labels over the 3D arena (they can overlap when both fighters are close); this feed keeps every event"><input type="checkbox" id="rf-declutter"> Declutter 3D labels</label></div>
        <div class="rf-cols">
          <div class="rf-col red" id="rf-red"><h5 id="rf-red-title">TEAM A</h5><ol class="rf-items" aria-live="off"></ol><div class="rf-counts"></div></div>
          <div class="rf-col blue" id="rf-blue"><h5 id="rf-blue-title">TEAM B</h5><ol class="rf-items" aria-live="off"></ol><div class="rf-counts"></div></div>
        </div>
      </div>
    </div>

    <!-- Control Hub drawer (closed by default): Brains, Skills, Coach & Replays, and in Advanced mode Tuning, Telemetry, Charts, Share & View -->
    <aside id="drawer" class="closed" aria-label="Control hub">
      <div class="tabs" role="tablist">
        <button type="button" id="drawer-close" class="ghost" aria-label="Collapse the control hub" title="Collapse">&times;</button>
        <button role="tab" data-tab="brains" class="on">Brains</button>
        <button role="tab" data-tab="skills">Skills</button>
        <button role="tab" data-tab="tuning" class="adv">Tuning</button>
        <button role="tab" data-tab="telemetry" class="adv">Telemetry</button>
        <button role="tab" data-tab="charts" class="adv">Charts</button>
        <button role="tab" data-tab="more" class="adv">Share &amp; View</button>
        <button role="tab" data-tab="coach">Coach &amp; Replays</button>
      </div>
      <div class="drawer-body">

        <section class="tab" data-pane="brains" data-locked>
          <p class="view-only hint">View-only: you are watching as a spectator. Open <b>Share &amp; View</b> and enter the Host PIN to control the bot.</p>
          <h3>AI Brains</h3>
          <p class="hint" id="brains-info">Every brain is a folder in models/ (weights.pt + metadata.json). Copy a folder in to add one. No size or count limit.</p>
          <div class="tabs sub" role="tablist">
            <button role="tab" data-btab="brains" class="on">Brains</button>
            <button role="tab" data-btab="trash">Trash / Restore <span id="trash-count"></span></button>
          </div>
          <form id="brain-new" class="inline" autocomplete="off">
            <input id="brain-new-name" placeholder="name for a new brain" maxlength="64" pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}" required aria-label="New brain name">
            <button type="submit" id="brain-fresh" title="Creates a genuinely fresh, untrained brain (random weights, 0 steps) and saves the current rewards + combat tuning in its metadata.json (tuning_snapshot). Use Duplicate to copy an existing one.">+ Fresh Brain (0 Steps)</button>
            <button type="button" id="brain-warmstart" data-control title="Creates a fresh 0-step brain with this name and behaviour-clones it on your recorded duels in replays/human_demos/ (Learn From My Duels / Record Takeover), so self-play starts from your moves instead of random ones. No existing brain is changed.">Warm-Start Fresh Brain from Replays</button>
          </form>
          <div class="starter" id="brains-starter-box" hidden><span>models/ has no brain yet.</span><button type="button" class="primary btn-starter" id="brains-starter" title="Creates starter_brain (fresh, untrained weights) and makes it active, or restores your brains from the external backup when it has any">Initialize Starter Brain</button><span class="status starter-status" role="status"></span></div>
          <div class="hub-stage" id="hub-stage" data-control>
            <b>Curriculum stage</b>
            <select id="stage-select-hub" class="stage-select" aria-label="Curriculum stage (Control Hub)"><option value="1">1/6 Aim</option><option value="2">2/6 Tracking</option><option value="3">3/6 Jumping</option><option value="4">4/6 PvP bot</option><option value="5">5/6 1v1</option><option value="6">6/6 Teams</option></select>
            <button type="button" id="stage-auto-hub" class="step auto stage-auto on" aria-pressed="true" title="Automatic stage promotion on / off">Auto</button>
            <span class="meta" id="stage-hub-note">Jump to any stage at once; Auto keeps promoting from there.</span>
          </div>
          <div class="hub-stage hub-drills" id="hub-drills" data-control>
            <b>Micro-skill drill</b>
            <select id="drill-select" aria-label="Micro-skill drill" title="Locks the action heads a drill does not train and pins a simple opponent. Off = normal curriculum."><option value="">Off (normal training)</option></select>
            <button type="button" id="drill-ladder" class="step auto stage-auto" aria-pressed="false" title="Drill Ladder: moves to the next drill automatically once the mastery goal is met">Ladder</button>
            <span class="meta" id="drill-note">Pick a drill to isolate one skill; Ladder advances when its goal is met.</span>
            <div class="drill-locks" id="drill-locks" role="group" aria-label="Action-head lock matrix">
              <label title="Lock Move: no forward / back / strafe"><input type="checkbox" id="drill-lock-move"> Move</label>
              <label title="Lock Jump"><input type="checkbox" id="drill-lock-jump"> Jump</label>
              <label title="Lock Sprint"><input type="checkbox" id="drill-lock-sprint"> Sprint</label>
              <label title="Lock Attack: no swings"><input type="checkbox" id="drill-lock-attack"> Attack</label>
              <label title="Lock Look: yaw and pitch stay centred"><input type="checkbox" id="drill-lock-look"> Look</label>
              <label title="Lock Shield"><input type="checkbox" id="drill-lock-shield"> Shield</label>
              <label title="Lock Hotbar: no item swaps"><input type="checkbox" id="drill-lock-hotbar"> Hotbar</label>
            </div>
          </div>
          <div class="buttons brain-tools"><button type="button" id="btn-compare" title="Side by side: Elo, steps, Hit %, Win %, Early-Swing %, Avg Combo and the latest Pro Gauntlet tier of two brains, with a radar chart">Compare Brains</button></div>
          <ul id="brain-list" class="rows"></ul>
          <ul id="trash-list" class="rows" hidden></ul>
          <p class="hint" id="demos-info">Fine-Tune on My Duels: turn on <b>Learn From My Duels</b> in 1v1 Match (Me (Human Player)), fight the bot, then use a brain's <b>Fine-Tune on My Duels</b> button (clone default_brain first).</p>
          <div id="vault-box" class="vault">
            <button type="button" id="vault-restore" title="Copies back brains, custom skills and settings that this folder is missing from the external backup outside the repository. Never overwrites a brain, skill or setting you have here.">Restore From External Backup</button>
            <span id="vault-info" class="meta">External backup: checking...</span>
          </div>
          <div id="share-box" class="vault share-box">
            <b>Shared Brains (exports/)</b>
            <span id="export-info" class="meta">Export Brain puts a portable copy in exports/ next to models/ (weights + metadata + brain.json checksums, no .zip). Drop a friend's folder into exports/ and import it here.</span>
            <ul id="export-list" class="rows"></ul>
          </div>
          <div class="gauntlet" data-gauntlet="brains">
            <div class="g-head"><b>50-Match Pro Gauntlet</b>
              <button type="button" class="primary btn-gauntlet" data-control title="10 deterministic rounds against each of the 5 pro archetypes (W-Tap Rusher, Hit-Select Baiter, Crit Jump-Reset, Strafe Mix-up, Shield-Axe Breaker) on 5 local arenas. Inference only: weights and Elo never change; the scorecard is saved to the brain's metadata.json.">Run 50-Match Pro Gauntlet</button>
            </div>
            <div class="g-body"><p class="hint">Grades the active brain F / D / C / B / A / S / S+ against the scripted pros. No gauntlet run yet.</p></div>
            <div class="status g-status"></div>
          </div>
          <div class="tourney" id="tourney">
            <div class="g-head"><b>Tournament Bracket</b>
              <span class="meta" id="tourney-meta">round-robin, up to 8, deterministic</span>
            </div>
            <p class="hint">Pick 2-8 participants: saved brains, their best_peak snapshots, the pro archetypes or a baseline. Everyone plays everyone on local arenas, argmax only; no weights, Elo or files change.</p>
            <div id="tourney-pick" class="tourney-pick" role="group" aria-label="Tournament participants"></div>
            <div class="tourney-go">
              <label>Rounds per pairing <input id="tourney-rounds" type="number" min="1" max="10" step="1" value="2"></label>
              <button type="button" id="tourney-start" class="primary" data-control>Start Tournament</button>
            </div>
            <div id="tourney-board" class="tourney-board"></div>
            <div id="tourney-status" class="status"></div>
          </div>
          <div id="brains-status" class="status"></div>
        </section>

        <section class="tab" data-pane="skills" data-locked hidden>
          <p class="view-only hint">View-only: you are watching as a spectator. Open <b>Share &amp; View</b> and enter the Host PIN to control the bot.</p>
          <h3>Skills <small>folders in skills/; the mode is saved per brain (metadata.json) and in config/settings.json</small></h3>
          <p class="hint" id="skills-info"><b>Train</b>: rewards shape the skill. <b>Freeze</b>: the bot keeps using what it learned and new training cannot overwrite it (snapshot in models/&lt;brain&gt;/frozen_skills/). <b>Off</b>: disabled, a saved snapshot stays on disk.</p>
          <div class="buttons skill-tools"><button type="button" id="skill-edit" class="primary" data-control title="Pick a skill to edit, or create a new custom skill folder in skills/">+ Edit / Add Skill</button></div>
          <ul id="skill-list" class="rows"></ul>
          <div id="skills-status" class="status"></div>
        </section>

        <section class="tab" data-pane="coach" hidden>
          <h3>Live AI Combat Coach <small>the last 100 training engagements (one finished round in one arena); a 1-click fix changes config/rewards.json or config/settings.json, never a brain</small></h3>
          <div id="coach" class="coach">
            <div id="coach-metrics" class="coach-metrics"><span class="meta">Waiting for training rounds...</span></div>
            <ul id="coach-findings" class="coach-findings"></ul>
            <div id="coach-status" class="status"></div>
          </div>
          <h3>Replay Studio <small>the last 25 1v1 Match and server bot duels, saved in replays/ (outside models/) so they survive a restart; highlights are marked on the scrub bar</small></h3>
          <div id="replay-studio" class="replay">
            <div class="rp-pick"><select id="replay-pick" aria-label="Pick a recorded duel"></select><button type="button" id="replay-refresh" class="ghost">Refresh</button></div>
            <p class="hint" id="replay-empty">No duels recorded yet. Play a 1v1 Match (also against the AI yourself): every round is kept here (the last 25, saved in replays/ so they survive a restart).</p>
            <canvas id="replay-canvas" height="300" aria-label="Replay: top-down view with 3-block reach rings, damage and reward tags"></canvas>
            <div class="rp-track"><input type="range" id="rp-scrub" min="0" max="0" value="0" step="1" aria-label="Scrub through the replay"><div id="rp-marks" class="rp-marks" aria-label="Highlights"></div></div>
            <div id="rp-hl" class="rp-hl" aria-label="Highlights: click to jump there in 0.25x slow motion"></div>
            <div class="rp-controls">
              <button type="button" id="rp-back" title="One frame back (pauses)" aria-label="Previous frame">&#9664;|</button>
              <button type="button" id="rp-play" class="primary">Play</button>
              <button type="button" id="rp-fwd" title="One frame forward (pauses)" aria-label="Next frame">|&#9654;</button>
              <span class="rp-speed" id="rp-speed" role="group" aria-label="Playback speed"><button type="button" data-speed="0.25">0.25x</button><button type="button" data-speed="0.5">0.5x</button><button type="button" data-speed="1" class="on">1x</button><button type="button" data-speed="2">2x</button></span>
              <span id="rp-time" class="meta">0.0 / 0.0 s</span>
            </div>
            <div id="replay-hud" class="rp-hud"></div>
          </div>
        </section>

        <section class="tab adv" data-pane="tuning" data-locked hidden>
          <p class="view-only hint">View-only: you are watching as a spectator. Open <b>Share &amp; View</b> and enter the Host PIN to control the bot.</p>
          <h3>Live Reward &amp; Combat Tuning <small>Saved to config/rewards.json and config/settings.json; used from the next rollout</small></h3>
          <!-- "Best Optimization (Recommended)": the tuned 1.21.11 defaults, active out of the box; one click restores and saves them -->
          <div id="best-opt" class="best-opt" data-state="active">
            <div class="best-copy">
              <div class="best-title"><b>Best Optimization</b><span class="rec">Recommended</span><span id="best-badge" class="best-badge">Active</span></div>
              <p id="best-about">The tuned 1.21.11 PvP setup: the Anti-Miss Smart Swing Gate (3.15 blocks, 20&deg;, 0.90 charge, crit timing assist off), 0.90 spam-click line, 1-tick reaction, Snappy GCD aim, 120 s rounds with a 15 s stalemate cut, the W-tap sprint-reset engine, crosshair-lock aim rewards and all 37 rewards balanced-aggressive.</p>
              <small id="best-state" class="best-state">In use: every combat, aim, round and reward value is at its tuned default.</small>
            </div>
            <button type="button" id="btn-best" class="primary" title="Restores and saves every combat, aim, round and reward value to the tuned defaults in one click (your kit is kept)">Apply Best Optimization</button>
          </div>
          <p id="poison-warn" class="poison-warn" role="alert" hidden><span><b>Custom rewards may freeze 1v1 combat</b> &mdash; Reset to Best Optimization. <small class="poison-why"></small></span>
            <button type="button" class="primary poison-fix" title="POST /api/tuning/best: restores and saves every reward and combat value to Best Optimization (your kit is kept)">Restore Best Optimization</button></p>
          <!-- "Relentless Rush": the calibrated inside-reach rewards + Smart Swing Gate values laid over the current tuning in one click -->
          <div id="rush-opt" class="best-opt rush-opt" data-state="custom">
            <div class="best-copy">
              <div class="best-title"><b>Relentless Rush</b><span class="rec">1-click</span><span id="rush-badge" class="best-badge">Custom</span></div>
              <p id="rush-about">Anti-miss inside-reach pressure: swing the moment the enemy steps into 3.15 blocks within a 20&deg; cone at 90 % charge (no crit hold), an ideal band of 2.35-2.95 blocks, crosshair lock +0.04 / tick, on-target hits +0.85, clean misses -0.12, empty jumps -0.02. Every other slider keeps its value.</p>
            </div>
            <button type="button" id="btn-rush" class="primary" title="Saves the 13 Relentless Rush rewards and the 5 Smart Swing Gate values (config/rewards.json + config/settings.json); every other value is kept">Apply Relentless Rush</button>
          </div>
          <!-- Category Reward Freeze Switches: config/settings.json rewards_enabled. Off = every key of that category pays 0 (values kept). -->
          <div class="tune-row cats-row"><span class="tune-label">Reward categories</span>
            <div id="reward-cats" class="reward-cats" role="group" aria-label="Category Reward Freeze Switches"></div>
          </div>
          <p id="cat-warning" class="cat-warning" role="alert" hidden><b>Survival &amp; Match is OFF.</b> Winning, dying, damage taken, ring-outs and team retreats pay 0, so the bot gets no terminal win / loss signal while it trains. Turn it back on for normal training.</p>
          <p class="hint" id="cat-about">Switch a category off to freeze its rewards and penalties at 0 from the next rollout; your slider values stay saved. Press <b>?</b> beside any slider for what it does, the recommended value and what happens when it is too low or too high.</p>
          <div class="tune-row"><span class="tune-label">Pro Kit &amp; Balance</span><div class="buttons" id="pro-presets"></div>
            <span id="kit-badge" class="kit-badge" role="status" data-state="custom" title="The KIT style the saved kit, rewards and combat values match: always the same as the top-bar KIT selector (applying a style in either place shows it in both)">Kit: --</span></div>
          <p class="hint" id="pro-about">One click sets a format's kit, reward balance and combat values together and saves them (your brain is never touched).</p>
          <div class="tune-row"><span class="tune-label">Reward style</span><div class="buttons" id="presets"></div></div>
          <p class="hint" id="preset-about">Green = the bot wants more of it, red = the bot avoids it. Press <b>?</b> beside a slider for what it does.</p>
          <div class="tune-row"><span class="tune-label">Aim</span><div class="buttons" id="aim-presets"></div></div>
          <!-- Rewards Studio: 5 collapsible accordion category cards (mechanics + rewards / penalties of each behaviour) -->
          <div id="rs-tools" class="rs-tools" role="search">
            <input type="search" id="rs-search" placeholder="Search sliders: reach, combo, shield..." aria-label="Search the tuning sliders">
            <label class="rs-only" title="Only the values that differ from Best Optimization"><input type="checkbox" id="rs-modified"> Show Modified Only</label>
            <button type="button" id="rs-toggle-all" class="mini">Expand all</button>
            <span id="rs-count" class="rs-count" aria-live="polite"></span>
          </div>
          <form id="rewards" class="rs-cards" autocomplete="off"></form>
          <p id="rs-empty" class="hint rs-empty" hidden>No slider matches. Clear the search or untick Show Modified Only.</p>
          <div class="buttons sticky">
            <button type="button" id="tuning-save" class="primary" disabled title="Writes config/rewards.json + config/settings.json and applies them from the next rollout">Save &amp; Apply</button>
            <button type="button" id="tuning-revert" disabled>Revert</button>
          </div>
          <div id="rewards-status" class="status"></div>
          <h3>Arena <small>width, headroom and terrain layout of the local training / match arenas (saved; running arenas are rebuilt)</small></h3>
          <div id="arena-geo" class="arena-geo">
            <label class="field">Layout <select id="arena-layout" aria-label="Arena layout">
              <option value="flat">Flat Standard</option><option value="pillars">Pillar / Void Ring-Out</option>
              <option value="cover">Obstacle Cover</option><option value="sky">High-Ceiling Wind-Charge</option>
            </select></label>
            <label class="field">Width (blocks) <input type="number" id="arena-width" min="15" max="63" step="2" value="33" aria-label="Arena floor width in blocks"></label>
            <label class="field">Height (blocks) <input type="number" id="arena-height" min="8" max="40" step="1" value="20" aria-label="Clear headroom above the floor in blocks"></label>
            <button type="button" id="arena-apply" data-control title="Saves arenas.width / height / layout to config/settings.json and rebuilds the running arenas">Apply Arena</button>
          </div>
          <p class="hint" id="arena-about">Flat Standard: wide, high-ceiling tournament duel floor.</p>
          <div id="arena-status" class="status"></div>
          <h3>Team Size</h3>
          <label class="field">Team size
            <select id="team-select" aria-label="Team size">
              <option value="1">1v1</option><option value="2">2v2</option><option value="3">3v3</option>
              <option value="4">4v4</option><option value="5">5v5</option><option value="6">6v6</option>
              <option value="7">7v7</option><option value="8">8v8</option><option value="9">9v9</option>
              <option value="10">10v10</option>
            </select>
          </label>
          <div class="buttons"><button id="btn-duel" data-cmd="duel">Duel Mode</button></div>
          <div id="cmd-status" class="status"></div>
        </section>

        <section class="tab adv" data-pane="telemetry" hidden>
          <h3>Hardware &amp; Worker Telemetry</h3>
          <dl class="stats" id="telemetry">
            <dt>Backend</dt><dd id="t-backend">--</dd>
            <dt>Precision</dt><dd id="t-dtype">--</dd>
            <dt>VRAM</dt><dd id="t-vram">--</dd>
            <dt>System RAM</dt><dd id="t-ram">--</dd>
            <dt>Bot server (Node)</dt><dd id="t-node">--</dd>
            <dt>PaperMC TPS</dt><dd id="t-tps">--</dd>
            <dt>Tick pacer</dt><dd id="t-pacer" title="Speed preset, server tick rate (current / target), arenas that answered every step (Step-Ack), mean step time, measured multiple of real time, server ticks per decision (1.0 = perfect lockstep) and live PaperMC MSPT (ms per tick from /mspt; ~ = estimated from the measured TPS). 20x climbs only under 2.2 ms and eases off above 3.5 ms.">--</dd>
            <dt>Arena optimizer</dt><dd id="t-optimizer" title="Auto Arena Optimizer: active arenas, EQT = learner steps/s x valid-swing share, best so far">--</dd>
          </dl>
          <h3>Reward breakdown <small>per round, reward paid by each term (rolling <span id="rb-n">0</span> rounds)</small></h3>
          <table class="rbreak" id="reward-breakdown">
            <thead><tr><th>Term</th><th>Rolling / round</th><th>Live round</th></tr></thead>
            <tbody>
              <tr data-rb="optimal_spacing_per_tick"><td>optimal_spacing_per_tick</td><td class="ep">--</td><td class="lv">--</td></tr>
              <tr data-rb="facing_away_per_tick"><td>facing_away_per_tick</td><td class="ep">--</td><td class="lv">--</td></tr>
              <tr data-rb="damage_dealt"><td>damage_dealt</td><td class="ep">--</td><td class="lv">--</td></tr>
              <tr data-rb="missed_swing"><td>missed_swing (penalty)</td><td class="ep">--</td><td class="lv">--</td></tr>
              <tr data-rb="early_swing_penalty"><td>early_swing_penalty</td><td class="ep">--</td><td class="lv">--</td></tr>
              <tr data-rb="combo"><td>combo (x2 / x3 / x4+)</td><td class="ep">--</td><td class="lv">--</td></tr>
              <tr data-rb="falling_crit"><td>falling_crit</td><td class="ep">--</td><td class="lv">--</td></tr>
              <tr data-rb="forward_pressure"><td>forward_pressure</td><td class="ep">--</td><td class="lv">--</td></tr>
              <tr data-rb="empty_jump"><td>empty_jump</td><td class="ep">--</td><td class="lv">--</td></tr>
              <tr data-rb="passive_stall"><td>passive_stall</td><td class="ep">--</td><td class="lv">--</td></tr>
              <tr data-rb="close_engagement"><td>close_engagement</td><td class="ep">--</td><td class="lv">--</td></tr>
            </tbody>
          </table>
          <h3>Training Stability <small>anti-forgetting: fixed-seed benchmark every 125k steps vs last_good; a regression rolls back weights + optimizer, LR x0.75</small></h3>
          <table class="rbreak stability" id="stability-table">
            <tbody>
              <tr data-st="lr"><td>Learning rate (cosine 3e-4 &rarr; 8e-5)</td><td>--</td></tr>
              <tr data-st="ppo"><td>PPO target KL / entropy</td><td>--</td></tr>
              <tr data-st="last_good"><td>last_good checkpoint</td><td>--</td></tr>
              <tr data-st="benchmark"><td>Last benchmark</td><td>--</td></tr>
              <tr data-st="rollbacks"><td>Rollbacks</td><td>--</td></tr>
              <tr data-st="sparring"><td>Pinned pro / blended arenas</td><td>--</td></tr>
            </tbody>
          </table>
          <h3>Pro League <small>LEARN 6/6 PFSP opponents: live = last 10 rounds, rolling = last 50; pick = chance per round</small></h3>
          <table class="rbreak league" id="league-table">
            <thead><tr><th>Opponent</th><th>Games</th><th>Live</th><th>Rolling</th><th>Pick</th><th>Arenas</th></tr></thead>
            <tbody><tr><td colspan="6" class="dim">Starts with self-play in LEARN 6/6 (settings: league)</td></tr></tbody>
          </table>
          <h3>50-Match Pro Gauntlet <small>deterministic exam of the active brain vs the 5 pro archetypes; saved to metadata.json gauntlet_history</small></h3>
          <div class="gauntlet" data-gauntlet="telemetry">
            <div class="g-head"><span class="meta">10 rounds per archetype, 5 arenas, inference only</span>
              <button type="button" class="primary btn-gauntlet" data-control title="Runs the 50-Match Pro Gauntlet for the active brain (weights and Elo never change)">Run 50-Match Pro Gauntlet</button>
            </div>
            <div class="g-body"><p class="hint">No gauntlet run yet.</p></div>
            <div class="status g-status"></div>
          </div>
          <h3>Per-worker health <small>one worker = one arena</small></h3>
          <div id="workers" class="workers"></div>
          <div data-control>
            <h3>Compute Hardware <small>where the neural network runs; switches live, no restart</small></h3>
            <select id="hw-select" aria-label="Compute Hardware">
              <option value="auto">Auto (Fastest Available)</option>
              <option value="cpu">CPU (Any PC)</option>
              <option value="xpu">Integrated Graphics [Intel Arc XPU]</option>
              <option value="cuda">NVIDIA GPU [CUDA]</option>
              <option value="other">Other GPU (AMD / Apple / Custom)</option>
            </select>
            <input id="hw-custom" hidden maxlength="20" spellcheck="false" autocomplete="off"
              placeholder="custom device: mps, cuda:1, xpu:0 (empty = detect)">
            <p class="hint" id="hw-active">Active: --</p>
            <div id="hw-status" class="status"></div>
          </div>
        </section>

        <section class="tab adv" data-pane="charts" hidden>
          <h3>Rolling Training Charts <small>last 2 minutes, one point per second</small></h3>
          <div class="chart"><div class="chart-h"><span>Elo</span><b id="c-elo">--</b></div><canvas data-chart="elo" height="90"></canvas></div>
          <div class="chart"><div class="chart-h"><span>Steps/s</span><b id="c-sps">--</b></div><canvas data-chart="sps" height="90"></canvas></div>
          <div class="chart"><div class="chart-h"><span>Win %</span><b id="c-win">--</b></div><canvas data-chart="win" height="90"></canvas></div>
          <div class="chart"><div class="chart-h"><span>Hit %</span><b id="c-hit">--</b></div><canvas data-chart="hit" height="90"></canvas></div>
          <h3>Training History <small>the active brain, one point per autosave (metadata.json training_history)</small></h3>
          <p class="hint" id="hist-empty">No history yet: a point is added every time training autosaves this brain.</p>
          <div class="chart"><div class="chart-h"><span>Elo</span><b id="h-elo">--</b></div><canvas data-hist="elo" height="90"></canvas></div>
          <div class="chart"><div class="chart-h"><span class="legend"><i class="sw win"></i>Win % <i class="sw hit"></i>Hit % <i class="sw early"></i>Early-Swing %</span><b id="h-pct">--</b></div><canvas data-hist="pct" height="110"></canvas></div>
          <div class="chart"><div class="chart-h"><span>Avg Combo</span><b id="h-combo">--</b></div><canvas data-hist="combo" height="90"></canvas></div>
        </section>

        <section class="tab adv" data-pane="more" hidden>
          <h3>Share &amp; Access</h3>
          <p class="hint">You are: <b id="role">--</b></p>
          <div class="buttons">
            <button id="btn-pin" class="ghost" hidden>Enter PIN</button>
            <button id="btn-share" data-thispc>Share Online</button>
          </div>
          <div id="share-panel" hidden>
            <p class="status" id="share-state"></p>
            <div class="share-row"><input id="share-url" readonly placeholder="https://....trycloudflare.com"><button id="btn-copy" disabled>Copy</button></div>
            <p class="hint">Visitors can <b>watch</b>. To let a friend control the bot, give them the Host PIN <b id="share-pin">----</b>.</p>
          </div>

          <h3>View</h3>
          <div class="buttons cams">
            <button data-cam="follow" class="on">Follow</button><button data-cam="side">Side</button><button data-cam="top">Top</button>
          </div>
          <div class="toggles">
            <label><input type="checkbox" data-layer="cage" checked>Cage</label>
            <label><input type="checkbox" data-layer="grid" checked>Grid</label>
            <label><input type="checkbox" data-layer="rigs" checked>Fighters</label>
            <label><input type="checkbox" data-layer="hitboxes">Hitboxes</label>
            <label><input type="checkbox" data-layer="reach" checked>Reach</label>
            <label><input type="checkbox" data-layer="rays" checked>Rays</label>
            <label><input type="checkbox" data-layer="velocity" checked>Velocity</label>
            <label><input type="checkbox" data-layer="labels" checked>Labels</label>
          </div>
        </section>
      </div>
    </aside>
  </main>

  <!-- Slow-Motion Highlight Scrubber (docked below the arena view, never over it): ONE row - the status pill (LIVE / PAUSED -0:12 /
       REPLAY -0:12, a click returns to live), play / pause, the timeline with its highlight ticks (combos, falling-crit kills, low-HP
       clutches, deaths) and the 0:12 / 1:30 time, the speed pill (1x -> 0.5x -> 0.25x) and a compact menu holding the source (the
       last 90 s or a recorded 1v1 Match / server bot replay) and the previous / next highlight. Orbit and 1st-Person POV alike. -->
  <div id="dvr" class="dvr" role="group" aria-label="Slow-motion highlight scrubber">
    <button type="button" id="dvr-live" class="dvr-live on" data-tone="live" aria-pressed="true" title="Back to the live view"><i aria-hidden="true">&#9679;</i> <span id="dvr-state">LIVE</span></button>
    <button type="button" id="dvr-play" class="ghost dvr-icon" title="Pause the live view here" aria-label="Pause the live view here">&#9208;&#65038;</button>
    <div class="dvr-track"><input type="range" id="dvr-scrub" min="0" max="1000" value="1000" step="1" aria-label="Timeline"><span id="dvr-marks" class="dvr-marks"></span></div>
    <span class="dvr-time" id="dvr-time" aria-label="Playhead / length">0:00 / 0:00</span>
    <button type="button" id="dvr-speed" class="dvr-speed" data-rate="1" title="Playback speed: click to cycle 1x, 0.5x, 0.25x (slow motion)" aria-label="Playback speed 1x">1x</button>
    <details id="dvr-menu" class="dvr-menu">
      <summary title="What to scrub (the live view or a recorded replay) and jumping between highlights" aria-label="Scrubber source and highlights">&#8943;</summary>
      <div class="dvr-pop">
        <label class="dvr-src">Source <select id="dvr-source" class="dvr-source" aria-label="What to scrub" title="The live view (last 90 s) or one of your recorded 1v1 Match / server bot replays"><option value="live">Live (last 90 s)</option></select></label>
        <span class="dvr-btns">
          <button type="button" id="dvr-prev" class="ghost" title="Previous highlight">&#9664;&#9664; Previous highlight</button>
          <button type="button" id="dvr-next" class="ghost" title="Next highlight">Next highlight &#9654;&#9654;</button>
        </span>
      </div>
    </details>
  </div>
</div>

<!-- Skill Selector Modal (Control Hub > Skills > + Edit / Add Skill): pick a skill, or create a new custom one -->
<div id="skill-dialog" class="modal" hidden>
  <div class="modal-box narrow" role="dialog" aria-modal="true" aria-labelledby="skill-dialog-title">
    <button class="modal-close ghost" data-close="skill-dialog" aria-label="Close">&times;</button>
    <h2 id="skill-dialog-title">Which skill do you want to edit?</h2>
    <div id="skill-pick" class="skill-pick" role="group" aria-label="Skills in skills/"></div>
    <form id="skill-form" class="skill-form" autocomplete="off" hidden>
      <p class="hint" id="skill-form-note"></p>
      <div class="sk-grid">
        <label class="field">Id (folder name) <input id="sk-id" maxlength="48" pattern="[a-z][a-z0-9_]{0,47}" placeholder="my_skill" aria-label="Skill id"></label>
        <label class="field">Name <input id="sk-name" maxlength="64" placeholder="My Skill" aria-label="Skill name"></label>
        <label class="field">Category <select id="sk-cat" aria-label="Skill category"></select></label>
        <label class="field">Mode <select id="sk-mode" aria-label="Skill mode"></select></label>
      </div>
      <label class="field">Description <textarea id="sk-desc" rows="2" maxlength="400" aria-label="Skill description"></textarea></label>
      <fieldset class="sk-set"><legend>Rewards it trains</legend><div id="sk-rewards" class="sk-checks"></div></fieldset>
      <fieldset class="sk-set"><legend>Items it uses</legend><div id="sk-items" class="sk-checks"></div></fieldset>
      <div class="buttons sk-actions">
        <button type="button" id="sk-back" class="ghost">Back</button>
        <button type="button" id="sk-tune" title="Opens Control Hub &gt; Tuning with this skill's reward sliders highlighted">Tune Its Rewards</button>
        <button type="submit" id="sk-save" class="primary" data-control>Save Skill</button>
      </div>
      <div id="skill-form-status" class="status"></div>
    </form>
  </div>
</div>

<!-- Compare Brains (Brains > Compare Brains) -->
<div id="compare-dialog" class="modal" hidden>
  <div class="modal-box narrow" role="dialog" aria-modal="true" aria-labelledby="compare-title">
    <button class="modal-close ghost" data-close="compare-dialog" aria-label="Close">&times;</button>
    <h2 id="compare-title">Compare Brains</h2>
    <div class="cmp-pick">
      <label class="field"><span><i class="sw a"></i>Brain A</span><select id="cmp-a" aria-label="Brain A"></select></label>
      <label class="field"><span><i class="sw b"></i>Brain B</span><select id="cmp-b" aria-label="Brain B"></select></label>
    </div>
    <canvas id="cmp-radar" height="260" aria-label="Radar chart of the two brains"></canvas>
    <table class="rbreak cmp" id="cmp-table"><tbody></tbody></table>
    <p class="hint">Hit %, Win %, Early-Swing % and Avg Combo come from the brain's last autosave; the tier from its latest 50-Match Pro Gauntlet.</p>
    <h3 class="cmp-h">Tuning Diff</h3>
    <p class="hint" id="cmp-tuning-note">The rewards and combat values each brain was created / last saved with (metadata.json tuning_snapshot, else rewards_snapshot.json).</p>
    <table class="rbreak cmp cmp-tuning" id="cmp-tuning"><tbody></tbody></table>
  </div>
</div>

<!-- Tale of the Tape: the compact post-match scorecard (1v1 Match, 50-Match Pro Gauntlet) -->
<div id="tape-dialog" class="modal" hidden>
  <div class="modal-box narrow tape" role="dialog" aria-modal="true" aria-labelledby="tape-title">
    <button class="modal-close ghost" data-close="tape-dialog" aria-label="Close">&times;</button>
    <p class="adv-kicker">Tale of the Tape</p>
    <h2 id="tape-title">1v1 Match</h2>
    <p id="tape-sub" class="hint"></p>
    <table class="tape-table" id="tape-table" aria-label="Scorecard">
      <thead><tr><th scope="col"><span class="sr">Stat</span></th><th scope="col" class="red" id="tape-h-red">Red</th><th scope="col" class="blue" id="tape-h-blue">Blue</th></tr></thead>
      <tbody></tbody>
    </table>
    <!-- one-line root cause per fighter (bot/coach.js tapeDiagnosis); Apply Fix only when a tuning mismatch explains it -->
    <div id="tape-diag" class="tape-diag" aria-label="Diagnosis" hidden></div>
    <p class="hint">Hit % = landed / swung melee hits, Crit % = crits among the hits, Win Rate = rounds won. Nothing is saved or learned from a match.</p>
  </div>
</div>

<!-- Visual AI Smart Suggestion Advisor: a Live AI Combat Coach finding with a 1-click fix, before / after graphic and the exact diffs -->
<div id="advisor-dialog" class="modal" hidden>
  <div class="modal-box narrow advisor" role="dialog" aria-modal="true" aria-labelledby="advisor-title">
    <button class="modal-close ghost" data-close="advisor-dialog" aria-label="Close">&times;</button>
    <p class="adv-kicker">AI Smart Suggestion <span id="advisor-sev" class="adv-sev"></span> <span id="advisor-nav" class="adv-nav"></span></p>
    <h2 id="advisor-title">Smart Suggestion</h2>
    <p id="advisor-sentence" class="adv-sentence"></p>
    <div id="advisor-graphic" class="adv-graphic"></div>
    <table class="rbreak adv-diffs" id="advisor-diffs">
      <thead><tr><th>Parameter</th><th>Current</th><th aria-hidden="true"></th><th>Suggested</th></tr></thead>
      <tbody></tbody>
    </table>
    <p class="hint">Allow &amp; Apply writes only config/rewards.json / config/settings.json (used from the next rollout); brain files are never touched. The "Aim" bar is the value the fix aims for, an estimate.</p>
    <div class="buttons adv-actions">
      <button type="button" id="advisor-apply" class="primary" data-control>Allow &amp; Apply</button>
      <button type="button" id="advisor-manual" data-control title="Opens Control Hub &gt; Tuning with these sliders expanded and highlighted">I'll Change Them Myself</button>
      <button type="button" id="advisor-next" class="ghost" hidden>Next suggestion</button>
    </div>
    <label class="adv-auto"><input type="checkbox" id="advisor-auto" checked> Show new suggestions automatically while training</label>
    <div id="advisor-status" class="status"></div>
  </div>
</div>

<!-- PIN dialog for remote visitors -->
<dialog id="confirm-dialog" aria-labelledby="confirm-title">
  <h3 id="confirm-title">Are you sure?</h3>
  <p id="confirm-text"></p>
  <input id="confirm-input" type="text" autocomplete="off" spellcheck="false" hidden>
  <div class="buttons"><button id="confirm-cancel" class="ghost" type="button">Cancel</button><button id="confirm-ok" class="danger" type="button">Confirm</button></div>
</dialog>
<dialog id="pin-dialog">
  <form method="dialog" id="pin-form">
    <h3>Enter the Host PIN</h3>
    <p>The host sees a 4-digit PIN in the START.bat window. Enter it to control the bot.</p>
    <input id="pin-input" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="one-time-code" required>
    <div class="buttons"><button value="cancel" formnovalidate class="ghost">Cancel</button><button id="pin-ok" value="ok">Unlock</button></div>
    <div id="pin-status" class="status"></div>
  </form>
</dialog>

<script type="module" src="/app.js"></script>
</body>
</html>
`;
