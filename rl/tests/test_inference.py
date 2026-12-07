"""Section 4: deterministic inference (argmax, or T = 0.05 sampling), Screen Control profiles, the Esc kill switch and the HUD
hearts parser."""
import copy
import unittest

import numpy as np

try:
    import torch
    from stable_baselines3 import PPO  # noqa: F401
    HAVE_RL = True
except ImportError:
    HAVE_RL = False

from rl.keybinds import build_keymap
from rl.screen_control import PROFILES, ScreenController
from rl.screen_vision import gui_scale_for, parse_hearts
from rl.tests.test_keybinds import Backend, settings


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class Deterministic(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from rl.brains import fresh_model

        cls.settings = settings()
        cls.model = fresh_model(cls.settings, seed=4)
        cls.obs = np.random.default_rng(0).normal(size=(16, 172)).astype(np.float32)

    def test_argmax_is_repeatable_and_equals_sb3_deterministic(self):
        from rl.inference import act

        a = act(self.model.policy, self.obs)
        b = act(self.model.policy, self.obs)
        ref, _ = self.model.policy.predict(self.obs, deterministic=True)
        np.testing.assert_array_equal(a, b)
        np.testing.assert_array_equal(a, ref)
        self.assertEqual(a.shape, (16, 9))

    def test_low_temperature_picks_the_clear_favourite_and_stays_in_range(self):
        from rl.inference import act

        policy = copy.deepcopy(self.model.policy)
        with torch.no_grad():
            policy.action_net.bias[0:3] = torch.tensor([0.0, 2.0, 0.0])  # head 0 (W / S): forward is clearly best
        a = act(policy, self.obs, True, 0.05)
        self.assertTrue((a[:, 0] == 1).mean() > 0.95)
        dims = self.settings["env"]["action_dims"]
        for h, d in enumerate(dims):
            self.assertTrue(((a[:, h] >= 0) & (a[:, h] < d)).all())

    def test_temperature_setting_is_clamped(self):
        from rl.inference import temperature_of

        self.assertEqual(temperature_of({}), 0.0)
        self.assertEqual(temperature_of({"inference": {"temperature": 0.05}}), 0.05)
        self.assertEqual(temperature_of({"inference": {"temperature": 9}}), 0.5)
        self.assertEqual(temperature_of({"inference": {"temperature": -1}}), 0.0)


class EscBackend(Backend):
    def __init__(self, esc=(), **kw):
        super().__init__(**kw)
        self.esc = list(esc)

    def escape_pressed(self):
        return bool(self.esc.pop(0)) if self.esc else False


class Profiles(unittest.TestCase):
    def make(self, backend, profile="tournament"):
        s = settings()
        s["screen"] = {**s.get("screen", {}), "profile": profile}
        km = build_keymap()
        km.update(found=False, path=None)
        return ScreenController(s, backend, clock=lambda: 1000.0, countdown_s=0, keymap=km)

    def test_tournament_is_one_tick_and_snappy(self):
        c = self.make(Backend())
        self.assertEqual(c.profile, "tournament")
        self.assertEqual(c.input_delay_s(), 0.0)
        self.assertEqual(c.reaction_ms(), "50")
        self.assertEqual(c.jitter, 0.0)
        self.assertEqual(c.accel, c.base_accel)

    def test_human_adds_15_to_35_ms_and_a_softer_mouse(self):
        c = self.make(Backend(), "human")
        delays = [c.input_delay_s() for _ in range(200)]
        self.assertTrue(all(0.015 <= d <= 0.035 for d in delays))
        self.assertEqual(c.reaction_ms(), "65-85")
        self.assertLessEqual(c.accel, 0.55)
        self.assertGreater(c.jitter, 0)
        self.assertEqual(c.set_profile("bogus"), "tournament", "unknown profile: the safe default")
        self.assertEqual(set(PROFILES), {"tournament", "human"})

    def test_mouse_moves_stay_whole_counts(self):
        b = Backend()
        c = self.make(b, "human")
        c.start()
        for _ in range(20):
            c.apply([0, 0, 0, 0, 0, 8, 6, 0, 0])
        moves = [e for e in b.events if e[0] == "move"]
        self.assertTrue(moves)
        self.assertTrue(all(isinstance(e[1], int) and isinstance(e[2], int) for e in moves))

    def test_esc_releases_everything_and_stops_control(self):
        b = EscBackend(esc=[False, True])
        c = self.make(b)
        c.start()
        c.apply([1, 1, 1, 1, 0, 4, 3, 1, 0])  # W + A + jump + sprint + shield
        self.assertTrue(c.held)
        self.assertIsNone(c.poll_hotkey())
        self.assertEqual(c.poll_hotkey(), "escaped")
        self.assertFalse(c.active)
        self.assertEqual(c.held, set())
        self.assertFalse(c.right_down)
        downs = {e[1] for e in b.events if e[0] in ("key", "mouse") and e[2]}
        ups = {e[1] for e in b.events if e[0] in ("key", "mouse") and not e[2]}
        self.assertTrue(downs <= ups, "every pressed input was released")
        before = len(b.events)
        c.apply([1, 0, 0, 0, 0, 4, 3, 0, 0])
        self.assertEqual(len(b.events), before, "nothing is pressed after Esc until F8 / F9")
        b.esc = [True]
        self.assertIsNone(c.poll_hotkey(), "Esc while not in control does nothing")


def hud_frame(w, h, hp, scale=None):
    """A dark BGR frame with the vanilla hearts row drawn at the given GUI scale: `hp` half-hearts filled red."""
    f = np.full((h, w, 3), 40, dtype=np.uint8)
    s = scale or gui_scale_for(w, h)
    left, top = (w // s) // 2 - 91, h // s - 39
    for i in range(10):
        x0, y0 = (left + 8 * i) * s, top * s
        f[y0:y0 + 9 * s, x0:x0 + 9 * s] = (10, 10, 10)  # outline / empty container
        filled = max(0, min(2, hp - 2 * i))
        if filled:
            x1 = x0 + s + (7 * s if filled == 2 else 3 * s + s // 2)
            f[y0 + s:y0 + 8 * s, x0 + s:x1] = (30, 30, 220)  # BGR red
    return f


class Hearts(unittest.TestCase):
    def test_gui_scale(self):
        self.assertEqual(gui_scale_for(1920, 1080), 4)
        self.assertEqual(gui_scale_for(1280, 720), 3)
        self.assertEqual(gui_scale_for(854, 480), 2)
        self.assertEqual(gui_scale_for(1920, 1080, 2), 2, "options.txt guiScale")
        self.assertEqual(gui_scale_for(854, 480, 6), 2, "never above what fits")

    def test_reads_full_and_half_hearts(self):
        for (w, h) in ((1920, 1080), (1280, 720), (854, 480)):
            for hp in (20, 15, 8, 1):
                self.assertEqual(parse_hearts(hud_frame(w, h, hp)), hp, f"{w}x{h} hp {hp}")

    def test_no_hearts_on_screen_is_unknown(self):
        self.assertIsNone(parse_hearts(np.full((720, 1280, 3), 40, dtype=np.uint8)))
        self.assertIsNone(parse_hearts(None))
        self.assertIsNone(parse_hearts(np.zeros((20, 20, 3), dtype=np.uint8)))

    def test_options_gui_scale_is_read(self):
        from rl.keybinds import build_keymap as bk

        self.assertEqual(bk({"guiScale": "3"})["gui_scale"], 3)
        self.assertEqual(bk({})["gui_scale"], 0)


if __name__ == "__main__":
    unittest.main()
