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
        self.assertGreaterEqual(len(files), 10)
        for f in files:
            compile(f.read_text(encoding="utf-8"), str(f), "exec")


class ConfigTests(unittest.TestCase):
    def setUp(self):
        self.s = json.loads(read("config/settings.json"))

    def test_parallel_arenas_and_server(self):
        self.assertEqual(self.s["training"]["n_envs"], 20)
        self.assertEqual(self.s["arenas"]["count"], 20)
        self.assertEqual(self.s["arenas"]["spacing"], 500)
        self.assertEqual(self.s["server"]["host"], "192.168.100.236")
        self.assertEqual(self.s["server"]["port"], 25575)
        self.assertEqual(self.s["bridge"]["port"], 8765)
        self.assertEqual(self.s["server"]["play_name"], "DriftAI")

    def test_single_viewer(self):
        v = self.s["viewer"]
        self.assertEqual((v["port"], v["firstPerson"], v["viewDistance"], v["default_arena"]), (3000, False, 4, 1))
        arena_js = read("bot/arena.js")
        self.assertNotIn("prismarine-viewer", arena_js)  # only viewer.js may attach a viewer

    def test_data_caps(self):
        self.assertEqual(self.s["training"]["n_steps"], 512)
        self.assertEqual(self.s["storage"]["max_checkpoints"], 2)
        self.assertLessEqual(self.s["storage"]["max_total_mb"], 10)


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
        for name in ("train_mannequin", "train_20x", "play", "setup"):
            self.assertTrue((ROOT / "scripts" / f"{name}.bat").exists(), name)
            self.assertTrue((ROOT / "scripts" / f"{name}.sh").exists(), name)

    def test_chat_commands_present(self):
        src = read("bot/controller.js")
        for cmd in ("'mannequin'", "'train'", "'play'", "'stop'", "'watch'"):
            self.assertIn(f"case {cmd}", src)


if __name__ == "__main__":
    unittest.main()
