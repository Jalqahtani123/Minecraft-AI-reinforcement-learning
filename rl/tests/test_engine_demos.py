"""Section 1 + 3: the pre-allocated float32 inference buffer and the optional torch.compile fast path (silent eager fallback),
and the Fine-Tune on My Duels behaviour cloning (rl/demos.py): frame stacking parity, default_brain protection, best_peak kept,
the network contract unchanged. Temp brains only."""
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

try:
    import torch
    from stable_baselines3 import PPO  # noqa: F401

    HAVE_RL = True
except ImportError:
    HAVE_RL = False

from rl.config import load_settings
from rl.demos import MIN_SAMPLES, list_demos, load_dataset, read_demo, stack_demo


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Stacking(unittest.TestCase):
    def test_oldest_first_zero_padded_and_delayed_like_the_trainer(self):
        obs = np.arange(1, 6, dtype=np.float32).reshape(5, 1)  # ticks 1..5, one field
        x = stack_demo(obs, 4, 0)
        self.assertEqual(x.shape, (5, 4))
        np.testing.assert_array_equal(x[0], [0, 0, 0, 1])
        np.testing.assert_array_equal(x[4], [2, 3, 4, 5])
        d = stack_demo(obs, 4, 1)  # 1-tick reaction delay: the brain sees tick t-1 (the first one repeated)
        np.testing.assert_array_equal(d[0], [0, 0, 0, 1])
        np.testing.assert_array_equal(d[1], [0, 0, 1, 1])
        np.testing.assert_array_equal(d[4], [1, 2, 3, 4])

    def test_only_matching_human_demo_files_are_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "a.json").write_text(json.dumps({"kind": "human_demo", "obs": [[0.0] * 43] * 3, "act": [[0] * 9] * 3}))
            (folder / "b.json").write_text(json.dumps({"kind": "replay", "obs": [], "act": []}))
            (folder / "c.json").write_text(json.dumps({"kind": "human_demo", "obs": [[0.0] * 40] * 3, "act": [[0] * 9] * 3}))
            (folder / "d.json").write_text("{broken")
            self.assertEqual(len(list_demos(folder)), 4)
            self.assertIsNotNone(read_demo(folder / "a.json", 43, 9))
            for f in ("b.json", "c.json", "d.json"):
                self.assertIsNone(read_demo(folder / f, 43, 9), f)
            X, A, used = load_dataset(load_settings(), folder)
            self.assertEqual((X.shape, A.shape, used), ((3, 172), (3, 9), 1))


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class Engine(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from rl.brains import fresh_model

        cls.settings = load_settings()
        cls.model = fresh_model(cls.settings, seed=7)
        cls.obs = np.random.default_rng(3).normal(size=(5, 172)).astype(np.float32)

    def test_the_float32_buffer_is_allocated_once_and_reused(self):
        from rl.inference import InferenceEngine

        eng = InferenceEngine(self.model.policy, compile=False)
        ref, _ = self.model.policy.predict(self.obs, deterministic=True)
        for _ in range(5):
            np.testing.assert_array_equal(eng.act(self.obs), ref)
        self.assertEqual(eng.allocations, 1)
        self.assertEqual(eng.buf.dtype, torch.float32)
        self.assertEqual(eng.buf.shape, (8, 172), "capacity rounds up to a power of two (min 8)")
        buf = eng.buf
        eng.act(self.obs[:2])
        self.assertIs(eng.buf, buf, "a smaller batch reuses the same buffer")
        eng.act(np.tile(self.obs, (4, 1)))
        self.assertEqual((eng.allocations, eng.buf.shape[0]), (2, 32), "a bigger batch grows it once")
        self.assertEqual(eng.mode, "eager")

    def test_compile_failure_falls_back_to_eager_silently(self):
        import rl.inference as inf

        real = getattr(torch, "compile", None)
        try:
            torch.compile = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("no C++ compiler"))
            eng = inf.InferenceEngine(self.model.policy, compile=True)
            ref, _ = self.model.policy.predict(self.obs, deterministic=True)
            np.testing.assert_array_equal(eng.act(self.obs), ref)
            self.assertEqual(eng.mode, "eager")
            self.assertIn("no C++ compiler", eng.compile_error)

            def broken_at_run(module, **kw):
                def run(x):
                    raise RuntimeError("inductor: Triton missing")
                return run

            torch.compile = broken_at_run
            eng = inf.InferenceEngine(self.model.policy, compile=True)
            np.testing.assert_array_equal(eng.act(self.obs), ref)  # the first call fails inside the compiled graph: eager
            self.assertEqual(eng.mode, "eager")
            self.assertIn("Triton", eng.compile_error)
        finally:
            if real is None:
                del torch.compile
            else:
                torch.compile = real

    def test_compile_setting_defaults_off(self):
        from rl.config import CONFIG_DIR, read_json
        from rl.inference import compile_of

        self.assertFalse(read_json(CONFIG_DIR / "settings.default.json")["inference"]["compile"])
        self.assertFalse(compile_of({}))
        self.assertTrue(compile_of({"inference": {"compile": True}}))


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class FineTune(unittest.TestCase):
    def setUp(self):
        from rl.brains import BrainStore, fresh_model

        self.settings = load_settings()
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.store = BrainStore(root / "models")
        self.store.dir.mkdir(parents=True)
        self.store.save(fresh_model(self.settings, seed=1), name="default_brain", elo=3100.0)
        self.store.save(fresh_model(self.settings, seed=1), name="mine", elo=1700.0)
        self.demos = root / "replays" / "human_demos"
        self.demos.mkdir(parents=True)
        rng = np.random.default_rng(0)
        obs = rng.normal(size=(200, 43)).astype(np.float32)
        act = np.zeros((200, 9), dtype=np.int64)
        act[:, 0] = 1  # the human always walks forward and swings
        act[:, 4] = 1
        (self.demos / "20261208T120000-Steve.json").write_text(json.dumps({"kind": "human_demo", "obs": obs.tolist(), "act": act.tolist()}))

    def tearDown(self):
        self.tmp.cleanup()

    def test_default_brain_needs_confirmation_and_too_few_samples_are_refused(self):
        from rl.demos import finetune

        before = digest(self.store.path("default_brain") / "weights.pt")
        with self.assertRaisesRegex(ValueError, "Clone Brain first"):
            finetune(self.store, "default_brain", self.settings, folder=self.demos, out=lambda *_: None)
        self.assertEqual(digest(self.store.path("default_brain") / "weights.pt"), before)
        with self.assertRaisesRegex(ValueError, "does not exist"):
            finetune(self.store, "ghost", self.settings, folder=self.demos, out=lambda *_: None)
        empty = Path(self.tmp.name) / "none"
        empty.mkdir()
        with self.assertRaisesRegex(ValueError, f"at least {MIN_SAMPLES}"):
            finetune(self.store, "mine", self.settings, folder=empty, out=lambda *_: None)

    def test_clone_learns_the_human_moves_keeps_the_contract_elo_and_best_peak(self):
        from rl.brains import BEST_PEAK, fresh_model
        from rl.demos import finetune

        original = digest(self.store.path("mine") / "weights.pt")
        r = finetune(self.store, "mine", self.settings, folder=self.demos, epochs=6, out=lambda *_: None)
        self.assertGreater(r["agreement_after"], r["agreement_before"])
        self.assertNotEqual(digest(self.store.path("mine") / "weights.pt"), original, "the clone learned")
        meta = self.store.read_meta("mine")
        self.assertEqual(meta["elo"], 1700.0, "Elo unchanged")
        self.assertEqual(len(meta["finetune_history"]), 1)
        peak = self.store.path("mine") / BEST_PEAK / "weights.pt"
        if peak.exists():
            self.assertEqual(digest(peak), original, "best_peak keeps the pre-fine-tune weights")
        m = fresh_model(self.settings)
        self.store.load_into(m, "mine", optimizer=False)  # strict shape check: 172 inputs, [256, 256], heads unchanged
        self.assertEqual(m.observation_space.shape, (172,))
        self.assertEqual(list(m.action_space.nvec), [3, 3, 2, 2, 2, 9, 7, 2, 10])

    def test_confirmed_default_brain_fine_tune_never_writes_a_zip(self):
        from rl.demos import finetune

        finetune(self.store, "default_brain", self.settings, folder=self.demos, epochs=1, confirm=True, out=lambda *_: None)
        self.assertEqual(list(self.store.dir.rglob("*.zip")), [])
        self.assertEqual(list(self.store.dir.rglob("*.tmp")), [], "atomic writes leave no temp file")


if __name__ == "__main__":
    unittest.main()
