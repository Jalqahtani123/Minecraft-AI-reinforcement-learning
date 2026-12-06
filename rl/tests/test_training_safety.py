"""NaN / reward-hacking / brain-overwrite guards of the training pipeline."""
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

from rl.curriculum import Curriculum
from rl.rewards import DEFAULTS, RewardCalculator

try:
    import torch  # noqa: F401
    from stable_baselines3 import PPO  # noqa: F401
    HAVE_RL = True
except ImportError:
    HAVE_RL = False


class RewardSafetyTests(unittest.TestCase):
    def _calc(self, values=None):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        f = Path(tmp.name) / "rewards.json"
        f.write_text(json.dumps(values or {}))
        return RewardCalculator(f)

    def test_facing_away_penalty_is_capped_per_round_below_the_cost_of_dying(self):
        c = self._calc()
        total = sum(c.compute({"angle_deg": 120, "dist": 5.0}, slot=0) for _ in range(2400))
        self.assertGreaterEqual(total, -0.4 * abs(DEFAULTS["death_loss"]) - 1e-6)
        self.assertGreater(total, DEFAULTS["ring_out_penalty"], "dying / ringing out must never be cheaper than staying alive")
        c.end_round(0)
        self.assertAlmostEqual(c.compute({"angle_deg": 120, "dist": 5.0}, slot=0), DEFAULTS["facing_away_per_tick"])

    def test_bots_have_separate_budgets(self):
        c = self._calc()
        for _ in range(2400):
            c.compute({"angle_deg": 120, "dist": 5.0}, slot=0)
        self.assertAlmostEqual(c.compute({"angle_deg": 120, "dist": 5.0}, slot=1), DEFAULTS["facing_away_per_tick"])

    def test_edited_values_are_bounded_and_spacing_band_is_ordered(self):
        c = self._calc({"kill_win": 1e9, "spacing_min": 4.0, "spacing_max": 2.0, "hit_landed": float("nan")})
        self.assertEqual(c.values["kill_win"], 100.0)
        self.assertLessEqual(c.values["spacing_min"], c.values["spacing_max"])
        self.assertEqual(c.values["hit_landed"], DEFAULTS["hit_landed"])


class CurriculumTests(unittest.TestCase):
    def test_promotes_even_when_min_episodes_exceeds_the_rolling_window(self):
        cfg = {"stages": ["a", "b"], "promote_win_rate": 0.75, "min_episodes": 500, "window": 100, "enabled": True}
        self.assertTrue(Curriculum(cfg).should_promote(0.9, 100), "the window can never hold more than `window` rounds")
        self.assertFalse(Curriculum(cfg).should_promote(0.9, 99))


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class EnvAndGuardTests(unittest.TestCase):
    def test_observations_are_cleaned(self):
        from rl.env import clean_obs

        out = clean_obs(np.array([[np.nan, np.inf, -np.inf, 3.0, 50.0]], dtype=np.float32))
        self.assertTrue(np.isfinite(out).all())
        self.assertEqual(out.tolist(), [[0.0, 10.0, -10.0, 3.0, 10.0]])

    def test_guard_survives_heads_that_do_not_exist_and_non_finite_kl(self):
        from rl.brains import BrainStore, fresh_model
        from rl.config import load_settings
        from rl.frozen import FrozenGuard
        from rl.skills import SkillSet

        settings = load_settings()
        model = fresh_model(settings, seed=3)
        with tempfile.TemporaryDirectory() as tmp:
            store = BrainStore(tmp)
            store.save(model, "b")
            sk = SkillSet(modes={"sword_pvp": "frozen"})
            sk.manifests["sword_pvp"]["heads"] = [31]  # no such action head
            store.freeze_skill("b", "sword_pvp", model=model, heads=[31])
            guard = FrozenGuard(store, lambda: "b", lambda: sk, steps=2)
            import torch
            from stable_baselines3.common.buffers import RolloutBuffer

            buf = RolloutBuffer(8, model.observation_space, model.action_space, device="cpu")
            buf.observations = np.zeros((8, 1, *model.observation_space.shape), dtype=np.float32)
            model.rollout_buffer = buf
            before = {k: v.clone() for k, v in model.policy.state_dict().items()}
            self.assertIsNone(guard.preserve(model))  # no crash, nothing to preserve
            self.assertTrue(all(torch.equal(before[k], v) for k, v in model.policy.state_dict().items()))


if __name__ == "__main__":
    unittest.main()
