"""High-FPS Screen Control: capture-rate choices, stricter window titles, the Kalman / EMA target tracker in the world frame,
dead-reckoned own body state and hotbar slots 1-9, all 43 observation fields, sub-tick mouse slices, coasting through short
detection gaps, JPEG previews only on demand and the dxcam / mss capture choice. Pure logic: runs on any OS."""
import json
import math
import shutil
import subprocess
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from rl.config import load_settings
from rl.keybinds import build_keymap, parse_fov_effect
from rl.screen_control import ScreenController
from rl.screen_track import (HOTBAR_ITEMS, KIT_ITEMS, LOST_RESET_S, SPRINT_FOV_SCALE, KalmanCV, SelfState, TargetTracker,
                             effective_vfov, kit_of)
from rl.screen_vision import (DEFAULT_FPS, FPS_CHOICES, OBS_DIM, OBS_FIELDS, Detection, ListSource, MssCapture, Observer, Pipeline,
                              build_obs, hurt_tint, make_capture, measure, normalize_fps, title_matches)
from rl.tests.test_keybinds import Backend

ROOT = Path(__file__).resolve().parents[2]
W, H = 854, 480


def controller(fps=120, **kw):
    s = load_settings()
    s["screen"] = {**s.get("screen", {}), "fps": fps, **kw}
    km = build_keymap()
    km.update(found=False, path=None)
    b = Backend()
    return b, ScreenController(s, b, clock=lambda: 1000.0, countdown_s=0, keymap=km, active=True)


class CaptureRate(unittest.TestCase):
    def test_fps_choices_and_the_120_default(self):
        self.assertEqual(FPS_CHOICES, (30, 60, 120, 144, 240))
        self.assertEqual(DEFAULT_FPS, 120)
        self.assertEqual(load_settings()["screen"]["fps"], 120)
        for raw, want in ((30, 30), (59, 60), (100, 120), (130, 120), (144, 144), (200, 240), (1000, 240), (1, 30), ("x", 120), (None, 120),
                          (float("nan"), 120)):
            self.assertEqual(normalize_fps(raw), want, repr(raw))
        self.assertEqual(MssCapture(None, 240).fps, 240, "no more 60 FPS ceiling")
        cap = MssCapture(None, 30)
        self.assertEqual(cap.set_fps(144), 144)

    def test_dxcam_on_windows_when_installed_mss_otherwise(self):
        import rl.screen_vision as sv
        self.assertEqual(type(make_capture(None, 120)).__name__, "MssCapture" if sv.os.name != "nt" else type(make_capture(None, 120)).__name__)
        with mock.patch.object(sv.os, "name", "nt"), mock.patch.object(sv.importlib.util, "find_spec", return_value=object()):
            self.assertEqual(make_capture(None, 120).backend_name, "dxcam")
            self.assertEqual(make_capture(None, 120, prefer="mss").backend_name, "mss", "screen.capture = mss forces mss")
        with mock.patch.object(sv.os, "name", "nt"), mock.patch.object(sv.importlib.util, "find_spec", return_value=None):
            self.assertEqual(make_capture(None, 120).backend_name, "mss", "dxcam not installed: mss")

    def test_controller_slices_follow_the_capture_rate(self):
        for fps, n in ((30, 2), (60, 3), (120, 6), (144, 7), (240, 12)):
            self.assertEqual(controller(fps)[1].subticks, n, fps)
        self.assertEqual(controller(240, mouse_interp=False)[1].subticks, 1, "screen.mouse_interp off = one move per tick")


class Titles(unittest.TestCase):
    def test_launchers_browsers_and_other_apps_titled_minecraft_are_rejected(self):
        for t in ("Minecraft 1.21.11", "Minecraft* 1.21.11 - Multiplayer (3rd-party Server)", "Minecraft", "*Minecraft 1.21.11"):
            self.assertTrue(title_matches(t), t)
        for t in ("Minecraft Launcher", "Minecraft Wiki - Google Chrome", "Minecraft 1.21.11 - YouTube - Mozilla Firefox",
                  "Minecraft Dungeons", "Minecraft Legends", "Minecraft: Education Edition", "Minecraft - Discord",
                  "Minecraft - Microsoft​ Edge", "Minecraft PvP guide", "Minecraft Server Console", "Minecraft 1.21 - Brave"):
            self.assertFalse(title_matches(t), t)

    def test_a_custom_window_word_only_needs_the_prefix_but_browsers_stay_out(self):
        self.assertTrue(title_matches("Lunar Client (1.21.11-abc/master)", "lunar client"))
        self.assertFalse(title_matches("Lunar Client - Google Chrome", "lunar client"))


class Tracker(unittest.TestCase):
    def test_kalman_follows_a_constant_velocity_target_through_jitter(self):
        rng = np.random.default_rng(7)
        kf = KalmanCV(0.0, 0.0, 0.004 ** 2, 30.0)
        for i in range(1, 121):  # 1 s at 120 FPS, 0.6 rad/s with detector jitter
            kf.update(0.6 * i / 120 + rng.normal(0, 0.004), i / 120)
        pos, vel = kf.at(1.0 + 0.02)
        self.assertAlmostEqual(vel, 0.6, delta=0.12)
        self.assertAlmostEqual(pos, 0.6 * 1.02, delta=0.02, msg="read slightly ahead of the newest frame")
        self.assertAlmostEqual(kf.at(5.0)[0], kf.x[0] + kf.x[1] * 0.1, places=9, msg="never extrapolates past 100 ms")

    def test_modes_lost_reset_and_angle_wrap(self):
        for mode in ("kalman", "ema", "off"):
            tr = TargetTracker(mode)
            tr.update({"bearing": math.pi - 0.01, "dist": 3.0}, 0.0)
            tr.update({"bearing": -math.pi + 0.01, "dist": 3.0}, 0.05)  # crossed +-pi: a small turn, not a 2 pi jump
            b, vb = tr.estimate(0.05)["bearing"]
            self.assertLess(abs(vb), 1.0, mode)
            self.assertFalse(tr.lost(0.05 + LOST_RESET_S - 0.01))
            self.assertTrue(tr.lost(0.05 + LOST_RESET_S + 0.01))
        self.assertEqual(TargetTracker("nonsense").mode, "kalman")
        tr = TargetTracker()
        tr.update({"dist": 3.0}, 0.0)
        tr.update({"dist": 9.0}, 1.0)  # after a long gap the track restarts instead of inventing a huge velocity
        self.assertEqual(tr.estimate(1.0)["dist"][1], 0.0)


class Body(unittest.TestCase):
    def test_jump_arc_sprint_and_shield(self):
        me = SelfState("utility")
        me.tick({"jump", "forward", "sprint"}, False, 0.0)
        f = me.fields(0.0)
        self.assertFalse(f["on_ground"])
        self.assertTrue(f["sprinting"])
        self.assertGreater(f["self_vy"], 0)
        for i in range(1, 15):
            me.tick({"forward", "sprint"}, False, i * 0.05)
        self.assertTrue(me.fields(1.0)["on_ground"], "the vanilla jump lands after about 12 ticks")
        self.assertGreater(me.fields(1.0)["self_speed"], 0.2)
        me.tick({"forward"}, True, 1.05)
        self.assertTrue(me.fields(1.05)["blocking"])
        self.assertTrue(me.fields(1.05)["has_shield"])
        self.assertFalse(SelfState("sword").fields(0)["has_shield"])

    def test_hotbar_items_and_cooldowns(self):
        me = SelfState("utility")
        self.assertTrue(all(me.fields(0)[k] for k in ("wind_ready", "pearl_ready", "web_ready", "apple_ready", "heal_ready", "bow_ready")))
        me.select(2)
        self.assertTrue(me.fields(0)["weapon_axe"])
        me.select(5)
        me.use_item(10.0)
        self.assertFalse(me.fields(10.5)["pearl_ready"], "the ender pearl cooldown")
        self.assertTrue(me.fields(11.1)["pearl_ready"])
        smp = SelfState("smp").fields(0)
        self.assertTrue(smp["wind_ready"] and smp["pearl_ready"])
        self.assertFalse(smp["web_ready"] or smp["bow_ready"], "items the kit does not carry are never ready")
        self.assertEqual(kit_of("axe"), "axe_shield")
        self.assertEqual(kit_of("nope"), "sword")

    def test_sprint_fov_compensation(self):
        self.assertEqual(effective_vfov(70, False), 70)
        self.assertAlmostEqual(effective_vfov(70, True), 70 * SPRINT_FOV_SCALE)
        self.assertAlmostEqual(effective_vfov(70, True, 0.0), 70, msg="FOV Effects 0 %: no widening")
        self.assertEqual(parse_fov_effect("0.5"), 0.5)
        self.assertEqual(parse_fov_effect(None), 1.0)
        self.assertEqual(build_keymap({"fovEffectScale": "0.25"})["fov_effect"], 0.25)
        ob = Observer(OBS_DIM)
        ob.me.sprinting = True
        for _ in range(12):
            ob.update_fov()
        self.assertAlmostEqual(ob.vfov, 70 * SPRINT_FOV_SCALE, places=2, msg="distances use the wider sprint view")

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_kit_layout_matches_bot_kit_js(self):
        js = ("const k = require('./bot/kit.js'); console.log(JSON.stringify({items: k.ITEM_ACTIONS, "
              "presets: Object.fromEntries(Object.entries(k.PRESETS).map(([n, p]) => [n, [Object.keys(p.hotbar), !!p.offhand]]))}))")
        out = json.loads(subprocess.run(["node", "-e", js], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
        self.assertEqual(out["items"], HOTBAR_ITEMS)
        self.assertEqual({n: (set(items), shield) for n, (items, shield) in out["presets"].items()}, KIT_ITEMS)


class FullObservation(unittest.TestCase):
    def test_all_43_fields_with_motion_hurt_and_own_body(self):
        ob = Observer(OBS_DIM, kit="axe_shield")
        t = 1.0
        for i in range(10):  # the target strafes left across the view
            ob.features(Detection(500 - 6 * i, 100, 580 - 6 * i, 260, W, H, 0.9), now=t + i / 120)
        f = ob.full_features(t + 10 / 120)
        self.assertEqual(set(f), set(OBS_FIELDS))
        self.assertGreater(f["d_yaw"], 0, "bearing moving left")
        self.assertTrue(f["has_shield"])
        ob.set_hud_hp(20, 2.0)
        ob.set_hud_hp(14, 2.1)
        self.assertGreater(ob.full_features(2.15)["hurt_recent"], 0.8, "the hearts dropped: we were hit")
        ob.register_hit(2.2, 1.0)
        g = ob.full_features(2.25)
        self.assertGreater(g["t_hurt_recent"], 0.8)
        self.assertLess(g["t_hp"], 20)
        obs = build_obs(g)
        self.assertEqual(len(obs), OBS_DIM)
        self.assertTrue(all(math.isfinite(x) for x in obs))

    def test_hurt_tint_is_read_from_the_box(self):
        f = np.zeros((H, W, 3), np.uint8)
        f[100:260, 500:580] = (30, 30, 200)  # BGR red
        self.assertTrue(hurt_tint(f, Detection(500, 100, 580, 260, W, H, 0.9)))
        self.assertFalse(hurt_tint(np.zeros((H, W, 3), np.uint8), Detection(500, 100, 580, 260, W, H, 0.9)))
        self.assertFalse(hurt_tint(f, None))

    def test_pipeline_coasts_through_a_short_detection_gap(self):
        from rl.tests.test_screen_vision import scene
        empty = scene()
        pipe = Pipeline(ListSource([scene((500, 150, 200)), empty, empty]), Observer(OBS_DIM))
        _, seen = pipe.step(now=1.0)
        self.assertTrue(seen)
        _, seen = pipe.step(now=1.05)
        self.assertTrue(seen, "one missed frame: the tracker keeps the target")
        _, seen = pipe.step(now=1.0 + LOST_RESET_S + 0.1)
        self.assertFalse(seen, "a longer gap drops it")


class Slices(unittest.TestCase):
    def test_each_tick_turn_is_split_into_whole_count_slices_that_sum_exactly(self):
        b, c = controller(120)
        c.apply([0, 0, 0, 0, 0, 0, 3, 0, 0])  # yaw bin 0 = hardest turn
        first = [e for e in b.events if e[0] == "move"]
        self.assertEqual(len(first), 1, "the first slice goes out with the action")
        while c.subtick():
            pass
        moves = [e for e in b.events if e[0] == "move"]
        self.assertLessEqual(len(moves), 6)
        total = sum(m[1] for m in moves)
        _, one = controller(120, mouse_interp=False)
        b1 = one.backend
        one.apply([0, 0, 0, 0, 0, 0, 3, 0, 0])
        self.assertEqual(total, sum(m[1] for m in b1.events if m[0] == "move"), "same total turn as a single move")
        self.assertTrue(all(isinstance(m[1], int) and isinstance(m[2], int) for m in moves), "whole mouse counts (GCD grid)")
        self.assertAlmostEqual(math.radians(-total / c.cpd), c.take_turn()[0], places=9, msg="the tracker learns every slice")

    def test_a_new_action_flushes_what_is_left_and_release_drops_it(self):
        b, c = controller(240)
        c.apply([0, 0, 0, 0, 0, 0, 3, 0, 0])
        c.apply([0, 0, 0, 0, 0, 0, 3, 0, 0])  # no sub-ticks in between: the first tick's remaining slices go out first
        _, ref = controller(240, mouse_interp=False)
        ref.apply([0, 0, 0, 0, 0, 0, 3, 0, 0])
        one_tick = sum(m[1] for m in ref.backend.events if m[0] == "move")
        sent = sum(m[1] for m in b.events if m[0] == "move")
        self.assertGreaterEqual(abs(sent), abs(one_tick), "the whole first tick was delivered")
        c.release()
        self.assertFalse(c.subtick(), "released: no slice is left")


class Hotbar(unittest.TestCase):
    def test_item_actions_1_to_9_press_the_bound_hotbar_key(self):
        from rl.keybinds import resolve
        b, c = controller(120)
        for n in range(1, 10):
            c.apply([0, 0, 0, 0, 0, 0, 0, 0, n])
            self.assertIn(("key", resolve(f"key.keyboard.{n}")[1], True), b.events, n)
            self.assertEqual(c.me.slot, n)
        self.assertFalse(c.me.fields(0)["weapon_axe"])
        c.apply([0, 0, 0, 0, 0, 0, 0, 0, 2])
        self.assertTrue(c.me.fields(0)["weapon_axe"])

    def test_right_click_uses_the_selected_item_once(self):
        b, c = controller(120, kit="utility")
        c.apply([0, 0, 0, 0, 0, 0, 0, 1, 4])  # wind charge, right mouse down
        c.apply([0, 0, 0, 0, 0, 0, 0, 1, 0])  # held: no second use
        self.assertFalse(c.me.fields(1000.1)["wind_ready"])
        self.assertTrue(c.me.fields(1001.0)["wind_ready"])
        self.assertEqual(sum(1 for e in b.events if e == ("mouse", "right", True)), 1)

    def test_an_attack_on_the_crosshair_counts_as_a_hit_on_the_target(self):
        b, c = controller(120)
        ob = Observer(OBS_DIM)
        c.pipeline = Pipeline(ListSource([]), ob)
        ob.measure_frame(Detection(W / 2 - 40, H / 2 - 80, W / 2 + 40, H / 2 + 80, W, H, 0.9), 1000.0)
        c.apply([0, 0, 0, 0, 1, 0, 0, 0, 0])
        self.assertEqual(ob.t_hit_at, 1000.0)
        self.assertLess(ob.t_hp, 20)


class PreviewAndSubticks(unittest.TestCase):
    def test_no_preview_without_a_viewer(self):
        from rl.tests.test_screen_vision import scene
        pipe = Pipeline(ListSource([scene((500, 150, 200))] * 4), Observer(OBS_DIM))
        pipe.step(now=1.0)
        self.assertIsNone(pipe.debug_jpeg(now=1.0))
        pipe.want_debug(now=1.0)
        self.assertIsNotNone(pipe.debug_jpeg(now=1.0))

    def test_subtick_loop_sends_slices_and_feeds_new_frames(self):
        try:
            from rl.play import screen_subticks
        except ImportError as exc:  # PyTorch / SB3 missing
            self.skipTest(str(exc))
        from rl.tests.test_screen_vision import scene
        b, c = controller(120)
        c.pipeline = Pipeline(ListSource([scene((500, 150, 200))] * 20), Observer(OBS_DIM))
        c.focused = True
        c.apply([0, 0, 0, 0, 0, 0, 3, 0, 0])
        t = [0.0]
        frames = screen_subticks(c, 0.0, sleep=lambda s: t.__setitem__(0, t[0] + s), clock=lambda: t[0])
        self.assertEqual(frames, 5, "120 FPS: 5 sub-ticks between two policy steps, each with a new frame")
        self.assertEqual(len([e for e in b.events if e[0] == "move"]), 6)
        self.assertAlmostEqual(t[0], 0.05 * 5 / 6, places=9)


class ScreenModeHasNoReactionDelay(unittest.TestCase):
    def test_reaction_delay_ticks_is_not_used_in_screen_control(self):
        src = (ROOT / "rl" / "play.py").read_text(encoding="utf-8")
        self.assertIn('delay_ticks = 0 if screen is not None else int(settings.get("reaction_delay_ticks"', src)


if __name__ == "__main__":
    unittest.main()
