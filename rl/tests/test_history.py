"""Section 6, trainer side: every autosave appends one training_history point (Elo, Win %, Hit %, Early-Swing %, Avg Combo) to
metadata.json for the dashboard's history charts."""
import unittest

try:
    import torch  # noqa: F401
    import stable_baselines3  # noqa: F401

    HAVE_RL = True
except ImportError:
    HAVE_RL = False

from rl.stats import TrainingStats


def tick(stats, evs, dones=None, winners=()):
    stats.record_tick([0.0] * len(evs), evs, dones or [False] * len(evs), winners)


class History(unittest.TestCase):
    def test_early_swing_pct_and_avg_combo(self):
        s = TrainingStats(2, elo_start=3116.0)
        self.assertIsNone(s.early_pct)
        self.assertIsNone(s.avg_combo)
        tick(s, [{"swing": True, "hit": True, "combo": 1}, {"swing": True, "early_swing": True}])
        tick(s, [{"swing": True, "hit": True, "combo": 2}, {}])
        tick(s, [{"swing": True, "hit": True, "combo": 3}, {"swing": True, "early_swing": True}])
        tick(s, [{"damage_taken": 3.0}, {}])  # bot 0: a chain of 3 ends
        tick(s, [{"swing": True, "hit": True, "combo": 1}, {"swing": True, "hit": True, "combo": 1}])
        tick(s, [{}, {}], dones=[True, True])  # round over: chains of 1 and 1
        self.assertAlmostEqual(s.early_pct, 100.0 * 2 / 7)
        self.assertAlmostEqual(s.avg_combo, 5 / 3)
        self.assertAlmostEqual(s.hit_pct, 100.0 * 5 / 7)

    def test_history_point_is_metadata_ready(self):
        s = TrainingStats(1, elo_start=3116.04)
        p = s.history_point()
        self.assertEqual(set(p), {"elo", "win_pct", "hit_pct", "early_pct", "avg_combo"})
        self.assertEqual(p["elo"], 3116.0)
        self.assertIsNone(p["win_pct"])
        s.record_result(True)
        self.assertEqual(s.history_point()["win_pct"], 100.0)

    @unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
    def test_session_save_passes_a_history_point_on_autosave_only(self):
        import inspect

        from rl import train

        src = inspect.getsource(train.Session.save)
        self.assertIn("history=None if tag else self.stats.history_point()", src, "a `save <tag>` copy does not get a point")


if __name__ == "__main__":
    unittest.main()
