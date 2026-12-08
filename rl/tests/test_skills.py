import json
import tempfile
import unittest
from pathlib import Path

from rl import skills
from rl.rewards import DEFAULTS, RewardCalculator


def write_skill(root: Path, sid: str, **extra) -> None:
    (root / sid).mkdir(parents=True)
    data = {"id": sid, "name": sid.title(), **extra}
    (root / sid / "skill.json").write_text(json.dumps(data), encoding="utf-8")


class DiscoveryTests(unittest.TestCase):
    def test_shipped_skills_are_valid(self):
        report = []
        found = skills.discover(report=report)
        self.assertEqual(report, [])
        self.assertEqual(sorted(skills.discover()), ["axe_pvp", "shield_pvp", "sword_pvp"])  # only the core set ships
        for sid in ("sword_pvp", "axe_pvp", "shield_pvp"):
            self.assertIn(sid, found)
        for m in found.values():
            for key in m["rewards"]:
                self.assertIn(key, DEFAULTS, f"{m['id']} claims unknown reward {key}")

    def test_new_folder_is_discovered_without_code_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_skill(root, "my_skill", category="utility", enabled_by_default=False)
            write_skill(root, "_template")  # ignored: starts with an underscore
            (root / "no_manifest").mkdir()
            self.assertEqual(list(skills.discover(root)), ["my_skill"])

    def test_invalid_skills_are_reported_not_fatal(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_skill(root, "bad_items", items=["laser"])
            (root / "bad_id").mkdir()
            (root / "bad_id" / "skill.json").write_text(json.dumps({"id": "other", "name": "x"}))
            (root / "broken").mkdir()
            (root / "broken" / "skill.json").write_text("{nope")
            write_skill(root, "fine")
            report = []
            self.assertEqual(list(skills.discover(root, report)), ["fine"])
            self.assertEqual({f for f, _ in report}, {"bad_items", "bad_id", "broken"})

    def test_resolve_enabled_uses_defaults_for_unknown_skills(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_skill(root, "on_by_default")
            write_skill(root, "off_by_default", enabled_by_default=False)
            m = skills.discover(root)
            self.assertEqual(skills.resolve_modes(m, None), {"on_by_default": "active", "off_by_default": "off"})
            self.assertEqual(skills.resolve_modes(m, {"enabled": ["off_by_default"], "disabled": ["on_by_default"]}), {"on_by_default": "off", "off_by_default": "active"})
            state = skills.state_for(m, ["off_by_default"])
            self.assertEqual((state["enabled"], state["disabled"]), (["off_by_default"], ["on_by_default"]))
            self.assertEqual(skills.resolve_modes(m, {"modes": {"on_by_default": "frozen"}}), {"on_by_default": "frozen", "off_by_default": "off"})


class GatingTests(unittest.TestCase):
    def test_disabled_skill_blocks_its_rewards_and_items(self):
        import numpy as np

        sset = skills.SkillSet(enabled=[s for s in skills.discover() if s != "axe_pvp"])
        self.assertIn("shield_disable_bonus", sset.blocked_rewards)
        self.assertNotIn("hit_landed", sset.blocked_rewards)  # core rewards are never gated
        acts = np.zeros((2, 1, 9), dtype=np.int64)
        acts[0, 0, -1] = skills.ITEM_ACTIONS.index("axe")
        acts[1, 0, -1] = skills.ITEM_ACTIONS.index("sword")
        out = sset.mask_actions(acts)
        self.assertEqual(out[0, 0, -1], 0)
        self.assertEqual(out[1, 0, -1], skills.ITEM_ACTIONS.index("sword"))
        self.assertEqual(acts[0, 0, -1], skills.ITEM_ACTIONS.index("axe"), "input must not be modified")

    def test_reward_calculator_skips_gated_rewards(self):
        with tempfile.TemporaryDirectory() as tmp:
            calc = RewardCalculator(Path(tmp) / "rewards.json")
            ev = {"hit": True, "shield_disable": True}
            full = calc.compute(ev)
            calc.skills = skills.SkillSet(enabled=[s for s in skills.discover() if s != "axe_pvp"])
            self.assertAlmostEqual(full - calc.compute(ev), DEFAULTS["shield_disable_bonus"])

    def test_python_hooks_adjust_reward_and_failures_are_contained(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_skill(root, "bonus", hooks={"python": "hooks.py"})
            (root / "bonus" / "hooks.py").write_text("def adjust_reward(reward, ev, values):\n    return reward + 5\n")
            write_skill(root, "boom", hooks={"python": "hooks.py"})
            (root / "boom" / "hooks.py").write_text("def adjust_reward(reward, ev, values):\n    raise RuntimeError('x')\n")
            sset = skills.SkillSet(enabled=["bonus", "boom"], skills_dir=root)
            self.assertEqual(sset.adjust_reward({}, 1.0, {}), 6.0)


class DefaultsTests(unittest.TestCase):
    def test_anti_pacifist_defaults_agree_everywhere(self):
        expected = {"optimal_spacing_per_tick": 0.03, "facing_away_per_tick": -0.04, "missed_swing_penalty": -0.12, "early_swing_penalty": -0.15}
        shipped = json.loads((Path(__file__).resolve().parents[2] / "config" / "rewards.default.json").read_text())
        for key, value in expected.items():
            self.assertEqual(shipped[key], value)
            self.assertEqual(DEFAULTS[key], value)


if __name__ == "__main__":
    unittest.main()


class RewardTests(unittest.TestCase):
    """Anti-pacifist defaults and the single-source reward file."""

    def calc(self, values=None):
        import json
        import tempfile

        from rl.rewards import RewardCalculator

        f = Path(tempfile.mkdtemp()) / "rewards.json"
        f.write_text(json.dumps(values or {}))
        return RewardCalculator(f)

    def test_defaults_come_from_the_shipped_json_and_are_anti_pacifist(self):
        import json

        from rl.config import CONFIG_DIR

        shipped = json.loads((CONFIG_DIR / "rewards.default.json").read_text())
        self.assertEqual(DEFAULTS, shipped)
        for k, v in {"optimal_spacing_per_tick": 0.03, "facing_away_per_tick": -0.04, "missed_swing_penalty": -0.12, "early_swing_penalty": -0.15}.items():
            self.assertEqual(DEFAULTS[k], v)

    def test_each_tick_rule_is_applied(self):
        c = self.calc()
        self.assertAlmostEqual(c.compute({"angle_deg": 10, "dist": 2.9}), 0.03)
        self.assertAlmostEqual(c.compute({"angle_deg": 90, "dist": 2.9}), -0.04)
        self.assertAlmostEqual(c.compute({"miss": True}), -0.12)
        self.assertAlmostEqual(c.compute({"early_swing": True}), -0.15)

    def test_anti_spam_penalty_cannot_be_switched_off_with_a_weapon_skill(self):
        c = self.calc()
        c.skills = skills.SkillSet(modes={s: "off" for s in skills.discover()})
        self.assertAlmostEqual(c.compute({"early_swing": True}), -0.15)
        self.assertAlmostEqual(c.compute({"miss": True}), -0.12)

    def test_non_finite_values_in_the_file_are_ignored(self):
        c = self.calc({"missed_swing_penalty": float("nan"), "kill_win": float("inf")})
        self.assertEqual(c.values["missed_swing_penalty"], DEFAULTS["missed_swing_penalty"])
        self.assertEqual(c.values["kill_win"], DEFAULTS["kill_win"])
