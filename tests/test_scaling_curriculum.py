import unittest

from rl.config import load_settings
from rl.curriculum import STAGE_NODE, Curriculum, team_size_for
from rl.scaling import pick_batch_size, player_slots_needed, server_max_players, validate_arenas, validate_team_size
from rl.skill import SkillController, aim_alpha, clamp_skill, delay_steps


class ScalingTests(unittest.TestCase):
    def test_any_n_gives_valid_batch(self):
        for n in (1, 2, 3, 4, 5, 7, 8, 9, 10, 13, 16, 20, 24, 40, 64, 100):
            buffer = 512 * n
            b = pick_batch_size(512, n, 1024)
            self.assertGreaterEqual(b, 1)
            self.assertLessEqual(b, min(1024, buffer))
            self.assertEqual(buffer % b, 0, f"n={n} batch={b}")

    def test_known_values(self):
        self.assertEqual(pick_batch_size(512, 1, 1024), 512)
        self.assertEqual(pick_batch_size(512, 20, 1024), 1024)

    def test_validate(self):
        self.assertEqual(validate_arenas("4"), 4)
        for bad in (0, -3, "x", None):
            with self.assertRaises(ValueError):
                validate_arenas(bad)

    def test_team_size(self):
        for n in (1, 2, 3, 5, 10):
            self.assertEqual(validate_team_size(str(n)), n)
        for bad in (0, 11, "x", None):
            with self.assertRaises(ValueError):
                validate_team_size(bad)
        self.assertEqual(load_settings()["team_size"], 1)

    def test_player_slots(self):
        import tempfile
        from pathlib import Path

        self.assertEqual(player_slots_needed(20, 1), 41)
        self.assertEqual(player_slots_needed(20, 5), 201)
        with tempfile.TemporaryDirectory() as tmp:
            props = Path(tmp) / "server.properties"
            self.assertIsNone(server_max_players(props))
            props.write_text("motd=x\nmax-players=250\n")
            self.assertEqual(server_max_players(props), 250)


class CurriculumTests(unittest.TestCase):
    def setUp(self):
        self.cfg = load_settings()["curriculum"]

    def test_stage_order_and_nodes(self):
        cur = Curriculum(self.cfg)
        self.assertEqual(cur.stages, ["standing_dummy", "strafing_dummy", "jump_dummy", "scripted_pvp_bot",
                                      "parallel_selfplay", "team_selfplay"])
        self.assertEqual(set(cur.stages), set(STAGE_NODE))
        self.assertEqual(cur.node_mode(), ("mannequin", "stand"))
        self.assertEqual(cur.node_mode("jump_dummy"), ("mannequin", "jump"))
        self.assertEqual(cur.node_mode("team_selfplay"), ("selfplay", "stand"))

    def test_team_stage_needs_bigger_teams(self):
        self.assertEqual(self.cfg["team_stage_size"], 2)
        self.assertEqual(team_size_for("team_selfplay", 1, self.cfg), 2)
        self.assertEqual(team_size_for("team_selfplay", 5, self.cfg), 5)
        self.assertEqual(team_size_for("parallel_selfplay", 1, self.cfg), 1)

    def test_promotes_only_above_75_percent_with_enough_episodes(self):
        cur = Curriculum(self.cfg)
        self.assertFalse(cur.should_promote(0.75, 200))  # must EXCEED 75%
        self.assertFalse(cur.should_promote(0.9, 10))  # too few episodes
        self.assertFalse(cur.should_promote(None, 200))
        self.assertTrue(cur.should_promote(0.76, 100))

    def test_walks_to_final_stage_and_stops(self):
        cur = Curriculum(self.cfg)
        seen = [cur.stage]
        while cur.should_promote(0.9, 500):
            seen.append(cur.promote())
        self.assertEqual(len(seen), 6)
        self.assertEqual(seen[-1], "team_selfplay")
        self.assertTrue(cur.is_final)
        self.assertFalse(cur.should_promote(1.0, 500))

    def test_disabled(self):
        self.assertFalse(Curriculum(self.cfg, enabled=False).should_promote(1.0, 500))


class SkillTests(unittest.TestCase):
    def setUp(self):
        s = load_settings()["env"]
        self.yaw, self.pitch = s["yaw_bins_deg"], s["pitch_bins_deg"]
        self.neutral = [0, 0, 0, 0, 0, self.yaw.index(0), self.pitch.index(0), 0, 0]

    def test_skill_10_is_passthrough(self):
        ctl = SkillController(self.yaw, self.pitch, self.neutral, 10)
        a = [1, 0, 1, 0, 1, 6, 4, 1, 3]
        self.assertEqual(ctl.process(a), a)

    def test_low_skill_delays_and_smooths(self):
        ctl = SkillController(self.yaw, self.pitch, self.neutral, 1)
        self.assertEqual(ctl.delay, 3)
        a = [1, 0, 0, 0, 1, 8, 4, 0, 0]
        outs = [ctl.process(a) for _ in range(5)]
        self.assertEqual(outs[0], self.neutral)  # reaction delay: neutral until the queue fills
        self.assertEqual(outs[2], self.neutral)
        self.assertEqual(outs[3][4], 1)  # attack arrives 3 steps late
        self.assertLess(self.yaw[outs[3][5]], 30)  # aim is damped (not the full +30 bin)

    def test_ranges(self):
        self.assertEqual(clamp_skill(99), 10)
        self.assertEqual(clamp_skill(0), 1)
        self.assertEqual((delay_steps(10), delay_steps(1)), (0, 3))
        self.assertAlmostEqual(aim_alpha(10), 1.0)
        self.assertAlmostEqual(aim_alpha(1), 0.2)


if __name__ == "__main__":
    unittest.main()
