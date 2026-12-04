import unittest

try:
    import numpy as np
except ImportError:  # pragma: no cover
    np = None

from rl.config import load_settings
from rl.rewards import RewardCalculator
from rl.stats import TrainingStats


@unittest.skipIf(np is None, "numpy not installed")
class OpponentTests(unittest.TestCase):
    def test_numpy_opponent_samples_valid_actions(self):
        from rl.opponent import NumpyOpponent

        env = load_settings()["env"]
        dims, obs_dim = env["action_dims"], env["obs_dim"] * env["frame_stack"]
        rng = np.random.default_rng(0)
        weights = {
            "layers": [(rng.normal(size=(16, obs_dim)), np.zeros(16)), (rng.normal(size=(16, 16)), np.zeros(16))],
            "action": (rng.normal(size=(sum(dims), 16)), np.zeros(sum(dims))),
        }
        opp = NumpyOpponent(weights, dims, seed=1)
        for _ in range(20):
            a = opp.act(rng.normal(size=obs_dim))
            self.assertEqual(len(a), len(dims))
            self.assertTrue(all(0 <= x < d for x, d in zip(a, dims)))


class KitRewardAndEloTests(unittest.TestCase):
    def test_kit_rewards(self):
        c = RewardCalculator()
        self.assertAlmostEqual(c.compute({"hit": True, "smash": True}), 3.0 + 4.0)
        self.assertAlmostEqual(c.compute({"shield_block": True}), 0.5)
        self.assertAlmostEqual(c.compute({"shield_break": True}), 2.0)
        self.assertAlmostEqual(c.compute({"apple_low_hp": True}), 2.0)
        self.assertAlmostEqual(c.compute({"apple_wasted": True}), -0.5)

    def test_elo_moves_with_results_and_window_resets(self):
        st = TrainingStats(1, win_window=100, elo_start=1000, elo_k=16)
        st.set_opponent_rating(1000)
        st.record_vec_step([25.0], [{"kill": True}], [True])
        self.assertAlmostEqual(st.elo, 1008.0)
        st.record_vec_step([-25.0], [{"death": True}], [True])
        self.assertLess(st.elo, 1008.0)
        self.assertEqual(st.episodes, 2)
        st.reset_results()
        self.assertEqual(st.episodes, 0)
        self.assertIsNone(st.win_rate)


if __name__ == "__main__":
    unittest.main()
