"""Brain X-Ray (rl/xray.py): Win-Confidence mapping, per-head probabilities of a real policy, rate limiting, frozen contract."""
import unittest

import numpy as np
import torch
from gymnasium import spaces
from stable_baselines3.common.policies import ActorCriticPolicy

from rl.xray import HEAD_KEYS, XrayStreamer, win_confidence, xray_rows

DIMS = [3, 3, 2, 2, 2, 9, 7, 2, 10]


def make_policy():
    obs = spaces.Box(-np.inf, np.inf, shape=(172,), dtype=np.float32)
    return ActorCriticPolicy(obs, spaces.MultiDiscrete(DIMS), lambda _: 3e-4, net_arch=dict(pi=[256, 256], vf=[256, 256]))


class Bridge:
    def __init__(self):
        self.sent = []

    def notify(self, msg):
        self.sent.append(msg)


class XrayTests(unittest.TestCase):
    def test_win_confidence_is_a_percentage(self):
        self.assertEqual(win_confidence(0.0), 50.0)
        self.assertGreater(win_confidence(7.5), 85)
        self.assertLess(win_confidence(-7.5), 15)
        self.assertTrue(0 <= win_confidence(1e9) <= 100)
        self.assertEqual(win_confidence(float("nan")), 50.0)

    def test_rows_have_value_and_the_six_heads_as_probabilities(self):
        torch.manual_seed(0)
        rows = xray_rows(make_policy(), np.random.default_rng(0).normal(size=(3, 172)).astype(np.float32))
        self.assertEqual(len(rows), 3)
        for r in rows:
            self.assertTrue(0 <= r["win"] <= 100)
            self.assertEqual(set(r["heads"]), {"move", "strafe", "sprint", "jump", "attack", "shield"})
            for idx, key in HEAD_KEYS.items():
                self.assertEqual(len(r["heads"][key]), DIMS[idx])
                self.assertAlmostEqual(sum(r["heads"][key]), 1.0, places=1)

    def test_the_contract_is_untouched(self):
        p = make_policy()
        self.assertEqual(list(p.action_space.nvec), DIMS)
        self.assertEqual(p.observation_space.shape, (172,))

    def test_a_broken_policy_never_raises(self):
        self.assertEqual(xray_rows(object(), np.zeros((1, 172), dtype=np.float32)), [])

    def test_streamer_is_rate_limited_and_labels_the_side(self):
        b = Bridge()
        s = XrayStreamer(b, hz=4)
        pol = make_policy()
        row = np.zeros(172, dtype=np.float32)
        self.assertTrue(s.push(pol, {"red": row}, arena=2, brain="demo"))
        self.assertFalse(s.push(pol, {"red": row}, arena=2), "a second push inside 250 ms is dropped")
        m = b.sent[0]
        self.assertEqual((m["type"], m["arena"], m["brain"]), ("xray", 2, "demo"))
        self.assertIn("red", m["sides"])
        self.assertFalse(s.push(None, {"red": row}))


if __name__ == "__main__":
    unittest.main()
