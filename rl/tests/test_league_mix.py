"""League Mix (training bar toggle): the league runs in every self-play stage while it is on, the anti-forgetting last_good checkpoint
becomes one more (read-only) opponent next to the scripted pro archetypes, and turning it off restores the LEARN 6/6 rule."""
import tempfile
import unittest
from pathlib import Path

from rl.config import load_settings
import random

from rl.league import (ARCHETYPE_IDS, LAST_GOOD_ID, MIX_CHECKPOINT_SHARE, MIX_LATENCY_MS, MIX_STAGES, League, active_for, arch_key,
                       ckpt_key)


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




class MixShareAndLatency(unittest.TestCase):
    """League Mix: >= 35 % of the rounds against neural milestones (last_good + checkpoints), each neural opponent with a random
    0-60 ms reaction latency; without League Mix the shares and the instant opponents stay exactly as before."""

    def test_at_least_35_percent_neural_milestones_while_mixed(self):
        self.assertEqual((MIX_CHECKPOINT_SHARE, MIX_LATENCY_MS), (0.35, 60))
        lg = League({"mix": True}, rng=random.Random(11))
        lg.add_checkpoint(LAST_GOOD_ID, 1500.0)
        lg.add_checkpoint("elo2500_s1", 2500.0)
        sp, ap, cp = lg.shares()
        self.assertAlmostEqual(cp, 0.35)
        self.assertAlmostEqual(sp + ap + cp, 1.0)
        self.assertAlmostEqual(ap, 0.35, msg="the scripted pros keep their share; self-play gives way")
        picks = [lg.pick() for _ in range(6000)]
        self.assertGreaterEqual(sum(p.startswith("ckpt:") for p in picks) / len(picks), 0.33)
        rows = {r["id"]: r for r in lg.table()}
        self.assertAlmostEqual(sum(r["pick_pct"] for r in rows.values()), 100.0, delta=0.5)
        plain = League({}, rng=random.Random(11))
        self.assertAlmostEqual(plain.shares()[2], 0.30, msg="League Mix off: the 35 / 35 / 30 split is unchanged")

    def test_latency_is_0_to_60_ms_for_neural_opponents_only(self):
        lg = League({"mix": True}, rng=random.Random(5))
        lags = [lg.latency_ticks(ckpt_key(LAST_GOOD_ID)) for _ in range(4000)] + [lg.latency_ticks("latest") for _ in range(1000)]
        self.assertEqual(set(lags), {0, 1}, "0-60 ms = 0 or 1 tick")
        mean_ms = 50.0 * sum(lags) / len(lags)
        self.assertAlmostEqual(mean_ms, 30.0, delta=3.0, msg="averages the middle of 0-60 ms")
        self.assertEqual({lg.latency_ticks(arch_key(ARCHETYPE_IDS[0])) for _ in range(200)}, {0}, "scripted pros run in Node")
        self.assertEqual({League({}).latency_ticks("latest") for _ in range(50)}, {0}, "League Mix off: no latency")

    def test_a_lagged_arena_repeats_last_ticks_blue_action(self):
        import numpy as np

        from rl.env import ArenaVecEnv
        from rl.tests.test_league import EnvWiring

        class Pool:
            def __init__(self):
                self.k = 0

            def act(self, obs, groups, dims):
                self.k += 1
                return np.full((len(groups), len(dims)), self.k % 2, dtype=np.int64)

        br = EnvWiring.Bridge(2, 1)
        env = ArenaVecEnv(br, load_settings(), 2, 1, None)
        env.opponents = Pool()
        env.selfplay = True
        lg = League({"mix": True, "self_play_share": 1.0, "archetype_share": 0.0}, rng=random.Random(1))
        env.set_league(lg)
        env.opp_lag = [1, 0]
        env.reset()
        first = env._blue_actions()
        second = env._blue_actions()
        self.assertEqual(second[1][0][0], 0, "the instant arena acts on this tick's choice")
        self.assertEqual(second[0][0][0], first[0][0][0], "the lagged arena repeats last tick's choice (one tick = 50 ms)")


if __name__ == "__main__":
    unittest.main()
