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
        self.assertIn("download.pytorch.org/whl/xpu", names)
        self.assertNotIn("intel-extension-for-pytorch", names)

    def test_setup_scripts_use_xpu_index(self):
        cmd = "download.pytorch.org/whl/xpu"
        for rel in ("scripts/setup.ps1", "scripts/setup.sh"):
            text = read(rel)
            self.assertIn(cmd, text)
            self.assertNotIn("intel-extension-for-pytorch", text)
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
        self.assertIn("Active Compute Device: Intel Arc iGPU (xpu)", read("rl/device.py"))
        self.assertIn("torch.xpu", read("rl/device.py"))
        self.assertIn("is_available()", read("rl/device.py"))
        for rel in ("rl/train.py", "rl/play.py"):
            self.assertIn("get_device()", read(rel))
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
        screen = read("rl/screen.py")
        self.assertIn("VK_F8 = 0x77", screen)
        self.assertIn("SendInput", screen)


if __name__ == "__main__":
    unittest.main()
