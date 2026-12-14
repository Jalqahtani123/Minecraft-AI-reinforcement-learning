# Master Roadmap: 350 Features, Phases 1-35

Progress tracker. Mark a phase `[x]` only after its checks pass (`npm run doctor`, `npm test`,
`python -m unittest rl/tests/test_contract.py`, `py_compile rl/*.py`, `npm run test:showcase` when UI changed).

Hard guardrails for every phase: obs vector (172) frozen; action heads `[3,3,2,2,2,9,7,2,10]` frozen;
pi / vf `[256, 256]` frozen (any LSTM / temporal wrapper sits outside the 172-input interface); no duplicate
UI ids / endpoints / WS handlers / reward keys / reward math; sanitize NaN / Inf; release held inputs on
Esc / focus loss / error; no orphaned processes; no `.zip` in `models/`; no new folders in `skills/`;
repo root stays clean; the 37 reward key names are preserved; no overlays over the 3D arena canvas.

## Phase 1: Micro-Skill Isolation & Step-by-Step Drills
- [x] 1. Aim-Only Stare Drill (movement / swaps locked off; pure smooth enemy tracking)
- [x] 2. Aim + Auto-Click Drill (AI aims while the optimal-cooldown auto-clicker fires)
- [x] 3. Range & Spacing Drill (2.85-block reach control)
- [x] 4. Cooldown-Only Swing Gate Drill (>= 90% charge discipline; limit: the Smart Swing Gate already enforces it, so with the gate on this verifies rather than teaches)
- [x] 5. W-Tap & Sprint-Reset Drill
- [x] 6. Strafe & Hit-Select Drill
- [x] 7. Shield-Break Swap Drill (Axe stun -> Sword follow-up)
- [x] 8. Spear-to-Mace Momentum Swap Drill (limit: the item head has no spear, so Wind Charge -> Mace in the Mace & Wind kit)
- [x] 9. Auto-Advancing Drill Ladder (auto-promotes when the mastery threshold is met)
- [x] 10. Custom Action-Head Lock Matrix (toggle Move, Look, Sprint, Jump, Attack, Shield, Hotbar individually)

## Phase 2: Anti-Forgetting Engine (30% -> 10% hit-rate collapse)
- [ ] 11. Peak-Performance Auto-Checkpoint Vault (best_hit_rate, best_win_rate, best_elo)
- [ ] 12. Catastrophic Forgetting Watchdog & Auto-Rollback (restores peak weights if rolling Hit % drops > 7%)
- [ ] 13. KL-Divergence Early Stopping (target_kl = 0.015)
- [ ] 14. Cosine + Plateau Adaptive Learning-Rate Scheduler
- [ ] 15. BC-Anchor Regularization Loss (mixes peak / human transitions into PPO updates)
- [ ] 16. Diverse Opponent Anchor Pool (50% self / 30% Hall-of-Fame peaks / 20% drill bots)
- [ ] 17. Gradient Norm & Critic Value Stabilizer
- [ ] 18. Adaptive Entropy Floor Controller
- [ ] 19. Rolling 50-Round Regression Alert Banner
- [ ] 20. One-Click "Restore Peak Brain" Button

## Phase 3: Real-Time Screen Imitation Learning (F8 start / stop fight gated)
- [ ] 21. Low-Overhead Minecraft Window Capture (DXGI / mss)
- [ ] 22. F8 Start / Stop Fight Recording Switch (ignores lobby walking and queue waiting)
- [ ] 23. Optional Auto-Combat Detection Trigger (starts on first hit, stops on death screen)
- [ ] 24. F9 Discard Last Round Hotkey
- [ ] 25. Self HP & Absorption Heart HUD Extractor
- [ ] 26. Hunger & Hotbar Healing Reserve Scanner (drumsticks + Golden Apples / Potions in slots 1-9)
- [ ] 27. Opponent Live Action Classifier (Sprinting, Shield Blocking, Swinging, Eating, Bow Draw, Falling Crit, Knockback)
- [ ] 28. Self & Opponent 3D X, Y, Z Coordinate Solver (self X,Y,Z + Yaw / Pitch, enemy via bounding-box distance & look ray)
- [ ] 29. 95%+ Background Pixel Stripper (sky, terrain, particles, scoreboard, chat)
- [ ] 30. Live Screen-Demo-to-172-Vector Imitation Trainer

## Phase 4: Granular Reward Studio, Deduplication & One-Click Presets
- [ ] 31. Per-Reward ON / OFF Switches across all 33 toggleable keys (slider numbers saved when OFF)
- [ ] 32. skills/ vs. Core Double-Counting Eliminator (single authoritative melee hit reward)
- [ ] 33. Range-Gated crosshair_lock_per_tick (<= 12 blocks closing distance only)
- [ ] 34. Unanswered-Hit Clean Trade Bonus (+1.0 when zero damage taken in the last 25 ticks)
- [ ] 35. Active Stall Escalation Penalty (-0.60/s after 1.5 s without damage)
- [ ] 36. Progressive Swing-Discipline Penalty (-0.03 early, scales up only after 15% Hit %)
- [ ] 37. One-Click Optimize: Sword Preset (21 ON / 12 OFF / 4 Params)
- [ ] 38. One-Click Optimize: Axe + Shield Preset
- [ ] 39. One-Click Optimize: Spear Mace Preset
- [ ] 40. Custom Reward Profile Save / Export / Import Manager

## Phase 5: Specialist Brains & Hybrid Merging
- [ ] 41. Specialist Kit Metadata Registry
- [ ] 42. Transfer-Learning Brain Cloner (Sword brain into Axe + Shield or Spear Mace without losing aim)
- [ ] 43. Auto-Kit Hybrid Runtime Router (auto-switches specialist brain from equipped hotbar items)
- [ ] 44. Multi-Teacher Policy Distillation Engine (merges specialists into one brain)
- [ ] 45. Spear-to-Mace Momentum & Swap Timing Extractor
- [ ] 46. 5-Second Shield-Stun Cooldown Tracker
- [ ] 47. HP-Threshold Heal & Weapon Return Controller
- [ ] 48. Hotbar Scroll-Spam Suppressor
- [ ] 49. Per-Kit Elo & Win-Rate Leaderboard
- [ ] 50. Cross-Kit 50-Match Gauntlet Runner

## Phase 6: Live Server Join, F7 Takeover & GCC Low-Ping Arena Tools
- [ ] 51. Direct 1.21.x Server Connector & Auto-Reconnect
- [ ] 52. Hardware-Safe F7 AI Takeover Switch
- [ ] 53. Emergency Esc / Focus-Loss Input Release Fail-Safe
- [ ] 54. Auto-Duel Queue & /duel Kit GUI Automator
- [ ] 55. 5-Second Empty-Queue Bot Sparring Fallback
- [ ] 56. Duel Opponent Lock & Corner-Unstick Steering
- [ ] 57. PID / Bezier Natural Mouse Smoothing Option
- [ ] 58. Ping & Tick-Rate Latency Compensator (1 ms local / < 40 ms GCC / 100 ms+ EU)
- [ ] 59. Live Server Duel Replay Auto-Logger
- [ ] 60. Dual-Mode Runner (Main Client Screen Control vs. Dedicated Bot Account)

## Phase 7: Real-Time Voice Command & Tactical Director
- [ ] 61. Dual-Engine Voice Recognizer (browser Web Speech API + offline Python fallback)
- [ ] 62. V Push-to-Talk & Continuous Listening Toggle with Mic Status Badge
- [ ] 63. Fuzzy Player-Name Matcher
- [ ] 64. "Only Follow [PlayerName]" / "Follow [PlayerName]" Directive
- [ ] 65. "Target [PlayerName]" / "Fight [PlayerName]" Directive
- [ ] 66. "Don't Fight" / "Hold Fire" / "Passive" Directive (Attack head masked to 0)
- [ ] 67. "Stare" / "Stare at [PlayerName]" / "Aim Only" Directive
- [ ] 68. "Fight" / "Resume", "Stop" / "Freeze", "Come Here" / "Return" Tactical Overrides
- [ ] 69. "Switch to Sword / Axe and Shield / Spear Mace" Voice Kit-Router Trigger
- [ ] 70. Live Voice Transcript Pill, Confirmation Beep & Text-Command Simulator (POST /api/voice-command)

## Phase 8: Deep Telemetry, Brain X-Ray & Analytics
- [ ] 71. Live Reward Waterfall Breakdown
- [ ] 72. Reward-Hacking Auto-Detector (alerts if > 40% points come from non-damage ticks)
- [ ] 73. 9-Head Action Confidence & Entropy Heatmap
- [ ] 74. Crosshair Degree Error (dYaw, dPitch) Trend Chart
- [ ] 75. Hit %, Crit %, Max Combo & Unanswered-Hit Charts
- [ ] 76. 0.25x Slow-Motion Replay Frame Inspector
- [ ] 77. Side-by-Side Checkpoint Comparison (Tale of the Tape 2.0)
- [ ] 78. CPU / Intel Arc GPU / Steps-Per-Second Profiler
- [ ] 79. Plain-English Root-Cause Diagnostic Advisor
- [ ] 80. Exportable Training Report (JSON / CSV / Markdown)

## Phase 9: Out-of-the-Box Setup Wizard & Customization
- [ ] 81. First-Run 60-Second Environment Setup Wizard
- [ ] 82. Hardware Auto-Tuner (2-20 parallel arenas for 32 GB RAM)
- [ ] 83. One-Click Train Smart Brain Chained Pipeline (Aim Drill -> Spacing -> Sword -> League Mix)
- [ ] 84. Built-In Resolution & GUI Scale Calibration Profiles (1080p / 1200p / 1440p, 2x / 3x / 4x)
- [ ] 85. Custom Hotkey Binder (F7, F8, F9, V)
- [ ] 86. Instant Search & Tag Filter Across All Settings and Rewards
- [ ] 87. Safe Config Reset (protects trained brains)
- [ ] 88. Visual Pre-Flight Doctor Checklist Panel
- [ ] 89. Plain-English Tooltip Guides on Every Control
- [ ] 90. Portable Profile Backup & Restore Bundle

## Phase 10: Pro Esports & Neural-Telemetry Visual Overhaul
- [ ] 91. Obsidian-Slate Telemetry Design System (tabular-nums on every live readout)
- [ ] 92. Scoped CSS Token Architecture
- [ ] 93. Top Glass Command Bar
- [ ] 94. Beveled 3D Theater Arena Frame (zero canvas overlays per CLAUDE.md Rule 3)
- [ ] 95. Single-Row Hardware DVR Scrubber
- [ ] 96. Esports Red vs. Blue 1v1 Match Face-Off Cards
- [ ] 97. Glowing F7 AI Brain vs. Drive Yourself Switch
- [ ] 98. 1-Click Copy Pills with "Copied" Confirmation
- [ ] 99. Hall-of-Fame Tier Badges & Win-Rate Bars
- [ ] 100. Zero-Overlap Mobile (390 px) & Desktop (1440 px) Layout

## Phase 11: Safety Guardrails & Automated CI Verification
- [ ] 101. Frozen 172-Input & [256, 256] Contract Guard
- [ ] 102. Atomic Checkpoint & JSON Writer
- [ ] 103. Temp-File Cleaner & models/ Git Protection
- [ ] 104. Headless Mock-Frame Vision CI Test Suite
- [ ] 105. Voice Command Parser & Fuzzy Player-Name CI Test Suite
- [ ] 106. Synthetic Reward-Hacking Regression CI Test Suite
- [ ] 107. Catastrophic-Forgetting (30% -> 10%) Rollback CI Test Suite
- [ ] 108. Zero-Root-Clutter Allowlist Enforcer
- [ ] 109. docs/MASTER_ROADMAP.md & HANDOFF.md Automated Progress Tracker
- [ ] 110. Full 141+ Check Chromium Showcase & Mobile Layout Audit

## Phase 12: Opponent Profiling, Style Countering & Anti-Bait AI
- [ ] 111. Live Opponent Playstyle Classifier (W-Tap Rusher, Shield Camper, Crit Fisher, S-Tap Spacer, Mace Diver)
- [ ] 112. Dynamic Counter-Strategy Switcher
- [ ] 113. Shield-Bait & Fake-Swing Feint Detector
- [ ] 114. Enemy Attack Cooldown & Ping-Adjusted Reach Estimator
- [ ] 115. Armor Durability & Broken-Shield Vulnerability Detector
- [ ] 116. Arena Edge & Void Knockback Safety Steering
- [ ] 117. Predictive Velocity Lead-Aiming
- [ ] 118. Hit-Trading Advantage Calculator
- [ ] 119. Anti-Circle-Strafe Camera Lock Stabilizer
- [ ] 120. Per-Player Opponent Habit Memory Cache across rematches

## Phase 13: Advanced Vision, HUD-Free Tracking & Anti-Occlusion
- [ ] 121. HUD-Free (F1 Mode) Silhouette & Hitbox Tracker
- [ ] 122. Custom Texture-Pack & Shader Color Auto-Calibrator
- [ ] 123. Potion & Crit Particle Visual Decoder
- [ ] 124. Multi-Target Crowd Filter
- [ ] 125. 180-Degree Blind-Spot & Occlusion Recovery Camera Sweep
- [ ] 126. Sub-Pixel Crosshair Velocity Controller
- [ ] 127. On-Screen Cooldown Arc & Hotbar Item Icon Recognizer
- [ ] 128. Frame-Drop & Lag-Spike Motion Interpolator
- [ ] 129. Picture-in-Picture Vision Debug Overlay inside Screen Control
- [ ] 130. Zero-F3 Coordinate Dead-Reckoning Estimator

## Phase 14: Voice Macro Chains, Aliases & Spoken Callouts
- [ ] 131. Custom Voice Alias & Player Nickname Dictionary
- [ ] 132. Multi-Step Voice Macro Chains
- [ ] 133. Conditional Voice Rules
- [ ] 134. Optional Spoken TTS Voice Status Confirmations
- [ ] 135. Bilingual English + Arabic Tactical Command Phrase Support
- [ ] 136. Ambient Noise & Mechanical Keyboard-Click Voice Gate
- [ ] 137. Optional Wake-Word Guard Mode
- [ ] 138. Visual Voice Macro & Alias Editor inside Control Hub
- [ ] 139. Timed Voice Override Duration & Auto-Revert
- [ ] 140. Voice-Triggered Instant DVR Replay Bookmark

## Phase 15: Tournament Gauntlet, Auto-Curriculum & Portable Export
- [ ] 141. Automated Multi-Brain Round-Robin League Scheduler
- [ ] 142. Glicko-2 Rating & Confidence Interval Tracker per Brain
- [ ] 143. Automated Weak-Spot Curriculum Generator
- [ ] 144. One-Click Shareable .mcrb Brain Package Exporter
- [ ] 145. Safe .mcrb Brain Package Importer & Contract Validator
- [ ] 146. Unattended Nightly Training Queue with Thermal / CPU Pause Guards
- [ ] 147. Optional Discord Webhook Peak-Elo & Hit-Rate Milestone Notifier
- [ ] 148. A/B Live Shadow Evaluator
- [ ] 149. End-to-End Integration & Stress Benchmark Suite
- [ ] 150. Complete User & Developer Field Manual (docs/USER_GUIDE.md)

## Phase 16: Full-Repo Duplicate & Bug-Squashing Audit Engine
- [ ] 151. Full-Repo Duplicate Reward & Event-Hook Scanner
- [ ] 152. Duplicate UI Control, Button & DOM-ID Deduplicator
- [ ] 153. Duplicate API Endpoint & WebSocket Handler Merger
- [ ] 154. Dead-Code, Orphan-Import & Stale-State Cleaner across JS and Python
- [ ] 155. Memory-Leak & Zombie-Worker Process Reaper
- [ ] 156. Hotbar Desync & Inventory Slot-Lock Verifier
- [ ] 157. NaN / Inf Observation & Reward Sanitizer
- [ ] 158. WebSocket Auto-Reconnect & State-Sync Heartbeat
- [ ] 159. Config Schema Validator & Auto-Migrator
- [ ] 160. Automated Duplicate & Bug-Regression CI Gate (scripts/tests/audit.test.js)

## Phase 17: Advanced 1.21.11 Spear, Mace & Wind Charge Mastery
- [ ] 161. Fall-Height Smash Damage Calculator
- [ ] 162. Wind Charge Self-Boost & Knockback-Launch Trajectory Predictor
- [ ] 163. Breach vs. Density Mace Enchantment Mode Switcher
- [ ] 164. Spear Lunge Range & Hitbox Extension Timer
- [ ] 165. Mid-Air Spear-to-Mace Attribute Swap Timing Optimizer
- [ ] 166. Water-Bucket / Cobweb / Wind-Charge Fall-Damage Clutch Saver
- [ ] 167. Anti-Mace Counter-Spacing & Overhead Look-Up Shield Guard
- [ ] 168. Elytra-Mace Dive Angle & Rocket Boost Pull-Up Controller
- [ ] 169. Aerial Velocity & Gravity Arc Visualizer in 3D Arena
- [ ] 170. Dedicated Spear Mace Benchmark Gauntlet

## Phase 18: Crystal, Anchor, Cart & PotPvP Kit Intelligence
- [ ] 171. End Crystal Place-and-Detonate Tick Sequencer
- [ ] 172. Blast-Protection / Feet-Block Self-Damage Shielding Logic
- [ ] 173. Respawn Anchor Combo Automator
- [ ] 174. Totem of Undying Offhand Auto-Restock & Pop-Reaction Guard
- [ ] 175. Splash Healing Potion Downward-Throw & Self-Catch Maximizer
- [ ] 176. Potion Buff Timer Tracker
- [ ] 177. Pearl-Throw Escape & Aggressive Pearl-Catch Trajectory Solver
- [ ] 178. Cobweb Trap Placement & Quick-Escape Counter
- [ ] 179. Golden Apple vs. Steak Hunger-Saturation Smart Selector
- [ ] 180. Kit-Specific Hotbar Auto-Sorter

## Phase 19: Human-Like Anti-Cheat Safe Input & Realism Engine
- [ ] 181. Natural S-Curve & Minimum-Jerk Human Mouse Trajectory Generator
- [ ] 182. Sub-Tick Micro-Jitter & Overshoot-Correction Aim Humanizer
- [ ] 183. Realistic CPS Distribution & Click-Interval Variance Controller
- [ ] 184. Human Reaction-Delay Window (110-180 ms configurable response curve)
- [ ] 185. Natural W-Tap / S-Tap Key-Release Duration Variance
- [ ] 186. Input-Validity & Server-Packet Rate Limiter
- [ ] 187. Anti-Cheat Compliance Self-Check Diagnostics
- [ ] 188. Adjustable Human Realism Slider (0% pro-bot to 100% tournament-legal humanized)
- [ ] 189. Per-Server Input Profile Manager
- [ ] 190. Human-vs-Bot Turing Blind-Test Replay Evaluator

## Phase 20: driftpvp.fun & PaperMC Server Integration Bridge
- [ ] 191. One-Click driftpvp.fun & Local PaperMC Preset Connector
- [ ] 192. Automatic /kit & /duel accept Chat-Trigger Parser
- [ ] 193. Server TPS & Ping Live Monitor inside Arena Header
- [ ] 194. Automatic Lobby-to-Arena State Detector
- [ ] 195. Multi-Bot Sparring Lobby Spawner (1-4 configurable skill tiers)
- [ ] 196. Live Server Match Telemetry Exporter
- [ ] 197. Auto-GG & Post-Match Courtesy Chat Responder
- [ ] 198. Server Whitelist & Authorized-Owner Command Guard
- [ ] 199. Custom Arena Boundary Loader
- [ ] 200. Instant Server Rejoin & Queue Recovery after Server Restart

## Phase 21: Team PvP, 2v2, FFA & Multi-Entity Awareness
- [ ] 201. Multi-Player Threat Priority Scorer
- [ ] 202. Friendly-Fire & Teammate Protection Filter
- [ ] 203. 2v1 Peel & Teammate-Assist Target Switcher
- [ ] 204. Third-Party / Cleanup Ambush Detector in FFA Arenas
- [ ] 205. Projectile Incoming Threat Dodger
- [ ] 206. Surround-Angle Escape Router
- [ ] 207. Voice-Directed Ally Escort & Bodyguard Formation ("Guard [PlayerName]")
- [ ] 208. Dynamic Target-Lock Sticky Hysteresis
- [ ] 209. Multi-Target 3D Radar Ring in Arena Viewer
- [ ] 210. 2v2 & FFA Simulation Arena Mode

## Phase 22: Mobile Companion (390 px) & Remote Control Center
- [ ] 211. Touch-Optimized Mobile Control Deck
- [ ] 212. Mobile Voice-Command Push-to-Talk Button with Haptic Feedback
- [ ] 213. Live Mobile Training Progress & Peak-Alert Push Banner
- [ ] 214. QR-Code Instant LAN / Tailscale Pairing
- [ ] 215. Mobile Bandwidth-Saver Telemetry Mode (5 Hz)
- [ ] 216. Remote Start / Pause / Restore-Peak-Brain Controls from Phone
- [ ] 217. PIN-Protected Host Takeover Unlock from Mobile Browser
- [ ] 218. Mobile-Friendly Vertical Checkpoint & Elo Cards
- [ ] 219. Screen-Wake Lock Toggle during Live Mobile Spectating
- [ ] 220. Offline-Cached PWA Manifest

## Phase 23: Dataset Studio, Replay Editor & Imitation Cleaner
- [ ] 221. Interactive Demo Timeline Trimmer
- [ ] 222. Automatic Bad-Demo Quality Filter
- [ ] 223. Mirror-Flip Data Augmentation
- [ ] 224. Frame-by-Frame Action & Reward Annotation Viewer
- [ ] 225. Merge & Deduplicate Human Demo Datasets
- [ ] 226. Selective Skill-Tagging on Recordings
- [ ] 227. Demo-to-Bot Behavioral Gap Analyzer
- [ ] 228. Instant "Train From Selected Clips" One-Click Fine-Tuner
- [ ] 229. Corrupted Recording Auto-Repair & Quarantine Tool
- [ ] 230. Dataset Storage Size & Step-Count Manager

## Phase 24: Intel Core Ultra / Arc GPU & Windows Performance Optimizer
- [ ] 231. Intel Arc 140V / DirectML / ONNX Inference Accelerator with CPU Fallback
- [ ] 232. Batched Multi-Arena Vectorized Inference
- [ ] 233. Zero-Copy Shared-Memory Observation Ring Buffer
- [ ] 234. Windows High-Resolution Timer & Game-Mode Process Priority Booster
- [ ] 235. Thermal & Battery-Aware Auto-Throttler
- [ ] 236. 20 TPS Tick-Jitter & Frame-Time Spike Profiler
- [ ] 237. Fast LZ4 Replay Compression
- [ ] 238. Background Checkpoint Pruning Policy (top-5 peaks + latest)
- [ ] 239. Cold-Start Warmup Pre-Compiler
- [ ] 240. One-Click "Benchmark My PC" Max-Steps/Sec Stress Test

## Phase 25: Human PvP Coaching Mode & Adaptive Sparring Trainer
- [ ] 241. AI PvP Coach Mode
- [ ] 242. Adaptive Mirror-Skill Sparring Partner
- [ ] 243. Custom Scenario Sandbox Builder
- [ ] 244. Slow-Motion 0.5x Human Practice Duel Mode
- [ ] 245. Live Crosshair-Placement & Cooldown-Timing HUD Coach
- [ ] 246. Post-Duel Human Report Card
- [ ] 247. Voice-Controlled Sparring Drills
- [ ] 248. Ghost-Replay Shadow Sparring
- [ ] 249. Weekly Human + Bot Skill Progression Timeline
- [ ] 250. Milestone 250-Feature Integration Audit

## Phase 26: Next-Gen RL Algorithms & Policy Optimization Core
- [ ] 251. Population-Based Training (PBT) Hyperparameter Evolver
- [ ] 252. GAE-Lambda & PopArt Return Normalizer
- [ ] 253. Intrinsic Curiosity Module (ICM) & Random Network Distillation (RND)
- [ ] 254. Hindsight Experience Replay (HER) for Missed Combos & Clutch Recoveries
- [ ] 255. Prioritized Experience Replay (PER) & Hard-Example Miner
- [ ] 256. Recurrent LSTM / GRU Temporal Memory Wrapper (outside the frozen 172-input interface)
- [ ] 257. Fictitious Self-Play (FSP) Elo Matchmaker
- [ ] 258. Multi-Objective Pareto Reward Balancer
- [ ] 259. Advantage-Weighted Regression (AWR) & Offline CQL Fine-Tuner
- [ ] 260. Automatic Hyperparameter Sweep Tuner

## Phase 27: Self-Play League, Exploiter Bots & Adversarial Stress Training
- [ ] 261. AlphaStar-Style Main / Main-Exploiter / League-Exploiter Roles
- [ ] 262. Adversarial Latency & Knockback Domain Randomizer
- [ ] 263. Procedural Arena Geometry & Obstacle Randomizer
- [ ] 264. Asymmetric Gear & Handicap Curriculum
- [ ] 265. Automated Exploiter-to-Main Patch Loop
- [ ] 266. Cross-Version Combat Physics Adapter (1.8 / 1.9+ / 1.21.11)
- [ ] 267. Automated Elo Calibration Anchor Ladder
- [ ] 268. Self-Play Policy Diversity & Anti-Mode-Collapse Regularizer
- [ ] 269. Live League Bracket & Promotion / Relegation Engine
- [ ] 270. One-Click "Train Champion League" Autonomous Overnight Pipeline

## Phase 28: Neural Interpretability, Saliency & Live Policy X-Ray
- [ ] 271. 172-Feature Live Saliency & Attribution Bar
- [ ] 272. Critic Value-Function Live Win-Probability Meter
- [ ] 273. Counterfactual "What-If" Action Simulator
- [ ] 274. Policy Drift & Dead-Neuron Saturation Detector
- [ ] 275. 2D Arena Spatial Occupancy & Engagement Heatmap
- [ ] 276. Action-Transition Combo Markov Graph
- [ ] 277. Reward-to-Outcome Correlation Scatterplot
- [ ] 278. Live PPO Tensor & Gradient Health Telemetry
- [ ] 279. Plain-English RL Metric Diagnostic Advisor
- [ ] 280. Side-by-Side Policy Decision Diff Viewer

## Phase 29: Multi-Bot Swarm, Plugin SDK & Streamer Ecosystem
- [ ] 281. REST & WebSocket Developer Plugin SDK
- [ ] 282. Custom Reward Formula Sandbox
- [ ] 283. Multi-Account Bot Swarm Controller (up to 8 accounts)
- [ ] 284. LAN / Tailscale Distributed Worker Offloader
- [ ] 285. OBS Studio Transparent Browser-Source Overlay
- [ ] 286. Automated Highlight Clip & 1080p 60fps MP4 / WebM Exporter
- [ ] 287. Discord Bot Slash-Command Remote Bridge
- [ ] 288. Encrypted Cloud / GitHub Release Checkpoint Backup Sync
- [ ] 289. Unified Headless CLI Runner (mc-rl train / duel / gauntlet / voice)
- [ ] 290. Interactive API Playground & Live WebSocket Event Inspector

## Phase 30: Zero-Friction Stability, Disaster Recovery & Universal Compatibility
- [ ] 291. Automatic Port-Conflict & Windows Firewall Self-Healer
- [ ] 292. Crash-Proof Session State & Training Auto-Resume
- [ ] 293. Python / Node / Driver Dependency Auto-Doctor
- [ ] 294. Multi-Monitor & Windows High-DPI Scaling Auto-Adapter
- [ ] 295. Fullscreen Borderless vs. Windowed Capture Auto-Switcher
- [ ] 296. SSD Disk-Quota & Auto-Cleanup Guardian
- [ ] 297. Safe Sandbox Dry-Run Mode
- [ ] 298. Global Undo / Redo History Stack across Control Hub Settings & Rewards
- [ ] 299. Accessibility High-Contrast & Colorblind-Safe Telemetry Themes
- [ ] 300. Milestone 300-Feature Stability & Recovery Verification Audit

## Phase 31: 3D Terrain, Bridging & Parkour Navigation
- [ ] 301. Speed-Bridge & Ninja-Bridge Edge-Sneak Automator
- [ ] 302. High-Ground 2-Block Pillar & Knockback-Wall Builder
- [ ] 303. Lava, Cobweb & Void Water-Bucket / Ender-Pearl Clutch Saver
- [ ] 304. Trapdoor, Fence-Gate, Water-Current & Ladder Navigation Solver
- [ ] 305. Sprint-Jump Parkour Gap & Step-Up Elevation Predictor
- [ ] 306. Block-Break Escape Tunneling
- [ ] 307. Fall-Damage Threshold & Safe-Drop Path Planner
- [ ] 308. Dynamic 3D Voxel Obstacle Raycaster
- [ ] 309. Void-Bridge & BedWars / SkyWars Island Combat Mode
- [ ] 310. 3D Terrain & Bridging Obstacle Course Drill

## Phase 32: Elytra & Vertical Aerial Combat
- [ ] 311. Firework-Rocket Glide & Pitch-Angle Altitude Controller
- [ ] 312. 1-Tick Elytra-to-Chestplate Hot-Swap Before Impact
- [ ] 313. High-Altitude Elytra-Mace Dive-Bomb & Pull-Up Trajectory Solver
- [ ] 314. Mid-Air Crossbow / Bow Velocity Lead-Shot Predictor
- [ ] 315. Aerial Dogfight & Firework-Boost Chase Steering
- [ ] 316. Ground-Impact Flare & Slow-Falling Emergency Switcher
- [ ] 317. Elytra Durability & Firework Reserve Monitor
- [ ] 318. Vertical 3D Pitch-Wrap & Overhead Blind-Spot Tracker
- [ ] 319. Aerial Velocity & Lift-to-Drag Physics Visualizer in 3D Arena
- [ ] 320. Dedicated Elytra-Mace Aerial Combat Benchmark Gauntlet

## Phase 33: Brain-Safe Updater & Launcher Resilience
- [ ] 321. Zero-Brain-Loss Repository Updater
- [ ] 322. Automatic Pre-Update External Brain Vault Backup
- [ ] 323. One-Click "Rollback to Previous Working Commit" Launcher Recovery
- [ ] 324. Post-Update Dependency & Schema Auto-Migrator
- [ ] 325. Dirty-Working-Tree Safe Stash & Restore Guard during Updates
- [ ] 326. Startup Integrity Check for START.bat & start.sh
- [ ] 327. Non-Blocking Background Update Notification Badge in Top Command Bar
- [ ] 328. Broken-Environment Safe-Mode Boot
- [ ] 329. Launcher Update Verification Log & Self-Test
- [ ] 330. Automated Brain-Preservation Update CI Test

## Phase 34: Privacy Shield & Live-Stream Safety
- [ ] 331. One-Click Privacy / Streamer Mode Toggle
- [ ] 332. Screenshot & Replay Sanitizer
- [ ] 333. Spectator Host-PIN Brute-Force Lockout & Session Timeout
- [ ] 334. LAN / Tailscale IP Allowlist Access Control
- [ ] 335. Secret & .env Pre-Commit Scanner
- [ ] 336. Strict Local-Only Offline Lock
- [ ] 337. Anonymized Opponent Name Mode
- [ ] 338. Encrypted Local Profile & API Token Storage
- [ ] 339. Audit Log of Remote Host Takeovers & Voice Commands
- [ ] 340. Privacy & Security Compliance Self-Check in npm run doctor

## Phase 35: Auto-Showcase & Vertical Video Creator
- [ ] 341. Automated "Fight of the Day" Highlight Ranker
- [ ] 342. Cinematic Orbit & Smooth Third-Person Replay Camera Director
- [ ] 343. 9:16 Vertical Mobile Short / Reel Auto-Cropper (1080x1920)
- [ ] 344. Day-1 Novice vs. Peak-Brain Split-Screen Progress Video Generator
- [ ] 345. Auto-Generated On-Screen Stat Captions
- [ ] 346. Batch GIF / WebM / MP4 Social Media Exporter
- [ ] 347. One-Click Project Stats & Benchmark Card Image Generator
- [ ] 348. Automated GitHub README Live Benchmark & Feature Counter Updater
- [ ] 349. Full 350-Feature End-to-End Integration & Stress Benchmark
- [ ] 350. Final Master 350-Feature Certification Suite
