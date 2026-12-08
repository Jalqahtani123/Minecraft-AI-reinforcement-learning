"""League Mix (training bar toggle): the league runs in every self-play stage while it is on, the anti-forgetting last_good checkpoint
becomes one more (read-only) opponent next to the scripted pro archetypes, and turning it off restores the LEARN 6/6 rule."""
import tempfile
import unittest
from pathlib import Path

from rl.config import load_settings
from rl.league import ARCHETYPE_IDS, LAST_GOOD_ID, MIX_STAGES, League, active_for, arch_key, ckpt_key


class MixStages(unittest.TestCase):
    def test_off_by_default_and_only_learn_6_runs_the_league(self):
        s = load_settings()
        self.assertFalse(s["league"]["mix"])
        self.assertTrue(active_for(s, "team_selfplay"))
        self.assertFalse(active_for(s, "parallel_selfplay"), "without League Mix the early self-play stage does not use the league")

    def test_mix_turns_the_league_on_in_every_selfplay_stage(self):
        s = {"league": {"enabled": True, "mix": True}}
        for stage in MIX_STAGES:
            self.assertTrue(active_for(s, stage), stage)
        self.assertFalse(active_for(s, "standing_dummy"), "the scripted warm-up stages stay as they are")
        self.assertFalse(active_for(s, "team_selfplay", pinned=True), "a pinned sparring brain still wins over the league")

    def test_mix_also_works_when_the_league_is_otherwise_disabled(self):
        self.assertTrue(active_for({"league": {"enabled": False, "mix": True}}, "parallel_selfplay"))


class LastGood(unittest.TestCase):
    def test_last_good_is_one_more_member_next_to_the_archetypes(self):
        lg = League()
        lg.add_checkpoint(LAST_GOOD_ID, 1500.0)
        kinds = sorted({m.kind for m in lg.members.values()})
        self.assertIn(ckpt_key(LAST_GOOD_ID), lg.members)
        self.assertEqual(len([m for m in lg.members.values() if m.kind == "archetype"]), len(ARCHETYPE_IDS))
        self.assertIn("checkpoint", kinds)
        picks = {lg.pick() for _ in range(3000)}
        self.assertIn(ckpt_key(LAST_GOOD_ID), picks, "the saved milestone is sampled")
        self.assertTrue(any(p == arch_key(a) for p in picks for a in ARCHETYPE_IDS), "and so are the scripted archetypes")
        lg.remove_checkpoint(LAST_GOOD_ID)
        self.assertNotIn(ckpt_key(LAST_GOOD_ID), lg.members)

    def test_load_last_good_reads_without_writing(self):
        try:
            import torch
        except ImportError:
            self.skipTest("PyTorch is not installed")
        from rl.league import Snapshots

        class Store:
            def __init__(self, root):
                self.root = root

            def path(self, brain):
                return self.root / brain

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            snaps = Snapshots(Store(root), "b")
            snaps._on_disk = lambda: True
            self.assertIsNone(snaps.load_last_good(), "no last_good yet")
            folder = root / "b" / LAST_GOOD_ID
            folder.mkdir(parents=True)
            torch.save({"policy_state_dict": {"w": torch.zeros(2)}}, folder / "weights.pt")
            (folder / "metadata.json").write_text('{"elo": 1432.5}', encoding="utf-8")
            before = sorted((p.name, p.stat().st_mtime_ns) for p in folder.iterdir())
            sd, elo = snaps.load_last_good()
            self.assertIn("w", sd)
            self.assertEqual(elo, 1432.5)
            self.assertEqual(before, sorted((p.name, p.stat().st_mtime_ns) for p in folder.iterdir()), "read only")


if __name__ == "__main__":
    unittest.main()
