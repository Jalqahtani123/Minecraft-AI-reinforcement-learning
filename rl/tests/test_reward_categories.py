"""Category Reward Freeze Switches (config/settings.json rewards_enabled) in the Python reward path: a frozen category pays 0
(damage_taken included), the facing-away / stall round budget uses the UNMASKED death_loss, and the trainer picks the switch up
from settings.json on reload."""
import json
import tempfile
import unittest
from pathlib import Path

from rl.rewards import FACING_AWAY_BUDGET, RewardCalculator
from rl.skills import REWARD_CATEGORIES, SkillSet, category_blocked, normalize_categories


def calc(categories=None):
    tmp = Path(tempfile.mkdtemp())
    (tmp / "rewards.json").write_text("{}")
    settings = tmp / "settings.json"
    settings.write_text(json.dumps({"rewards_enabled": categories or {}}))
    c = RewardCalculator(tmp / "rewards.json")
    c.skills = SkillSet(settings_file=settings)
    return c, settings


class Categories(unittest.TestCase):
    def test_35_keys_in_5_categories(self):
        keys = [k for v in REWARD_CATEGORIES.values() for k in v]
        self.assertEqual(len(keys), 35)
        self.assertEqual(len(set(keys)), 35)
        self.assertEqual(normalize_categories(None), {k: True for k in REWARD_CATEGORIES})
        self.assertEqual(category_blocked({"survival_match": "no"}), set(), "only an explicit false freezes")

    def test_each_category_off_pays_zero_for_its_events(self):
        events = {"melee_combos": {"hit": True, "combo": 3}, "shields_utility": {"shield_disable": True, "pearl_play": True},
                  "movement_spacing": {"jump_reset": True, "empty_jump": True}, "survival_match": {"win": True, "damage_taken": 3.0}}
        for cid, ev in events.items():
            on, _ = calc()
            off, _ = calc({cid: False})
            self.assertNotEqual(on.compute(ev, None), 0.0, cid)
            self.assertEqual(off.compute(ev, None), 0.0, f"{cid} frozen pays 0")
            self.assertTrue(set(REWARD_CATEGORIES[cid]) <= off.skills.blocked_rewards, "unioned into SkillSet.blocked_rewards")

    def test_damage_taken_is_gated_by_survival_and_match(self):
        on, _ = calc()
        off, _ = calc({"survival_match": False})
        self.assertAlmostEqual(on.compute({"damage_taken": 2.0}, None), on.values["damage_taken"])
        self.assertEqual(off.compute({"damage_taken": 2.0}, None), 0.0)
        self.assertEqual(off.compute({"death": True, "ring_out": True}, None), 0.0)

    def test_survival_off_never_zeroes_the_facing_away_and_stall_budget(self):
        off, _ = calc({"survival_match": False})
        self.assertAlmostEqual(off.shaping_budget(), FACING_AWAY_BUDGET * abs(off.values["death_loss"]))
        self.assertGreater(off.shaping_budget(), 0)
        away = sum(off.compute({"angle_deg": 120, "dist": 3.0}, 0) for _ in range(40))
        self.assertAlmostEqual(away, 40 * off.values["facing_away_per_tick"], msg="facing-away still costs while Survival & Match is frozen")
        stall = [off.compute({"angle_deg": 5, "dist": 8.0}, 1) for _ in range(int(off.values["stall_grace_s"] / 0.05) + 5)]
        self.assertLess(stall[-1], 0.0, "passive stalling still costs while Survival & Match is frozen")
        total = sum(off.compute({"angle_deg": 120, "dist": 8.0}, 2) for _ in range(20 * 600))
        self.assertAlmostEqual(total, -off.shaping_budget(), places=6, msg="capped at the unmasked budget, not 0")

    def test_aim_off_freezes_facing_away_and_close_engagement(self):
        off, _ = calc({"aim_crosshair": False})
        self.assertEqual(off.compute({"angle_deg": 120, "dist": 3.0}, 0), 0.0)
        off.compute({"angle_deg": 5, "dist": 3.4}, 1)
        self.assertEqual(off.compute({"angle_deg": 5, "dist": 3.1}, 1), 0.0, "closing in at 3.1 (beyond the spacing band) pays nothing")

    def test_settings_change_is_picked_up_by_reload(self):
        c, settings = calc()
        self.assertNotEqual(c.compute({"win": True}, None), 0.0)
        import os
        import time
        settings.write_text(json.dumps({"rewards_enabled": {"survival_match": False}}))
        st = settings.stat()
        os.utime(settings, (st.st_atime, st.st_mtime + 5))
        time.sleep(0.01)
        c.reload()
        self.assertEqual(c.compute({"win": True}, None), 0.0)
        self.assertEqual(c.values["kill_win"], 15.0, "the saved weight itself is kept")


if __name__ == "__main__":
    unittest.main()
