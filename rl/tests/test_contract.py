"""The network contract a trained brain (e.g. models/default_brain/, thousands of Elo in) depends on.

New features (rewards, archetypes, league, gauntlet, telemetry) live AROUND the policy: they must never change the observation
size, the action heads or the hidden layers, or a saved weights.pt would stop loading ("size mismatch" / "Missing key(s)").
These tests pin the exact tensor layout of the shipped defaults and check that a save keeps every metadata key it does not own.
"""
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

try:
    import torch  # noqa: F401
    from stable_baselines3 import PPO  # noqa: F401
    HAVE_RL = True
except ImportError:
    HAVE_RL = False

from rl.brains import META, WEIGHTS, BrainStore, append_history, compat_report, contract_of
from rl.config import CONFIG_DIR, load_settings, read_json

# models/<brain>/weights.pt policy_state_dict of every brain this project has trained: 43 x 4 = 172 inputs,
# MultiDiscrete [3,3,2,2,2,9,7,2,10] = 40 logits, pi / vf [256, 256].
PINNED = {
    "mlp_extractor.policy_net.0.weight": [256, 172],
    "mlp_extractor.policy_net.0.bias": [256],
    "mlp_extractor.policy_net.2.weight": [256, 256],
    "mlp_extractor.policy_net.2.bias": [256],
    "mlp_extractor.value_net.0.weight": [256, 172],
    "mlp_extractor.value_net.0.bias": [256],
    "mlp_extractor.value_net.2.weight": [256, 256],
    "mlp_extractor.value_net.2.bias": [256],
    "action_net.weight": [40, 256],
    "action_net.bias": [40],
    "value_net.weight": [1, 256],
    "value_net.bias": [1],
}
CONTRACT = {"obs_shape": [172], "action_dims": [3, 3, 2, 2, 2, 9, 7, 2, 10], "net_arch": {"pi": [256, 256], "vf": [256, 256]}}


class ContractTests(unittest.TestCase):
    def test_shipped_defaults_build_the_pinned_contract(self):
        defaults = read_json(CONFIG_DIR / "settings.default.json")
        self.assertEqual(contract_of(defaults), CONTRACT)
        self.assertEqual(defaults["env"]["obs_dim"], 43)
        self.assertEqual(defaults["env"]["frame_stack"], 4)
        self.assertEqual(defaults["env"]["yaw_bins_deg"], [-30, -12, -5, -1.5, 0, 1.5, 5, 12, 30])
        self.assertEqual(defaults["env"]["pitch_bins_deg"], [-12, -4, -1, 0, 1, 4, 12])

    def test_compat_report_is_pure_and_names_every_problem(self):
        class T:
            def __init__(self, *shape):
                self.shape = shape

        good = {"policy_state_dict": {k: T(*v) for k, v in PINNED.items()}}
        meta = {"shape_signature": {"obs_shape": [172], "action_dims": CONTRACT["action_dims"]}}
        self.assertTrue(compat_report(good, meta, PINNED, CONTRACT)["ok"])
        bad = {"policy_state_dict": {**{k: T(*v) for k, v in PINNED.items() if k != "value_net.bias"},
                                     "action_net.weight": T(41, 256), "extra.head": T(3)}}
        rep = compat_report(bad, {"shape_signature": {"obs_shape": [176]}}, PINNED, CONTRACT)
        self.assertFalse(rep["ok"])
        self.assertEqual(rep["missing"], ["value_net.bias"])
        self.assertEqual(rep["unexpected"], ["extra.head"])
        self.assertEqual(rep["mismatched"], {"action_net.weight": [[41, 256], [40, 256]]})
        self.assertEqual(rep["signature"], ["obs_shape"])

    def test_history_is_capped_and_never_mutates_the_input(self):
        old = [{"elo": i} for i in range(5)]
        out = append_history(old, {"elo": 99}, limit=3)
        self.assertEqual(out, [{"elo": 3}, {"elo": 4}, {"elo": 99}])
        self.assertEqual(len(old), 5)
        self.assertEqual(append_history("garbage", {"a": 1}), [{"a": 1}])


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class LiveContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from rl.brains import fresh_model

        cls.settings = load_settings()
        cls.model = fresh_model(cls.settings, seed=3)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = BrainStore(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_fresh_model_matches_the_pinned_tensors(self):
        shapes = {k: list(v.shape) for k, v in self.model.policy.state_dict().items()}
        self.assertEqual(shapes, PINNED)

    def test_inspect_proves_a_strict_load_and_never_writes_the_brain(self):
        from rl.brains import inspect_report

        self.store.save(self.model, "veteran", elo=3116.0, stage="team_selfplay")
        file = Path(self.tmp.name) / "veteran" / WEIGHTS
        before = (hashlib.sha256(file.read_bytes()).hexdigest(), file.stat().st_mtime_ns)
        lines = []
        rep = inspect_report(self.store, "veteran", self.settings, out=lines.append)
        self.assertTrue(rep["ok"] and rep["strict_load"] and rep["unchanged"])
        self.assertEqual((rep["missing"], rep["unexpected"], rep["mismatched"]), ([], [], {}))
        self.assertEqual(rep["elo"], 3116.0)
        self.assertEqual((hashlib.sha256(file.read_bytes()).hexdigest(), file.stat().st_mtime_ns), before)
        self.assertIn("COMPATIBLE", lines[-1])

    def test_save_keeps_every_metadata_key_it_does_not_own(self):
        folder = self.store.save(self.model, "keeper", elo=3000)
        meta = json.loads((folder / META).read_text())
        meta["gauntlet_history"] = [{"tier": "S", "win_pct": 82.0}]
        meta["note"] = "my best brain"
        (folder / META).write_text(json.dumps(meta))
        self.store.save(self.model, "keeper", elo=3010, history={"elo": 3010, "win_pct": 61.0})
        meta = json.loads((folder / META).read_text())
        self.assertEqual(meta["gauntlet_history"], [{"tier": "S", "win_pct": 82.0}])
        self.assertEqual(meta["note"], "my best brain")
        self.assertEqual(meta["elo"], 3010)
        self.assertEqual([(h["elo"], h["win_pct"]) for h in meta["training_history"]], [(3010, 61.0)])
        self.store.record_gauntlet("keeper", {"tier": "A", "win_pct": 70.0})
        meta = json.loads((folder / META).read_text())
        self.assertEqual([g["tier"] for g in meta["gauntlet_history"]], ["S", "A"])
        self.assertEqual(meta["note"], "my best brain")

    def test_saves_leave_no_temp_files_and_clones_are_atomic(self):
        self.store.save(self.model, "src", elo=2500)
        self.store.save(self.model, "src", elo=2501)
        clone = self.store.duplicate("src", "src_pro")
        self.assertEqual(clone, "src_pro")
        self.assertEqual(self.store.read_meta("src_pro")["cloned_from"], "src")
        leftovers = [p.name for p in Path(self.tmp.name).rglob("*") if p.name.endswith(".tmp") or "cloning" in p.name]
        self.assertEqual(leftovers, [])
        self.assertEqual(list(Path(self.tmp.name).rglob("*.zip")), [])


if __name__ == "__main__":
    unittest.main()
