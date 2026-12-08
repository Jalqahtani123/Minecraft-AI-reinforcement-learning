"""PPO entropy floor (rl.min_ent_coef), the PyTorch CPU thread cap (rl.cpu_threads) + matmul precision, and the fail-safe
telemetry / Screen Control overlay start-up. Headless: no window, no server."""
import unittest
from types import SimpleNamespace
from unittest import mock

from rl.config import CONFIG_DIR, read_json

SHIPPED = read_json(CONFIG_DIR / "settings.default.json")

try:
    import torch  # noqa: F401
    from stable_baselines3 import PPO  # noqa: F401
    HAVE_RL = True
except ImportError:
    HAVE_RL = False


class Defaults(unittest.TestCase):
    def test_shipped_rl_section(self):
        self.assertEqual(SHIPPED["rl"], {"min_ent_coef": 0.008, "cpu_threads": 4})


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class EntropyFloor(unittest.TestCase):
    def _session(self, elo, ent_coef=0.01, anneal=True, floor=0.008):
        from rl.train import Session

        sess = Session.__new__(Session)
        sess.settings = {"training": {**SHIPPED["training"], "ent_anneal": anneal}, "rl": {"min_ent_coef": floor}}
        sess.stats = SimpleNamespace(elo=elo)
        sess.model = SimpleNamespace(ent_coef=ent_coef)
        return sess

    def test_min_ent_coef_of(self):
        from rl.train import min_ent_coef_of

        self.assertEqual(min_ent_coef_of(SHIPPED), 0.008)
        self.assertEqual(min_ent_coef_of({}), 0.008, "missing: the default floor")
        self.assertEqual(min_ent_coef_of({"rl": {"min_ent_coef": "x"}}), 0.008, "broken: the default floor")
        self.assertEqual(min_ent_coef_of({"rl": {"min_ent_coef": 5}}), 0.1, "clamped")
        self.assertEqual(min_ent_coef_of({"rl": {"min_ent_coef": -1}}), 0.0)

    def test_a_4000_elo_brain_never_drops_below_the_floor(self):
        for elo in (2500, 3000, 3116, 4000, 5200):
            sess = self._session(elo)
            sess.anneal_entropy()
            self.assertGreaterEqual(sess.model.ent_coef, 0.008, f"Elo {elo}")
        sess = self._session(800)
        sess.anneal_entropy()
        self.assertEqual(sess.model.ent_coef, 0.01, "above the floor the schedule decides")

    def test_floor_also_holds_without_the_schedule(self):
        sess = self._session(4000, ent_coef=0.001, anneal=False)
        sess.anneal_entropy()
        self.assertEqual(sess.model.ent_coef, 0.008)

    def test_fresh_model_starts_at_or_above_the_floor(self):
        import inspect

        from rl import train

        self.assertIn("max(float(t[\"ent_coef\"]), min_ent_coef_of(settings))", inspect.getsource(train._fresh_model))


@unittest.skipUnless(HAVE_RL, "PyTorch not installed")
class TorchRuntime(unittest.TestCase):
    def test_cpu_threads_of(self):
        from rl.device import cpu_threads_of

        self.assertEqual(cpu_threads_of(SHIPPED), 4)
        self.assertEqual(cpu_threads_of({}), 4)
        self.assertEqual(cpu_threads_of({"rl": {"cpu_threads": "many"}}), 4)
        self.assertEqual(cpu_threads_of({"rl": {"cpu_threads": 0}}), 1)
        self.assertEqual(cpu_threads_of({"rl": {"cpu_threads": 999}}), 64)

    def test_tune_torch_caps_threads_and_sets_matmul_precision(self):
        import torch

        from rl.device import tune_torch

        before = torch.get_num_threads()
        try:
            out = tune_torch({"rl": {"cpu_threads": 2}})
            self.assertEqual(out["threads"], 2)
            self.assertEqual(torch.get_num_threads(), 2)
            self.assertEqual(out["matmul_precision"], "high")
            self.assertEqual(torch.get_float32_matmul_precision(), "high")
        finally:
            torch.set_num_threads(before)

    def test_tune_torch_never_raises(self):
        import torch

        from rl.device import tune_torch

        with mock.patch.object(torch, "set_num_threads", side_effect=RuntimeError("refused")), \
                mock.patch.object(torch, "set_float32_matmul_precision", side_effect=AttributeError("old torch")):
            out = tune_torch({"rl": {"cpu_threads": 3}})
        self.assertIsNone(out["matmul_precision"])

    def test_every_entry_point_device_lookup_applies_it(self):
        import inspect

        from rl import device

        self.assertIn("tune_torch(settings)", inspect.getsource(device.get_device))


class FailSafe(unittest.TestCase):
    def test_overlay_start_up_errors_fall_back_to_the_null_hud(self):
        from rl import overlay

        env = {"DISPLAY": ":0"}
        with mock.patch.object(overlay, "ScreenOverlay", side_effect=RuntimeError("Tk exploded")):
            hud = overlay.make_overlay({"screen": {"overlay": {"enabled": True}}}, env=env, platform="linux", tk_module=object())
        self.assertIsInstance(hud, overlay.NullOverlay)
        self.assertIn("RuntimeError", hud.reason)

    def test_env_survives_a_broken_stats_object(self):
        import inspect

        from rl import env

        src = inspect.getsource(env.ArenaVecEnv.step_wait)
        self.assertIn("except Exception", src.split("record_tick", 1)[1][:200], "a telemetry error never stops a training step")


if __name__ == "__main__":
    unittest.main()
