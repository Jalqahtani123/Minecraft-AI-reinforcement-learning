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


class Detector(unittest.TestCase):
    def test_finds_the_figure_and_the_box_fits_it(self):
        det = detect_target(scene((600, 150, 200)))
        self.assertIsNotNone(det)
        self.assertAlmostEqual(det.cx, 600, delta=25)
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
        self.assertNotIn("d_yaw", a, "no velocity on the first frame")
        b = ob.features(Detection(460, 100, 540, 260, W, H, 0.9), now=1.05)  # target moved left in the image
        self.assertGreater(b["d_yaw"], 0)
        c = ob.features(Detection(460, 100, 540, 260, W, H, 0.9), now=1.10, own_turn_rad=b["d_yaw"] * -1)
        self.assertLess(abs(c["d_yaw"]), abs(b["d_yaw"]) + 1e-9, "our own camera turn is removed")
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
