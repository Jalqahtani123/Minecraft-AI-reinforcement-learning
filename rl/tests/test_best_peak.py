"""Peak-Elo & Best-Gauntlet Snapshot Guard (models/<name>/best_peak/), batched step inference (one forward pass for every
arena) and torch.inference_mode() during rollout collection. Temporary folders only: no real brain, no vault."""
import os
import stat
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

from rl.config import load_settings, read_json

if HAVE_RL:
    from rl.brains import BEST_PEAK, META, PEAK_MIN_STEPS, WEIGHTS, BrainStore, fresh_model


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class BestPeak(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.settings = load_settings()
        cls.model = fresh_model(cls.settings, seed=5)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = BrainStore(self.tmp.name)
        self.folder = Path(self.tmp.name) / "pro"

    def tearDown(self):
        from rl.brains import rmtree_force

        rmtree_force(self.tmp.name)  # read-only snapshot files included
        self.tmp.cleanup()

    def save(self, steps, elo):
        self.model.num_timesteps = steps
        with torch.no_grad():  # a recognisable weight per save, so the snapshot can be told apart
            next(self.model.policy.parameters()).view(-1)[0] = float(elo)
        self.store.save(self.model, "pro", elo=elo)

    def peak_weight(self):
        data = torch.load(self.folder / BEST_PEAK / WEIGHTS, map_location="cpu", weights_only=True)
        return float(next(iter(data["policy_state_dict"].values())).view(-1)[0])

    def test_no_snapshot_before_50k_steps(self):
        self.save(10_000, 1500.0)
        self.save(20_000, 1600.0)
        self.assertFalse((self.folder / BEST_PEAK).exists())
        self.assertNotIn("best_peak", read_json(self.folder / META, {}))

    def test_new_highest_elo_snapshots_and_a_dip_does_not(self):
        self.save(PEAK_MIN_STEPS, 3000.0)
        self.assertTrue((self.folder / BEST_PEAK / WEIGHTS).is_file())
        self.assertEqual(self.peak_weight(), 3000.0)
        self.save(PEAK_MIN_STEPS + 4096, 3116.0)
        self.assertEqual(self.peak_weight(), 3116.0, "a new peak replaces the snapshot")
        self.save(PEAK_MIN_STEPS + 8192, 3050.0)  # self-play variance
        self.assertEqual(self.peak_weight(), 3116.0, "a dip never touches the best weights")
        meta = read_json(self.folder / META, {})
        self.assertEqual(meta["best_peak"]["elo"], 3116.0)
        self.assertEqual(meta["elo"], 3050.0)
        self.assertEqual(meta["best_peak"]["snapshot"]["reason"], "elo")
        snap_meta = read_json(self.folder / BEST_PEAK / META, {})
        self.assertEqual(snap_meta["elo"], 3116.0)
        self.assertNotIn("training_history", snap_meta)
        mode = os.stat(self.folder / BEST_PEAK / WEIGHTS).st_mode
        self.assertFalse(mode & stat.S_IWUSR, "the snapshot is read-only")
        self.assertFalse([p for p in (self.folder / BEST_PEAK).iterdir() if p.name.endswith(".tmp")], "atomic: no temp files left")

    def test_first_save_of_an_old_brain_keeps_the_weights_it_replaces(self):
        """default_brain before this feature: weights.pt + Elo 3116 but no best_peak/ - training must not lose them."""
        self.save(PEAK_MIN_STEPS * 10, 3116.0)
        from rl.brains import rmtree_force

        rmtree_force(self.folder / BEST_PEAK)  # as if saved by an older build
        meta = read_json(self.folder / META, {})
        meta.pop("best_peak")
        (self.folder / META).write_text(__import__("json").dumps(meta))
        self.save(PEAK_MIN_STEPS * 10 + 4096, 3090.0)  # the first autosave of the next session is a dip
        self.assertEqual(self.peak_weight(), 3116.0, "the 3116 weights were kept before being overwritten")
        meta = read_json(self.folder / META, {})
        self.assertEqual(meta["best_peak"]["elo"], 3116.0)
        self.assertEqual(meta["best_peak"]["snapshot"]["reason"], "baseline")

    def test_a_better_gauntlet_snapshots_the_weights_it_was_played_with(self):
        self.save(PEAK_MIN_STEPS, 3000.0)
        self.save(PEAK_MIN_STEPS + 4096, 2990.0)  # current weights: 2990 (below the Elo peak)
        self.store.record_gauntlet("pro", {"tier": "A", "win_pct": 72.0})
        self.assertEqual(self.peak_weight(), 2990.0, "a first / better gauntlet keeps the evaluated weights")
        self.store.record_gauntlet("pro", {"tier": "B", "win_pct": 60.0})
        self.assertEqual(self.peak_weight(), 2990.0, "a worse gauntlet does nothing")
        meta = read_json(self.folder / META, {})
        self.assertEqual(meta["best_peak"]["gauntlet_win_pct"], 72.0)
        self.assertEqual(len(meta["gauntlet_history"]), 2)
        self.assertEqual(meta["best_peak"]["snapshot"]["reason"], "gauntlet")

    def test_peak_restores_into_a_new_brain_and_store_operations_handle_read_only_files(self):
        self.save(PEAK_MIN_STEPS, 3116.0)
        self.save(PEAK_MIN_STEPS + 4096, 3000.0)
        name = self.store.restore_peak("pro")
        self.assertEqual(name, "pro-peak")
        data = torch.load(Path(self.tmp.name) / name / WEIGHTS, map_location="cpu", weights_only=True)
        self.assertEqual(float(next(iter(data["policy_state_dict"].values())).view(-1)[0]), 3116.0)
        self.assertEqual(self.store.restore_peak("pro"), "pro-peak-2", "never overwrites")
        self.assertEqual(self.peak_weight(), 3116.0, "the snapshot itself is only read")
        dup = self.store.duplicate("pro", "pro_copy")
        self.assertTrue((Path(self.tmp.name) / dup / BEST_PEAK / WEIGHTS).is_file())
        trash_id = self.store.soft_delete("pro_copy")
        self.store.purge_trash(trash_id)  # read-only files inside: still removable
        with self.assertRaises(ValueError):
            self.store.restore_peak("pro-peak")  # no snapshot of its own yet


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class BatchedInference(unittest.TestCase):
    def test_gauntlet_arenas_share_one_forward_pass(self):
        from rl.match import Team, step_teams

        class Policy:
            obs_dim, n_stack, neutral = 3, 2, [0, 1]
            calls = []

            def act(self, x):
                self.calls.append(x.shape)
                self.assert_contiguous = x.flags["C_CONTIGUOUS"] and x.dtype == np.float32
                return np.tile(np.array([[2, 3]]), (len(x), 1))

        pol = Policy()
        teams = [Team(pol, 1, 0) for _ in range(5)]
        bots = [[{"ready": True, "obs": [i, i, i]}] for i in range(5)]
        bots[2] = [{"ready": False}]
        n = step_teams(teams, bots, [False, False, False, False, True])
        self.assertEqual(n, 1, "one forward pass for every arena")
        self.assertEqual(pol.calls, [(3, 6)], "3 arenas want an action (one not ready, one paused): one [3, 6] batch")
        self.assertTrue(pol.assert_contiguous)
        self.assertEqual([t.actions for t in teams], [[[2, 3]], [[2, 3]], [[0, 1]], [[2, 3]], [[0, 1]]])

    def test_rollouts_run_the_policy_forward_under_inference_mode_and_training_still_works(self):
        import gymnasium as gym
        from rl.frozen import GuardedPPO

        seen = []
        env = gym.make("CartPole-v1")
        model = GuardedPPO("MlpPolicy", env, n_steps=64, batch_size=32, n_epochs=1, seed=1, verbose=0)
        forward = model.policy.forward

        def spy(*a, **k):
            seen.append(torch.is_inference_mode_enabled())
            return forward(*a, **k)

        model.policy.forward = spy  # the class wraps whatever forward the policy has
        before = [p.detach().clone() for p in model.policy.parameters()]
        model.learn(total_timesteps=128)
        self.assertTrue(seen and all(seen), "every rollout forward pass ran in inference mode")
        self.assertIs(model.policy.__dict__.get("forward"), spy, "the policy's own forward is put back after each rollout")
        self.assertGreater(len(seen), 64, "both rollouts went through it")
        changed = any(not torch.equal(a, b) for a, b in zip(before, model.policy.parameters()))
        self.assertTrue(changed, "the PPO update still trains the weights")
        self.assertFalse(any(p.is_inference() for p in model.policy.parameters()), "no parameter became an inference tensor")


if __name__ == "__main__":
    unittest.main()
