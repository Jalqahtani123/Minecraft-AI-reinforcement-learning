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

    def test_single_viewer(self):
        v = self.s["viewer"]
        self.assertEqual((v["port"], v["firstPerson"], v["viewDistance"], v["default_arena"]), (3000, False, 4, 1))
        arena_js = read("bot/arena.js")
        self.assertNotIn("prismarine-viewer", arena_js)  # only viewer.js may attach a viewer

    def test_data_caps(self):
        self.assertEqual(self.s["training"]["n_steps"], 512)
        self.assertEqual(self.s["storage"]["max_checkpoints"], 3)
        self.assertLess(self.s["storage"]["max_total_mb"], 15 + 1e-9)
        self.assertEqual(self.s["training"]["dummy_max_envs"], 8)
        self.assertEqual(self.s["env"]["frame_stack"], 4)
        self.assertEqual(self.s["curriculum"]["promote_win_rate"], 0.75)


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
        for cmd in ("'mannequin'", "'train'", "'play'", "'stop'", "'watch'", "'skill'", "'arenas'"):
            self.assertIn(f"case {cmd}", src)


class ArenaCountTests(unittest.TestCase):
    def test_train_launchers_prompt_and_flag(self):
        for rel, prompt in (("scripts/train.bat", "set /p"), ("scripts/train.sh", "read -r -p")):
            text = read(rel)
            self.assertIn("Enter number of parallel arenas [default 20]: ", text)
            self.assertIn(prompt, text)
            self.assertIn("--arenas", text)
        self.assertIn("--arenas 20", read("scripts/train_20x.bat"))
        self.assertIn("--arenas 20", read("scripts/train_20x.sh"))

    def test_train_cli_and_env_selection(self):
        train = read("rl/train.py")
        self.assertIn('"--arenas"', train)
        self.assertIn('if __name__ == "__main__":', train)
        self.assertIn("VecFrameStack", train)
        env = read("rl/env.py")
        self.assertIn("SubprocVecEnv", env)
        self.assertIn("PipelinedDummyVecEnv", env)
        self.assertIn("class PipelinedDummyVecEnv(DummyVecEnv)", read("rl/vec.py"))

    def test_env_workers_do_not_import_torch(self):
        # SubprocVecEnv workers import rl.env; keep it light.
        for line in read("rl/env.py").splitlines():
            if line.startswith(("import ", "from ")):
                self.assertNotIn("torch", line)
                self.assertNotIn("stable_baselines3", line)

    def test_single_viewer_hud(self):
        self.assertIn("prismarine-viewer", read("bot/viewer.js"))
        self.assertIn("/api/watch", read("bot/hud.js"))
        self.assertEqual(sum(1 for f in (ROOT / "bot").glob("*.js") if "prismarine-viewer" in f.read_text() and f.name not in ("viewer.js", "hud.js")), 0)


if __name__ == "__main__":
    unittest.main()
