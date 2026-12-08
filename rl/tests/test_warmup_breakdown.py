"""LEARN 1/6 sparring warm-up and the live reward breakdown."""
import json
import tempfile
import unittest
from pathlib import Path

from rl.curriculum import STAGE_NODE, WARMUP_HIT_PCT, warmup_done
from rl.rewards import BREAKDOWN, RewardCalculator


class WarmupTests(unittest.TestCase):
    def test_stage_one_uses_the_sparring_partner_and_later_stages_do_not(self):
        self.assertEqual(STAGE_NODE["standing_dummy"], ("scripted", "spar"))
        for stage, (_, variant) in STAGE_NODE.items():
            if stage != "standing_dummy":
                self.assertNotEqual(variant, "spar", stage)

    def test_neural_self_play_takes_over_at_15_percent_hits_in_stage_one_only(self):
        self.assertEqual(WARMUP_HIT_PCT, 15.0)
        self.assertFalse(warmup_done("standing_dummy", None))
        self.assertFalse(warmup_done("standing_dummy", 14.9))
        self.assertTrue(warmup_done("standing_dummy", 15.0))
        self.assertFalse(warmup_done("strafing_dummy", 80.0))

    def test_a_hit_rate_over_a_handful_of_swings_is_noise(self):
        self.assertFalse(warmup_done("standing_dummy", 40.0, swings=10))
        self.assertTrue(warmup_done("standing_dummy", 40.0, swings=150))


class BreakdownTests(unittest.TestCase):
    def _calc(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        f = Path(tmp.name) / "rewards.json"
        f.write_text(json.dumps({}))
        return RewardCalculator(f)

    def test_terms_are_tracked_per_round_and_rolled_up(self):
        c = self._calc()
        v = c.values
        c.compute({"angle_deg": 5, "dist": 3.0}, 0)   # good spacing
        c.compute({"angle_deg": 170, "dist": 3.0}, 0)  # facing away
        c.compute({"hit": True}, 0)
        c.compute({"miss": True}, 0)
        c.compute({"early_swing": True}, 0)
        live = c.breakdown()["terms"]
        self.assertAlmostEqual(live["damage_dealt"]["live"], v["hit_landed"], places=2)
        self.assertAlmostEqual(live["missed_swing"]["live"], v["missed_swing_penalty"], places=2)  # term missed_swing, weight missed_swing_penalty
        self.assertAlmostEqual(live["early_swing_penalty"]["live"], v["early_swing_penalty"], places=2)
        self.assertIsNone(live["damage_dealt"]["episode"])
        c.end_round(0)
        b = c.breakdown()
        self.assertEqual(b["episodes"], 1)
        self.assertAlmostEqual(b["terms"]["damage_dealt"]["episode"], v["hit_landed"], places=2)
        self.assertIsNone(b["terms"]["damage_dealt"]["live"])
        self.assertEqual(set(b["terms"]), set(BREAKDOWN))
        json.dumps(b)  # goes to /api/state as-is


if __name__ == "__main__":
    unittest.main()


class PauseRestartTests(unittest.TestCase):
    """A resume that arrives in the same poll as an arena resize must not be lost to the restart."""

    def _session(self, paused, cmds, events):
        from rl.train import Session

        sess = object.__new__(Session)
        sess.paused = paused
        sess.sent = []
        sess._node = lambda msg, timeout=30.0: sess.sent.append(msg)
        sess.notify_hud = lambda: None
        sess.carry = lambda: {"paused": sess.paused}
        sess.bridge = None
        sess.terminal = type("T", (), {"poll": lambda self, bridge=None: (cmds, events)})()
        return sess

    def test_resume_then_resize_restarts_unpaused(self):
        s = self._session(True, [("pause", None, "dashboard"), ("resume", None, "dashboard")], [{"type": "resize", "n": 3}])
        self.assertEqual(s.process(), "restart")
        self.assertFalse(s.next_request["paused"])
        self.assertEqual(s.next_request["arenas"], 3)
        self.assertIn({"type": "pause", "value": False}, s.sent)

    def test_pause_survives_the_restart(self):
        s = self._session(False, [("pause", None, "dashboard")], [{"type": "resize", "n": 2}])
        self.assertEqual(s.process(), "restart")
        self.assertTrue(s.next_request["paused"])
