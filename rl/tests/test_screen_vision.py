"""Client-side vision: synthetic Minecraft-like frames -> detection -> measurements -> the policy's observation."""
import math
import unittest

import numpy as np

from rl.config import load_settings
from rl.screen_vision import (NO_TARGET, OBS_DIM, Detection, ListSource, Observer, Pipeline, VisionError, build_obs, detect_target,
                       focal_px, measure)

W, H = 854, 480


def scene(target=None, plate=False, noise=True):
    """Sky + grass frame (BGR) with an optional Steve-like figure: head, shirt, arms, legs (+ a nameplate band)."""
    f = np.zeros((H, W, 3), np.uint8)
    f[: H // 2] = (235, 206, 135)  # sky
    f[H // 2:] = (60, 150, 70)  # grass
    if noise:
        f = np.clip(f.astype(np.int16) + np.random.default_rng(1).integers(-4, 5, f.shape), 0, 255).astype(np.uint8)
    if target:
        x, top, h = target  # x = horizontal centre, top / h in pixels (h = whole figure, 32 model px)
        u = h / 32.0
        def box(x0, y0, x1, y1, color):
            f[int(y0):int(y1), int(x0):int(x1)] = color
        box(x - 4 * u, top, x + 4 * u, top + 8 * u, (130, 160, 210))  # head (skin)
        box(x - 4 * u, top + 8 * u, x + 4 * u, top + 20 * u, (200, 90, 30))  # shirt
        box(x - 8 * u, top + 8 * u, x - 4 * u, top + 20 * u, (130, 160, 210))  # arms
        box(x + 4 * u, top + 8 * u, x + 8 * u, top + 20 * u, (130, 160, 210))
        box(x - 4 * u, top + 20 * u, x + 4 * u, top + 32 * u, (120, 40, 60))  # legs
        if plate:
            box(x - 14 * u, top - 7 * u, x + 14 * u, top - 1 * u, (20, 20, 20))
            for k in range(-10, 10, 4):  # bright text pixels
                box(x + k * u, top - 6 * u, x + (k + 2) * u, top - 2 * u, (255, 255, 255))
    return f


def alex(x=427, top=170, h=190, shirt=(62, 148, 72), grass=(60, 150, 70)):
    """Alex in a green shirt standing on green grass (no horizon, no nameplate): skin, hair and dark trousers are the only contrast."""
    f = np.zeros((H, W, 3), np.uint8)
    f[:] = grass
    f = np.clip(f.astype(np.int16) + np.random.default_rng(2).integers(-4, 5, f.shape), 0, 255).astype(np.uint8)
    u = h / 32.0

    def box(x0, y0, x1, y1, color):
        f[int(y0):int(y1), int(x0):int(x1)] = color
    box(x - 4 * u, top, x + 4 * u, top + 8 * u, (130, 160, 210))  # face
    box(x - 4 * u, top, x + 4 * u, top + 2.5 * u, (30, 50, 90))  # hair
    box(x - 4 * u, top + 8 * u, x + 4 * u, top + 20 * u, shirt)  # green shirt = grass colour
    box(x - 7 * u, top + 8 * u, x - 4 * u, top + 20 * u, (130, 160, 210))  # arms (Alex: 3 px wide)
    box(x + 4 * u, top + 8 * u, x + 7 * u, top + 20 * u, (130, 160, 210))
    box(x - 4 * u, top + 20 * u, x + 4 * u, top + 32 * u, (90, 60, 50))  # trousers
    return f


def with_hand(f):
    """First-person hand / weapon in the bottom-right corner (skin coloured arm + a dark sword)."""
    f = f.copy()
    f[int(H * 0.62):, int(W * 0.72):] = (120, 150, 200)
    f[int(H * 0.55):int(H * 0.9), int(W * 0.86):int(W * 0.93)] = (50, 50, 60)
    return f


class LowContrast(unittest.TestCase):
    def test_green_shirt_on_green_grass_without_a_nameplate_is_found(self):
        det = detect_target(alex())
        self.assertIsNotNone(det, "skin / hair / trousers cues must be enough")
        self.assertAlmostEqual(det.cx, 427, delta=40)
        self.assertAlmostEqual(det.h, 190, delta=45)
        self.assertFalse(det.nameplate)

    def test_the_players_own_hand_overlay_is_never_a_target(self):
        empty = np.clip(np.full((H, W, 3), (60, 150, 70), np.int16) + np.random.default_rng(3).integers(-4, 5, (H, W, 3)), 0, 255).astype(np.uint8)
        self.assertIsNone(detect_target(with_hand(empty)))
        det = detect_target(with_hand(alex()))
        self.assertIsNotNone(det, "a real target is still found with the hand on screen")
        self.assertLess(det.cx, W * 0.68)

    def test_motion_against_the_previous_frame_helps(self):
        prev = alex(x=400, shirt=(62, 148, 72))
        cur = alex(x=430)
        det = detect_target(cur, prev_frame=prev)
        self.assertIsNotNone(det)
        self.assertAlmostEqual(det.cx, 430, delta=45)
        # a whole-frame change (we turned the camera) is not "motion of the target": the result must not depend on it
        shifted = np.roll(cur, 40, axis=1)
        self.assertIsNone(detect_target(with_hand(np.full((H, W, 3), 90, np.uint8)), prev_frame=shifted))

    def test_pipeline_exposes_target_found_confidence_yaw_and_distance(self):
        pipe = Pipeline(ListSource([alex(x=500)]), Observer(OBS_DIM))
        pipe.step(now=1.0)
        info = pipe.info()
        self.assertTrue(info["target_found"])
        self.assertGreater(info["confidence"], 0.5)
        self.assertLess(info["yaw_offset"], 0.5)
        self.assertGreater(info["yaw_offset"], 0)
        self.assertGreater(info["distance"], 0)
        self.assertIn("confidence", pipe.status)
        gone = Pipeline(ListSource([scene()]), Observer(OBS_DIM))
        gone.step(now=1.0)
        self.assertFalse(gone.info()["target_found"])
        self.assertIsNone(gone.info()["distance"])


def stander(x, top, h, shirt=(40, 40, 200), horizon=True):
    """A stationary player with contrasting clothes (red shirt, blue trousers) standing across the grass / sky line."""
    f = scene() if horizon else np.full((H, W, 3), (60, 150, 70), np.uint8)
    u = h / 32.0

    def box(x0, y0, x1, y1, color):
        f[int(y0):int(y1), int(x0):int(x1)] = color
    box(x - 4 * u, top, x + 4 * u, top + 8 * u, (130, 160, 210))
    box(x - 4 * u, top + 8 * u, x + 4 * u, top + 20 * u, shirt)
    box(x - 8 * u, top + 8 * u, x - 4 * u, top + 20 * u, (130, 160, 210))
    box(x + 4 * u, top + 8 * u, x + 8 * u, top + 20 * u, (130, 160, 210))
    box(x - 4 * u, top + 20 * u, x + 4 * u, top + 32 * u, (150, 60, 40))
    return f


class RealGameTuning(unittest.TestCase):
    def test_stationary_player_across_the_horizon_locks_at_2_to_10_blocks(self):
        f = focal_px(H, 70)
        for blocks in (2.5, 4, 7, 10):
            h = 1.8 * f / blocks  # box height in pixels at that distance
            top = H / 2 - h * 0.45  # the figure straddles the horizon (y = H / 2)
            det = detect_target(stander(W / 2 - 30, top, h))
            self.assertIsNotNone(det, f"no lock at {blocks} blocks")
            d = measure(det)["dist"]
            self.assertAlmostEqual(d, blocks, delta=0.35 * blocks, msg=f"{blocks} blocks measured as {d:.1f}")
            self.assertFalse(det.nameplate, "no nameplate and no motion needed")

    def test_searches_only_the_centre_band_and_never_the_hand_corner(self):
        f = focal_px(H, 70)
        h = 1.8 * f / 4
        far_left = detect_target(stander(W * 0.06, H / 2 - h * 0.45, h))
        self.assertTrue(far_left is None or far_left.cx > W * 0.15, "outside the centre 70 % band")
        corner = stander(W * 0.88, H * 0.58, h * 0.7, horizon=False)
        self.assertIsNone(detect_target(corner), "bottom-right hand / item region is masked")

    def test_size_limits_reject_specks_and_walls(self):
        tiny = detect_target(stander(W / 2, H / 2 - 14, 28))  # < 8 % of the frame height
        self.assertIsNone(tiny)

    def test_debug_preview_is_a_jpeg_with_the_box_and_crosshair(self):
        import cv2
        from rl.screen_vision import render_debug
        frame = stander(W / 2, 140, 200)
        det = detect_target(frame)
        jpg = render_debug(frame, det, "Target locked", width=480)
        self.assertEqual(jpg[:2], b"\xff\xd8")
        img = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
        self.assertEqual(img.shape[1], 480)
        self.assertEqual(img.shape[0], round(H * 480 / W), "same aspect as the DPI-cropped frame")
        green = (img[:, :, 1] > 200) & (img[:, :, 0] < 80) & (img[:, :, 2] < 80)
        self.assertGreater(int(green.sum()), 40, "the detection box is drawn")
        empty = cv2.imdecode(np.frombuffer(render_debug(scene(), None), np.uint8), cv2.IMREAD_COLOR)
        self.assertEqual(empty.shape[:2], img.shape[:2])

    def test_pipeline_debug_frames_are_throttled_to_about_5_fps(self):
        pipe = Pipeline(ListSource([stander(W / 2, 140, 200)]), Observer(OBS_DIM))
        pipe.want_debug(now=1.0)
        self.assertIsNone(pipe.debug_jpeg(now=1.0), "no frame yet")
        pipe.step(now=1.0)
        self.assertIsNotNone(pipe.debug_jpeg(now=1.0))
        self.assertIsNone(pipe.debug_jpeg(now=1.1), "max ~5 per second")
        self.assertIsNotNone(pipe.debug_jpeg(now=1.25))

    def test_no_jpeg_is_encoded_unless_the_preview_was_polled_in_the_last_2_s(self):
        from unittest import mock
        import rl.screen_vision as sv
        pipe = Pipeline(ListSource([stander(W / 2, 140, 200)] * 10), Observer(OBS_DIM))
        pipe.step(now=1.0)
        with mock.patch.object(sv, "render_debug", side_effect=AssertionError("encoded without a viewer")):
            self.assertIsNone(pipe.debug_jpeg(now=1.0), "nobody polls /api/screen/debug.jpg: no encode at all")
        pipe.want_debug(now=1.0)
        self.assertIsNotNone(pipe.debug_jpeg(now=2.9))
        self.assertIsNone(pipe.debug_jpeg(now=3.1), "the poll is older than 2 s: encoding stops again")


class BadFrames(unittest.TestCase):
    """Regression: a zero-size / grey / float frame used to raise (ZeroDivisionError, OpenCV channel errors) and end the control loop."""

    def test_detector_accepts_every_frame_shape_without_raising(self):
        from rl.screen_vision import as_bgr
        for frame in (np.zeros((0, 0, 3), np.uint8), np.zeros((480, 854), np.uint8), np.zeros((480, 854, 4), np.uint8),
                      np.zeros((480, 854, 3), np.float32), np.zeros((480, 854, 1), np.uint8), np.full((4, 4, 3), np.nan), None):
            self.assertIsNone(detect_target(frame), repr(None if frame is None else frame.shape))
        self.assertEqual(as_bgr(np.zeros((5, 6), np.uint8)).shape, (5, 6, 3))
        self.assertEqual(as_bgr(np.zeros((5, 6, 4), np.uint8)).shape, (5, 6, 3))
        self.assertEqual(as_bgr(np.full((2, 2, 3), 300.0)).max(), 255)
        self.assertIsNone(as_bgr(np.zeros((5, 6, 2), np.uint8)))

    def test_a_bgra_or_float_frame_still_finds_the_target(self):
        frame = stander(W / 2 - 30, 140, 200)
        bgra = np.dstack([frame, np.full(frame.shape[:2], 255, np.uint8)])
        self.assertIsNotNone(detect_target(bgra))
        self.assertIsNotNone(detect_target(frame.astype(np.float32)))

    def test_pipeline_survives_garbage_frames_and_recovers(self):
        pipe = Pipeline(ListSource([np.zeros((0, 0, 3), np.uint8), np.zeros((9, 9, 7), np.uint8), stander(W / 2 - 30, 140, 200)]), Observer(OBS_DIM))
        for expected_seen in (False, False, True):
            obs, seen = pipe.step(now=1.0)
            self.assertEqual(obs.shape, (OBS_DIM,))
            self.assertEqual(seen, expected_seen, pipe.status)
        self.assertTrue(pipe.status.startswith("Target locked"))
        pipe2 = Pipeline(ListSource([np.zeros((0, 0, 3), np.uint8)]), Observer(OBS_DIM))
        pipe2.step(now=1.0)
        self.assertIn("skipped a frame", pipe2.status)
        self.assertIsNone(pipe2.debug_jpeg(now=5.0), "no preview from a bad frame, and no exception")


class Dpi(unittest.TestCase):
    class FakeWin:
        """windll stand-in recording call order; GetWindowRect / GetClientRect return PHYSICAL pixels only if DPI awareness came first."""
        def __init__(self, scale=1.5, shcore_ok=True):
            self.calls, self.scale, self.aware = [], scale, False
            outer = self

            class Shcore:
                def SetProcessDpiAwareness(self, level):
                    outer.calls.append(("shcore", level))
                    if not shcore_ok:
                        raise OSError("no shcore")
                    outer.aware = True
                    return 0

            class User32:
                def SetProcessDPIAware(self):
                    outer.calls.append(("user32",))
                    outer.aware = True
                    return 1

                def _s(self):
                    return 1.0 if outer.aware else 1.0 / outer.scale  # unaware: Windows lies with scaled-down (virtualised) numbers

                def GetWindowRect(self, hwnd, ref):
                    outer.calls.append(("GetWindowRect",))
                    r, k = ref._obj, self._s()
                    r.left, r.top, r.right, r.bottom = int(100 * k), int(60 * k), int(1020 * k), int(640 * k)
                    return 1

                def GetClientRect(self, hwnd, ref):
                    outer.calls.append(("GetClientRect",))
                    r, k = ref._obj, self._s()
                    r.left, r.top, r.right, r.bottom = 0, 0, int(904 * k), int(501 * k)
                    return 1

                def ClientToScreen(self, hwnd, ref):
                    p, k = ref._obj, self._s()
                    p.x, p.y = int(108 * k), int(91 * k)
                    return 1

            self.shcore, self.user32 = Shcore(), User32()

    def test_per_monitor_awareness_is_requested_first_and_falls_back(self):
        from rl.screen_vision import enable_dpi_awareness
        w = self.FakeWin()
        self.assertEqual(enable_dpi_awareness(w), "shcore")
        self.assertEqual(w.calls, [("shcore", 2)])
        w2 = self.FakeWin(shcore_ok=False)
        self.assertEqual(enable_dpi_awareness(w2), "user32")
        self.assertEqual(w2.calls, [("shcore", 2), ("user32",)])

    def test_client_rect_is_in_physical_pixels_after_enabling_awareness(self):
        from rl.screen_vision import client_area, enable_dpi_awareness
        w = self.FakeWin(scale=1.5)
        unaware = client_area(w.user32, 1234)
        self.assertEqual(unaware[2:], (602, 334), "without awareness the rectangle is the 150 % scaled-down lie")
        enable_dpi_awareness(w)
        rect = client_area(w.user32, 1234)
        self.assertEqual(rect, (108, 91, 904, 501), "physical client area of the small, non-maximised window")
        self.assertIn(("GetWindowRect",), w.calls)

    def test_minimised_or_empty_windows_have_no_rect(self):
        from rl.screen_vision import client_area
        w = self.FakeWin()
        self.assertIsNone(client_area(w.user32, 0))


class Detector(unittest.TestCase):
    def test_finds_the_figure_and_the_box_fits_it(self):
        det = detect_target(scene((470, 150, 200)))
        self.assertIsNotNone(det)
        self.assertAlmostEqual(det.cx, 470, delta=25)
        self.assertAlmostEqual(det.h, 200, delta=30)
        self.assertGreater(det.score, 0.5)

    def test_empty_scene_is_no_target_not_an_error(self):
        self.assertIsNone(detect_target(scene()))
        pipe = Pipeline(ListSource([scene()]), Observer(OBS_DIM))
        obs, seen = pipe.step(now=1.0)
        self.assertFalse(seen)
        self.assertEqual(pipe.status, NO_TARGET)
        self.assertEqual(obs.shape, (OBS_DIM,))
        self.assertFalse(obs.any())

    def test_nameplate_is_detected_and_can_be_required(self):
        with_plate = scene((400, 160, 180), plate=True)
        without = scene((400, 160, 180))
        self.assertTrue(detect_target(with_plate).nameplate)
        self.assertFalse(detect_target(without).nameplate)
        self.assertIsNotNone(detect_target(without, require_nameplate=False), "Singleplayer: no nameplate needed by default")
        self.assertIsNone(detect_target(without, require_nameplate=True))
        self.assertIsNotNone(detect_target(with_plate, require_nameplate=True))

    def test_hud_strip_is_never_a_target(self):
        f = scene()
        f[int(H * 0.9):, 300:420] = (30, 30, 30)  # hotbar-like block
        self.assertIsNone(detect_target(f))


class Measurements(unittest.TestCase):
    def det(self, cx, cy, h):
        return Detection(cx - h / 4, cy - h / 2, cx + h / 4, cy + h / 2, W, H, 0.9)

    def test_yaw_pitch_and_distance_from_the_box(self):
        f = focal_px(H, 70)
        centred = measure(self.det(W / 2, H / 2, 100))
        self.assertAlmostEqual(centred["yaw_err"], 0, places=6)
        self.assertAlmostEqual(centred["pitch_err"], 0, places=6)
        self.assertTrue(centred["ray_on_hitbox"])
        self.assertAlmostEqual(centred["dist"], 1.8 * f / 100, places=6)
        right = measure(self.det(W / 2 + 200, H / 2, 100))
        self.assertLess(right["yaw_err"], 0, "target on the right = negative yaw error (mineflayer: +yaw is left)")
        self.assertAlmostEqual(right["yaw_err"], -math.atan2(200, f), places=6)
        self.assertFalse(right["ray_on_hitbox"])
        above = measure(self.det(W / 2, H / 2 - 120, 100))
        self.assertGreater(above["pitch_err"], 0)
        self.assertGreater(measure(self.det(W / 2, H / 2, 50))["dist"], centred["dist"], "smaller box = farther away")

    def test_normalized_offsets_are_minus_one_to_one(self):
        self.assertAlmostEqual(measure(self.det(W / 2, H / 2, 100))["yaw_offset"], 0)
        self.assertAlmostEqual(measure(self.det(W, H / 2, 100))["yaw_offset"], 1)
        self.assertAlmostEqual(measure(self.det(0, H / 2, 100))["yaw_offset"], -1)
        self.assertAlmostEqual(measure(self.det(W / 2, 0, 100))["pitch_offset"], 1)
        self.assertEqual(measure(self.det(W * 3, H * 3, 100))["yaw_offset"], 1, "clamped")

    def test_distance_is_close_to_the_truth_on_a_rendered_figure(self):
        det = detect_target(scene((427, 140, 200)))
        d = measure(det)["dist"]
        self.assertAlmostEqual(d, 1.8 * focal_px(H, 70) / 200 * (200 / 32 * 32 / 200), delta=0.2 * d + 0.3)


class Observation(unittest.TestCase):
    def test_observation_has_exactly_the_policy_shape(self):
        settings = load_settings()
        self.assertEqual(settings["env"]["obs_dim"], OBS_DIM)
        obs = Observer(settings["env"]["obs_dim"]).observation(Detection(300, 100, 380, 260, W, H, 0.9), 1.0)
        self.assertEqual(obs.shape, (settings["env"]["obs_dim"],))
        self.assertEqual(obs.dtype, np.float32)
        self.assertTrue(np.isfinite(obs).all())
        self.assertLessEqual(float(np.abs(obs).max()), 3.0)
        with self.assertRaises(VisionError):
            Observer(settings["env"]["obs_dim"] + 1)

    def test_policy_input_shape_matches_a_trained_brain(self):
        """frame stack x obs_dim is what models/<name>/ expects (yaybro67 and every brain trained on this layout)."""
        from rl.delay import FrameStacker
        s = load_settings()
        stack = s["env"]["frame_stack"]
        stacker = FrameStacker(1, s["env"]["obs_dim"], stack)
        row = Observer(s["env"]["obs_dim"]).observation(Detection(300, 100, 380, 260, W, H, 0.9), 1.0)[None, :]
        stacker.reset_rows(np.array([0]))
        out = stacker.push(row)
        self.assertEqual(out.shape, (1, s["env"]["obs_dim"] * stack))

    def test_non_visual_fields_use_safe_combat_defaults(self):
        from rl.screen_vision import OBS_FIELDS
        obs = Observer(OBS_DIM).observation(Detection(427 - 40, 100, 427 + 40, 260, W, H, 0.9), 1.0)
        idx = {n: i for i, n in enumerate(OBS_FIELDS)}
        for name in ("hp", "t_hp", "cooldown", "on_ground", "t_on_ground", "edge_dist", "t_edge_dist"):
            self.assertEqual(float(obs[idx[name]]), 1.0, name)  # self_health / target_health / attack_cooldown / on_ground = 1.0
        for name in ("hurt_recent", "blocking", "busy", "sprinting", "self_in_web"):
            self.assertEqual(float(obs[idx[name]]), 0.0, name)
        self.assertAlmostEqual(float(obs[idx["yaw_err"]]), 0.0, places=5, msg="centred target = no turning")

    def test_missing_packages_are_reported_not_crashed(self):
        import importlib.util
        from unittest import mock
        from rl.screen_vision import ensure_dependencies
        with mock.patch.object(importlib.util, "find_spec", return_value=None):
            with self.assertRaises(VisionError):
                ensure_dependencies(install=False)

    def test_features_map_the_measurements(self):
        ob = Observer(OBS_DIM)
        a = ob.features(Detection(500, 100, 580, 260, W, H, 0.9), now=1.0)
        self.assertEqual((a["hp"], a["enemies_near"], a["on_ground"]), (20, 1, True))
        from rl.screen_vision import OBS_FIELDS
        self.assertEqual(set(a), set(OBS_FIELDS), "all 43 observation fields are populated")
        self.assertEqual(a["d_yaw"], 0.0, "no velocity on the first frame")
        b = ob.features(Detection(460, 100, 540, 260, W, H, 0.9), now=1.05)  # target moved left in the image
        self.assertGreater(b["d_yaw"], 0)
        # a target standing still while WE turn the camera left: it slides right in the image, but its world bearing is unchanged
        still = Observer(OBS_DIM)
        d1, d2 = Detection(500, 100, 580, 260, W, H, 0.9), Detection(540, 100, 620, 260, W, H, 0.9)
        turn = measure(d1)["yaw_err"] - measure(d2)["yaw_err"]
        still.features(d1, now=1.0)
        c = still.features(d2, now=1.05, own_turn_rad=turn)
        self.assertAlmostEqual(c["d_yaw"], 0.0, places=6, msg="our own camera turn is never mistaken for target motion")
        self.assertAlmostEqual(c["yaw_err"], measure(d2)["yaw_err"], places=6)
        obs = build_obs(b)
        self.assertEqual(len(obs), OBS_DIM)

    def test_pipeline_reports_a_locked_target(self):
        pipe = Pipeline(ListSource([scene((500, 150, 200))]), Observer(OBS_DIM))
        obs, seen = pipe.step(now=1.0)
        self.assertTrue(seen)
        self.assertTrue(pipe.status.startswith("Target locked"))
        self.assertTrue(obs.any())
        self.assertIsNotNone(pipe.info()["box"])

    def test_no_frame_is_a_status_not_a_crash(self):
        pipe = Pipeline(ListSource([]), Observer(OBS_DIM))
        obs, seen = pipe.step(now=1.0)
        self.assertFalse(seen)
        self.assertIn("Minecraft", pipe.status)
        self.assertEqual(obs.shape, (OBS_DIM,))


if __name__ == "__main__":
    unittest.main()


class Standby(unittest.TestCase):
    """Launcher option 2 starts on standby: the detector already runs (live preview + target lock on the dashboard), but the
    brain gets no observation and not a single key or mouse event is sent until F8 / F9 (or Start Screen Control)."""

    def test_standby_previews_and_locks_without_input_then_f8_feeds_the_brain(self):
        try:
            from rl.play import screen_step
        except ImportError as exc:  # PyTorch / SB3 missing
            self.skipTest(str(exc))
        from rl.screen_control import ScreenController
        from rl.tests.test_keybinds import Backend

        backend = Backend(f8=[1])
        ctl = ScreenController(load_settings(), backend, clock=lambda: 1000.0, countdown_s=0, active=False)
        ctl.pipeline = Pipeline(ListSource([alex(x=500)] * 40), Observer(OBS_DIM))
        ctl.pipeline.want_debug()  # the dashboard polls /api/screen/debug.jpg
        row, seen, jpg = screen_step(ctl)
        self.assertTrue(ctl.pipeline.source.running, "capture runs on standby")
        self.assertFalse(seen, "no observation reaches the brain on standby")
        self.assertTrue(jpg and jpg[:2] == b"\xff\xd8", "a JPEG preview is produced on standby")
        for _ in range(5):
            screen_step(ctl)
        self.assertTrue(ctl.pipeline.info()["target_found"], "the target lock shows on standby")
        ctl.apply(None, ctl.pipeline.status)
        self.assertEqual(backend.events, [], "standby presses nothing")
        self.assertEqual(ctl.poll_hotkey(), "started")
        row, seen, _ = screen_step(ctl)
        self.assertTrue(seen, "after F8 the brain gets the observation")
        self.assertEqual(len(row), OBS_DIM)


class ShrinkCache(unittest.TestCase):
    """The previous frame's detection-size copy is reused (one INTER_AREA resize per frame instead of two), with identical
    results, and never for a buffer whose pixels changed in place."""

    def test_same_detection_with_and_without_the_cache(self):
        import rl.screen_vision as sv

        a, b = scene((420, 150, 200)), scene((440, 152, 200))
        sv.detect_target(a)
        cached = sv.detect_target(b, prev_frame=a)
        sv._LAST_SMALL.update(src=None, key=None, small=None)
        fresh = sv.detect_target(b, prev_frame=a)
        self.assertIsNotNone(fresh)
        self.assertEqual(cached, fresh, "identical box and score")

    def test_a_buffer_changed_in_place_is_shrunk_again(self):
        import rl.screen_vision as sv

        cv2 = sv._cv2()
        a = scene((420, 150, 200))
        sv.detect_target(a)
        a[:] = scene((300, 150, 200))  # a capture that reuses its buffer
        seen = []
        real = sv._evidence
        sv._evidence = lambda small, prev: seen.append(prev) or real(small, prev)
        try:
            sv.detect_target(scene((310, 150, 200)), prev_frame=a)
        finally:
            sv._evidence = real
        want = cv2.resize(a, (seen[0].shape[1], seen[0].shape[0]), interpolation=cv2.INTER_AREA)
        self.assertTrue(np.array_equal(seen[0], want), "the changed pixels were shrunk again, not the stale copy")
