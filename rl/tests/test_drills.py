"""Phase 1: micro-skill drills, the custom action-head lock matrix and the drill ladder (rl/drills.py)."""
import math
import unittest

import numpy as np

from rl import drills
from rl.config import load_settings
from rl.stats import TrainingStats

ENV = load_settings()["env"]
FROZEN = [3, 3, 2, 2, 2, 9, 7, 2, 10]


class Registry(unittest.TestCase):
    def test_eight_unique_drills_and_valid_references(self):
        from rl.curriculum import STAGE_NODE

        self.assertEqual(len(drills.DRILLS), 8)
        self.assertEqual(len(set(drills.DRILL_IDS)), 8)
        for d in drills.DRILLS:
            self.assertIn(d["opponent"], STAGE_NODE, d["id"])
            self.assertIn(d["metric"], drills.METRICS, d["id"])
            self.assertTrue(set(d["locks"]) <= set(drills.LOCK_ORDER), d["id"])
            self.assertTrue(set(d["forced"]) <= set(drills.LOCK_ORDER), d["id"])

    def test_lock_groups_cover_every_frozen_head_exactly_once_and_the_contract_is_unchanged(self):
        heads = sorted(h for g in drills.LOCK_GROUPS.values() for h in g)
        self.assertEqual(heads, list(range(9)))
        self.assertEqual(ENV["action_dims"], FROZEN)
        self.assertEqual(ENV["obs_dim"] * ENV["frame_stack"], 172)

    def test_defaults_are_off(self):
        cfg = load_settings()["drills"]
        run = drills.DrillRun(cfg, ENV)
        self.assertFalse(run.running)
        self.assertEqual(run.plan(), {})


class Locking(unittest.TestCase):
    def test_look_lock_writes_the_zero_degree_bins_not_zero(self):
        plan = drills.lock_plan("", {"look": True}, ENV)
        self.assertEqual(plan, {5: ENV["yaw_bins_deg"].index(0), 6: ENV["pitch_bins_deg"].index(0)})
        self.assertNotEqual(plan[5], 0)

    def test_stare_drill_locks_everything_but_look(self):
        plan = drills.lock_plan("aim_stare", {}, ENV)
        self.assertEqual(sorted(plan), [0, 1, 2, 3, 4, 7, 8])
        self.assertTrue(all(v == 0 for v in plan.values()))

    def test_auto_click_forces_attack_on_and_custom_attack_lock_does_not_override_it(self):
        plan = drills.lock_plan("aim_click", {"attack": True}, ENV)
        self.assertEqual(plan[4], 1)
        self.assertNotIn(5, plan)  # aim stays free

    def test_lock_actions_copies_and_only_rewrites_planned_heads(self):
        acts = np.full((2, 3, 9), 1, dtype=np.int64)
        plan = {2: 0, 4: 1}
        out = drills.lock_actions(acts, plan)
        self.assertTrue((acts == 1).all())  # input untouched
        self.assertTrue((out[..., 2] == 0).all() and (out[..., 4] == 1).all())
        self.assertTrue((out[..., [0, 1, 3, 5, 6, 7, 8]] == 1).all())
        self.assertEqual(drills.lock_actions(acts, {99: 5}).tolist(), acts.tolist())  # unknown head ignored

    def test_clean_locks_ignores_garbage(self):
        self.assertEqual(drills.clean_locks(None), {k: False for k in drills.LOCK_ORDER})
        self.assertEqual(drills.clean_locks({"look": "yes", "jump": True, "fly": True})["jump"], True)
        self.assertFalse(drills.clean_locks({"look": 1})["look"])

    def test_env_step_async_applies_the_plan_after_the_skills_mask(self):
        from rl.env import ArenaVecEnv

        class Bridge:
            def request(self, *a, **k):
                return {}

        env = ArenaVecEnv(Bridge(), load_settings(), 2, 1, TrainingStats(2))
        env.drill_plan = drills.lock_plan("aim_stare", {}, ENV)
        env.step_async(np.full((2, 9), 1, dtype=np.int64))
        a = env._actions
        self.assertTrue((a[..., [0, 1, 2, 3, 4, 7, 8]] == 0).all())
        self.assertTrue((a[..., 5] == 1).all() and (a[..., 6] == 1).all())  # look heads stay as sampled
        env.drill_plan = {}
        env.step_async(np.full((2, 9), 1, dtype=np.int64))
        self.assertTrue((env._actions == 1).all())


def feed(stats, ticks, on_target, swings=0, hits=0, early=0):
    ev = {"ray_on_hitbox": True}
    for _ in range(on_target):
        stats.record_tick([0.0], [ev], [False])
    for _ in range(ticks - on_target):
        stats.record_tick([0.0], [{"ray_on_hitbox": False}], [False])
    for i in range(swings):
        stats.record_tick([0.0], [{"swing": True, "hit": i < hits, "early_swing": i < early}], [False])


class Ladder(unittest.TestCase):
    def test_aim_pct_counts_ray_on_hitbox_ticks(self):
        s = TrainingStats(1)
        self.assertIsNone(s.aim_pct)
        feed(s, 100, 70)
        self.assertAlmostEqual(s.aim_pct, 70.0)
        self.assertEqual(s.aim_ticks, 100)

    def test_mastery_needs_min_steps_samples_and_the_metric(self):
        d = drills.get_drill("aim_stare")
        s = TrainingStats(1)
        feed(s, 300, 250)
        self.assertFalse(drills.mastered(d, s, d["min_steps"] - 1))  # too early
        self.assertTrue(drills.mastered(d, s, d["min_steps"]))
        thin = TrainingStats(1)
        feed(thin, 50, 50)
        self.assertFalse(drills.mastered(d, thin, 10**6))  # < min_samples
        weak = TrainingStats(1)
        feed(weak, 300, 100)
        self.assertFalse(drills.mastered(d, weak, 10**6))

    def test_less_is_better_metric(self):
        d = drills.get_drill("cooldown_gate")
        s = TrainingStats(1)
        feed(s, 0, 0, swings=100, hits=50, early=4)
        self.assertTrue(drills.mastered(d, s, 10**6))
        s2 = TrainingStats(1)
        feed(s2, 0, 0, swings=100, hits=50, early=40)
        self.assertFalse(drills.mastered(d, s2, 10**6))

    def test_nan_or_missing_metric_never_passes(self):
        class Broken:
            aim_pct = float("nan")
            aim_ticks = 10**6

        self.assertIsNone(drills.metric_value(Broken(), "aim_pct"))
        self.assertFalse(drills.mastered(drills.get_drill("aim_stare"), Broken(), 10**6))
        self.assertIsNone(drills.metric_value(object(), "hit_pct"))
        self.assertTrue(math.isfinite(drills.metric_value(TrainingStats(1), "mean_reward") or 0.0))

    def test_ladder_advances_in_order_then_finishes(self):
        ids = list(drills.DRILL_IDS)
        for a, b in zip(ids, ids[1:]):
            self.assertEqual(drills.next_drill(a), b)
        self.assertIsNone(drills.next_drill(ids[-1]))
        self.assertIsNone(drills.next_drill("nope"))
        run = drills.DrillRun({"active": ids[-1], "ladder": {"enabled": True}}, ENV)
        run.begin(100)
        s = TrainingStats(1)
        feed(s, 0, 0, swings=200, hits=120)
        self.assertEqual(run.advance(s, 100 + 10**6), "")  # mastered the last drill -> ladder finished

    def test_ladder_off_or_no_drill_never_advances_and_stale_samples_are_cleared(self):
        s = TrainingStats(1)
        feed(s, 300, 290)
        self.assertIsNone(drills.DrillRun({"active": "aim_stare"}, ENV).advance(s, 10**6))
        run = drills.DrillRun({"active": "aim_stare", "ladder": {"enabled": True}}, ENV)
        run.begin(0)
        self.assertEqual(run.advance(s, 10**6), "aim_click")
        s.reset_drill_windows()
        self.assertIsNone(s.aim_pct)
        self.assertIsNone(run.advance(s, 10**6))  # nothing left from the previous drill

    def test_hud_payload_is_json_safe(self):
        import json

        run = drills.DrillRun({"active": "aim_click", "locks": {"look": True}}, ENV)
        json.dumps(run.hud(TrainingStats(1), 5))


class SessionWiring(unittest.TestCase):
    def _session(self):
        from rl.curriculum import Curriculum
        from rl.train import Session

        s = object.__new__(Session)
        cfg = load_settings()
        s.settings = cfg
        s.cur = Curriculum(cfg["curriculum"])
        s.drills = drills.DrillRun(None, cfg["env"])
        s.kit, s.kit_before_drill, s.warmed, s.model = "sword", None, False, None
        s.stats = TrainingStats(1)
        s.venv = type("V", (), {"drill_plan": {}})()
        s.applied = []
        s.apply_stage = lambda node, variant, stage: s.applied.append((node, variant, stage, s.kit))
        s.notify_hud = lambda: None
        return s

    def test_apply_drills_swaps_opponent_and_kit_then_restores_them(self):
        s = self._session()
        s.apply_drills({"active": "mace_swap"})
        self.assertEqual(s.applied[-1], ("scripted", "stand", "scripted_pvp_bot", "mace"))
        s.apply_drills({"active": ""})
        self.assertEqual(s.kit, "sword")
        self.assertEqual(s.applied[-1][2], s.cur.stage)
        self.assertEqual(s.venv.drill_plan, {})

    def test_lock_matrix_alone_applies_without_switching_the_stage(self):
        s = self._session()
        s.apply_drills({"active": "", "locks": {"look": True}})
        self.assertEqual(s.applied, [])
        self.assertEqual(sorted(s.venv.drill_plan), [5, 6])

    def test_a_drill_kit_never_outlives_a_restart(self):
        s = self._session()
        s.n, s.team, s.paused, s.blend = 1, 1, False, None
        s.apply_drills({"active": "mace_swap"})
        self.assertEqual(s.kit, "mace")
        s.paused, s.fixed, s.variant = False, False, "stand"
        carried = s.carry()
        self.assertEqual(carried["kit"], "sword")
        s2 = self._session()
        s2.kit = carried["kit"]
        s2.apply_drills({"active": "mace_swap"})
        s2.apply_drills({"active": ""})
        self.assertEqual(s2.kit, "sword")

    def test_drill_rounds_are_unrated_and_skip_pinned_pro_sparring(self):
        from rl.env import ArenaVecEnv

        class Bridge:
            def request(self, *a, **k):
                return {}

        s = self._session()
        env = ArenaVecEnv(Bridge(), load_settings(), 2, 1, TrainingStats(2))
        s.venv = env
        s.n, s.model, s.node_mode, s.fixed, s.league, s.blend = 2, None, "scripted", False, None, {"from": "standing_dummy", "at": 0}
        s.spar_counts = {}
        s.apply_drills({"active": "wtap_reset"})
        s.apply_sparring()  # (the real apply_stage calls it; the test stubs apply_stage)
        self.assertTrue(env.drill_unrated)
        self.assertEqual(env._round_ratings([{"done": True}, {"done": True}]), [None, None])
        self.assertIsNone(s.blend)
        self.assertEqual(list(env.spar), [None, None])
        s.apply_drills({"active": ""})
        self.assertFalse(env.drill_unrated)

    def test_advance_drill_switches_to_the_next_drill(self):
        s = self._session()
        s.apply_drills({"active": "aim_stare", "ladder": {"enabled": True}})
        s.advance_drill("aim_click")
        self.assertEqual(s.drills.active, "aim_click")
        self.assertEqual(s.drills.plan()[4], 1)

    def test_handle_event_routes_drills(self):
        s = self._session()
        seen = []
        s.reload_drills = lambda: seen.append(1)
        self.assertIsNone(s.handle_event({"type": "drills"}))
        self.assertEqual(seen, [1])


if __name__ == "__main__":
    unittest.main()
