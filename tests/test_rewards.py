import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from rl.rewards import DEFAULTS, EVENT_REWARD, RewardCalculator

ROOT = Path(__file__).resolve().parent.parent
REQUIRED = {
    "hit_landed": 1.0,
    "sprint_crit_bonus": 1.5,
    "w_tap_combo_bonus": 0.7,
    "jump_reset_bonus": 0.6,
    "shield_disable_bonus": 1.4,
    "wind_charge_play_bonus": 0.8,
    "smart_heal_bonus": 1.0,
    "wasted_heal_penalty": -0.5,
    "outnumbered_retreat_bonus": 0.4,
    "kill_win": 10.0,
    "death_loss": -10.0,
    "damage_taken": -0.8,
    "ring_out_penalty": -5.0,
}


class RewardSpecTests(unittest.TestCase):
    def test_required_values(self):
        for key, value in REQUIRED.items():
            self.assertEqual(DEFAULTS[key], value, key)
        self.assertFalse(any("mace" in k for k in DEFAULTS))

    def test_shipped_json_matches(self):
        shipped = json.loads((ROOT / "config" / "rewards.json").read_text(encoding="utf-8"))
        self.assertEqual(list(shipped), list(DEFAULTS))
        for key, value in REQUIRED.items():
            self.assertEqual(shipped[key], value, key)

    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_same_keys_and_defaults_as_node(self):
        out = subprocess.run(
            ["node", "-e", "const r=require('./bot/rewards');console.log(JSON.stringify({d:r.DEFAULT_REWARDS,e:r.EVENT_REWARD}))"],
            cwd=ROOT, capture_output=True, text=True, check=True,
        ).stdout
        node = json.loads(out)
        self.assertEqual(node["d"], DEFAULTS)
        self.assertEqual(node["e"], EVENT_REWARD)


class RewardComputeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.calc = RewardCalculator(Path(self.tmp.name) / "missing.json")  # pure defaults

    def tearDown(self):
        self.tmp.cleanup()

    def test_melee_mechanics(self):
        c = self.calc.compute
        self.assertAlmostEqual(c({"hit": True}), 1.0)
        self.assertAlmostEqual(c({"hit": True, "sprint_crit": True}), 2.5)
        self.assertAlmostEqual(c({"hit": True, "w_tap_combo": True}), 1.7)
        self.assertAlmostEqual(c({"jump_reset": True}), 0.6)
        self.assertAlmostEqual(c({"hit": True, "shield_disable": True}), 2.4)

    def test_abilities_and_healing(self):
        c = self.calc.compute
        self.assertAlmostEqual(c({"wind_play": True}), 0.8)
        self.assertAlmostEqual(c({"smart_heal": True}), 1.0)
        self.assertAlmostEqual(c({"wasted_heal": True}), -0.5)
        self.assertAlmostEqual(c({"outnumbered_retreat": True}), 0.4)

    def test_outcomes(self):
        c = self.calc.compute
        self.assertAlmostEqual(c({"win": True}), 10.0)
        self.assertAlmostEqual(c({"death": True}), -10.0)
        self.assertAlmostEqual(c({"death": True, "ring_out": True}), -15.0)
        self.assertAlmostEqual(c({"damage_taken": 4.0}), -0.8)
        self.assertAlmostEqual(c({"miss": True}), -0.1)

    def test_spacing_and_facing(self):
        c = self.calc.compute
        self.assertAlmostEqual(c({"dist": 2.8, "angle_deg": 10}), 0.02)
        self.assertAlmostEqual(c({"dist": 4.5, "angle_deg": 10}), 0.0)
        self.assertAlmostEqual(c({"dist": 2.8, "angle_deg": 90}), -0.02)

    def test_hot_reload(self):
        path = Path(self.tmp.name) / "rewards.json"
        path.write_text(json.dumps({"hit_landed": 7.0, "unknown_key": 3}))
        calc = RewardCalculator(path)
        self.assertAlmostEqual(calc.compute({"hit": True}), 7.0)
        self.assertFalse(calc.reload(), "unchanged file is not re-read")
        path.write_text(json.dumps({"hit_landed": 9.0}))
        os.utime(path, (path.stat().st_atime, path.stat().st_mtime + 5))
        self.assertTrue(calc.reload())
        self.assertAlmostEqual(calc.compute({"hit": True}), 9.0)
        path.write_text("{ half written")
        os.utime(path, (path.stat().st_atime, path.stat().st_mtime + 10))
        self.assertFalse(calc.reload())
        self.assertAlmostEqual(calc.compute({"hit": True}), 9.0, msg="a bad file keeps the previous weights")


if __name__ == "__main__":
    unittest.main()
