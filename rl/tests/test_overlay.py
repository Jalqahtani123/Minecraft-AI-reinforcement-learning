"""Section 6: the always-on-top Screen Control mini HUD (rl/overlay.py). Headless-safe: the real Tk is never opened; a stub Tk
module stands in for the drawing test."""
import time
import unittest
from types import SimpleNamespace

from rl.config import CONFIG_DIR, read_json
from rl.overlay import (AMBER, CORNERS, CYAN, GREEN, KEY, SIZE, NullOverlay, ScreenOverlay, headless_reason, make_overlay,
                        overlay_cfg, overlay_frame, overlay_scene, overlay_state, placement)

SHIPPED = read_json(CONFIG_DIR / "settings.default.json")
PILL = {**SHIPPED, "screen": {**SHIPPED["screen"], "overlay": {**SHIPPED["screen"]["overlay"], "mode": "pill"}}}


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
        self.assertEqual(SHIPPED["screen"]["overlay"], {"enabled": True, "mode": "full", "corner": "top-right", "opacity": 0.88})
        self.assertEqual(overlay_cfg({"screen": {"overlay": {"corner": "middle", "opacity": "x"}}})["corner"], "top-right")
        self.assertEqual(overlay_cfg({})["opacity"], 0.88)
        self.assertEqual(overlay_cfg({"screen": {"overlay": {"mode": "huge"}}})["mode"], "full")


class FullCanvas(unittest.TestCase):
    STATE = {"status": "ACTIVE", "color": GREEN, "brain": "default_brain", "elo": "3116", "lock": "LOCKED", "cooldown": 0.5,
             "client": [100, 50, 1280, 720], "fps": 120, "ms": 3.24, "box": [600, 200, 680, 400, 1280, 720],
             "confidence": 0.91, "distance": 3.42, "keys": {"w": True, "sprint": True, "lmb": False}}

    def test_scene_shows_status_perf_target_aim_cooldown_and_keys(self):
        scene = overlay_scene(self.STATE, 1280, 720)
        texts = [it[3] for it in scene if it[0] == "text"]
        self.assertIn("ACTIVE [F8]", texts)
        self.assertIn("120 FPS  \u00b7  3.2 ms", texts)
        self.assertIn("91%  \u00b7  3.4 m", texts, "confidence and distance label the box")
        self.assertTrue(any("default_brain" in t and "3116" in t for t in texts))
        box = [it for it in scene if it[0] == "rect" and it[5].get("outline") == CYAN]
        self.assertEqual(box[0][1:5], (600.0, 200.0, 680.0, 400.0), "the target box in client pixels")
        aim = [it for it in scene if it[0] == "line"]
        self.assertEqual(aim[0][1:3], (640.0, 360.0), "the aim line starts at the crosshair")
        self.assertEqual(aim[0][5]["fill"], GREEN, "green: the crosshair is on the target")
        bars = [it for it in scene if it[0] == "rect" and it[5].get("fill") in (GREEN, AMBER) and it[2] == 360 + 22]
        self.assertEqual(bars[0][3] - bars[0][1], 40.0, "half charged = half the 80 px cooldown bar")
        caps = {it[3]: it for it in scene if it[0] == "text" and it[3] in ("W", "A", "SPRINT", "LMB")}
        self.assertEqual(set(caps), {"W", "A", "SPRINT", "LMB"})
        pressed = [it for it in scene if it[0] == "rect" and it[5].get("fill") == GREEN and it[2] == 720 - 40]
        self.assertEqual(len(pressed), 2, "W and SPRINT are lit")

    def test_scene_scales_a_smaller_detector_frame_and_survives_a_bare_state(self):
        scene = overlay_scene({**self.STATE, "box": [300, 100, 340, 200, 640, 360]}, 1280, 720)
        box = [it for it in scene if it[0] == "rect" and it[5].get("outline") == CYAN][0]
        self.assertEqual(box[1:5], (600.0, 200.0, 680.0, 400.0))
        bare = overlay_scene({}, 854, 480)
        self.assertIn("PAUSED [F8]", [it[3] for it in bare if it[0] == "text"])
        self.assertFalse([it for it in bare if it[0] == "line"], "no target: no aim line")

    def test_overlay_frame_is_fail_safe(self):
        s = overlay_frame(SimpleNamespace(active=True), "x", 1)  # nothing else readable
        self.assertEqual(s["status"], "ACTIVE")
        self.assertEqual(s["keys"], {})

        class Broken:
            active = True
            pipeline = property(lambda self: 1 / 0)

        self.assertIn("status", overlay_frame(Broken(), "x", None))

    def test_full_mode_only_where_a_colour_key_exists(self):
        tk = SimpleNamespace(Tk=lambda: None, Canvas=None)
        self.assertTrue(make_overlay(SHIPPED, env={}, platform="win32", tk_module=tk).full)
        self.assertFalse(make_overlay(SHIPPED, env={"DISPLAY": ":0"}, platform="linux", tk_module=tk).full, "Linux: the pill")

    def test_the_canvas_follows_minecraft_and_hides_when_it_is_not_focused(self):
        root = FakeRoot()
        canvases = []

        def canvas(*a, **kw):
            c = FakeCanvas()
            canvases.append(c)
            return c

        o = make_overlay(SHIPPED, env={}, platform="win32", tk_module=SimpleNamespace(Tk=lambda: root, Canvas=canvas))
        o.update(self.STATE)
        o.start()
        deadline = time.time() + 3
        while time.time() < deadline and not (canvases and canvases[0].items):
            time.sleep(0.01)
        self.assertEqual(root.attrs["-transparentcolor"], KEY, "everything not drawn is see-through")
        self.assertEqual(root.geom, "1280x720+100+50", "exactly over Minecraft's client area")
        self.assertTrue(any(kind == "line" for kind, *_ in canvases[0].items))
        o.update({**self.STATE, "client": None})
        deadline = time.time() + 3
        while time.time() < deadline and o._shown:
            time.sleep(0.01)
        self.assertFalse(o._shown, "Minecraft not focused: the overlay hides")
        o.update({"client": [0, 0, 800, 600], "box": "junk"})  # a broken state never ends the HUD thread
        time.sleep(0.1)
        self.assertTrue(o._thread.is_alive())
        o.stop()
        self.assertFalse(o._thread.is_alive())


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

    def create_line(self, *a, **kw):
        self.items.append(("line", a, kw))

    def config(self, **kw):
        pass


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
        o = make_overlay(PILL, env={}, platform="win32", tk_module=tk)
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
