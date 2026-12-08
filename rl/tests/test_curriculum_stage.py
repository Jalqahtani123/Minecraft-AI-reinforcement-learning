"""Manual Curriculum Stage Selector (dashboard -> {type: 'curriculum'} -> Session.set_curriculum)."""
import unittest

from rl.curriculum import STAGE_NODE, Curriculum, resolve_stage

STAGES = list(STAGE_NODE)
CFG = {"stages": STAGES, "enabled": True, "min_episodes": 100, "window": 100, "promote_win_rate": 0.75, "team_stage_size": 2}


class ResolveStageTests(unittest.TestCase):
    def test_accepts_index_fraction_name_and_auto(self):
        self.assertEqual(resolve_stage(STAGES, 1), 0)
        self.assertEqual(resolve_stage(STAGES, "3/6"), 2)
        self.assertEqual(resolve_stage(STAGES, "team_selfplay"), 5)
        self.assertIsNone(resolve_stage(STAGES, "auto"))
        self.assertIsNone(resolve_stage(STAGES, None))
        for bad in (0, 7, "x", "9/6"):
            with self.assertRaises(ValueError):
                resolve_stage(STAGES, bad)

    def test_jump_skips_promotion_and_sets_auto(self):
        cur = Curriculum(CFG)
        self.assertEqual(cur.jump(4, auto=False), "parallel_selfplay")
        self.assertFalse(cur.enabled)
        self.assertEqual(cur.label(), "5/6")
        with self.assertRaises(ValueError):
            cur.jump(6)


class SetCurriculumTests(unittest.TestCase):
    def _session(self, team=1):
        from rl.train import Session

        s = object.__new__(Session)
        s.cur = Curriculum(CFG)
        s.fixed = False
        s.blend = {"stage": "standing_dummy"}
        s.warmed = True
        s.team = team
        s.applied = []
        s.notices = []
        s.apply_stage = lambda node, variant, stage: s.applied.append((node, variant, stage))
        s.notify_hud = lambda: None
        s.carry = lambda: {"mode": "train", "stage": s.cur.stage, "curriculum": s.cur.enabled}
        s.bridge = type("B", (), {"notify": lambda self, m: s.notices.append(m)})()
        s.next_request = None
        return s

    def test_live_jump_applies_the_new_opponent(self):
        s = self._session()
        self.assertIsNone(s.set_curriculum(3, False))
        self.assertEqual(s.applied, [("mannequin", "jump", "jump_dummy")])
        self.assertFalse(s.cur.enabled)
        self.assertIsNone(s.blend)

    def test_team_stage_restarts_with_bigger_teams_at_that_stage(self):
        s = self._session(team=1)
        self.assertEqual(s.set_curriculum("6/6", True), "restart")
        self.assertEqual(s.next_request["team_size"], 2)
        self.assertEqual(s.next_request["stage"], "team_selfplay")
        self.assertTrue(s.next_request["curriculum"])

    def test_auto_only_and_bad_stage(self):
        s = self._session()
        self.assertIsNone(s.set_curriculum(None, False))
        self.assertFalse(s.cur.enabled)
        self.assertEqual(s.applied, [])
        self.assertIsNone(s.set_curriculum("nine", None))
        self.assertEqual(s.notices[-1]["level"], "error")

    def test_handle_event_routes_curriculum(self):
        s = self._session()
        self.assertIsNone(s.handle_event({"type": "curriculum", "stage": "scripted_pvp_bot", "auto": True}))
        self.assertEqual(s.cur.stage, "scripted_pvp_bot")


if __name__ == "__main__":
    unittest.main()
