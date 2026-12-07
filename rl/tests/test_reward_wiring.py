"""The 26 shipped reward weights are all wired, and spacing cannot be farmed without fighting."""
import json
import tempfile
import unittest
from pathlib import Path

from rl.config import CONFIG_DIR
from rl.rewards import DEFAULTS, EVENT_REWARD, SPACING_STALL_TICKS, RewardCalculator

# The Best Optimization (Recommended) values shipped in config/rewards.default.json.
EXPECTED = json.loads('''{"hit_landed":1.3,"sprint_crit_bonus":2,"w_tap_combo_bonus":1.1,"jump_reset_bonus":0.6,"hit_select_bonus":0.5,
"strafe_switch_bonus":0.05,"shield_disable_bonus":2,"shield_block_bonus":0.3,"wind_charge_play_bonus":0.8,
"pearl_play_bonus":1.2,"cobweb_trap_bonus":0.6,"bow_hit_bonus":1,"smart_heal_bonus":0.8,"wasted_heal_penalty":-0.5,
"outnumbered_retreat_bonus":0.1,"kill_win":15,"death_loss":-10,"damage_taken":-0.8,"ring_out_penalty":-12,"missed_swing":-0.05,
"early_swing_penalty":-0.15,"optimal_spacing_per_tick":0.03,"facing_away_per_tick":-0.05,"spacing_min":2.5,"spacing_max":3,
"facing_away_angle_deg":45}''')


def calc():
    tmp = Path(tempfile.mkdtemp()) / "rewards.json"
    tmp.write_text("{}")
    return RewardCalculator(tmp)


class Shipped(unittest.TestCase):
    def test_the_file_and_python_defaults_are_the_26_values(self):
        self.assertEqual(len(EXPECTED), 26)
        self.assertEqual(json.loads((CONFIG_DIR / "rewards.default.json").read_text()), EXPECTED)
        self.assertEqual(DEFAULTS, {k: float(v) for k, v in EXPECTED.items()})

    def test_every_key_is_wired_to_an_event_or_the_per_tick_shaping(self):
        per_tick = {"damage_taken", "optimal_spacing_per_tick", "facing_away_per_tick", "spacing_min", "spacing_max", "facing_away_angle_deg"}
        wired = set(EVENT_REWARD.values()) | per_tick
        self.assertEqual(wired, set(EXPECTED), "a reward key is dead (no event pays it) or an event pays an unknown key")

    def test_each_event_pays_exactly_its_weight(self):
        c = calc()
        for flag, key in EVENT_REWARD.items():
            self.assertAlmostEqual(c.compute({flag: True}, None), EXPECTED[key], places=9, msg=flag)
        self.assertAlmostEqual(c.compute({"damage_taken": 1.0}, None), -0.8)
        self.assertAlmostEqual(c.compute({"angle_deg": 10, "dist": 2.7}, None), 0.03)
        self.assertAlmostEqual(c.compute({"angle_deg": 10, "dist": 2.0}, None), 0.0, msg="outside spacing_min..spacing_max")
        self.assertAlmostEqual(c.compute({"angle_deg": 10, "dist": 3.5}, None), 0.0)
        self.assertAlmostEqual(c.compute({"angle_deg": 50, "dist": 2.7}, None), -0.05, msg="beyond facing_away_angle_deg")


class SpacingStall(unittest.TestCase):
    CALM = {"angle_deg": 5, "dist": 2.7}

    def test_spacing_stops_when_nobody_fights_and_resumes_after_a_hit(self):
        c = calc()
        paid = sum(c.compute(self.CALM, 0) for _ in range(SPACING_STALL_TICKS))
        self.assertAlmostEqual(paid, 0.03 * SPACING_STALL_TICKS, places=6, msg="paid while the stall window is open")
        for _ in range(500):
            self.assertEqual(c.compute(self.CALM, 0), 0.0, "farming spacing without fighting pays nothing")
        self.assertGreater(c.compute({**self.CALM, "hit": True}, 0), 1.0, "the hit itself still pays")
        self.assertAlmostEqual(c.compute(self.CALM, 0), 0.03, msg="a landed hit reopens the window")

    def test_taking_a_hit_also_restarts_the_clock_and_rounds_are_independent(self):
        c = calc()
        for _ in range(SPACING_STALL_TICKS + 50):
            c.compute(self.CALM, 0)
        self.assertEqual(c.compute(self.CALM, 0), 0.0)
        self.assertAlmostEqual(c.compute(self.CALM, 1), 0.03, msg="another bot's clock is its own")
        c.compute({**self.CALM, "damage_taken": 1.0}, 0)
        self.assertAlmostEqual(c.compute(self.CALM, 0), 0.03)
        for _ in range(SPACING_STALL_TICKS + 50):
            c.compute(self.CALM, 0)
        c.end_round(0)
        self.assertAlmostEqual(c.compute(self.CALM, 0), 0.03, msg="a new round starts a fresh window")

    def test_out_of_band_and_facing_away_ticks_do_not_open_a_loophole(self):
        c = calc()
        for _ in range(SPACING_STALL_TICKS + 10):
            c.compute({"angle_deg": 5, "dist": 6.0}, 0)  # circling far away still counts as stalling
        self.assertEqual(c.compute(self.CALM, 0), 0.0)

    def test_stall_ticks_is_an_extended_window(self):
        self.assertGreaterEqual(SPACING_STALL_TICKS, 100, "at least 5 seconds of ticks")


if __name__ == "__main__":
    unittest.main()
