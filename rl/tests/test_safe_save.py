import os
import signal
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace

try:
    import torch
    from stable_baselines3 import PPO  # noqa: F401
    HAVE_RL = True
except ImportError:
    HAVE_RL = False

from rl.config import load_settings
from rl.terminal import Terminal

if HAVE_RL:
    from rl.brains import META, REWARDS, WEIGHTS, BrainStore, fresh_model
    from rl.train import Session


class _Bridge:
    def __init__(self):
        self.sent = []

    def notify(self, msg):
        self.sent.append(msg)


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class SafeSaveTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.settings = load_settings()
        cls.model = fresh_model(cls.settings, seed=3)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = BrainStore(self.tmp.name)
        self.bridge = _Bridge()

    def tearDown(self):
        self.tmp.cleanup()

    def stub(self, model=None):
        model = model or self.model
        s = SimpleNamespace(loaded_name="b", ckpts=self.store, model=model, bridge=self.bridge,
                            stats=SimpleNamespace(elo=1234.4), sync_frozen=lambda: None)
        s.save = lambda: self.store.save(model, "b", elo=1234.4, rewards={"x": 1}, episodes=5, skills=["sword_pvp"])
        s.storage_line = lambda: "models/: b"
        return s

    def test_stop_flushes_all_files_and_reports_what_was_saved(self):
        line = Session.final_save(self.stub(), "quit")
        folder = Path(self.tmp.name) / "b"
        for f in (WEIGHTS, META, REWARDS):
            self.assertTrue((folder / f).is_file(), f)
        self.assertIn("models/b/", line)
        self.assertIn("steps", line)
        self.assertIn("Elo 1234", line)
        self.assertEqual(self.bridge.sent[0]["type"], "notice")  # shown in the dashboard banner too
        self.assertFalse(list(Path(self.tmp.name).glob("**/*.zip")))

    def test_frozen_skill_snapshots_are_listed_and_kept(self):
        self.store.save(self.model, "b", elo=1000)
        self.store.freeze_skill("b", "sword_pvp", model=self.model)
        line = Session.final_save(self.stub(), "pause")
        self.assertIn("frozen skills: sword_pvp", line)
        self.assertIsNotNone(self.store.skill_snapshot("b", "sword_pvp"))

    def test_nan_weights_never_overwrite_the_good_save(self):
        self.store.save(self.model, "b", elo=1000)
        before = (Path(self.tmp.name) / "b" / WEIGHTS).read_bytes()
        bad = fresh_model(self.settings, seed=4)
        with torch.no_grad():
            next(bad.policy.parameters()).fill_(float("nan"))
        line = Session.final_save(self.stub(bad), "crash")
        self.assertIn("NOT saved", line)
        self.assertEqual((Path(self.tmp.name) / "b" / WEIGHTS).read_bytes(), before)

    def test_sigterm_requests_a_clean_stop_like_ctrl_c(self):
        if not hasattr(signal, "SIGTERM") or threading.current_thread() is not threading.main_thread():
            self.skipTest("needs POSIX signals on the main thread")
        t = Terminal(read_stdin=False, install_sigint=True, out=open(os.devnull, "w")).start()
        try:
            os.kill(os.getpid(), signal.SIGTERM)
            self.assertTrue(t.stop_requested.wait(2))
            self.assertEqual(t.queue.get(timeout=1)[0], "quit")
        finally:
            t.close()


if __name__ == "__main__":
    unittest.main()
