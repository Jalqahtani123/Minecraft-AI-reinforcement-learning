"""Section 4 + 5: the scheduled 15-Match auto-gauntlet of LEARN 6/6 (rl/train.py auto_gauntlet_due, rl/gauntlet.py resume) and
the 8-Brain Round-Robin Tournament Bracket (rl/tournament.py). Temp brains and a fake bot server only."""
import hashlib
import shutil
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import numpy as np

try:
    import torch  # noqa: F401
    import stable_baselines3  # noqa: F401

    HAVE_RL = True
except ImportError:
    HAVE_RL = False

from rl.config import CONFIG_DIR, load_settings, read_json
from rl.gauntlet import ArenaTally
from rl.terminal import Terminal
from rl.tournament import MAX_PARTICIPANTS, Record, kind_of, label_of, leaderboard, schedule

SHIPPED = read_json(CONFIG_DIR / "settings.default.json")
CORE5 = SHIPPED["gauntlet"]["archetypes"]


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class FakeServer:
    """A fake bot server: `n` arenas, a round ends every `every` steps and Red always wins."""

    def __init__(self, settings, n, every=3, winner="red"):
        self.obs_dim = settings["env"]["obs_dim"]
        self.n, self.every, self.winner = n, every, winner
        self.sent, self.notified, self.events = [], [], []
        self.steps = 0
        self.is_closed = False
        self.rng = np.random.default_rng(1)

    def request(self, msg, timeout=60):
        self.sent.append(msg)
        if msg["type"] == "hello":
            return {"type": "ack", "mode": "selfplay", "n_arenas": self.n}
        if msg["type"] != "step_all":
            return {"type": "ok"}
        self.steps += 1
        done = self.steps % self.every == 0
        res = []
        for _ in range(self.n):
            red = {"obs": self.rng.normal(size=self.obs_dim).astype(np.float32).tolist(), "ready": True,
                   "events": {"swing": True, "charge": 1.0, "hit": True, "combo": 1 + self.steps % self.every}}
            blue = {"obs": [0.0] * self.obs_dim, "ready": True, "events": {"damage_taken": 2.0}}
            res.append({"ready": True, "done": done, "winner": self.winner if done else None, "reason": "win" if done else None,
                        "red": [red], "blue": [blue]})
        return {"type": "step_all_result", "results": res}

    def notify(self, msg):
        self.notified.append(msg)

    def drain_events(self):
        out, self.events = self.events, []
        return out


class Schedule(unittest.TestCase):
    def test_kinds_and_labels(self):
        self.assertEqual(kind_of("pro"), "brain")
        self.assertEqual(kind_of("pro@best_peak"), "peak")
        self.assertEqual(kind_of("arch:Pro_WTap_Rusher"), "archetype")
        self.assertEqual(kind_of("random"), "baseline")
        self.assertEqual(label_of("pro@best_peak"), "pro (best_peak)")
        self.assertEqual(label_of("arch:Pro_WTap_Rusher"), "W-Tap Rusher")
        self.assertEqual(MAX_PARTICIPANTS, 8)

    def test_round_robin_every_pair_once_archetypes_play_blue(self):
        people = ["a", "arch:Pro_WTap_Rusher", "b", "arch:Pro_Strafe_Mixup"]
        plan = schedule(people, 3)
        self.assertEqual(len(plan), 6, "n (n - 1) / 2 pairings")
        self.assertEqual({frozenset((p["a"], p["b"])) for p in plan}, {frozenset(x) for x in [
            ("a", "arch:Pro_WTap_Rusher"), ("a", "b"), ("a", "arch:Pro_Strafe_Mixup"), ("arch:Pro_WTap_Rusher", "b"),
            ("arch:Pro_WTap_Rusher", "arch:Pro_Strafe_Mixup"), ("b", "arch:Pro_Strafe_Mixup")]})
        for p in plan:
            self.assertEqual(p["rounds"], 3)
            if kind_of(p["red"]) == "archetype":
                self.assertEqual(kind_of(p["blue"]), "archetype", "an archetype is Red only against another archetype")
        self.assertEqual(schedule(people, 2), schedule(people, 2), "deterministic")

    def test_leaderboard_ranks_wins_then_trade_ratio_then_combo(self):
        recs = {}
        for pid, (w, l, dealt, taken, chains) in {"x": (2, 1, 30, 10, [3, 3]), "y": (2, 1, 30, 20, [5]), "z": (0, 3, 5, 40, [1])}.items():
            t = ArenaTally(pid, 3)
            t.wins, t.losses, t.dealt, t.taken, t.chains = w, l, float(dealt), float(taken), chains
            r = Record(pid)
            r.add(t)
            recs[pid] = r
        board = leaderboard(recs)
        self.assertEqual([r["id"] for r in board], ["x", "y", "z"], "equal wins: the better damage trade ranks higher")
        self.assertEqual(board[0]["damage_ratio"], 3.0)
        self.assertEqual(board[0]["avg_combo"], 3.0)
        self.assertTrue(board[0]["champion"])
        self.assertFalse(any(r["champion"] for r in board[1:]))
        self.assertEqual([r["rank"] for r in board], [1, 2, 3])
        empty = leaderboard({"a": Record("a"), "b": Record("b")})
        self.assertFalse(any(r["champion"] for r in empty), "no champion before anyone wins")

    def test_shipped_settings(self):
        self.assertEqual(SHIPPED["tournament"]["max_participants"], 8)
        self.assertEqual(SHIPPED["gauntlet"]["auto_interval_steps"], 250000)
        self.assertEqual(SHIPPED["gauntlet"]["auto_matches_per_archetype"], 3)
        self.assertEqual(len(CORE5), 5)


def session(stage="team_selfplay", every=250000, **kw):
    s = SimpleNamespace(settings={"gauntlet": {**SHIPPED["gauntlet"], "auto_interval_steps": every}}, fixed=False,
                        cur=SimpleNamespace(stage=stage), deterministic=False, pool=None, auto_gauntlet_at=None,
                        loaded_name="pro", carry=lambda: {"mode": "train", "brain": "pro"})
    for k, v in kw.items():
        setattr(s, k, v)
    return s


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class AutoGauntletSchedule(unittest.TestCase):
    def test_every_250k_steps_in_learn_6(self):
        from rl.train import auto_gauntlet_due

        s = session()
        self.assertIsNone(auto_gauntlet_due(s, 1_100_000), "the first check only arms the next threshold")
        self.assertEqual(s.auto_gauntlet_at, 1_250_000)
        self.assertIsNone(auto_gauntlet_due(s, 1_249_999))
        req = auto_gauntlet_due(s, 1_250_010)
        self.assertEqual(req["mode"], "gauntlet")
        self.assertEqual(req["matches_per_archetype"] * len(req["archetypes"]), 15, "the 15-match auto-gauntlet: 3 x 5 archetypes")
        self.assertEqual(req["archetypes"], CORE5)
        self.assertTrue(req["auto"])
        self.assertEqual(req["resume"], {"mode": "train", "brain": "pro"}, "training resumes afterwards")
        self.assertEqual(s.auto_gauntlet_at, 1_500_000)
        self.assertIsNone(auto_gauntlet_due(s, 1_300_000))

    def test_never_outside_learn_6_or_when_off(self):
        from rl.train import auto_gauntlet_due

        for s in (session(stage="standing_dummy"), session(every=0), session(fixed=True), session(deterministic=True),
                  session(pool=SimpleNamespace(pinned_sd={"w": 1}))):
            for steps in (0, 250_000, 500_000, 750_000):
                self.assertIsNone(auto_gauntlet_due(s, steps))


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class Runs(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from rl.brains import BEST_PEAK, BrainStore, fresh_model

        cls.settings = load_settings()
        cls.settings["gauntlet"] = dict(SHIPPED["gauntlet"])
        cls.settings["tournament"] = dict(SHIPPED["tournament"])
        cls.tmp = tempfile.TemporaryDirectory()
        cls.store = BrainStore(Path(cls.tmp.name) / "models")
        cls.store.dir.mkdir(parents=True)
        cls.store.save(fresh_model(cls.settings, seed=3), name="pro", elo=1500.0)
        cls.store.save(fresh_model(cls.settings, seed=4), name="rival", elo=1400.0)
        peak = cls.store.path("pro") / BEST_PEAK
        peak.mkdir(exist_ok=True)
        for f in ("weights.pt", "metadata.json"):
            if not (peak / f).exists():
                shutil.copyfile(cls.store.path("pro") / f, peak / f)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def run_it(self, request, n):
        from rl.match import run_match

        bridge = FakeServer(self.settings, n)
        out = run_match(bridge, self.settings, "cpu", request, Terminal(read_stdin=False, install_sigint=False),
                        store_factory=lambda s: self.store)
        return bridge, out

    def test_scheduled_gauntlet_records_the_card_and_resumes_training(self):
        before = digest(self.store.path("pro") / "weights.pt")
        resume = {"mode": "train", "brain": "pro"}
        bridge, out = self.run_it({"mode": "gauntlet", "brain": "pro", "matches_per_archetype": 3, "archetypes": CORE5,
                                   "auto": True, "resume": resume}, 5)
        self.assertEqual(out, resume, "training resumes after the scheduled gauntlet")
        card = self.store.read_meta("pro")["gauntlet_history"][-1]
        self.assertTrue(card["auto"])
        self.assertEqual(card["matches"], 15)
        self.assertEqual(digest(self.store.path("pro") / "weights.pt"), before, "weights.pt untouched")
        self.assertTrue(any("training resumes" in m.get("text", "") for m in bridge.notified))

    def test_round_robin_tournament_is_deterministic_and_writes_nothing(self):
        before = {n: digest(self.store.path(n) / "weights.pt") for n in ("pro", "rival")}
        metas = {n: (self.store.path(n) / "metadata.json").read_bytes() for n in ("pro", "rival")}
        people = ["pro", "pro@best_peak", "rival", "arch:Pro_WTap_Rusher", "arch:Pro_Strafe_Mixup", "standing_dummy"]
        bridge, out = self.run_it({"mode": "tournament", "participants": people, "rounds_per_pair": 2}, 4)
        self.assertEqual(out, {"mode": "idle"})
        hello = bridge.sent[0]
        self.assertEqual((hello["type"], hello["eval"], hello["n_arenas"]), ("hello", True, 4))
        steps = [m for m in bridge.sent if m["type"] == "step_all"]
        self.assertTrue(any(c for m in steps for c in m["blue_ctrl"] if c), "archetypes play through blue_ctrl")
        self.assertTrue(any(c for m in steps for c in m["red_ctrl"] if c), "archetype vs archetype: Red through red_ctrl")
        self.assertEqual({m["type"] for m in bridge.sent} - {"hello", "step_all", "release_all_inputs"}, set(), "no save / train request")
        final = [m["tournament"] for m in bridge.notified if m.get("type") == "hud" and "tournament" in m][-1]
        self.assertEqual(final["state"], "done")
        self.assertEqual(final["done"], 15)
        board = final["board"]
        self.assertEqual(len(board), 6)
        self.assertEqual(sum(r["wins"] for r in board), sum(r["losses"] for r in board), "every win is someone's loss")
        self.assertEqual(sum(r["played"] for r in board), 15 * 2 * 2)
        self.assertEqual(sum(1 for r in board if r["champion"]), 1)
        self.assertTrue(board[0]["champion"])
        for n in ("pro", "rival"):
            self.assertEqual(digest(self.store.path(n) / "weights.pt"), before[n])
            self.assertEqual((self.store.path(n) / "metadata.json").read_bytes(), metas[n], "metadata.json untouched")

    def test_bad_participants_are_refused(self):
        for people in (["pro"], ["pro", "nope"], ["pro", "rival@best_peak"], ["pro", "arch:Nope"], [f"p{i}" for i in range(9)]):
            bridge, out = self.run_it({"mode": "tournament", "participants": people}, 2)
            self.assertEqual(out, {"mode": "idle"})
            self.assertFalse([m for m in bridge.sent if m["type"] == "step_all"], people)
            self.assertTrue(any(m.get("level") == "error" for m in bridge.notified))


if __name__ == "__main__":
    unittest.main()
