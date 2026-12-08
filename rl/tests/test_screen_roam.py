"""Roam / Hunter Screen Control: the search sweep (screen.auto_search), its instant cancel when a target appears, visual
wall-stall avoidance, the anti-snap clamp (screen.max_turn_deg_per_frame) and aim smoothing, the 350 ms target-lock hysteresis,
the static-block filter (glass towers / fences), the pre-warmed startup and the Creator HUD. Pure logic: runs on any OS."""
import json
import time
import unittest
from pathlib import Path

import numpy as np

from rl.config import load_settings
from rl.keybinds import build_keymap
from rl.overlay import creator_scene, overlay_cfg, overlay_frame, overlay_scene
from rl.screen_control import MAX_TURN_DEG_PER_FRAME, PREWARM_BUDGET_MS, ScreenController, lock_hysteresis_s
from rl.screen_track import SEARCH_DEFAULTS, SearchSweep, limit_turn, search_cfg
from rl.screen_vision import OBS_DIM, ListSource, Observer, Pipeline, detect_target, ego_motion, focal_px, static_block_like
from rl.tests.test_keybinds import Backend
from rl.tests.test_screen_vision import H, W, alex, scene, stander

ROOT = Path(__file__).resolve().parents[2]


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


def controller(fps=120, **screen):
    s = load_settings()
    s["screen"] = {**s.get("screen", {}), "fps": fps, **screen}
    km = build_keymap()
    km.update(found=False, path=None)
    b = Backend()
    clock = Clock()
    c = ScreenController(s, b, clock=clock, countdown_s=0, keymap=km, active=True)
    return b, c, clock


def held_actions(c):
    return set(c.held)


def glass_tower(cx=W / 2 - 20, blocks=3, dist=5.0):
    """A 1-wide glass pillar: the sky / grass behind it, slightly tinted, with white block borders."""
    f = scene()
    b = focal_px(H, 70) / dist
    top = H / 2 + 0.6 * b - blocks * b
    x0, x1 = int(cx - b / 2), int(cx + b / 2)
    t = max(2, int(b / 16))
    for k in range(blocks):
        y0, y1 = int(top + k * b), int(top + (k + 1) * b)
        f[y0:y1, x0:x1] = np.clip(f[y0:y1, x0:x1].astype(np.int16) * 0.85 + np.array([40, 40, 30]), 0, 255).astype(np.uint8)
        for sl in ((slice(y0, y0 + t), slice(x0, x1)), (slice(y1 - t, y1), slice(x0, x1)), (slice(y0, y1), slice(x0, x0 + t)), (slice(y0, y1), slice(x1 - t, x1))):
            f[sl] = (250, 250, 245)
    return f


def fence_post(cx=W / 2, dist=6.0):
    f = scene()
    b = focal_px(H, 70) / dist
    ground = H / 2 + 0.9 * b
    pw = b * 4 / 16
    f[int(ground - 1.5 * b):int(ground), int(cx - pw / 2):int(cx + pw / 2)] = (70, 113, 143)  # oak fence post
    return f


class Defaults(unittest.TestCase):
    def test_shipped_screen_defaults(self):
        sc = json.loads((ROOT / "config" / "settings.default.json").read_text(encoding="utf-8"))["screen"]
        self.assertIs(sc["auto_search"], True)
        self.assertEqual((sc["search_sweep_deg"], sc["search_speed_deg_s"]), (85, 140))
        self.assertEqual(sc["lock_hysteresis_ms"], 350)
        self.assertEqual(sc["max_turn_deg_per_frame"], 6.5)
        self.assertEqual(sc["aim_smoothing"], 0.38)
        self.assertIs(sc["static_filter"], True)
        self.assertIs(sc["creator_hud"], True)
        self.assertEqual(sc["fps"], 120, "decoupled 120 FPS capture by default")
        self.assertEqual(MAX_TURN_DEG_PER_FRAME, 6.5)
        self.assertEqual(search_cfg(sc), {**SEARCH_DEFAULTS, "jump_every_s": sc["search_jump_every_s"], "stall_s": sc["search_stall_s"],
                                          "turn_deg": sc["search_turn_deg"]})
        self.assertEqual(search_cfg({"search_sweep_deg": "nope", "search_speed_deg_s": 99999})["sweep_deg"], 85.0)
        self.assertEqual(search_cfg({"search_speed_deg_s": 99999})["speed_deg_s"], 720.0)
        self.assertAlmostEqual(lock_hysteresis_s(sc), 0.35)
        self.assertAlmostEqual(lock_hysteresis_s({"lock_hysteresis_ms": "x"}), 0.35)
        self.assertAlmostEqual(lock_hysteresis_s({"lock_hysteresis_ms": 99999}), 2.0)


class Sweep(unittest.TestCase):
    def test_triangle_sweep_85_deg_at_140_deg_per_s_with_w_sprint_and_jumps(self):
        s = SearchSweep()
        t, offsets, jumps, total, full = 0.0, [], [], 0.0, 0
        for i in range(200):  # 10 s at 20 Hz
            out = s.step(t)
            self.assertTrue({"forward", "sprint"} <= out["keys"])
            total += out["yaw"]
            offsets.append(total)
            if "jump" in out["keys"]:
                jumps.append(round(t, 2))
            self.assertLessEqual(abs(out["yaw"]), 140 * 0.05 + 1e-6, "never faster than 140 degrees/s")
            full += abs(abs(out["yaw"]) - 7.0) < 1e-6
            t += 0.05
        self.assertGreater(full, 170, "a steady 7 degrees per tick except at the turnarounds")
        self.assertAlmostEqual(offsets[0], 7.0, msg="the first tick already sweeps, to the left")
        self.assertTrue(85.0 - 7.0 <= max(offsets) <= 85.0, max(offsets))  # sampled every 7 degrees: never past +-85
        self.assertTrue(-85.0 <= min(offsets) <= -85.0 + 7.0, min(offsets))
        self.assertEqual(out["pitch"], 0.0, "level pitch")
        starts = [j for k, j in enumerate(jumps) if k == 0 or j - jumps[k - 1] > 0.06]
        self.assertGreaterEqual(len(starts), 5)
        self.assertTrue(all(abs((b - a) - 1.6) < 0.06 for a, b in zip(starts, starts[1:])), starts)

    def test_pitch_eases_back_to_the_level_control_started_at(self):
        s = SearchSweep()
        self.assertLess(s.step(0.0, pitch_deg=30)["pitch"], 0)
        self.assertEqual(s.step(0.05, pitch_deg=30)["pitch"], -5.0, "at most 5 degrees a tick")
        self.assertGreater(s.step(0.1, pitch_deg=-4)["pitch"], 0)

    def test_wall_stall_jumps_first_then_turns_away_alternating_sides(self):
        s = SearchSweep()
        t = 0.0
        s.step(t)
        phases, turned = [], 0.0
        for _ in range(60):  # 3 s against a wall: the ground band never changes
            t += 0.05
            s.note_motion(0.2, t)
            out = s.step(t)
            phases.append(out["phase"])
            if out["phase"] == "stall_turn":
                turned += out["yaw"]
        self.assertIn("stall_jump", phases)
        self.assertIn("stall_turn", phases)
        self.assertLess(phases.index("stall_jump"), phases.index("stall_turn"), "jump first, turn after")
        self.assertGreaterEqual(s.stalls, 1)
        self.assertGreaterEqual(s.turns, 2, "still stuck after the first turn: a second one")
        self.assertNotEqual(s.turn_side, 1.0) if s.turns % 2 else self.assertEqual(s.turn_side, 1.0)

    def test_moving_ground_and_unknown_motion_never_count_as_a_stall(self):
        s = SearchSweep()
        t = 0.0
        s.step(t)
        for _ in range(40):
            t += 0.05
            s.note_motion(9.0 if int(t * 20) % 2 else None, t)
            self.assertNotIn(s.step(t)["phase"], ("stall_jump", "stall_turn"))
        self.assertEqual((s.stalls, s.turns), (0, 0))

    def test_limit_turn_keeps_the_direction(self):
        self.assertEqual(limit_turn(3, 4, 10), (3.0, 4.0))
        y, p = limit_turn(30, 40, 10)
        self.assertAlmostEqual(y, 6.0)
        self.assertAlmostEqual(p, 8.0)
        self.assertEqual(limit_turn(30, 0, 0), (30.0, 0.0), "0 = no limit")


class ControllerSearch(unittest.TestCase):
    def test_no_target_past_the_hysteresis_runs_the_search_and_paused_releases(self):
        b, c, clock = controller()
        c.apply(None, "No target visible in crosshair view", lost=True)
        self.assertEqual(held_actions(c), {"forward", "sprint"})
        self.assertTrue(c.search.active)
        self.assertIn("roaming", c.status())
        moves = [e for e in b.events if e[0] == "move"]
        self.assertTrue(moves and moves[0][1] < 0, "the sweep turns left first (mouse left)")
        clock.t += 0.05
        c.apply(None, "paused")
        self.assertEqual(c.held, set())
        self.assertFalse(c.search.active)

    def test_auto_search_off_releases_everything_like_before(self):
        b, c, _ = controller(auto_search=False)
        c.apply(None, "No target visible in crosshair view", lost=True)
        self.assertEqual(b.events, [])
        self.assertFalse(c.search.active)
        _, c2, _ = controller()
        c2.apply(None, "x", lost=True)
        self.assertFalse(c2.set_roam(False))
        self.assertEqual(c2.held, set(), "turning it off live stops a running search")

    def test_a_target_on_a_subtick_frame_cancels_the_search_within_8_ms(self):
        b, c, clock = controller(240)
        c.pipeline = Pipeline(ListSource([scene((470, 150, 200))] * 4), Observer(OBS_DIM))
        c.apply(None, "no target", lost=True)
        self.assertTrue(c._slices, "sweep slices are queued for the sub-ticks")
        self.assertTrue(c.pipeline.track_ego, "the wall-stall check runs while searching")
        t0 = time.perf_counter()
        self.assertTrue(c.pipeline.subtick(now=clock.t + 0.004))
        self.assertTrue(c.on_frame())
        elapsed = (time.perf_counter() - t0) * 1000
        self.assertFalse(c.search.active)
        self.assertEqual(c.held, set(), "W / Sprint / jump released at once")
        self.assertFalse(c.subtick(), "no further sweep slice after the target appeared")
        self.assertFalse(c.pipeline.track_ego)
        self.assertIsNotNone(c.cancel_ms)
        self.assertLess(c.cancel_ms, 8.0, "detection -> cancelled")
        self.assertLess(elapsed, 250, "frame processed + cancelled (detector included)")

    def test_brain_action_after_a_search_takes_over_cleanly(self):
        b, c, clock = controller()
        c.apply(None, "no target", lost=True)
        clock.t += 0.05
        c.apply([0, 1, 0, 0, 0, 7, 3, 0, 0])  # strafe left, small turn
        self.assertFalse(c.search.active)
        self.assertEqual(held_actions(c), {"left"})

    def test_search_re_equips_the_sword_when_a_utility_item_is_in_hand(self):
        from rl.keybinds import resolve
        b, c, _ = controller(kit="utility")
        c.apply([0, 0, 0, 0, 0, 7, 3, 0, 5])  # pearl in hand
        self.assertEqual(c.me.slot, 5)
        c.apply(None, "no target", lost=True)
        self.assertEqual(c.me.slot, 1)
        self.assertIn(("key", resolve("key.keyboard.1")[1], True), b.events)

    def test_frames_without_a_target_feed_the_wall_stall_check(self):
        b, c, clock = controller()
        c.pipeline = Pipeline(ListSource([scene()] * 4), Observer(OBS_DIM))
        c.apply(None, "no target", lost=True)
        c.pipeline.ego_motion = 0.1
        self.assertFalse(c.on_frame())
        self.assertIsNotNone(c.search.still_since)


class AntiSnap(unittest.TestCase):
    def test_aim_smoothing_sets_the_ease(self):
        _, c, _ = controller()
        self.assertAlmostEqual(c.accel, 1 - 0.38)
        _, c2, _ = controller(aim_smoothing=None)
        s = load_settings()
        self.assertAlmostEqual(c2.accel, float(s["aim"].get("acceleration", 0.8)), msg="no screen.aim_smoothing: the arena aim")

    def test_no_captured_frame_turns_more_than_6_5_degrees(self):
        for fps in (30, 120, 240):
            b, c, _ = controller(fps)
            for _ in range(3):  # the hardest turn, ticks in a row (the ease grows it toward 50 degrees)
                c.apply([0, 0, 0, 0, 0, 0, 3, 0, 0])
                while c.subtick():
                    pass
            per_tick_limit = 6.5 * max(1.0, fps / 20.0)
            moves = [e for e in b.events if e[0] == "move"]
            per_tick = sum(abs(m[1]) for m in moves[-c.subticks:]) / c.cpd
            self.assertLessEqual(per_tick, per_tick_limit + 1.0 / c.cpd + 1e-6, f"{fps} FPS")
            if per_tick_limit < 30:  # the hardest yaw bin is 30 degrees a tick: below ~92 FPS the clamp is what limits it
                self.assertGreater(per_tick, per_tick_limit * 0.9, "the clamp, not the request, limited it")
            slices = [abs(m[1]) / c.cpd for m in moves[-c.subticks:]]
            self.assertLessEqual(max(slices), 6.5 * max(1.0, fps / 20.0 / c.subticks) + 1.0 / c.cpd + 1e-6)


class Hysteresis(unittest.TestCase):
    def test_a_lost_target_stays_locked_for_350_ms_then_the_search_may_start(self):
        from rl.screen_vision import Detection
        det = Detection(W / 2 - 40, H / 2 - 80, W / 2 + 40, H / 2 + 80, W, H, 0.9)
        ob = Observer(OBS_DIM, lock_hysteresis_s=0.35)
        ob.measure_frame(det, 1.0)
        self.assertTrue(ob.visible(1.34), "340 ms without a detection: still locked")
        self.assertFalse(ob.visible(1.36), "past 350 ms: lost -> Roam / Hunter search")
        longer = Observer(OBS_DIM, lock_hysteresis_s=0.6)
        longer.measure_frame(det, 1.0)
        self.assertTrue(longer.visible(1.5))
        empty = scene()
        pipe = Pipeline(ListSource([scene((500, 150, 200))] + [empty] * 3), Observer(OBS_DIM))
        self.assertTrue(pipe.step(now=1.0)[1])
        self.assertEqual(pipe.info()["lock_hysteresis_ms"], 350)
        self.assertFalse(pipe.step(now=1.5)[1] and pipe.step(now=2.0)[1], "a long gap drops it")


class StaticBlocks(unittest.TestCase):
    def test_glass_towers_and_fence_posts_are_ignored_players_are_not(self):
        stats = {}
        for name, frame in (("glass 3 high", glass_tower()), ("glass 2 high", glass_tower(blocks=2)), ("glass far", glass_tower(blocks=4, dist=8)),
                            ("fence post", fence_post())):
            self.assertIsNotNone(detect_target(frame, static_filter=False), f"{name}: the raw detector would lock onto it")
            self.assertIsNone(detect_target(frame, stats=stats), f"{name}: filtered")
        self.assertGreaterEqual(stats["static"], 4)
        f = focal_px(H, 70)
        for blocks in (2.5, 4, 7, 10):
            h = 1.8 * f / blocks
            self.assertIsNotNone(detect_target(stander(W / 2 - 30, H / 2 - h * 0.45, h)), f"player at {blocks} blocks")
        self.assertIsNotNone(detect_target(alex()))
        self.assertIsNotNone(detect_target(scene((470, 150, 200))))

    def test_static_block_like_needs_a_still_rectangle(self):
        rect = np.ones((40, 12), bool)
        self.assertTrue(static_block_like(rect))
        self.assertFalse(static_block_like(rect, moving=0.2), "anything moving is never filtered")
        person = np.zeros((32, 16), bool)
        person[0:8, 4:12] = True  # head
        person[8:20, 0:16] = True  # arms + body
        person[20:32, 4:12] = True  # legs
        self.assertFalse(static_block_like(person))

    def test_the_pipeline_reports_what_it_filtered(self):
        pipe = Pipeline(ListSource([glass_tower()]), Observer(OBS_DIM))
        _, seen = pipe.step(now=1.0)
        self.assertFalse(seen)
        self.assertGreaterEqual(pipe.info()["static_rejected"], 1)
        raw = Pipeline(ListSource([glass_tower()]), Observer(OBS_DIM), static_filter=False)
        self.assertTrue(raw.step(now=1.0)[1])


class EgoMotion(unittest.TestCase):
    def ground(self, seed=3):
        rng = np.random.default_rng(seed)
        f = scene()
        tex = rng.integers(40, 200, (H // 8 + 1, W // 8 + 1, 1), dtype=np.uint8).repeat(8, 0).repeat(8, 1)[: H - H // 2, :W]
        f[H // 2:] = np.concatenate([tex // 2, tex, tex // 3], axis=2)
        return f

    def test_still_ground_with_our_own_turn_removed_reads_as_not_moving(self):
        import math
        a = self.ground()
        self.assertLess(ego_motion(a, a.copy()), 1.0)
        yaw = math.radians(3.0)  # we turned 3 degrees left: the picture moves right
        shift = int(round(focal_px(H, 70) * math.tan(yaw)))
        b = np.roll(a, shift, axis=1)
        self.assertLess(ego_motion(a, b, yaw), 4.0, "own turn compensated")
        self.assertGreater(ego_motion(a, b, 0.0), 10.0, "not compensated it would look like motion")

    def test_running_forward_changes_the_ground_and_a_plain_floor_gives_no_verdict(self):
        a = self.ground()
        b = np.roll(a, 9, axis=0)  # the ground flows toward the bottom as we run
        self.assertGreater(ego_motion(a, b), 10.0)
        plain = np.full((H, W, 3), (60, 150, 70), np.uint8)
        self.assertIsNone(ego_motion(plain, plain))
        self.assertIsNone(ego_motion(None, a))
        self.assertIsNone(ego_motion(a[:100], a))


class Startup(unittest.TestCase):
    def test_prewarm_and_f8_to_first_input_stay_under_150_ms(self):
        b, c, _ = controller()
        c.active = False
        calls = []
        warm = c.prewarm(lambda: calls.append(1))
        self.assertEqual(calls, [1], "one inference warms the brain")
        self.assertIsNotNone(warm)
        c.start()
        c.apply([1, 0, 0, 1, 0, 7, 3, 0, 0])
        self.assertIsNotNone(c.startup_ms)
        self.assertLess(c.startup_ms, PREWARM_BUDGET_MS)
        info = c.roam_info()
        self.assertEqual(info["startup_ms"], c.startup_ms)
        self.assertEqual(info["max_turn_deg_per_frame"], 6.5)
        self.assertTrue(info["auto_search"])

    def test_play_loop_prewarms_and_passes_the_lost_flag(self):
        src = (ROOT / "rl" / "play.py").read_text(encoding="utf-8")
        self.assertIn("screen.prewarm(", src)
        self.assertIn("lost=not paused and not ready[0] and screen.active", src)
        self.assertIn('getattr(screen, "on_frame", None)', src)
        self.assertIn('"screen_roam": screen.roam_info()', src)


class CreatorHud(unittest.TestCase):
    def test_config_and_the_lower_third(self):
        self.assertTrue(overlay_cfg({"screen": {}})["creator_hud"])
        self.assertFalse(overlay_cfg({"screen": {"creator_hud": False}})["creator_hud"])
        b, c, clock = controller()
        c.apply(None, "no target", lost=True)
        s = overlay_frame(c, "default_brain", 3100)
        self.assertEqual(s["lock"], "ROAMING")
        self.assertTrue(s["roam"]["active"])
        texts = [i[3] for i in overlay_scene({**s, "creator": True}, 1280, 720) if i[0] == "text"]
        self.assertIn("MC-RL-bot AI", texts)
        self.assertIn("ROAMING", texts)
        self.assertTrue(any(t.startswith("ROAMING · sweep") for t in texts), "the sweep gauge label")
        self.assertTrue(any("Hits 0/0" in t for t in texts))
        self.assertNotIn("MC-RL-bot AI", [i[3] for i in overlay_scene({**s, "creator": False}, 1280, 720) if i[0] == "text"])
        locked = [i[3] for i in creator_scene({"lock": "LOCKED", "status": "ACTIVE [F8]", "roam": {"hits": 3, "clicks": 4, "hit_pct": 75}}, 1280, 720) if i[0] == "text"]
        self.assertIn("LOCKED ON", locked)
        self.assertTrue(any("Hits 3/4 (75%)" in t for t in locked))

    def test_null_overlay_and_live_toggle(self):
        from rl.overlay import NullOverlay, ScreenOverlay
        self.assertFalse(NullOverlay().set_creator(True))
        o = ScreenOverlay({"mode": "full", "creator_hud": True, "corner": "top-right", "opacity": 0.9})
        o.update({"lock": "SEARCHING"})
        self.assertTrue(o.state["creator"])
        self.assertFalse(o.set_creator(False))
        self.assertFalse(o.state["creator"])


if __name__ == "__main__":
    unittest.main()
