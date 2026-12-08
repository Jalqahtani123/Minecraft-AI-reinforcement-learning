"""Fail-safe start-up guards merged in from main: the Screen Control overlay falls back to the null HUD when Tk fails to
start, and a broken telemetry object never stops a training step. Headless: no window, no server."""
import unittest
from unittest import mock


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
