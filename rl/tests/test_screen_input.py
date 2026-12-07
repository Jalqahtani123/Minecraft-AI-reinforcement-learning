"""Windows SendInput payloads (relative mouse look), focus warnings, Test Move and the 0-step brain warning."""
import unittest

from rl.keybinds import EXT, build_keymap
from rl.screen_control import (MOUSEEVENTF_MOVE, TEST_STEPS, UNTRAINED_WARNING, ScreenController, key_payload,
                               mouse_move_payload, untrained_warning)
from rl.tests.test_keybinds import Backend, settings


class Payloads(unittest.TestCase):
    def test_mouse_look_is_a_relative_move_never_absolute(self):
        p = mouse_move_payload(-12, 7)
        self.assertEqual((p["dx"], p["dy"]), (-12, 7))
        self.assertEqual(p["dwFlags"], MOUSEEVENTF_MOVE)
        self.assertEqual(p["dwFlags"] & 0x8000, 0, "MOUSEEVENTF_ABSOLUTE must not be set")
        self.assertEqual(p["dwFlags"] & 0x4000, 0, "no virtual-desktop absolute mapping either")
        self.assertEqual(mouse_move_payload(10 ** 12, -10 ** 12)["dx"], 2 ** 31 - 1)

    def test_key_payload_uses_scan_codes_and_the_extended_flag(self):
        down, up = key_payload(0x11, True), key_payload(0x11, False)
        self.assertEqual((down["wVk"], down["wScan"], down["dwFlags"]), (0, 0x11, 0x0008))
        self.assertEqual(up["dwFlags"], 0x0008 | 0x0002)
        arrow = key_payload(EXT | 0x48, True)
        self.assertEqual((arrow["wScan"], arrow["dwFlags"]), (0x48, 0x0008 | 0x0001))

    def test_windows_backend_has_no_cursor_warping(self):
        import inspect
        import rl.screen_control as sc
        code = "\n".join(l for l in inspect.getsource(sc).splitlines() if not l.lstrip().startswith(("#", '"""')))
        for banned in ("SetCursorPos", "pyautogui", ".moveTo("):
            self.assertNotIn(banned, code)


class Untrained(unittest.TestCase):
    def test_zero_step_brain_warns(self):
        self.assertEqual(untrained_warning({"total_steps": 0}), UNTRAINED_WARNING)
        self.assertEqual(untrained_warning({}), UNTRAINED_WARNING)
        self.assertEqual(untrained_warning(None), UNTRAINED_WARNING)
        self.assertIn("pick Training on the dashboard", UNTRAINED_WARNING)
        self.assertIn("0 training steps", UNTRAINED_WARNING)
        self.assertIsNone(untrained_warning({"total_steps": 2500}))


class Focus(unittest.TestCase):
    def make(self, backend):
        km = build_keymap()
        km.update(found=False, path=None)
        return ScreenController(settings(), backend, clock=lambda: 1000.0, countdown_s=0, keymap=km)

    def test_unfocused_window_warns_once_and_presses_nothing(self):
        b = Backend(title="Discord")
        c = self.make(b)
        c.apply([1, 0, 0, 0, 1, 0, 0, 0, 0])
        self.assertEqual(b.events, [])
        self.assertEqual(c.status(), "Focus Minecraft (unpaused) to begin")
        w = c.take_warning()
        self.assertIn("Discord", w)
        self.assertIsNone(c.take_warning(), "announced once")
        b.title = "Minecraft 1.21.11"
        c.apply([1, 0, 0, 0, 0, 0, 0, 0, 0])
        self.assertIsNone(c.warning)

    def test_title_must_start_with_minecraft_and_the_cursor_must_be_locked(self):
        b = Backend(title="Notes about Minecraft - Chrome")
        b.locked = True
        b.cursor_locked = lambda: b.locked
        c = self.make(b)
        c.apply([1, 0, 0, 0, 0, 0, 0, 0, 0])
        self.assertEqual(b.events, [], "a title that merely contains Minecraft is not the game")
        b.title = "Minecraft 1.21.11 - Singleplayer"
        b.locked = False  # Esc menu / inventory: cursor visible
        c.apply([1, 0, 0, 0, 0, 0, 0, 0, 0])
        self.assertEqual(b.events, [])
        self.assertIn("Focus Minecraft (unpaused) to begin", c.status())
        self.assertIn("Raw Input: OFF", c.take_warning())
        b.locked = True
        c.apply([1, 0, 0, 0, 0, 0, 0, 0, 0])
        self.assertTrue(any(e[0] == "key" and e[2] for e in b.events), "unpaused: input flows")

    def test_idle_reason_is_reported_instead_of_a_silent_in_control(self):
        c = self.make(Backend())
        c.apply(None, "no opponent player in range")
        self.assertIn("no opponent", c.status())

    def test_blocked_input_is_reported(self):
        b = Backend()
        b.failures = 0
        c = self.make(b)
        b.failures = 3
        c.apply([0] * 9)
        self.assertIn("SendInput failed", c.warning)


class TestMove(unittest.TestCase):
    def make(self, backend):
        km = build_keymap()
        km.update(found=False, path=None)
        return ScreenController(settings(), backend, clock=lambda: 1000.0, countdown_s=0, keymap=km, active=False)

    def test_nudges_the_camera_right_and_back_and_taps_jump(self):
        b = Backend()
        c = self.make(b)
        ok, msg = c.self_test(sleep=lambda s: None)
        self.assertTrue(ok, msg)
        moves = [e for e in b.events if e[0] == "move"]
        self.assertEqual(len(moves), TEST_STEPS * 2)
        self.assertGreater(sum(m[1] for m in moves[:TEST_STEPS]), 0, "turns right first")
        self.assertEqual(sum(m[1] for m in moves), 0, "and returns exactly to where it started")
        self.assertTrue(all(m[2] == 0 for m in moves), "no vertical drift")
        self.assertIn(("key", 0x39, True), b.events)
        self.assertEqual(b.events[-1][:3], ("key", 0x39, False), "jump is always released")
        self.assertFalse(c.active, "standby stays standby")

    def test_refuses_when_minecraft_is_not_focused(self):
        t = [0.0]
        b = Backend(title="Chrome")
        km = build_keymap()
        km.update(found=False, path=None)
        c = ScreenController(settings(), b, clock=lambda: t[0], countdown_s=0, keymap=km)
        ok, msg = c.self_test(sleep=lambda s: t.__setitem__(0, t[0] + 1), wait_s=3)
        self.assertFalse(ok)
        self.assertIn("not focused", msg)
        self.assertEqual(b.events, [])

    def test_reports_windows_refusing_input(self):
        class Blocked(Backend):
            failures = 0

            def move(self, dx, dy):
                self.failures += 1
        ok, msg = self.make(Blocked()).self_test(sleep=lambda s: None)
        self.assertFalse(ok)
        self.assertIn("privilege", msg)


class MalformedActions(unittest.TestCase):
    """Regression: a short / NaN / out-of-range policy action raised IndexError / ValueError and ended Screen Control."""

    def make(self):
        km = build_keymap()
        km.update(found=False, path=None)
        b = Backend()
        return b, ScreenController(settings(), b, clock=lambda: 1000.0, countdown_s=0, keymap=km, active=True)

    def test_bad_actions_release_everything_instead_of_raising(self):
        b, c = self.make()
        c.apply([1, 0, 0, 0, 0, 0, 0, 0, 0])
        self.assertTrue(any(e[0] == "key" and e[2] for e in b.events))
        for bad in ([1, 0], [], [float("nan")] * 9, [float("inf")] * 9, "abc", 5, [[1]] * 9):
            c.apply(bad)
            self.assertFalse(c.held, repr(bad))

    def test_out_of_range_camera_bins_are_clamped(self):
        b, c = self.make()
        c.apply([0, 0, 0, 0, 0, 999, -999, 0, 0])
        c.apply([0, 0, 0, 0, 0, 999, 999, 0, 0])
        self.assertTrue(all(isinstance(e[1], int) for e in b.events if e[0] == "move"))

    def test_non_finite_mouse_deltas_become_zero(self):
        p = mouse_move_payload(float("nan"), float("inf"))
        self.assertEqual((p["dx"], p["dy"]), (0, 0))
        self.assertEqual(mouse_move_payload(3.9, -4.2)["dx"], 3)


class TitleAndInstantStart(unittest.TestCase):
    def make(self, backend, countdown=4):
        km = build_keymap()
        km.update(found=False, path=None)
        return ScreenController(settings(), backend, clock=lambda: 1000.0, countdown_s=countdown, keymap=km, active=False)

    def test_titles_starting_with_minecraft_match_including_the_asterisk(self):
        from rl.screen_vision import title_matches
        for t in ("Minecraft 1.21.11", "Minecraft* 1.21.11 - Singleplayer", "minecraft* 1.21.11", "*Minecraft 1.21.11", "Minecraft 1.8.9"):
            self.assertTrue(title_matches(t), t)
        for t in ("Notes about Minecraft", "Discord", "", None, "My Minecraft* guide"):
            self.assertFalse(title_matches(t), t)
        self.assertTrue(self.make(Backend(title="Minecraft* 1.21.11 - Singleplayer")).in_minecraft())

    def test_f8_f9_while_minecraft_is_focused_starts_with_no_countdown(self):
        b = Backend(title="Minecraft* 1.21.11 - Singleplayer")
        presses = [True]
        b.hotkey_pressed = lambda: presses.pop(0) if presses else False
        c = self.make(b, countdown=4)  # an old config/settings.json may still say 4 s
        self.assertEqual(c.poll_hotkey(), "started")
        self.assertEqual(c.countdown_left(), 0)
        self.assertEqual(c.status(), "in control")
        c.apply([1, 0, 0, 0, 0, 0, 0, 0, 0])
        self.assertTrue(any(e[0] == "key" and e[2] for e in b.events), "input flows on the very first tick")

    def test_the_countdown_only_runs_when_started_from_the_dashboard_with_minecraft_unfocused(self):
        b = Backend(title="Google Chrome")
        c = self.make(b, countdown=4)
        c.start()  # dashboard button
        self.assertEqual(c.countdown_left(), 4)
        self.assertIn("starting in 4s", c.status())
        c.apply([1, 0, 0, 0, 0, 0, 0, 0, 0])
        self.assertEqual(b.events, [], "nothing is pressed during the countdown")
        b2 = Backend(title="Minecraft* 1.21.11 - Singleplayer")
        c2 = self.make(b2, countdown=4)
        c2.start()  # dashboard button while the game is already in front
        self.assertEqual(c2.countdown_left(), 0)

class Hotkeys(unittest.TestCase):
    def windows_input(self, down):
        """A WindowsInput whose GetAsyncKeyState reports the virtual keys in `down` (no real Windows needed)."""
        from rl.screen_control import VK_F8, VK_F9, WindowsInput
        self.assertEqual((VK_F8, VK_F9), (0x77, 0x78))
        w = WindowsInput.__new__(WindowsInput)

        class U:
            polled = []

            def GetAsyncKeyState(self, vk):
                U.polled.append(vk)
                return 0x8001 if vk in down else 0

        w.user32 = U()
        return w, U

    def test_f8_and_f9_are_both_polled_globally(self):
        w, U = self.windows_input({0x78})
        self.assertTrue(w.hotkey_pressed(), "F9 alone toggles")
        self.assertEqual(sorted(U.polled), [0x77, 0x78], "both keys read every poll, so neither stays latched")
        self.assertTrue(self.windows_input({0x77})[0].hotkey_pressed())
        self.assertFalse(self.windows_input(set())[0].hotkey_pressed())
        self.assertTrue(self.windows_input({0x77})[0].f8_pressed(), "old name still works")

    def test_either_key_starts_and_stops_and_releases_everything(self):
        for key in ("F8", "F9"):
            b = Backend()
            presses = [True, False, True]
            b.hotkey_pressed = lambda: presses.pop(0) if presses else False
            km = build_keymap()
            km.update(found=False, path=None)
            c = ScreenController(settings(), b, clock=lambda: 1000.0, countdown_s=0, keymap=km, active=False)
            self.assertEqual(c.poll_hotkey(), "started", key)
            c.apply([1, 0, 0, 0, 1, 0, 0, 0, 0])
            self.assertTrue(any(e[0] == "key" and e[2] for e in b.events))
            self.assertIsNone(c.poll_hotkey())
            self.assertEqual(c.poll_hotkey(), "stopped", key)
            self.assertFalse(c.active)
            self.assertFalse(c.held, "every held key was released")


if __name__ == "__main__":
    unittest.main()
