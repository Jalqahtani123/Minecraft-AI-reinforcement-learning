import tempfile
import unittest
from pathlib import Path

try:
    import torch
    from torch.distributions import kl_divergence
    HAVE_RL = True
except ImportError:
    HAVE_RL = False

from rl import skills
from rl.config import load_settings

if HAVE_RL:
    from rl.brains import FROZEN_DIR, SNAPSHOT_META, SNAPSHOT_POLICY, BrainStore, fresh_model
    from rl.frozen import FrozenGuard, clone_policy


def kl_to(ref_policy, model, obs):
    with torch.no_grad():
        a, b = ref_policy.get_distribution(obs).distribution, model.policy.get_distribution(obs).distribution
        return float(sum(kl_divergence(x, y).mean() for x, y in zip(a, b)))


def drift(model, obs, steps=60):
    """Stand-in for training on other rewards: pushes every head toward action 0 on these states."""
    opt = model.policy.optimizer  # the same optimizer (and learning rate) the preservation steps use
    for group in opt.param_groups:
        group["lr"] = 1e-3
    for _ in range(steps):
        dist = model.policy.get_distribution(obs).distribution
        loss = -sum(d.log_prob(torch.zeros(obs.shape[0], dtype=torch.long)).mean() for d in dist)
        opt.zero_grad()
        loss.backward()
        opt.step()


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class FreezeTests(unittest.TestCase):
    def setUp(self):
        torch.manual_seed(0)
        self.tmp = tempfile.TemporaryDirectory()
        self.store = BrainStore(self.tmp.name)
        self.settings = load_settings()
        self.model = fresh_model(self.settings, seed=3)
        self.obs = torch.randn(8, self.model.observation_space.shape[0])
        self.model.rollout_buffer.observations[:] = self.obs.numpy().reshape(self.model.rollout_buffer.observations.shape)
        self.store.save(self.model, "b")  # the "trained" skill lives in this brain
        self.manifests = skills.discover()

    def tearDown(self):
        self.tmp.cleanup()

    def _guard(self, modes):
        sk = skills.SkillSet(modes=modes)
        return sk, FrozenGuard(self.store, lambda: "b", lambda: sk, coef=1.0, steps=50, batch_size=8)

    def test_freeze_creates_snapshot_keeps_skill_in_rollouts_and_resists_overwriting(self):
        modes = {sid: "active" for sid in self.manifests}
        modes["windburst"] = "frozen"
        self.store.set_skill_mode("b", "windburst", "frozen", self.manifests)
        folder = Path(self.tmp.name) / "b" / FROZEN_DIR / "windburst"
        self.assertTrue((folder / SNAPSHOT_POLICY).is_file() and (folder / SNAPSHOT_META).is_file())
        self.assertEqual(self.store.read_meta("b")["skill_modes"]["windburst"], "frozen")

        sk, guard = self._guard(modes)
        self.assertIn("windburst", sk.enabled)  # still executes in rollouts ...
        self.assertNotIn("wind_charge", sk.blocked_items)  # ... its item action is not masked
        self.assertIn("wind_charge_play_bonus", sk.blocked_rewards)  # ... but its rewards can no longer reshape it
        guard.sync(self.model)  # live snapshot replaces the provisional disk copy
        self.assertFalse(self.store.skill_snapshot("b", "windburst")["provisional"])

        ref = clone_policy(self.model)
        free = fresh_model(self.settings, seed=9)
        free.policy.load_state_dict(self.model.policy.state_dict())
        drift(free, self.obs)
        for _ in range(6):  # "other training" interleaved with the guard's preservation steps
            drift(self.model, self.obs, steps=10)
            guard.preserve(self.model)
        kl_free, kl_guarded = kl_to(ref, free, self.obs), kl_to(ref, self.model, self.obs)
        self.assertGreater(kl_free, 0.5)
        self.assertLess(kl_guarded, kl_free / 3, "the frozen skill's behaviour must survive the new training")
        for k, v in self.store.read_frozen_policy("b", "windburst").items():  # the snapshot itself is never modified
            self.assertTrue(torch.equal(v, ref.state_dict()[k].cpu()))

    def test_unfreezing_lets_new_rewards_retrain_the_skill(self):
        self.store.set_skill_mode("b", "windburst", "frozen", self.manifests)
        modes = {sid: "active" for sid in self.manifests}
        sk, guard = self._guard({**modes, "windburst": "frozen"})
        self.assertIsNotNone(guard.preserve(self.model))
        self.store.set_skill_mode("b", "windburst", "active", self.manifests)
        sk.modes["windburst"] = "active"
        sk._derive()
        self.assertEqual(sk.frozen, [])
        self.assertIsNone(guard.preserve(self.model), "no preservation once the skill is unlocked")
        self.assertNotIn("wind_charge_play_bonus", sk.blocked_rewards)  # its rewards are paid again
        ref = clone_policy(self.model)
        drift(self.model, self.obs)
        self.assertGreater(kl_to(ref, self.model, self.obs), 0.5, "an active skill changes freely")
        self.assertTrue(self.store.skill_snapshot("b", "windburst"), "unlocking keeps the saved snapshot")

    def test_off_keeps_snapshot_and_reset_removes_it(self):
        self.store.set_skill_mode("b", "windburst", "frozen", self.manifests)
        self.store.set_skill_mode("b", "windburst", "off", self.manifests)
        self.assertTrue(self.store.skill_snapshot("b", "windburst"))
        sk = skills.SkillSet(modes={**{s: "active" for s in self.manifests}, "windburst": "off"})
        self.assertIn("wind_charge", sk.blocked_items)
        self.store.set_skill_mode("b", "windburst", "frozen", self.manifests)  # back to frozen: same snapshot restored
        self.assertTrue(self.store.skill_snapshot("b", "windburst"))
        self.assertTrue(self.store.reset_skill("b", "windburst"))
        self.assertIsNone(self.store.skill_snapshot("b", "windburst"))
        self.assertFalse(self.store.reset_skill("b", "windburst"))

    def test_snapshots_travel_with_rename_and_duplicate(self):
        self.store.set_skill_mode("b", "windburst", "frozen", self.manifests)
        copy_name = self.store.duplicate("b", "b2")
        self.assertTrue(self.store.skill_snapshot(copy_name, "windburst"))
        self.store.rename("b", "b3")
        self.assertTrue(self.store.skill_snapshot("b3", "windburst"))


if __name__ == "__main__":
    unittest.main()
