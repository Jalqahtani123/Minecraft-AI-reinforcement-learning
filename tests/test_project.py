"""Static checks: syntax of every Python file, config invariants and key requirements."""
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class SyntaxTests(unittest.TestCase):
    def test_all_python_compiles(self):
        files = list((ROOT / "rl").glob("*.py")) + list((ROOT / "tests").glob("*.py"))
        self.assertGreaterEqual(len(files), 15)
        for f in files:
            compile(f.read_text(encoding="utf-8"), str(f), "exec")


class ConfigTests(unittest.TestCase):
    def setUp(self):
        self.s = json.loads(read("config/settings.json"))

    def test_parallel_arenas_and_server(self):
        self.assertEqual(self.s["parallel_arenas"], 20)  # default; override with --arenas N
        self.assertNotIn("n_envs", self.s["training"])
        self.assertNotIn("count", self.s["arenas"])
        self.assertEqual(self.s["arenas"]["spacing"], 500)
        self.assertEqual(self.s["server"]["host"], "127.0.0.1")  # 100% local training
        self.assertEqual(self.s["server"]["port"], 25565)
        self.assertEqual(self.s["bridge"]["port"], 8765)
        self.assertEqual(self.s["server"]["play_name"], "DriftAI")

    def test_dashboard_ports(self):
        v = self.s["viewer"]
        self.assertEqual((v["port"], v["ws_port"], v["host"], v["default_arena"]), (3001, 3002, "0.0.0.0", 1))
        self.assertNotIn("hud", self.s)
        for f in ("index.html", "style.css", "app.js"):
            self.assertTrue((ROOT / "viewer" / f).exists(), f)
        self.assertFalse((ROOT / "bot" / "hud.js").exists())

    def test_data_caps(self):
        self.assertEqual(self.s["training"]["n_steps"], 512)
        self.assertEqual(self.s["storage"]["max_checkpoints"], 2)
        self.assertEqual(self.s["storage"]["max_total_mb"], 10)
        self.assertEqual(self.s["env"]["frame_stack"], 4)
        self.assertEqual(self.s["curriculum"]["promote_win_rate"], 0.75)

    def test_human_like_settings(self):
        s = self.s
        self.assertIs(s["humanize_aim"], True)
        self.assertEqual(s["reaction_delay_ticks"], 1)
        self.assertEqual(s["team_size"], 1)
        self.assertEqual(s["episode"]["step_ms"], 50)
        self.assertEqual(s["episode"]["stalemate_s"], 20)
        self.assertEqual(s["opponent_pool"]["size"], 2)
        self.assertEqual(s["opponent_pool"]["arena_fraction"], 0.2)
        c = s["combat"]
        self.assertEqual((c["reach"], c["heal_threshold_hp"], c["wasted_heal_hp"], c["bow_min_range"]), (3.0, 12.0, 18.0, 4.5))
        self.assertEqual(s["env"]["obs_dim"], 43)
        self.assertEqual(len(s["env"]["action_dims"]), 9)

    def test_no_mace(self):
        for rel in ("config/settings.json", "config/rewards.json", "bot/kit.js", "bot/agent.js", "bot/arena.js",
                    "bot/rewards.js", "rl/rewards.py", "viewer/app.js"):
            self.assertNotIn("minecraft:mace", read(rel), rel)
            self.assertIsNone(re.search(r"\bmace_|smash", read(rel)), rel)


class RequirementTests(unittest.TestCase):
    def test_requirements(self):
        lines = [l.strip().lower() for l in read("rl/requirements.txt").splitlines()]
        code = [l for l in lines if l and not l.startswith("#")]
        names = " ".join(code)
        for pkg in ("torch", "gymnasium", "stable-baselines3", "websockets"):
            self.assertIn(pkg, names)
        self.assertNotIn("index-url", names, "no pinned index: the build setup picked for this GPU stays")
        self.assertNotIn("intel-extension-for-pytorch", names)

    def test_setup_picks_the_torch_build_for_the_gpu(self):
        ps1 = read("scripts/setup.ps1")
        for text in ("nvidia-smi", "Win32_VideoController", "Intel.*(Arc|Iris)", "download.pytorch.org/whl/cu128",
                     "download.pytorch.org/whl/xpu", "download.pytorch.org/whl/cpu", "DRIFTAI_TORCH", "-m rl.device"):
            self.assertIn(text, ps1)
        self.assertLess(ps1.index("nvidia-smi"), ps1.index("Intel.*(Arc|Iris)"), "NVIDIA is checked first")
        sh = read("scripts/setup.sh")
        for text in ("nvidia-smi", "flavor=cu128", "flavor=rocm6.4", "flavor=xpu", "flavor=cpu", "Darwin",
                     "download.pytorch.org/whl/$flavor", "-m rl.device"):
            self.assertIn(text, sh)
        for rel in ("scripts/setup.ps1", "scripts/setup.sh"):
            self.assertNotIn("intel-extension-for-pytorch", read(rel))
        self.assertIn("setup.ps1", read("scripts/setup.bat"))


class BootstrapTests(unittest.TestCase):
    def test_launchers_self_bootstrap(self):
        boot = read("scripts/bootstrap.bat")
        self.assertIn(".venv", boot)
        self.assertIn("node_modules", boot)
        self.assertIn("-ExecutionPolicy Bypass -File", boot)
        self.assertIn("setup.ps1", boot)
        for rel in ("scripts/train.bat", "scripts/train_mannequin.bat", "scripts/play.bat"):
            self.assertIn("bootstrap.bat", read(rel), rel)
        for name in ("train", "train_mannequin", "play"):  # double-click shims at the repo root
            self.assertIn(f"scripts\\{name}.bat", read(f"{name}.bat"))

    def test_setup_installs_java_with_winget(self):
        ps1 = read("scripts/setup.ps1")
        self.assertIn(
            "winget install --id EclipseAdoptium.Temurin.21.JRE -e --accept-source-agreements --accept-package-agreements", ps1)
        self.assertLess(ps1.index("winget install"), ps1.index("whl/xpu"))  # before the big downloads


class DeviceAndModeTests(unittest.TestCase):
    def test_device_banner(self):
        src = read("rl/device.py")
        for text in ("Active Compute Device:", "torch.xpu", "torch.cuda", "is_available", "mps", "torch_directml",
                     "def resolve_device(preference: str, custom_str: str = \"\"", "def move_model"):
            self.assertIn(text, src)
        for rel in ("rl/train.py", "rl/play.py", "rl/hub.py"):
            self.assertIn("get_device(settings)", read(rel))
        self.assertIn("move_model(self.model, r.device)", read("rl/train.py"))
        self.assertIn("policy.to(r.device)", read("rl/play.py"))
        self.assertIn('device=device', read("rl/train.py"))
        self.assertIn("torch.float32", read("rl/train.py"))

    def test_play_is_inference_only(self):
        src = read("rl/play.py")
        self.assertIn("deterministic=True", src)
        self.assertNotIn(".learn(", src)
        self.assertNotIn(".save(", src)
        self.assertNotIn("write_", src.replace("dont_write_bytecode", ""))
        self.assertIn("rollout_buffer = None", src)

    def test_launch_scripts_exist(self):
        for name in ("train", "train_mannequin", "train_20x", "play", "setup"):
            self.assertTrue((ROOT / "scripts" / f"{name}.bat").exists(), name)
            self.assertTrue((ROOT / "scripts" / f"{name}.sh").exists(), name)

    def test_chat_commands_present(self):
        src = read("bot/manager.js")
        for cmd in ("'mannequin'", "'stop'", "'skill'", "'arenas'", "'status'"):
            self.assertIn(f"case {cmd}", src)
        for cmd in ("save", "pause", "resume", "duel", "train", "watch", "kit", "team", "quit"):
            self.assertIn(f"'{cmd}'", src)

    def test_gamerules_are_snake_case(self):
        ref = read("bot/referee.js")
        for rule in ("immediate_respawn", "keep_inventory", "advance_time", "spawn_mobs", "show_death_messages"):
            self.assertIn(rule, ref)
        for old in ("doImmediateRespawn", "keepInventory", "doDaylightCycle", "doMobSpawning"):
            self.assertNotIn(old, ref)
        self.assertIn("friendlyFire false", ref)
        self.assertIn("TeamA", ref)
        self.assertIn("TeamB", ref)


class ArenaCountTests(unittest.TestCase):
    def test_train_launchers_prompt_and_flag(self):
        for rel, prompt in (("scripts/train.bat", "set /p"), ("scripts/train.sh", "read -r -p")):
            text = read(rel)
            self.assertIn("Enter number of parallel arenas [default 20]: ", text)
            self.assertIn(prompt, text)
            self.assertIn("--arenas", text)
        self.assertIn("--arenas 20", read("scripts/train_20x.bat"))
        self.assertIn("--arenas 20", read("scripts/train_20x.sh"))

    def test_train_cli_and_batched_env(self):
        train = read("rl/train.py")
        for flag in ('"--arenas"', '"--team-size"', '"--kit"'):
            self.assertIn(flag, train)
        self.assertIn('if __name__ == "__main__":', train)
        self.assertIn("VecFrameStack", train)
        self.assertIn("OpponentPool", train)
        env = read("rl/env.py")
        self.assertIn("class ArenaVecEnv(VecEnv)", env)
        self.assertIn('"step_all"', env)
        self.assertNotIn("SubprocVecEnv", env)
        self.assertFalse((ROOT / "rl" / "vec.py").exists())
        self.assertIn("--team-size", read("bot/index.js"))

    def test_terminal_and_safe_shutdown(self):
        term = read("rl/terminal.py")
        self.assertIn("signal.SIGINT", term)
        self.assertIn("os._exit(1)", term)
        train = read("rl/train.py")
        self.assertIn("release_all_inputs", train)
        self.assertIn("Terminal().start()", train)
        self.assertIn("dashboard_banner(settings)", train)
        self.assertIn('LATEST = "latest.zip"', read("rl/checkpoints.py"))
        launcher = read("scripts/launcher.js")
        self.assertIn("detached: true", launcher)
        self.assertIn("windowsHide: true", launcher)
        self.assertIn("'stop\\n'", launcher)

    def test_play_team_prompt(self):
        play = read("rl/play.py")
        self.assertIn("choose_team_size()", play)
        self.assertIn('"--bots"', play)
        self.assertIn("[4] Custom NvN", read("rl/play_target.py"))

    def test_package_dependencies(self):
        pkg = json.loads(read("package.json"))
        self.assertNotIn("prismarine-viewer", pkg["dependencies"])
        for dep in ("mineflayer", "ws", "vec3"):
            self.assertIn(dep, pkg["dependencies"])


class BeginnerLayerTests(unittest.TestCase):
    def test_single_entry_point(self):
        start = read("START.bat")
        self.assertIn("scripts\\start.bat", start)
        inner = read("scripts/start.bat")
        self.assertIn("bootstrap.bat", inner)
        self.assertIn("rl.hub", inner)
        self.assertIn("--bot-early", inner)
        self.assertIn("open_when_ready.bat", inner)
        self.assertIn('start "" "http://localhost:3001"', read("scripts/open_when_ready.bat"))
        self.assertTrue((ROOT / "scripts" / "start.sh").exists())
        for name in ("train", "play"):  # still work as direct shortcuts
            self.assertIn(f"scripts\\{name}.bat", read(f"{name}.bat"))
        self.assertIn("--wait-server", read("bot/index.js"))

    def test_share_online_and_pin(self):
        share = read("bot/share.js")
        self.assertIn("'install', '--id', 'Cloudflare.cloudflared', '-e'", share)
        self.assertIn("'tunnel', '--no-autoupdate', '--url', `http://localhost:${this.port}`", share)
        self.assertIn("trycloudflare", share)
        viewer = read("bot/viewer.js")
        for route in ("/api/share/start", "/api/share/stop", "/api/auth", "/api/start", "/api/stop"):
            self.assertIn(route, viewer)
        self.assertIn("Host PIN", viewer)
        self.assertIn("Host PIN|Share Online", read("scripts/launcher.js"))  # echoed to the terminal

    def test_offline_three_js(self):
        vendor = ROOT / "viewer" / "vendor"
        for f in ("three.module.js", "three.core.js", "OrbitControls.js", "three.LICENSE"):
            self.assertTrue((vendor / f).exists(), f)
        self.assertIn("const REVISION = '187';", (vendor / "three.core.js").read_text(encoding="utf-8"))
        self.assertNotIn("cdn.jsdelivr", read("viewer/index.html"))

    def test_starter_brain_is_tracked_and_auto_loaded(self):
        self.assertIn("!models/starter_pro.zip", read(".gitignore"))
        self.assertIn('STARTER = "starter_pro.zip"', read("rl/checkpoints.py"))
        for rel in ("rl/train.py", "rl/play.py"):
            self.assertIn("ckpts.latest()", read(rel))
        self.assertIn("2500", read("rl/starter.py"))

    def test_hub_and_screen(self):
        hub = read("rl/hub.py")
        self.assertIn("run_training", hub)
        self.assertIn("run_inference", hub)
        self.assertIn('"screen"', read("rl/runner.py"))
        screen = read("rl/screen_control.py")
        self.assertIn("VK_F8 = 0x77", screen)
        self.assertIn("SendInput", screen)


if __name__ == "__main__":
    unittest.main()


class PublicReleaseTests(unittest.TestCase):
    """The repository is ready to publish: license, disclaimer, README sections, no Mace, xpu + disk cap kept."""

    def test_license(self):
        lic = read("LICENSE")
        self.assertTrue(lic.startswith("MIT License"))
        self.assertIn("Copyright (c) 2026 Jassem (DRIFTPVP)", lic)
        for text in ("not affiliated", "Mojang Studios", "Microsoft Corporation", "anti-cheat",
                     "zero responsibility", "account bans", "server suspensions", "IP", "100%"):
            self.assertIn(text, lic)
        self.assertEqual(json.loads(read("package.json"))["license"], "MIT")

    def test_readme_sections(self):
        readme = read("README.md")
        for heading in ("## 1. Quick Start and setup", "## 2. The learning cycle and the dashboard",
                        "## 3. Playing in Singleplayer / Survival (Open to LAN)", "## 4. Playing on a multiplayer server",
                        "## 5. How to edit the code", "## 6. License, non-affiliation and disclaimer"):
            self.assertIn(heading, readme)
        for text in ("3.10 – 3.14", "Node.js", "Java 21", "START.bat", "Open to LAN", "127.0.0.1:55916", "/team add TeamA",
                     "/team add TeamB", "Grim", "Vulcan", "AntiBot", "config/rewards.json", "config/settings.json",
                     "bot/agent.js", "rl/env.py", "Jassem", "DRIFTPVP"):
            self.assertIn(text, readme)
        stages = json.loads(read("config/settings.json"))["curriculum"]["stages"]
        self.assertEqual(len(stages), 6)
        for st in stages:
            self.assertIn(f"`{st}`", readme)

    def test_no_mace_anywhere(self):
        files = [p for d in ("bot", "rl", "config") for p in (ROOT / d).rglob("*") if p.suffix in (".js", ".py", ".json")]
        files += [ROOT / "viewer" / f for f in ("index.html", "app.js", "errors.js")]
        for f in files:
            for line in f.read_text(encoding="utf-8").lower().splitlines():
                if "mace" in line:
                    self.assertRegex(line, r"no mace|mace.*(not|never)|/mace/", f"{f.name}: {line.strip()}")

    def test_xpu_float32_and_disk_cap_kept(self):
        s = json.loads(read("config/settings.json"))
        self.assertEqual((s["storage"]["max_checkpoints"], s["storage"]["max_total_mb"]), (2, 10))
        self.assertEqual(s["opponent_pool"]["size"], 2)
        self.assertIn("torch.set_default_dtype(torch.float32)", read("rl/train.py"))
        self.assertIn('"xpu"', read("rl/device.py"))
        self.assertEqual((s["compute_device"], s["custom_device"]), ("auto", ""))
        self.assertEqual((s["combat"]["min_attack_cooldown"], s["combat"]["crit_fall_vy"]), (0.88, -0.08))
        self.assertEqual((s["reaction_delay_ticks"], s["humanize_aim"]), (1, True))
