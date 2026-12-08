"""The 37 shipped reward weights are all wired, and spacing cannot be farmed without fighting."""
import json
import tempfile
import unittest
from pathlib import Path

from rl.config import CONFIG_DIR
from rl.rewards import (CLOSE_ENGAGE_TICKS, CROSSHAIR_LOCK_CAP, DEFAULTS, EVENT_REWARD, MUTUAL_GRACE_TICKS, MUTUAL_RANGE, MUTUAL_STEP,
                        SPACING_STALL_TICKS, RewardCalculator)

# The Best Optimization (Recommended) values shipped in config/rewards.default.json (Relentless Rush inside-reach defaults).
EXPECTED = json.loads('''{"hit_landed":1.6,"sprint_crit_bonus":2,"falling_crit_bonus":1,"w_tap_combo_bonus":1.1,"combo_2_bonus":0.85,"combo_3_bonus":1.35,"combo_4_bonus":1.85,"forward_pressure_bonus":0.8,"jump_reset_bonus":0.75,"hit_select_bonus":0.5,"strafe_switch_bonus":0.05,"shield_disable_bonus":1.8,"shield_block_bonus":0.3,"wind_charge_play_bonus":0.5,"pearl_play_bonus":1.3,"cobweb_trap_bonus":0.6,"bow_hit_bonus":1,"smart_heal_bonus":0.8,"wasted_heal_penalty":-0.5,"outnumbered_retreat_bonus":0.1,"kill_win":15,"death_loss":-10,"damage_taken":-0.8,"ring_out_penalty":-22,"missed_swing_penalty":-0.12,"early_swing_penalty":-0.15,"empty_jump_penalty":-0.02,"passive_stall_per_s":-0.15,"optimal_spacing_per_tick":0.03,"close_engagement_bonus":0.06,"crosshair_lock_per_tick":0.04,"on_target_hit_bonus":0.85,"facing_away_per_tick":-0.04,"spacing_min":2.35,"spacing_max":2.95,"facing_away_angle_deg":40,"stall_grace_s":2.5}''')


def calc():
    tmp = Path(tempfile.mkdtemp()) / "rewards.json"
    tmp.write_text("{}")
    return RewardCalculator(tmp)


def spacing_only():
    """A calculator without the mutual-passivity breaker (passive_stall_per_s 0 switches it off), so the spacing / close
    engagement windows can be measured on their own."""
    c = calc()
    c.values["passive_stall_per_s"] = 0.0
    return c


class Shipped(unittest.TestCase):
    def test_the_file_and_python_defaults_are_the_37_values(self):
        self.assertEqual(len(EXPECTED), 37)
        self.assertEqual(json.loads((CONFIG_DIR / "rewards.default.json").read_text()), EXPECTED)
        self.assertEqual(DEFAULTS, {k: float(v) for k, v in EXPECTED.items()})

    def test_every_key_is_wired_to_an_event_or_the_per_tick_shaping(self):
        per_tick = {"damage_taken", "optimal_spacing_per_tick", "close_engagement_bonus", "facing_away_per_tick", "spacing_min", "spacing_max", "facing_away_angle_deg",
                    "combo_2_bonus", "combo_3_bonus", "combo_4_bonus", "passive_stall_per_s", "stall_grace_s",
                    "crosshair_lock_per_tick", "on_target_hit_bonus"}
        wired = set(EVENT_REWARD.values()) | per_tick
        self.assertEqual(wired, set(EXPECTED), "a reward key is dead (no event pays it) or an event pays an unknown key")

    def test_each_event_pays_exactly_its_weight(self):
        c = calc()
        for flag, key in EVENT_REWARD.items():
            self.assertAlmostEqual(c.compute({flag: True}, None), EXPECTED[key], places=9, msg=flag)
        self.assertAlmostEqual(c.compute({"damage_taken": 1.0}, None), -0.8)
        self.assertAlmostEqual(c.compute({"angle_deg": 10, "dist": 2.9}, None), 0.03)
        self.assertAlmostEqual(c.compute({"angle_deg": 10, "dist": 2.3}, None), 0.0, msg="below spacing_min 2.35")
        self.assertAlmostEqual(c.compute({"angle_deg": 10, "dist": 3.0}, None), 0.0, msg="beyond spacing_max 2.95")
        self.assertAlmostEqual(c.compute({"angle_deg": 10, "dist": 2.0}, None), 0.0, msg="outside spacing_min..spacing_max")
        self.assertAlmostEqual(c.compute({"angle_deg": 10, "dist": 3.5}, None), 0.0)
        self.assertAlmostEqual(c.compute({"angle_deg": 50, "dist": 2.9}, None), -0.04, msg="beyond facing_away_angle_deg")


class CrosshairLock(unittest.TestCase):
    """Aim & Crosshair: crosshair_lock_per_tick (capped per round) and on_target_hit_bonus (Anti-Miss Calibration)."""

    def test_lock_pays_per_tick_while_the_ray_is_on_the_hitbox(self):
        c = calc()
        self.assertAlmostEqual(c.compute({"ray_on_hitbox": True, "angle_deg": 5, "dist": 4.0}, 0), 0.04)
        self.assertAlmostEqual(c.compute({"ray_on_hitbox": False, "angle_deg": 5, "dist": 4.0}, 0), 0.0)
        self.assertAlmostEqual(c.compute({"ray_on_hitbox": True}, 0), 0.0, msg="no enemy (dist 0): no lock")

    def test_lock_is_capped_per_round_by_the_unmasked_death_loss_budget(self):
        c = calc()
        tick = {"ray_on_hitbox": True, "angle_deg": 5, "dist": 4.0}
        for i in range(400):
            c.compute(dict(tick, hit=(i % 50 == 0)), 1)  # a hit every 2.5 s keeps the fight live
        paid = c._round[1]["crosshair_lock"]
        budget = 0.4 * abs(EXPECTED["death_loss"])
        self.assertEqual(CROSSHAIR_LOCK_CAP, 3.0)
        self.assertAlmostEqual(paid, min(budget, CROSSHAIR_LOCK_CAP), places=6, msg="0.04 a tick stops after 3.0 per round")
        self.assertLess(paid, EXPECTED["kill_win"] / 2, "a locked crosshair never out-pays half a win")
        c.skills.blocked_rewards = set(c.skills.blocked_rewards) | {"death_loss"}  # Survival & Match frozen: budget from the unmasked weight
        self.assertAlmostEqual(c.shaping_budget(), budget)
        c.end_round(1)
        self.assertAlmostEqual(c.compute(tick, 1), 0.04, msg="the next round refills the budget")

    def test_on_target_hit_pays_only_with_the_ray_on_the_hitbox(self):
        c = calc()
        self.assertAlmostEqual(c.compute({"hit": True, "ray_on_hitbox": True}, None), 1.6 + 0.85)
        self.assertAlmostEqual(c.compute({"hit": True, "ray_on_hitbox": False}, None), 1.6)
        self.assertAlmostEqual(c.compute({"ray_on_hitbox": True, "miss": True}, None), -0.12, msg="a miss is never an on-target hit")

    def test_frozen_aim_category_pays_neither(self):
        c = calc()
        c.skills.blocked_rewards = set(c.skills.blocked_rewards) | {"crosshair_lock_per_tick", "on_target_hit_bonus"}
        self.assertAlmostEqual(c.compute({"hit": True, "ray_on_hitbox": True, "angle_deg": 5, "dist": 4.0}, 0), 1.6)


class ProRebalance(unittest.TestCase):
    """Combo chains, passive stalling, falling crits, forward pressure and empty jumps (Section 1 rebalance)."""

    def test_combo_hits_pay_their_multiplier_on_top_of_the_hit(self):
        c = calc()
        hit = EXPECTED["hit_landed"]
        self.assertAlmostEqual(c.compute({"hit": True, "combo": 1}, None), hit)
        self.assertAlmostEqual(c.compute({"hit": True, "combo": 2}, None), hit + 0.85)
        self.assertAlmostEqual(c.compute({"hit": True, "combo": 3}, None), hit + 1.35)
        self.assertAlmostEqual(c.compute({"hit": True, "combo": 7}, None), hit + 1.85, msg="4th and later")
        self.assertAlmostEqual(c.compute({"combo": 3}, None), 0.0, msg="no hit, no combo money")

    def test_new_events_pay_exactly_their_weight(self):
        c = calc()
        self.assertAlmostEqual(c.compute({"falling_crit": True}, None), 1.0)
        self.assertAlmostEqual(c.compute({"forward_pressure": True}, None), 0.8)
        self.assertAlmostEqual(c.compute({"miss": True}, None), -0.12, msg="missed_swing_penalty: a clean miss")
        self.assertAlmostEqual(c.compute({"empty_jump": True}, None), -0.02)
        self.assertAlmostEqual(c.compute({"early_swing": True}, None), -0.15)
        self.assertAlmostEqual(c.compute({"ring_out": True}, None), -22)

    def test_passive_stall_starts_after_the_grace_and_spares_closing_or_in_range_bots(self):
        c = calc()
        far = {"angle_deg": 5, "dist": 6.0}
        grace = int(EXPECTED["stall_grace_s"] / 0.05)
        self.assertEqual(sum(c.compute(far, 0) for _ in range(grace)), 0.0, "no penalty inside the grace period")
        self.assertAlmostEqual(c.compute(far, 0), EXPECTED["passive_stall_per_s"] * 0.05)
        self.assertEqual(c.compute({"angle_deg": 5, "dist": 5.9}, 0), 0.0, "closing in (0.1 block/tick) is not stalling")
        self.assertAlmostEqual(c.compute({"angle_deg": 5, "dist": 2.0}, 0), EXPECTED["close_engagement_bonus"],
                               msg="inside 3.1 blocks is not stalling (closing in at 2 blocks pays close engagement instead)")
        self.assertEqual(c.compute({"angle_deg": 5, "dist": 2.0}, 0), 0.0, "holding 2 blocks: neither stalling nor closing")
        c.compute({**far, "hit": True}, 0)
        self.assertEqual(c.compute(far, 0), 0.0, "a hit restarts the clock")

    def test_a_whole_round_of_stalling_never_costs_more_than_dying(self):
        c = calc()
        total = sum(c.compute({"angle_deg": 5, "dist": 8.0}, 0) for _ in range(20 * 600))
        self.assertGreaterEqual(total, 0.4 * EXPECTED["death_loss"] - 1e-9)
        self.assertGreater(total, EXPECTED["death_loss"])


class CloseEngagement(unittest.TestCase):
    """close_engagement_bonus: facing and closing in at 1.8-3.2 blocks pays every tick; never while backing off, facing away,
    outside the band or after a stall without hits."""

    def test_closing_in_while_facing_pays_inside_the_band_only(self):
        c = spacing_only()
        bonus = EXPECTED["close_engagement_bonus"]
        self.assertEqual(bonus, 0.06)
        spacing = EXPECTED["optimal_spacing_per_tick"]
        c.compute({"angle_deg": 5, "dist": 3.6}, 0)
        self.assertAlmostEqual(c.compute({"angle_deg": 5, "dist": 3.3}, 0), 0.0, msg="3.3 blocks: outside the band")
        self.assertAlmostEqual(c.compute({"angle_deg": 5, "dist": 3.1}, 0), bonus, msg="closing at 3.1: close engagement (beyond the 2.95 spacing edge)")
        self.assertAlmostEqual(c.compute({"angle_deg": 5, "dist": 2.5}, 0), bonus + spacing, msg="closing at 2.5: close engagement + spacing")
        self.assertAlmostEqual(c.compute({"angle_deg": 5, "dist": 2.6}, 0), spacing, msg="backing off pays no close engagement")
        self.assertAlmostEqual(c.compute({"angle_deg": 60, "dist": 2.3}, 0), -0.04, msg="facing away is no engagement")
        self.assertAlmostEqual(c.compute({"angle_deg": 5, "dist": 1.6}, 0), 0.0, msg="inside 1.8 blocks: too close")
        self.assertAlmostEqual(c.compute({"angle_deg": 5, "dist": 2.5}, None), spacing, msg="no slot, no closing measure")

    def test_it_cannot_be_farmed_without_hits(self):
        c = spacing_only()
        paid = 0.0
        for k in range(2000):  # rock back and forth inside the band for 100 s without a hit
            paid += c.compute({"angle_deg": 5, "dist": 3.0 if k % 2 else 2.0}, 0)
        self.assertLess(paid, EXPECTED["close_engagement_bonus"] * (CLOSE_ENGAGE_TICKS + 1) + 1e-9, "stops after CLOSE_ENGAGE_TICKS calm ticks")
        self.assertGreater(paid, 0.0)
        self.assertLess(paid, EXPECTED["kill_win"] / 2)


class SpacingStall(unittest.TestCase):
    CALM = {"angle_deg": 5, "dist": 2.9}

    def test_spacing_stops_when_nobody_fights_and_resumes_after_a_hit(self):
        c = spacing_only()
        paid = sum(c.compute(self.CALM, 0) for _ in range(SPACING_STALL_TICKS))
        self.assertAlmostEqual(paid, 0.03 * SPACING_STALL_TICKS, places=6, msg="paid while the stall window is open")
        for _ in range(500):
            self.assertEqual(c.compute(self.CALM, 0), 0.0, "farming spacing without fighting pays nothing")
        self.assertGreater(c.compute({**self.CALM, "hit": True}, 0), 1.0, "the hit itself still pays")
        self.assertAlmostEqual(c.compute(self.CALM, 0), 0.03, msg="a landed hit reopens the window")

    def test_taking_a_hit_also_restarts_the_clock_and_rounds_are_independent(self):
        c = spacing_only()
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
        c = spacing_only()
        for _ in range(SPACING_STALL_TICKS + 10):
            c.compute({"angle_deg": 5, "dist": 6.0}, 0)  # circling far away still counts as stalling
        self.assertEqual(c.compute(self.CALM, 0), 0.0)

    def test_stall_ticks_is_an_extended_window(self):
        self.assertGreaterEqual(SPACING_STALL_TICKS, 100, "at least 5 seconds of ticks")


class MutualPassivity(unittest.TestCase):
    """Anti-stall breaker: both fighters within 4.2 blocks for > 50 ticks with zero landed swings -> an escalating penalty
    (-0.02 a tick, growing by -0.02 per second), paid through the passive-stall channel and capped by the round budget."""
    STAND = {"angle_deg": 10, "dist": 2.0}  # point-blank, facing, nobody swings (the frozen 1v1)

    def test_escalates_after_the_grace_window_and_any_landed_hit_resets_it(self):
        self.assertEqual((MUTUAL_RANGE, MUTUAL_GRACE_TICKS, MUTUAL_STEP), (4.2, 50, 0.02))
        c = calc()
        pays = [c.compute(self.STAND, 0) for _ in range(MUTUAL_GRACE_TICKS)]
        self.assertTrue(all(p == 0 for p in pays), "the first 2.5 s of a stand-off are free")
        first = c.compute(self.STAND, 0)
        self.assertAlmostEqual(first, -0.02)
        later = [c.compute(self.STAND, 0) for _ in range(40)]
        self.assertLess(later[-1], first - 0.03, "escalates by -0.02 per second")
        self.assertGreater(c._round[0]["passive_stall"], -0.4 * 10 - 1e-9)
        self.assertGreater(c.compute({**self.STAND, "hit": True}, 0), 1.0, "a landed hit pays and resets the clock")
        self.assertAlmostEqual(c.compute(self.STAND, 0), 0.0)
        for _ in range(60):
            c.compute(self.STAND, 0)
        c.compute({**self.STAND, "damage_taken": 1.0}, 0)  # the other fighter landed: the stand-off is broken too
        self.assertAlmostEqual(c.compute(self.STAND, 0), 0.0)

    def test_never_costs_more_than_dying_and_stays_off_at_range_or_when_disabled(self):
        c = calc()
        total = sum(c.compute(self.STAND, 0) for _ in range(4000))
        self.assertGreaterEqual(total, -0.4 * abs(EXPECTED["death_loss"]) - 1e-6, "shares the facing-away round budget")
        far = calc()
        self.assertEqual(sum(far.compute({"angle_deg": 10, "dist": 4.5}, 0) for _ in range(30)), 0.0)
        off = spacing_only()
        self.assertEqual(sum(off.compute(self.STAND, 0) for _ in range(200)), 0.0, "passive_stall_per_s 0 switches it off")
        frozen = calc()
        frozen.skills.blocked_rewards = set(frozen.skills.blocked_rewards) | {"passive_stall_per_s"}
        self.assertEqual(sum(frozen.compute(self.STAND, 0) for _ in range(200)), 0.0, "frozen with its category")
        self.assertEqual(len(DEFAULTS), 37, "no new reward key")


if __name__ == "__main__":
    unittest.main()
