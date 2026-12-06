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
            self.assertEqual(skills.resolve_enabled(m, None), ["on_by_default"])
            self.assertEqual(skills.resolve_enabled(m, {"enabled": ["off_by_default"], "disabled": ["on_by_default"]}), ["off_by_default"])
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
        expected = {"optimal_spacing_per_tick": 0.003, "facing_away_per_tick": -0.05, "missed_swing": -0.25, "early_swing_penalty": -0.25}
        shipped = json.loads((Path(__file__).resolve().parents[2] / "config" / "rewards.default.json").read_text())
        for key, value in expected.items():
            self.assertEqual(shipped[key], value)
            self.assertEqual(DEFAULTS[key], value)


if __name__ == "__main__":
    unittest.main()
