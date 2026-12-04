import unittest

from rl.dashboard import format_line
from rl.stats import TrainingStats


class StatsTests(unittest.TestCase):
    def test_hit_and_win_rates(self):
        st = TrainingStats(2)
        st.record_vec_step(
            [3.0, -0.2],
            [{"swing": True, "hit": True}, {"swing": True, "hit": False}],
            [False, False],
        )
        st.record_vec_step(
            [25.0, -25.0],
            [{"kill": True}, {"death": True}],
            [True, True],
        )
        self.assertAlmostEqual(st.hit_pct, 50.0)
        self.assertAlmostEqual(st.win_pct, 50.0)
        self.assertAlmostEqual(st.mean_reward, (28.0 + -25.2) / 2)
        self.assertEqual(st.total_env_steps, 4)

    def test_empty_is_none(self):
        st = TrainingStats(1)
        self.assertIsNone(st.hit_pct)
        self.assertIsNone(st.win_pct)
        self.assertIsNone(st.mean_reward)

    def test_dashboard_line_is_single_line(self):
        line = format_line("Intel Arc iGPU (xpu)", 20, 20, "selfplay", 412.3, 3.21, 41.2, 55.0, watch=1)
        self.assertNotIn("\n", line)
        for token in ("Intel Arc iGPU (xpu)", "Arenas: 20/20", "Steps/s", "Reward", "Hit", "Win"):
            self.assertIn(token, line)


if __name__ == "__main__":
    unittest.main()
