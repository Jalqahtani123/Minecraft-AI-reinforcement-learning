import json
import tempfile
import unittest
from pathlib import Path

from rl.rewards import RewardCalculator


class RewardTests(unittest.TestCase):
    def setUp(self):
        self.calc = RewardCalculator()

    def test_json_matches_spec(self):
        v = self.calc.values
        self.assertEqual(v["melee_hit"], 3.0)
        self.assertEqual(v["critical_bonus"], 2.0)
        self.assertEqual(v["win_duel"], 25.0)
        self.assertEqual(v["optimal_spacing_per_tick"], 0.1)
        self.assertEqual((v["spacing_min"], v["spacing_max"]), (2.4, 3.2))
        self.assertEqual(v["damage_taken"], -2.5)
        self.assertEqual(v["lose_duel"], -25.0)
        self.assertEqual(v["missed_swing"], -0.2)
        self.assertEqual(v["facing_away_per_tick"], -0.1)
        self.assertEqual(v["facing_away_angle_deg"], 45.0)

    def test_hit_and_crit(self):
        self.assertAlmostEqual(self.calc.compute({"hit": True}), 3.0)
        self.assertAlmostEqual(self.calc.compute({"hit": True, "crit": True}), 5.0)

    def test_kill_death_damage_miss(self):
        self.assertAlmostEqual(self.calc.compute({"kill": True}), 25.0)
        self.assertAlmostEqual(self.calc.compute({"death": True}), -25.0)
        self.assertAlmostEqual(self.calc.compute({"damage_taken": 4.0}), -2.5)
        self.assertAlmostEqual(self.calc.compute({"miss": True}), -0.2)

    def test_spacing_and_facing(self):
        self.assertAlmostEqual(self.calc.compute({"dist": 2.8, "angle_deg": 10}), 0.1)
        self.assertAlmostEqual(self.calc.compute({"dist": 4.5, "angle_deg": 10}), 0.0)
        # optimal spacing only counts while facing the target
        self.assertAlmostEqual(self.calc.compute({"dist": 2.8, "angle_deg": 90}), -0.1)
        self.assertAlmostEqual(self.calc.compute({"dist": 2.8, "angle_deg": 45}), 0.1)

    def test_hot_reload(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rewards.json"
            path.write_text(json.dumps({"melee_hit": 7.0}))
            calc = RewardCalculator(path)
            self.assertAlmostEqual(calc.compute({"hit": True}), 7.0)
            path.write_text(json.dumps({"melee_hit": 9.0}))
            import os
            os.utime(path, (path.stat().st_atime, path.stat().st_mtime + 5))
            self.assertTrue(calc.reload())
            self.assertAlmostEqual(calc.compute({"hit": True}), 9.0)


if __name__ == "__main__":
    unittest.main()
