"""1v1 Match (no training): Red and Blue each load their own brain read-only, deterministic, for both server targets."""
import hashlib
import tempfile
import unittest
from pathlib import Path

import numpy as np

try:
    import torch  # noqa: F401
    import stable_baselines3  # noqa: F401

    HAVE_RL = True
except ImportError:
    HAVE_RL = False

from rl.config import load_settings
from rl.terminal import Terminal

if HAVE_RL:
    from rl.brains import BrainStore, fresh_model
    from rl.match import BASELINES, TeamPolicy, resolve_brains, run_match


def digest(folder: Path) -> dict:
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(folder.rglob("*")) if p.is_file()}


class FakeBridge:
    """Answers hello / step_all like the bot server; after `ticks` steps it pushes a mode switch (the dashboard's Stop)."""

    def __init__(self, settings, ticks=12, size=1, server=False):
        self.obs_dim = settings["env"]["obs_dim"]
        self.ticks, self.size, self.server = ticks, size, server
        self.sent, self.notified, self.steps, self.events = [], [], 0, []
        self.is_closed = False
        self.rng = np.random.default_rng(0)

    def request(self, msg, timeout=60):
        self.sent.append(msg)
        if msg["type"] == "hello":
            return {"type": "ack", "mode": "match", "team_size": self.size}
        if msg["type"] == "step_all":
            self.steps += 1
            if self.steps >= self.ticks:
                self.events.append({"type": "mode", "mode": "idle"})
            bots = lambda: [{"obs": self.rng.normal(size=self.obs_dim).astype(np.float32).tolist(), "ready": True} for _ in range(self.size)]
            r = {"ready": True, "red": bots(), "blue": bots(), "done": self.steps == 5, "winner": "blue" if self.steps == 5 else None}
            if self.server:
                r = {**r, "done": False, "winner": None, "score": {"red": 1, "blue": 2}}
            return {"results": [r]}
        return {}

    def notify(self, msg):
        self.notified.append(msg)

    def drain_events(self):
        out, self.events = self.events, []
        return out


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class MatchTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.settings = load_settings()
        cls.tmp = tempfile.TemporaryDirectory()
        cls.store = BrainStore(Path(cls.tmp.name) / "models")
        cls.store.dir.mkdir(parents=True)
        cls.store.save(fresh_model(cls.settings, seed=1), name="Useless", elo=812.0)
        cls.store.save(fresh_model(cls.settings, seed=2), name="pro", elo=1420.0)
        cls.before = digest(cls.store.dir)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def run_it(self, request, **bridge_kw):
        bridge = FakeBridge(self.settings, **bridge_kw)
        out = run_match(bridge, self.settings, "cpu", request, Terminal(read_stdin=False, install_sigint=False), store_factory=lambda s: self.store)
        return bridge, out

    def test_red_and_blue_load_their_own_brain(self):
        red = TeamPolicy("Useless", self.store, "cpu", self.settings)
        blue = TeamPolicy("pro", self.store, "cpu", self.settings)
        self.assertEqual((red.elo, blue.elo), (812.0, 1420.0))
        stacked = np.random.default_rng(3).normal(size=(64, red.obs_dim * red.n_stack)).astype(np.float32)
        self.assertFalse(np.array_equal(red.act(stacked), blue.act(stacked)), "two different brains give different actions")
        np.testing.assert_array_equal(blue.act(stacked), blue.act(stacked), "deterministic")
        for p in red.policy.parameters():
            self.assertFalse(p.requires_grad, "read-only weights")

    def test_baselines_and_bad_names(self):
        dummy = TeamPolicy("standing_dummy", self.store, "cpu", self.settings)
        self.assertEqual(dummy.kind, "baseline")
        self.assertTrue((dummy.act(np.zeros((2, dummy.obs_dim))) == np.asarray(dummy.neutral)).all())
        rnd = TeamPolicy("random", self.store, "cpu", self.settings)
        self.assertEqual(rnd.act(np.zeros((3, rnd.obs_dim))).shape, (3, len(rnd.action_dims)))
        self.assertEqual(set(BASELINES), {"standing_dummy", "random"})
        self.assertEqual(resolve_brains({"red_brain": "pro", "blue_brain": "random"}, self.settings, self.store), {"red": "pro", "blue": "random"})
        with self.assertRaises(ValueError):
            resolve_brains({"red_brain": "nope", "blue_brain": "pro"}, self.settings, self.store)

    def test_localhost_match_is_inference_only(self):
        bridge, out = self.run_it({"mode": "match", "target": "local", "team_size": 1, "red_brain": "Useless", "blue_brain": "pro"})
        self.assertEqual(out, {"type": "mode", "mode": "idle"})
        hello = bridge.sent[0]
        self.assertEqual((hello["mode"], hello["target"], hello["n_arenas"]), ("match", "local", 1))
        types = {m["type"] for m in bridge.sent}
        self.assertEqual(types, {"hello", "step_all"}, "no save / train / stage request is ever sent")
        steps = [m for m in bridge.sent if m["type"] == "step_all"]
        self.assertTrue(all(m["blue"] and m["blue"][0] for m in steps), "Python drives the blue team too")
        huds = [m["match"] for m in bridge.notified if m.get("match")]
        self.assertEqual((huds[-1]["red"]["brain"], huds[-1]["blue"]["brain"]), ("Useless", "pro"))
        self.assertEqual((huds[-1]["red"]["elo"], huds[-1]["blue"]["elo"]), (812.0, 1420.0))
        self.assertEqual(huds[-1]["score"]["blue"], 1, "the round won by blue is counted")
        self.assertFalse(huds[-1]["training"])
        self.assertTrue(all(m.get("stage") in (None, "match") for m in bridge.notified), "never a curriculum stage (LEARN 1/6)")
        self.assertFalse(any("Training started" in str(m) for m in bridge.notified))
        self.assertEqual(digest(self.store.dir), self.before, "no weights / metadata changed on disk")

    def test_connect_to_server_match(self):
        bridge, out = self.run_it({"mode": "match", "target": "server", "host": "play.example.net", "port": 25570, "team_size": 2,
                                   "red_brain": "pro", "blue_brain": "standing_dummy"}, size=2, server=True)
        hello = bridge.sent[0]
        self.assertEqual((hello["target"], hello["host"], hello["port"], hello["team_size"]), ("server", "play.example.net", 25570, 2))
        steps = [m for m in bridge.sent if m["type"] == "step_all"]
        self.assertEqual(len(steps[-1]["red"][0]), 2, "2v2: two red bots")
        dummy = TeamPolicy("standing_dummy", self.store, "cpu", self.settings).neutral
        self.assertTrue(all(a == dummy for a in steps[-1]["blue"][0]), "the blue baseline stands still")
        huds = [m["match"] for m in bridge.notified if m.get("match")]
        self.assertEqual(huds[-1]["score"], {"red": 1, "blue": 2, "draws": 0})
        self.assertEqual(huds[-1]["where"], "play.example.net:25570")
        self.assertEqual(digest(self.store.dir), self.before)

    def test_server_target_without_host_is_refused(self):
        bridge, out = self.run_it({"mode": "match", "target": "server", "host": ""})
        self.assertEqual(out, {"mode": "idle"})
        self.assertFalse(any(m["type"] == "hello" for m in bridge.sent))


if __name__ == "__main__":
    unittest.main()
