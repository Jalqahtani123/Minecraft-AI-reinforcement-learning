"""Section 6: the always-on-top Screen Control mini HUD (rl/overlay.py). Headless-safe: the real Tk is never opened; a stub Tk
module stands in for the drawing test."""
import time
import unittest
from types import SimpleNamespace

from rl.config import CONFIG_DIR, read_json
from rl.overlay import (AMBER, CORNERS, GREEN, SIZE, NullOverlay, ScreenOverlay, headless_reason, make_overlay, overlay_cfg,
                        overlay_state, placement)

SHIPPED = read_json(CONFIG_DIR / "settings.default.json")


def screen(active=True, found=True, since=1.0, cd=0.625):
    now = 100.0
    return SimpleNamespace(active=active, cooldown_s=cd, clock=lambda: now, last_click=now - since,
                           pipeline=SimpleNamespace(detection=object() if found else None))


class State(unittest.TestCase):
    def test_active_locked_and_full_cooldown(self):
        s = overlay_state(screen(), "default_brain", 3116.4)
        self.assertEqual(s, {"status": "ACTIVE", "color": GREEN, "brain": "default_brain", "elo": "3116", "lock": "LOCKED", "cooldown": 1.0})

    def test_paused_searching_and_partial_cooldown(self):
        s = overlay_state(screen(active=False, found=False, since=0.3125), "pro", None)
        self.assertEqual((s["status"], s["color"], s["lock"], s["elo"]), ("PAUSED [F8]", AMBER, "SEARCHING", "--"))
        self.assertAlmostEqual(s["cooldown"], 0.5)
        self.assertEqual(overlay_state(screen(), "pro", 2000, paused=True)["status"], "PAUSED [F8]", "the dashboard pause counts")

    def test_placement_keeps_the_pill_on_screen(self):
        w, h = SIZE
        for corner in CORNERS:
            x, y = placement(corner, 1920, 1080)
            self.assertTrue(0 <= x <= 1920 - w and 0 <= y <= 1080 - h, corner)
        self.assertGreater(placement("top-right", 1920, 1080)[0], 1500)
        self.assertLess(placement("top-left", 1920, 1080)[0], 100)

    def test_settings(self):
        self.assertEqual(SHIPPED["screen"]["overlay"], {"enabled": True, "corner": "top-right", "opacity": 0.88})
        self.assertEqual(overlay_cfg({"screen": {"overlay": {"corner": "middle", "opacity": "x"}}})["corner"], "top-right")
        self.assertEqual(overlay_cfg({})["opacity"], 0.88)


class Fallback(unittest.TestCase):
    def test_headless_reasons(self):
        self.assertIsNone(headless_reason({}, "win32"))
        self.assertIsNone(headless_reason({"DISPLAY": ":0"}, "linux"))
        self.assertEqual(headless_reason({}, "linux"), "no display")
        self.assertIn("macOS", headless_reason({}, "darwin"))
        self.assertIn("MCRL_OVERLAY", headless_reason({"MCRL_OVERLAY": "off"}, "win32"))

    def test_headless_or_off_is_a_clean_no_op(self):
        for settings, env, plat in (({}, {}, "linux"), ({"screen": {"overlay": {"enabled": False}}}, {}, "win32"),
                                    ({}, {"MCRL_OVERLAY": "off"}, "win32"), ({}, {}, "darwin")):
            o = make_overlay(settings, env=env, platform=plat)
            self.assertIsInstance(o, NullOverlay)
            self.assertIs(o.start(), o)
            o.update({"status": "ACTIVE"})
            o.stop()
            self.assertTrue(o.reason)

    def test_this_test_run_never_opens_a_window(self):
        self.assertIsInstance(make_overlay(SHIPPED), NullOverlay, "rl/tests sets MCRL_OVERLAY=off")


class FakeCanvas:
    def __init__(self, *a, **kw):
        self.items = []

    def pack(self):
        pass

    def delete(self, _):
        self.items = []

    def create_oval(self, *a, **kw):
        self.items.append(("oval", kw))

    def create_text(self, *a, **kw):
        self.items.append(("text", kw))

    def create_rectangle(self, *a, **kw):
        self.items.append(("rect", a, kw))


class FakeRoot:
    def __init__(self):
        self.attrs, self.after_calls, self.geom, self.alive = {}, [], None, True

    def withdraw(self):
        pass

    def deiconify(self):
        pass

    def overrideredirect(self, v):
        self.attrs["overrideredirect"] = v

    def attributes(self, k, v):
        self.attrs[k] = v

    def winfo_screenwidth(self):
        return 1920

    def winfo_screenheight(self):
        return 1080

    def geometry(self, g):
        self.geom = g

    def configure(self, **kw):
        pass

    def after(self, ms, fn):
        self.after_calls.append(fn)

    def mainloop(self):
        while self.alive and self.after_calls:  # run the scheduled ticks until the overlay quits
            self.after_calls.pop(0)()
            time.sleep(0.005)

    def quit(self):
        self.alive = False

    def destroy(self):
        self.alive = False


class Drawing(unittest.TestCase):
    def test_borderless_topmost_pill_draws_the_state_and_stops(self):
        root = FakeRoot()
        canvases = []

        def canvas(*a, **kw):
            c = FakeCanvas()
            canvases.append(c)
            return c

        tk = SimpleNamespace(Tk=lambda: root, Canvas=canvas)
        o = make_overlay(SHIPPED, env={}, platform="win32", tk_module=tk)
        self.assertIsInstance(o, ScreenOverlay)
        o.update(overlay_state(screen(), "default_brain", 3116))
        o.start()
        deadline = time.time() + 3
        while time.time() < deadline and not (canvases and canvases[0].items):
            time.sleep(0.01)
        self.assertTrue(root.attrs["overrideredirect"])
        self.assertTrue(root.attrs["-topmost"])
        self.assertEqual(root.attrs["-alpha"], 0.88)
        self.assertTrue(root.geom.startswith(f"{SIZE[0]}x{SIZE[1]}+"))
        texts = [kw.get("text") for kind, *rest in canvases[0].items if kind == "text" for kw in [rest[0]]]
        self.assertIn("ACTIVE", texts)
        self.assertIn("LOCKED", texts)
        self.assertTrue(any("default_brain" in t and "3116" in t for t in texts))
        o.stop()
        self.assertFalse(o._thread.is_alive(), "stop() ends the Tk thread")

    def test_a_tk_failure_leaves_screen_control_running(self):
        def boom():
            raise RuntimeError("no display name and no $DISPLAY")

        o = ScreenOverlay(overlay_cfg(SHIPPED), SimpleNamespace(Tk=boom, Canvas=None)).start()
        o._thread.join(2)
        self.assertFalse(o.enabled)
        self.assertIn("overlay unavailable", o.reason)
        o.update({"status": "ACTIVE"})
        o.stop()


if __name__ == "__main__":
    unittest.main()
