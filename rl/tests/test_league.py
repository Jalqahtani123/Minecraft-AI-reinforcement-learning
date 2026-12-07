"""LEARN 6/6 Pro League: PFSP picks, per-opponent telemetry, Elo only from rated opponents, checkpoint files that never touch
the brain's own files, and the env sending per-arena archetype controllers to Node."""
import hashlib
import random
import tempfile
import unittest
from pathlib import Path

try:
    import torch  # noqa: F401
    from stable_baselines3 import PPO  # noqa: F401
    HAVE_RL = True
except ImportError:
    HAVE_RL = False

from rl.config import load_settings
from rl.league import (ARCHETYPE_IDS, League, Snapshots, active_for, arch_key, ckpt_key, due_milestones, prune_choice)
from rl.stats import TrainingStats


class PFSP(unittest.TestCase):
    def test_members_are_self_play_plus_the_8_archetypes(self):
        lg = League()
        self.assertEqual(len(ARCHETYPE_IDS), 8)
        self.assertEqual(sorted(m.kind for m in lg.members.values()).count("archetype"), 8)
        self.assertIn("latest", lg.members)

    def test_harder_opponents_are_picked_more_often(self):
        lg = League({"self_play_share": 0.0, "archetype_share": 1.0}, rng=random.Random(1))
        for _ in range(40):
            lg.record(arch_key("Pro_WTap_Rusher"), "win")  # beaten every time
            lg.record(arch_key("Pro_HitSelect_Baiter"), "loss")  # never beaten
        w_easy = lg.weight(lg.members[arch_key("Pro_WTap_Rusher")])
        w_hard = lg.weight(lg.members[arch_key("Pro_HitSelect_Baiter")])
        self.assertAlmostEqual(w_easy, 0.05)
        self.assertAlmostEqual(w_hard, 1.05)
        picks = [lg.pick() for _ in range(4000)]
        self.assertGreater(picks.count(arch_key("Pro_HitSelect_Baiter")), 8 * picks.count(arch_key("Pro_WTap_Rusher")))
        self.assertGreater(picks.count(arch_key("Pro_WTap_Rusher")), 0, "an easy opponent still shows up now and then")

    def test_unknown_opponents_start_as_a_coin_flip(self):
        lg = League({"prior_games": 5})
        m = lg.members[arch_key("Pro_Strafe_Mixup")]
        self.assertEqual(m.win_rate(5), 0.5)
        lg.record(m.key, "win")
        self.assertAlmostEqual(m.win_rate(5), (1 + 0.5 * 4) / 5, msg="one win is not yet 100 %")

    def test_shares_split_self_play_archetypes_and_checkpoints(self):
        lg = League({"self_play_share": 0.35, "archetype_share": 0.35}, rng=random.Random(7))
        lg.add_checkpoint("elo3116_s1", 3116)
        picks = [lg.pick() for _ in range(6000)]
        sp = picks.count("latest") / len(picks)
        ar = sum(p.startswith("arch:") for p in picks) / len(picks)
        ck = sum(p.startswith("ckpt:") for p in picks) / len(picks)
        self.assertAlmostEqual(sp, 0.35, delta=0.03)
        self.assertAlmostEqual(ar, 0.35, delta=0.03)
        self.assertAlmostEqual(ck, 0.30, delta=0.03)
        no_ckpt = League({"self_play_share": 0.35, "archetype_share": 0.35}, rng=random.Random(7))
        self.assertFalse(any(p.startswith("ckpt:") for p in (no_ckpt.pick() for _ in range(500))), "no checkpoint yet: self-play")

    def test_table_has_live_and_rolling_win_rates_and_pick_odds(self):
        lg = League()
        key = arch_key("Pro_Crit_JumpReset")
        for o in ["win"] * 30 + ["loss"] * 15 + ["draw"] * 5 + ["win"] * 10:
            lg.record(key, o)
        lg.set_facing([key, key, "latest"])
        row = next(r for r in lg.table() if r["id"] == key)
        self.assertEqual((row["games"], row["wins"], row["losses"], row["draws"]), (60, 40, 15, 5))
        self.assertEqual(row["live_win_pct"], 100.0, "last 10 rounds")
        self.assertEqual(row["win_pct"], 65.0, "last 50: 20 W + 15 L + 5 D (half) + 10 W")
        self.assertEqual(row["arenas"], 2)
        self.assertAlmostEqual(sum(r["pick_pct"] for r in lg.table()), 100.0, delta=0.5)

    def test_stats_survive_a_restart(self):
        lg = League()
        lg.record(arch_key("Pro_Aggro_Punisher"), "loss")
        lg.record(arch_key("Pro_Aggro_Punisher"), "win")
        again = League()
        again.import_stats(lg.export_stats())
        m = again.members[arch_key("Pro_Aggro_Punisher")]
        self.assertEqual((m.games, m.wins, m.losses, list(m.rolling)), (2, 1, 1, [0.0, 1.0]))

    def test_only_learn_6_6_by_default_and_never_with_a_sparring_brain(self):
        s = load_settings()
        self.assertTrue(active_for(s, "team_selfplay"))
        self.assertFalse(active_for(s, "parallel_selfplay"))
        self.assertFalse(active_for(s, "standing_dummy"))
        self.assertFalse(active_for(s, "team_selfplay", pinned=True))
        self.assertFalse(active_for({**s, "league": {**s["league"], "enabled": False}}, "team_selfplay"))


class EloGate(unittest.TestCase):
    def test_archetype_rounds_never_move_elo_or_the_win_window(self):
        st = TrainingStats(2, elo_start=3116.0)
        lg = League()
        rating = lg.rating(arch_key("Pro_WTap_Rusher"), st.elo)
        self.assertIsNone(rating)
        for _ in range(50):
            st.record_tick([0, 0], [{}, {}], [True, False], ["red"], [rating])
        self.assertEqual(st.elo, 3116.0)
        self.assertEqual(st.episodes, 0)

    def test_checkpoint_rounds_use_the_checkpoint_elo(self):
        lg = League()
        lg.add_checkpoint("elo2500_s9", 2500)
        st = TrainingStats(1, elo_start=3100.0)
        st.record_tick([0], [{}], [True], ["red"], [lg.rating(ckpt_key("elo2500_s9"), st.elo)])
        self.assertLess(st.elo - 3100.0, 1.0, "beating a 2500 checkpoint at 3100 is worth almost nothing")
        st2 = TrainingStats(1, elo_start=3100.0)
        st2.record_tick([0], [{}], [True], ["blue"], [lg.rating(ckpt_key("elo2500_s9"), st2.elo)])
        self.assertLess(st2.elo, 3100.0 - 15.0, "losing to it costs nearly the full K")
        self.assertEqual(lg.rating("latest", 3100.0), 3100.0, "self-play: own rating")

    def test_without_a_league_the_old_rule_holds(self):
        st = TrainingStats(1, elo_start=1000.0)
        st.set_opponent_rating(1000.0)
        st.record_tick([0], [{}], [True], ["red"])
        self.assertAlmostEqual(st.elo, 1008.0)


class Snapshotting(unittest.TestCase):
    def test_milestones_and_pruning(self):
        self.assertEqual(due_milestones(2780, 2810, [2000, 2500, 2800, 3100], []), [2800])
        self.assertEqual(due_milestones(2780, 2810, [2000, 2500, 2800, 3100], [2790]), [], "already have one near 2800")
        self.assertEqual(due_milestones(3120, 3090, [3100], []), [], "only upward crossings")
        snaps = [{"id": "a", "elo": 2000}, {"id": "b", "elo": 2800}, {"id": "c", "elo": 2810}, {"id": "d", "elo": 3100}, {"id": "e", "elo": 2805}]
        self.assertIn(prune_choice(snaps), ("b", "c"), "the most redundant one goes")
        self.assertNotEqual(prune_choice([{"id": "x", "elo": 1}, {"id": "y", "elo": 1}]), "y", "never the newest")


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class LiveSnapshots(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from rl.brains import fresh_model

        cls.settings = load_settings()
        cls.model = fresh_model(cls.settings, seed=5)

    def setUp(self):
        from rl.brains import BrainStore

        self.tmp = tempfile.TemporaryDirectory()
        self.store = BrainStore(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_checkpoints_live_in_league_and_never_touch_the_brain_files(self):
        folder = self.store.save(self.model, "default_brain", elo=3116.0, stage="team_selfplay")
        own = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.iterdir() if p.is_file()}
        snaps = Snapshots(self.store, "default_brain")
        sd = self.model.policy.state_dict()
        for k, elo in enumerate([3116, 3120, 3125, 2500, 3300, 3301, 3400, 3000]):
            entry, pruned = snaps.add(sd, elo, 1000 * (k + 1), max_n=6)
        self.assertEqual(len(snaps.list()), 6)
        self.assertEqual(snaps.list()[-1]["id"], entry["id"], "the newest is always kept")
        self.assertEqual({p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.iterdir() if p.is_file()}, own,
                         "weights.pt / metadata.json / rewards_snapshot.json untouched")
        files = sorted(p.name for p in (folder / "league").iterdir())
        self.assertEqual(files, sorted([f"{s['id']}.pt" for s in snaps.list()] + ["index.json"]), "pruned files removed, no temp files")
        loaded = snaps.load(entry["id"])
        self.assertEqual({k: list(v.shape) for k, v in loaded.items()}, {k: list(v.shape) for k, v in sd.items()})
        snaps.save_stats({"arch:Pro_WTap_Rusher": {"rolling": [1.0], "games": 1, "wins": 1}})
        self.assertEqual(snaps.index()["stats"]["arch:Pro_WTap_Rusher"]["games"], 1)
        self.assertEqual(len(snaps.list()), 6)
        self.assertEqual(list(Path(self.tmp.name).rglob("*.zip")), [])

    def test_an_unsaved_brain_keeps_its_pool_in_ram(self):
        snaps = Snapshots(self.store, "brand_new")
        entry, pruned = snaps.add(self.model.policy.state_dict(), 1000, 5)
        self.assertEqual(pruned, [])
        self.assertFalse((Path(self.tmp.name) / "brand_new").exists(), "no folder is created for a brain that does not exist")
        self.assertTrue(entry["id"].startswith("elo1000_"))


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class EnvWiring(unittest.TestCase):
    """ArenaVecEnv against a fake Node bridge: archetype arenas get `blue_ctrl`, finished rounds feed the league."""

    class Bridge:
        def __init__(self, n, team):
            self.n, self.team, self.sent, self.finish = n, team, [], set()

        def request(self, msg, timeout=0):
            self.sent.append(msg)
            bot = {"obs": [0.0] * 43, "events": {}, "ready": True, "done": False}
            res = []
            for i in range(self.n):
                done = msg["type"] == "step_all" and i in self.finish
                r = {"ready": True, "done": done, "winner": "red" if done else None, "reason": "win" if done else None,
                     "red": [{**bot, "done": done} for _ in range(self.team)], "blue": [{**bot, "done": done} for _ in range(self.team)]}
                res.append(r)
            self.finish = set()
            return {"type": "results", "results": res}

    def test_blue_ctrl_and_round_results(self):
        import numpy as np

        from rl.env import ArenaVecEnv
        from rl.opponent import OpponentPool
        from rl.brains import fresh_model

        settings = load_settings()
        model = fresh_model(settings, seed=1)
        br = self.Bridge(4, 2)
        stats = TrainingStats(8, elo_start=3116.0)
        env = ArenaVecEnv(br, settings, 4, 2, stats)
        env.opponents = OpponentPool(model.policy, "cpu", 2, 0.2)
        env.opponents.refresh(model.policy)
        env.selfplay = True
        lg = League({"self_play_share": 0.0, "archetype_share": 1.0}, rng=random.Random(3))
        env.set_league(lg)
        self.assertTrue(all(k.startswith("arch:") for k in env.arena_opp))
        env.reset()
        acts = np.zeros((8, 9), dtype=np.int64)
        env.step_async(acts)
        env.step_wait()
        msg = br.sent[-1]
        self.assertEqual(msg["blue_ctrl"], [k[5:] for k in env.arena_opp])
        self.assertTrue(all(c in ARCHETYPE_IDS for c in msg["blue_ctrl"]))
        first = env.arena_opp[1]
        br.finish = {1}
        env.step_async(acts)
        env.step_wait()
        self.assertEqual(lg.members[first].wins, 1, "the round against that archetype was recorded as a win")
        self.assertEqual(stats.elo, 3116.0, "an archetype win does not move Elo")
        env.set_league(None)
        env.step_async(acts)
        env.step_wait()
        self.assertEqual(br.sent[-1]["blue_ctrl"], [None] * 4, "league off: Blue is the network again")


if __name__ == "__main__":
    unittest.main()
