"""Section 5: the 50-Match Pro Gauntlet (rl/gauntlet.py). Tier grading, the scorecard KPIs, and a full run against a fake bot
server: 5 archetype arenas, deterministic, inference only (weights.pt and Elo untouched), card saved to gauntlet_history."""
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

try:
    import torch  # noqa: F401
    import stable_baselines3  # noqa: F401

    HAVE_RL = True
except ImportError:
    HAVE_RL = False

from rl.config import CONFIG_DIR, load_settings, read_json
from rl.gauntlet import DEFAULT_ARCHETYPES, ArenaTally, scorecard, tier_for
from rl.terminal import Terminal

SHIPPED = read_json(CONFIG_DIR / "settings.default.json")


class Tiers(unittest.TestCase):
    def test_boundaries(self):
        cases = [(100, "S+"), (92, "S+"), (91.9, "S"), (80, "S"), (79.9, "A"), (65, "A"), (64.9, "B"), (50, "B"),
                 (49.9, "C"), (35, "C"), (34.9, "D"), (20, "D"), (19.9, "F"), (0, "F")]
        for win, tier in cases:
            self.assertEqual(tier_for(win, 95.0), tier, f"{win}%")

    def test_s_plus_needs_cooldown_discipline(self):
        self.assertEqual(tier_for(96.0, 89.9), "S", "spam-clicking wins are not S+")
        self.assertEqual(tier_for(96.0, 90.0), "S+")
        self.assertEqual(tier_for(96.0, None), "S+", "no swings recorded: judged on wins alone")

    def test_shipped_settings_match_the_runner(self):
        self.assertEqual(SHIPPED["gauntlet"]["archetypes"], DEFAULT_ARCHETYPES)
        self.assertEqual(SHIPPED["gauntlet"]["matches_per_archetype"], 10)


def ev(**kw):
    return {"events": kw, "ready": True}


class Kpis(unittest.TestCase):
    def test_combos_crits_cooldown_and_damage(self):
        t = ArenaTally("Pro_WTap_Rusher", 3)
        t.tick(ev(swing=True, charge=0.95, hit=True, combo=1), ev(damage_taken=3.0))
        t.tick(ev(swing=True, charge=1.0, hit=True, combo=2, falling_crit=True), ev(damage_taken=4.5))
        t.tick(ev(swing=True, charge=0.98, hit=True, combo=3), ev(damage_taken=3.0))
        t.tick(ev(damage_taken=2.0), ev())  # the archetype answers: the chain of 3 ends
        t.tick(ev(swing=True, charge=0.4, miss=True, early_swing=True), ev())  # spam click
        t.tick(ev(swing=True, charge=0.92, hit=True, combo=1), ev(damage_taken=3.5))
        t.round_end("red")
        self.assertEqual(t.chains, [3, 1])
        self.assertEqual(t.max_combo, 3)
        self.assertEqual((t.hits, t.falling, t.swings, t.charged), (4, 1, 5, 4))
        self.assertEqual((t.dealt, t.taken), (14.0, 2.0))
        self.assertEqual((t.wins, t.played), (1, 1))

    def test_shield_break_conversion_needs_a_hit_within_1_5_s(self):
        t = ArenaTally("Pro_Shield_Axe_Breaker", 1)
        t.tick(ev(swing=True, charge=1.0, shield_disable=True), ev())
        for _ in range(5):
            t.tick(ev(), ev())
        t.tick(ev(swing=True, charge=1.0, hit=True, combo=1), ev(damage_taken=5.0))  # converted
        t.tick(ev(swing=True, charge=1.0, shield_disable=True), ev())
        for _ in range(31):
            t.tick(ev(), ev())
        t.tick(ev(swing=True, charge=1.0, hit=True, combo=1), ev(damage_taken=5.0))  # too late
        self.assertEqual((t.stuns, t.converted), (2, 1))

    def test_results_after_the_quota_are_ignored(self):
        t = ArenaTally("Pro_Strafe_Mixup", 2)
        for w in ("red", "blue", "red", None):
            t.round_end(w)
        self.assertEqual((t.wins, t.losses, t.draws, t.played), (1, 1, 0, 2))
        self.assertTrue(t.finished)

    def test_scorecard(self):
        a, b = ArenaTally("Pro_WTap_Rusher", 2), ArenaTally("Pro_Crit_JumpReset", 2)
        a.tick(ev(swing=True, charge=1.0, hit=True, combo=1, falling_crit=True), ev(damage_taken=6.0))
        a.tick(ev(swing=True, charge=1.0, hit=True, combo=2), ev(damage_taken=6.0))
        a.round_end("red")
        a.round_end("red")
        b.tick(ev(damage_taken=4.0), ev())
        b.tick(ev(swing=True, charge=0.5), ev())
        b.round_end("blue")
        b.round_end(None)
        c = scorecard("pro", [a, b], {"elo": 3116.4, "total_steps": 1234}, "sword", 12.0)
        self.assertEqual((c["matches"], c["wins"], c["losses"], c["draws"]), (4, 2, 1, 1))
        self.assertEqual(c["win_pct"], 50.0)
        self.assertEqual(c["tier"], "B")
        self.assertEqual(c["per_archetype"]["Pro_WTap_Rusher"]["win_pct"], 100.0)
        self.assertEqual(c["per_archetype"]["Pro_Crit_JumpReset"]["win_pct"], 0.0)
        self.assertEqual((c["avg_combo"], c["max_combo"]), (2.0, 2))
        self.assertEqual(c["falling_crit_pct"], 50.0)
        self.assertEqual(c["damage_ratio"], 3.0)
        self.assertAlmostEqual(c["cooldown_accuracy_pct"], 66.7)
        self.assertIsNone(c["shield_break_conversion_pct"], "no shield stun: no conversion rate")
        self.assertTrue(c["deterministic"])
        self.assertEqual((c["elo"], c["steps"], c["kit"]), (3116.4, 1234, "sword"))
        json.dumps(c)  # metadata.json-safe


class GauntletBridge:
    """A fake bot server: 5 arenas, a round ends every `every` steps; arena i's Red wins when `wins[i]` says so."""

    def __init__(self, settings, n=5, every=4, stop_after=None):
        self.obs_dim = settings["env"]["obs_dim"]
        self.n, self.every, self.stop_after = n, every, stop_after
        self.sent, self.notified, self.events = [], [], []
        self.steps = 0
        self.is_closed = False
        self.rng = np.random.default_rng(0)
        self.wins = ["red", "blue", "red", None, "red"]

    def request(self, msg, timeout=60):
        self.sent.append(msg)
        if msg["type"] == "hello":
            return {"type": "ack", "mode": "selfplay", "n_arenas": self.n}
        if msg["type"] != "step_all":
            return {"type": "ok"}
        self.steps += 1
        if self.stop_after and self.steps == self.stop_after:
            self.events.append({"type": "mode", "mode": "idle"})
        done = self.steps % self.every == 0
        res = []
        for i in range(self.n):
            red_ev = {"swing": True, "charge": 1.0, "hit": True, "combo": 1 + self.steps % self.every}
            red = {"obs": self.rng.normal(size=self.obs_dim).astype(np.float32).tolist(), "ready": True, "events": red_ev}
            blue = {"obs": [0.0] * self.obs_dim, "ready": True, "events": {"damage_taken": 2.0}}
            res.append({"ready": True, "done": done, "winner": self.wins[i] if done else None, "reason": "win" if done else None,
                        "red": [red], "blue": [blue]})
        return {"type": "step_all_result", "results": res}

    def notify(self, msg):
        self.notified.append(msg)

    def drain_events(self):
        out, self.events = self.events, []
        return out


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class Run(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from rl.brains import BrainStore, fresh_model

        cls.settings = load_settings()
        cls.settings["gauntlet"] = dict(SHIPPED["gauntlet"])
        cls.tmp = tempfile.TemporaryDirectory()
        cls.store = BrainStore(Path(cls.tmp.name) / "models")
        cls.store.dir.mkdir(parents=True)
        cls.store.save(fresh_model(cls.settings, seed=5), name="pro", elo=3116.0)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def run_it(self, request, **kw):
        from rl.match import run_match

        bridge = GauntletBridge(self.settings, **kw)
        out = run_match(bridge, self.settings, "cpu", request, Terminal(read_stdin=False, install_sigint=False),
                        store_factory=lambda s: self.store)
        return bridge, out

    def test_full_run_grades_and_saves_only_the_scorecard(self):
        weights = self.store.path("pro") / "weights.pt"
        before = digest(weights)
        elo = self.store.read_meta("pro")["elo"]
        n_before = len(self.store.read_meta("pro").get("gauntlet_history") or [])
        bridge, out = self.run_it({"mode": "gauntlet", "brain": "pro", "matches_per_archetype": 2})
        self.assertEqual(out, {"mode": "idle"})
        hello = bridge.sent[0]
        self.assertEqual((hello["type"], hello["mode"], hello["n_arenas"], hello["team_size"], hello["eval"]), ("hello", "selfplay", 5, 1, True))
        steps = [m for m in bridge.sent if m["type"] == "step_all"]
        self.assertTrue(all(m["blue_ctrl"] == DEFAULT_ARCHETYPES for m in steps), "arena i plays archetype i")
        self.assertEqual(len(steps), 8, "2 rounds of 4 steps, all 5 arenas in parallel")
        self.assertEqual({m["type"] for m in bridge.sent}, {"hello", "step_all", "release_all_inputs"}, "no save / train request")
        meta = self.store.read_meta("pro")
        self.assertEqual(digest(weights), before, "weights.pt is never written")
        self.assertEqual(meta["elo"], elo, "Elo never changes")
        hist = meta["gauntlet_history"]
        self.assertEqual(len(hist), n_before + 1)
        card = hist[-1]
        self.assertEqual(card["matches"], 10)
        self.assertEqual((card["wins"], card["losses"], card["draws"]), (6, 2, 2))
        self.assertEqual(card["win_pct"], 60.0)
        self.assertEqual(card["tier"], "B")
        self.assertEqual(card["per_archetype"]["Pro_HitSelect_Baiter"]["win_pct"], 0.0)
        self.assertEqual(card["per_archetype"]["Pro_Strafe_Mixup"]["draws"], 2)
        self.assertEqual(card["cooldown_accuracy_pct"], 100.0)
        self.assertEqual(card["damage_ratio"], None, "Red never took damage")
        huds = [m["gauntlet"] for m in bridge.notified if m.get("type") == "hud" and m.get("gauntlet")]
        self.assertEqual(huds[0]["state"], "running")
        self.assertEqual(huds[-1]["state"], "done")
        self.assertEqual(huds[-1]["card"]["tier"], "B")
        self.assertTrue(any("tier B" in m.get("text", "") for m in bridge.notified if m.get("type") == "notice"))

    def test_stopping_early_saves_nothing(self):
        n_before = len(self.store.read_meta("pro").get("gauntlet_history") or [])
        bridge, out = self.run_it({"mode": "gauntlet", "brain": "pro"}, stop_after=3)
        self.assertEqual(out, {"type": "mode", "mode": "idle"})
        self.assertEqual(len(self.store.read_meta("pro").get("gauntlet_history") or []), n_before)
        self.assertTrue(any("nothing was saved" in m.get("text", "") for m in bridge.notified))

    def test_unknown_brain_is_refused_before_any_arena_starts(self):
        bridge, out = self.run_it({"mode": "gauntlet", "brain": "ghost"})
        self.assertEqual(out, {"mode": "idle"})
        self.assertEqual(bridge.sent, [])
        self.assertTrue(any(m.get("level") == "error" for m in bridge.notified))


if __name__ == "__main__":
    unittest.main()
