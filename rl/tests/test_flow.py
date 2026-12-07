"""Section 3, trainer side: Elo-based entropy annealing and rounds that the Auto Arena Optimizer parks (truncations that the
Pro League does not score)."""
import random
import unittest

try:
    import torch  # noqa: F401
    from stable_baselines3 import PPO  # noqa: F401
    HAVE_RL = True
except ImportError:
    HAVE_RL = False

from rl.config import CONFIG_DIR, load_settings, read_json

SHIPPED = read_json(CONFIG_DIR / "settings.default.json")  # (config/settings.json is the user's copy: only missing keys merge)


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class EntropyAnnealing(unittest.TestCase):
    def test_schedule_is_piecewise_linear_by_elo(self):
        from rl.train import ent_coef_for

        sched = SHIPPED["training"]["ent_schedule"]
        self.assertEqual(ent_coef_for(800, sched, 0.01), 0.01, "a new brain keeps the beginner bonus")
        self.assertEqual(ent_coef_for(1500, sched, 0.01), 0.01)
        self.assertAlmostEqual(ent_coef_for(2000, sched, 0.01), 0.008)
        self.assertAlmostEqual(ent_coef_for(2750, sched, 0.01), 0.005)
        self.assertAlmostEqual(ent_coef_for(3116, sched, 0.01), 0.004, msg="a ~3,100 Elo brain explores least")
        self.assertEqual(ent_coef_for(1234, [], 0.01), 0.01, "no schedule: training.ent_coef")
        self.assertAlmostEqual(ent_coef_for(1234, [[2000, 0.003], [1000, 0.009]], 0.01), 0.007596, msg="unsorted points are sorted")

    def test_shipped_defaults_turn_it_on(self):
        t = SHIPPED["training"]
        self.assertTrue(t["ent_anneal"])
        self.assertEqual(t["ent_coef"], 0.01)


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class ParkedRounds(unittest.TestCase):
    class Bridge:
        def __init__(self):
            self.reason = None

        def request(self, msg, timeout=0):
            bot = {"obs": [0.0] * 43, "events": {}, "ready": True, "done": False}
            done = msg["type"] == "step_all" and self.reason is not None
            res = [{"ready": True, "done": done, "winner": None, "reason": self.reason if done else None,
                    "red": [{**bot, "done": done}], "blue": [{**bot, "done": done}]}]
            self.reason = None
            return {"type": "results", "results": res}

    def test_a_parked_round_is_a_truncation_and_not_a_league_draw(self):
        import numpy as np

        from rl.brains import fresh_model
        from rl.env import ArenaVecEnv
        from rl.league import League, arch_key
        from rl.opponent import OpponentPool
        from rl.stats import TrainingStats

        settings = load_settings()
        model = fresh_model(settings, seed=2)
        br = self.Bridge()
        env = ArenaVecEnv(br, settings, 1, 1, TrainingStats(1, elo_start=3116.0))
        env.opponents = OpponentPool(model.policy, "cpu", 2, 0.2)
        env.opponents.refresh(model.policy)
        env.selfplay = True
        lg = League({"self_play_share": 0.0, "archetype_share": 1.0}, rng=random.Random(2))
        env.set_league(lg)
        opp = env.arena_opp[0]
        env.reset()
        br.reason = "parked"
        env.step_async(np.zeros((1, 9), dtype=np.int64))
        _, _, dones, infos = env.step_wait()
        self.assertTrue(dones[0])
        self.assertTrue(infos[0]["TimeLimit.truncated"], "bootstrapped, not a terminal state")
        self.assertEqual(lg.members[opp].games, 0, "nothing scored against that opponent")
        self.assertEqual(env.arena_opp[0], opp, "the same opponent when the arena comes back")
        br.reason = "stalemate"
        env.step_async(np.zeros((1, 9), dtype=np.int64))
        env.step_wait()
        self.assertEqual(lg.members[opp].draws, 1, "a real stalemate is a draw")
        self.assertTrue(opp.startswith("arch:"))
        self.assertIsNotNone(arch_key("x"))


if __name__ == "__main__":
    unittest.main()
