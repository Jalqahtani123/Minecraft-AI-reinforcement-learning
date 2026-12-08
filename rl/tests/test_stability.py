"""Anti-forgetting & PPO stability (rl/stability.py, rl/brains.py last_good/, rl/opponent.py pool/, rl/frozen.py
MaskedRolloutBuffer, rl/env.py sparring): cosine LR with rollback scaling and a 5e-5 floor, the entropy floor, the 12 % rollback
rule, the pinned >= 25 % pro sparring and 20 % stage blending, the benchmark schedule, last_good save / rollback (weights + Adam,
LR x0.75), the fixed-seed benchmark run, opponent-pool persistence, filler masking and reward reload at rollout boundaries only."""
import json
import math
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
from rl.stability import (CORE_ARCHETYPES, DEFAULTS, MIN_ENT_COEF, STAGE_CTRL, TRAINING_DEFAULTS, benchmark_due, blend_count,
                          composite_score, decide, entropy_with_floor, lr_for, metrics_of, next_archetype, next_lr_scale,
                          sparring_plan)
from rl.stats import TrainingStats
from rl.terminal import Terminal

SHIPPED = read_json(CONFIG_DIR / "settings.default.json")


class Shipped(unittest.TestCase):
    def test_defaults_match_the_code(self):
        self.assertEqual({k: SHIPPED["stability"][k] for k in DEFAULTS}, DEFAULTS)
        for k in ("learning_rate", "lr_end", "min_lr", "target_kl", "lr_decay_steps"):
            self.assertEqual(SHIPPED["training"][k], TRAINING_DEFAULTS[k], k)
        self.assertEqual(SHIPPED["rl"]["min_ent_coef"], MIN_ENT_COEF)
        self.assertEqual(SHIPPED["rl"]["cpu_threads"], 4)
        self.assertEqual((SHIPPED["training"]["learning_rate"], SHIPPED["training"]["lr_end"], SHIPPED["training"]["min_lr"]), (3e-4, 8e-5, 5e-5))
        self.assertEqual(SHIPPED["training"]["target_kl"], 0.03)
        self.assertEqual(SHIPPED["stability"]["lr_backoff"], 0.75)
        self.assertEqual(SHIPPED["stability"]["max_drop"], 0.12)
        self.assertTrue(100_000 <= SHIPPED["stability"]["benchmark_every_steps"] <= 150_000)
        n = SHIPPED["stability"]["matches_per_archetype"] * len(CORE_ARCHETYPES)
        self.assertTrue(25 <= n <= 30, n)
        self.assertGreaterEqual(SHIPPED["stability"]["archetype_share"], 0.25)
        self.assertEqual(SHIPPED["stability"]["blend_share"], 0.2)
        self.assertEqual(CORE_ARCHETYPES, SHIPPED["gauntlet"]["archetypes"])


class LearningRate(unittest.TestCase):
    def test_cosine_from_3e4_to_8e5(self):
        t = TRAINING_DEFAULTS
        self.assertAlmostEqual(lr_for(0, t), 3e-4)
        self.assertAlmostEqual(lr_for(t["lr_decay_steps"], t), 8e-5)
        self.assertAlmostEqual(lr_for(10 * t["lr_decay_steps"], t), 8e-5, msg="flat after the decay")
        mid = lr_for(t["lr_decay_steps"] // 2, t)
        self.assertAlmostEqual(mid, (3e-4 + 8e-5) / 2)
        seq = [lr_for(s, t) for s in range(0, t["lr_decay_steps"], t["lr_decay_steps"] // 50)]
        self.assertTrue(all(a >= b for a, b in zip(seq, seq[1:])), "never rises")

    def test_rollback_scale_and_min_lr_floor(self):
        t = TRAINING_DEFAULTS
        self.assertAlmostEqual(lr_for(0, t, 0.75), 3e-4 * 0.75)
        self.assertEqual(lr_for(t["lr_decay_steps"], t, 0.5), 5e-5, "8e-5 x 0.5 = 4e-5 is clamped at min_lr 5e-5")
        scale = 1.0
        for _ in range(20):
            scale = next_lr_scale(scale, t, 0.75)
        self.assertAlmostEqual(scale, 5e-5 / 3e-4, places=5, msg="the scale stops where it would change nothing")
        self.assertAlmostEqual(next_lr_scale(1.0, t, 0.75), 0.75)

    def test_entropy_floor(self):
        self.assertEqual(entropy_with_floor(0.004), 0.008, "a 3,000+ Elo brain keeps 0.008")
        self.assertEqual(entropy_with_floor(0.01), 0.01)


class Decision(unittest.TestCase):
    def card(self, win, dealt=60.0, taken=40.0, cd=90.0, early=5.0, draws=0, matches=30):
        return metrics_of({"win_pct": win, "damage_dealt": dealt, "damage_taken": taken, "cooldown_accuracy_pct": cd,
                           "early_swing_pct": early, "draws": draws, "matches": matches, "steps": 1, "elo": 2000.0})

    def test_composite(self):
        self.assertAlmostEqual(composite_score({"win_pct": 100, "damage_dealt": 1, "damage_taken": 0, "cooldown_accuracy_pct": 100}), 1.0)
        self.assertAlmostEqual(composite_score({}), 0.6 * 0 + 0.25 * 0.5 + 0.15 * 0.5)

    def test_first_benchmark_promotes(self):
        v = decide(self.card(10), None)
        self.assertEqual((v["action"], v["first"]), ("promote", True))

    def test_more_than_12_percent_drop_rolls_back(self):
        lg = self.card(60)
        self.assertEqual(decide(self.card(55), lg)["action"], "promote", "-8 % relative: within tolerance")
        v = decide(self.card(50), lg)
        self.assertEqual(v["action"], "rollback")
        self.assertTrue(any(r.startswith("win %") for r in v["reasons"]))

    def test_composite_drop_rolls_back(self):
        lg = self.card(40, dealt=70, taken=30, cd=95)
        v = decide(self.card(40, dealt=20, taken=80, cd=40), lg)
        self.assertEqual(v["action"], "rollback")
        self.assertTrue(any(r.startswith("composite") for r in v["reasons"]))

    def test_one_match_of_noise_never_rolls_back(self):
        lg = self.card(6.7)
        self.assertEqual(decide(self.card(3.3), lg)["action"], "promote", "1 win of 30 less is noise")

    def test_early_swing_and_stall_regressions(self):
        lg = self.card(50, early=4.0, draws=1)
        self.assertEqual(decide(self.card(50, early=20.0, draws=1), lg)["action"], "rollback")
        self.assertEqual(decide(self.card(50, early=4.0, draws=6), lg)["action"], "rollback", "stalls 3 % -> 20 %")
        self.assertEqual(decide(self.card(50, early=10.0, draws=3), lg)["action"], "promote")


class Sparring(unittest.TestCase):
    def test_at_least_25_percent_pinned_pros(self):
        plan = sparring_plan(20, DEFAULTS)
        pros = [p for p in plan if p]
        self.assertEqual(len(pros), 5)
        self.assertEqual(plan[-5:], CORE_ARCHETYPES)
        for n in (2, 3, 4, 7, 20, 33, 60):
            plan = sparring_plan(n, DEFAULTS)
            k = sum(1 for p in plan if p)
            self.assertGreaterEqual(k / n, 0.25 if n >= 4 else 1 / n, n)
            self.assertLess(k, n, "at least one arena plays the stage itself")
        self.assertEqual(sparring_plan(1, DEFAULTS), [None])

    def test_no_pins_during_warmup_or_the_pro_league(self):
        self.assertEqual(sparring_plan(20, DEFAULTS, warmup=True), [None] * 20)
        self.assertEqual(sparring_plan(20, DEFAULTS, league=True), [None] * 20)

    def test_20_percent_blend_fades_out(self):
        steps = DEFAULTS["blend_steps"]
        self.assertEqual(blend_count(20, 0, DEFAULTS), 4)
        self.assertEqual(blend_count(20, steps // 2, DEFAULTS), 2)
        self.assertEqual(blend_count(20, steps, DEFAULTS), 0)
        self.assertEqual(blend_count(20, None, DEFAULTS), 0)
        plan = sparring_plan(20, DEFAULTS, blend_ctrl=STAGE_CTRL["strafing_dummy"], blend_elapsed=0)
        self.assertEqual(plan.count("mannequin:strafe"), 4)
        self.assertEqual(plan[-5:], CORE_ARCHETYPES)
        self.assertEqual(plan[:11], [None] * 11)

    def test_rotation(self):
        self.assertEqual(next_archetype(CORE_ARCHETYPES[-1]), CORE_ARCHETYPES[0])
        self.assertEqual(next_archetype("scripted"), "scripted")


def bench_session(**kw):
    s = SimpleNamespace(settings={"stability": dict(DEFAULTS)}, fixed=False, deterministic=False, node_mode="selfplay",
                        variant="stand", benchmark_at=None, last_benchmark_steps=None, loaded_name="pro",
                        carry=lambda: {"mode": "train", "resume": True})
    for k, v in kw.items():
        setattr(s, k, v)
    return s


class Schedule(unittest.TestCase):
    def test_every_125k_steps(self):
        s = bench_session()
        self.assertIsNone(benchmark_due(s, 130_000), "the first check only arms the next threshold")
        self.assertEqual(s.benchmark_at, 250_000)
        self.assertIsNone(benchmark_due(s, 249_999))
        req = benchmark_due(s, 250_004)
        self.assertEqual((req["mode"], req["benchmark"], req["auto"]), ("gauntlet", True, True))
        self.assertEqual(req["matches_per_archetype"] * len(req["archetypes"]), 30)
        self.assertEqual(req["seed"], DEFAULTS["seed"])
        self.assertEqual(req["resume"], {"mode": "train", "resume": True})
        self.assertEqual(s.benchmark_at, 375_000)

    def test_schedule_survives_restarts(self):
        s = bench_session(last_benchmark_steps=125_000)
        self.assertIsNotNone(benchmark_due(s, 260_000), "250k was due while training was restarted: run it now")

    def test_never_in_warmup_fixed_duel_or_off(self):
        off = bench_session()
        off.settings["stability"]["enabled"] = False
        for s in (bench_session(node_mode="scripted", variant="spar"), bench_session(fixed=True), bench_session(deterministic=True), off):
            for steps in (0, 125_000, 250_000, 500_000):
                self.assertIsNone(benchmark_due(s, steps))


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class LastGood(unittest.TestCase):
    def setUp(self):
        from rl.brains import BrainStore, fresh_model

        self.settings = load_settings()
        self.tmp = tempfile.TemporaryDirectory()
        self.store = BrainStore(Path(self.tmp.name) / "models")
        self.store.dir.mkdir(parents=True)
        self.good = fresh_model(self.settings, seed=11)
        self.good.num_timesteps = 125_000
        self.store.save(self.good, name="pro", elo=2000.0)

    def tearDown(self):
        self.tmp.cleanup()

    def card(self, win, steps):
        return {"win_pct": win, "matches": 30, "wins": int(win * 0.3), "draws": 0, "damage_dealt": 50.0, "damage_taken": 50.0,
                "cooldown_accuracy_pct": 90.0, "early_swing_pct": 2.0, "steps": steps, "elo": 2000.0, "tier": "B", "seed": 1234}

    def test_promote_then_rollback_restores_weights_adam_and_scales_lr(self):
        import torch

        from rl.brains import LAST_GOOD, fresh_model
        from rl.stability import apply_benchmark

        v = apply_benchmark(self.store, "pro", self.card(60, 125_000), self.settings)
        self.assertEqual(v["action"], "promote")
        lg = self.store.read_last_good("pro")
        self.assertEqual(lg["metrics"]["win_pct"], 60.0)
        self.assertEqual(lg["steps"], 125_000)
        good_sd = {k: t.clone() for k, t in self.good.policy.state_dict().items()}
        good_opt = torch.load(self.store.path("pro") / LAST_GOOD / "weights.pt", weights_only=True)["optimizer_state_dict"]

        drifted = fresh_model(self.settings, seed=99)
        drifted.num_timesteps = 250_000
        self.store.save(drifted, name="pro", elo=2300.0)
        v = apply_benchmark(self.store, "pro", self.card(40, 250_000), self.settings)
        self.assertEqual(v["action"], "rollback")
        self.assertAlmostEqual(v["lr_scale"], 0.75)
        self.assertAlmostEqual(v["lr"], lr_for(250_000, self.settings["training"], 0.75))
        data = self.store.read_weights("pro")
        for k, t in good_sd.items():
            self.assertTrue(torch.equal(data["policy_state_dict"][k], t), f"{k} restored from last_good")
        self.assertEqual(data["optimizer_state_dict"]["param_groups"], good_opt["param_groups"], "Adam state restored too")
        self.assertEqual(data["num_timesteps"], 250_000, "the step counter keeps counting")
        self.assertNotIn("lr_state", data)
        meta = self.store.read_meta("pro")
        self.assertEqual(meta["elo"], 2000.0, "Elo goes back with the weights")
        self.assertEqual(meta["stability"]["lr_scale"], 0.75)
        self.assertEqual(meta["stability"]["rollbacks"], 1)
        self.assertEqual(meta["rollback_history"][-1]["restored_steps"], 125_000)
        self.assertEqual([b["verdict"] for b in meta["benchmark_history"]], ["promote", "rollback"])
        self.assertNotIn("gauntlet_history", meta, "a benchmark is not a gauntlet scorecard")

        # a second regression: LR x0.75 again (0.5625), a good benchmark afterwards becomes the new last_good
        v = apply_benchmark(self.store, "pro", self.card(30, 375_000), self.settings)
        self.assertAlmostEqual(self.store.read_meta("pro")["stability"]["lr_scale"], 0.5625)
        v = apply_benchmark(self.store, "pro", self.card(62, 500_000), self.settings)
        self.assertEqual(v["action"], "promote")
        self.assertEqual(self.store.read_last_good("pro")["metrics"]["win_pct"], 62.0)
        self.assertEqual(list(self.store.dir.rglob("*.zip")), [], "no .zip inside models/")
        self.assertEqual(list(self.store.dir.rglob("*.tmp")), [], "every write went through a temp file + rename")

    def test_no_last_good_means_no_rollback(self):
        with self.assertRaises(ValueError):
            self.store.rollback_to_last_good("pro", 0.75)


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class BenchmarkRun(unittest.TestCase):
    def test_fixed_seed_benchmark_promotes_and_resumes_training(self):
        from rl.brains import BrainStore, fresh_model
        from rl.match import run_match
        from rl.tests.test_gauntlet import GauntletBridge

        settings = load_settings()
        with tempfile.TemporaryDirectory() as tmp:
            store = BrainStore(Path(tmp) / "models")
            store.dir.mkdir(parents=True)
            m = fresh_model(settings, seed=5)
            m.num_timesteps = 125_000
            store.save(m, name="pro", elo=1800.0)
            weights_before = (store.path("pro") / "weights.pt").read_bytes()
            bridge = GauntletBridge(settings)
            resume = {"mode": "train", "resume": True, "arenas": 20}
            req = {"mode": "gauntlet", "benchmark": True, "brain": "pro", "matches_per_archetype": 6, "archetypes": CORE_ARCHETYPES,
                   "seed": 1234, "auto": True, "resume": resume}
            out = run_match(bridge, settings, "cpu", req, Terminal(read_stdin=False, install_sigint=False), store_factory=lambda s: store)
            self.assertEqual(out, resume, "training resumes afterwards")
            hello = bridge.sent[0]
            self.assertEqual((hello["seed"], hello["eval"], hello["n_arenas"]), (1234, True, 5))
            meta = store.read_meta("pro")
            self.assertEqual(len(meta["benchmark_history"]), 1)
            self.assertEqual(meta["benchmark_history"][0]["matches"], 30)
            self.assertNotIn("gauntlet_history", meta)
            self.assertIsNotNone(store.read_last_good("pro"))
            self.assertEqual((store.path("pro") / "weights.pt").read_bytes(), weights_before, "a passing benchmark never rewrites weights.pt")
            hud = [n for n in bridge.notified if n.get("type") == "hud" and n.get("stability")]
            self.assertEqual(hud[-1]["stability"]["verdict"], "promote")


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class Pool(unittest.TestCase):
    def test_history_persists_across_restarts(self):
        from rl.brains import fresh_model
        from rl.opponent import OpponentPool

        settings = load_settings()
        model = fresh_model(settings, seed=2)
        with tempfile.TemporaryDirectory() as tmp:
            brain = Path(tmp) / "pro"
            pool_dir = brain / "pool"
            a = OpponentPool(model.policy, "cpu", 2, 0.2)
            a.attach(pool_dir)
            a.refresh(model.policy)
            a.refresh(model.policy)
            self.assertFalse(pool_dir.exists(), "an unsaved brain gets no pool folder (never a half brain)")
            brain.mkdir()
            (brain / "weights.pt").write_bytes(b"x")
            for _ in range(3):
                a.refresh(model.policy)
            files = sorted(p.name for p in pool_dir.iterdir())
            self.assertEqual(len([f for f in files if f.startswith("opp_")]), 2, files)
            self.assertIn("index.json", files)
            self.assertFalse([f for f in files if f.endswith((".tmp", ".zip"))])
            b = OpponentPool(model.policy, "cpu", 2, 0.2)
            self.assertEqual(b.attach(pool_dir), 2, "a new session loads the older selves back")
            self.assertEqual(set(b.nets), {"pool0", "pool1"})
            idx = json.loads((pool_dir / "index.json").read_text())
            (pool_dir / f"opp_{idx['ids'][0]}.pt").write_bytes(b"not a tensor file")
            c = OpponentPool(model.policy, "cpu", 2, 0.2)
            self.assertEqual(c.attach(pool_dir), 1, "an unreadable snapshot is skipped, never deleted")
            self.assertTrue((pool_dir / f"opp_{idx['ids'][0]}.pt").exists())


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class FillerMask(unittest.TestCase):
    def test_filler_transitions_are_left_out_of_every_minibatch(self):
        from gymnasium import spaces

        from rl.frozen import MaskedRolloutBuffer

        buf = MaskedRolloutBuffer(8, spaces.Box(-1, 1, (3,), np.float32), spaces.MultiDiscrete([3, 2]), "cpu", n_envs=2)
        for t in range(8):
            buf.mark(buf.pos, [t % 2 == 0, True])  # env 0 is filler on odd steps
            buf.add(np.full((2, 3), t, np.float32), np.zeros((2, 2)), np.zeros(2), np.zeros(2), torch.zeros(2), torch.zeros(2))
        buf.compute_returns_and_advantage(torch.zeros(2), np.zeros(2))
        seen = np.concatenate([b.observations[:, 0].numpy() for b in buf.get(5)])
        self.assertEqual(buf.last_filler, 4)
        self.assertEqual(len(seen), 12)
        self.assertEqual(sorted(seen.tolist()), sorted([0, 2, 4, 6] + list(range(8))))

        buf.reset()
        for t in range(8):
            buf.mark(buf.pos, [False, False])
            buf.add(np.zeros((2, 3), np.float32), np.zeros((2, 2)), np.zeros(2), np.zeros(2), torch.zeros(2), torch.zeros(2))
        buf.compute_returns_and_advantage(torch.zeros(2), np.zeros(2))
        self.assertEqual(sum(len(b.observations) for b in buf.get(4)), 16, "a rollout of only filler still trains (never 0 batches)")

    def test_short_ppo_run_with_filler_infos(self):
        import gymnasium as gym
        from stable_baselines3.common.vec_env import DummyVecEnv

        from rl.frozen import GuardedPPO, MaskedRolloutBuffer

        class Env(gym.Env):
            observation_space = spaces_box = gym.spaces.Box(-1, 1, (4,), np.float32)
            action_space = gym.spaces.MultiDiscrete([3, 2])

            def __init__(self):
                self.t = 0

            def reset(self, *, seed=None, options=None):
                return np.zeros(4, np.float32), {}

            def step(self, action):
                self.t += 1
                return np.random.uniform(-1, 1, 4).astype(np.float32), float(action[0] == 1), self.t % 25 == 0, False, {"filler": self.t % 3 == 0}

        model = GuardedPPO("MlpPolicy", DummyVecEnv([Env, Env]), n_steps=32, batch_size=16, n_epochs=2, target_kl=0.03,
                           rollout_buffer_class=MaskedRolloutBuffer, policy_kwargs=dict(net_arch=dict(pi=[16], vf=[16])), seed=0)
        model.learn(64)
        self.assertIsInstance(model.rollout_buffer, MaskedRolloutBuffer)
        self.assertGreater(model.rollout_buffer.last_filler, 0, "filler steps were marked and skipped")
        self.assertLess(model.rollout_buffer.last_filler, 64)
        self.assertEqual(model.target_kl, 0.03)


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class EnvWiring(unittest.TestCase):
    class Bridge:
        def __init__(self, n):
            self.n, self.sent, self.finish, self.ready = n, [], set(), True

        def request(self, msg, timeout=0):
            self.sent.append(msg)
            res = []
            for i in range(self.n):
                done = msg["type"] == "step_all" and i in self.finish
                bot = {"obs": [0.1] * 43, "events": {}, "ready": self.ready, "done": done}
                res.append({"ready": self.ready, "done": done, "winner": "red" if done else None, "reason": "win" if done else None,
                            "red": [dict(bot)], "blue": [dict(bot)]})
            self.finish = set()
            return {"type": "results", "results": res}

    def make(self, n=4):
        from rl.env import ArenaVecEnv

        settings = load_settings()
        br = self.Bridge(n)
        stats = TrainingStats(n, elo_start=1500.0)
        env = ArenaVecEnv(br, settings, n, 1, stats)
        return env, br, stats

    def test_rewards_reload_only_between_rollouts(self):
        env, br, _ = self.make()
        calls = []
        env.rewards.reload = lambda *a, **k: calls.append(1)
        env.reset()
        acts = np.zeros((4, 9), dtype=np.int64)
        for _ in range(900):
            env.step_async(acts)
            env.step_wait()
        self.assertEqual(calls, [], "never in the middle of a rollout (rl/train.py reloads in _on_rollout_end)")
        import inspect

        from rl.train import TrainCallback

        self.assertIn("rewards.reload()", inspect.getsource(TrainCallback._on_rollout_end))

    def test_filler_infos(self):
        env, br, _ = self.make()
        br.ready = False
        env.reset()
        acts = np.zeros((4, 9), dtype=np.int64)
        env.step_async(acts)
        _, _, _, infos = env.step_wait()
        self.assertTrue(all(i["filler"] for i in infos), "acted on a between-rounds observation")
        br.ready = True
        env.step_async(acts)
        env.step_wait()
        env.step_async(acts)
        _, _, _, infos = env.step_wait()
        self.assertFalse(any(i["filler"] for i in infos))

    def test_pinned_sparring_is_sent_unrated_and_rotates(self):
        env, br, stats = self.make(4)
        env.set_sparring(sparring_plan(4, DEFAULTS))
        self.assertEqual(env.spar, [None, None, None, CORE_ARCHETYPES[0]])
        env.reset()
        acts = np.zeros((4, 9), dtype=np.int64)
        env.step_async(acts)
        env.step_wait()
        self.assertEqual(br.sent[-1]["blue_ctrl"], [None, None, None, CORE_ARCHETYPES[0]])
        br.finish = {3}
        env.step_async(acts)
        env.step_wait()
        self.assertEqual(stats.elo, 1500.0, "a pinned pro round moves no Elo")
        self.assertEqual(stats.episodes, 0, "...and never enters the curriculum win window")
        self.assertEqual(env.spar[3], CORE_ARCHETYPES[1], "next round: the next core pro")
        br.finish = {0}
        env.step_async(acts)
        env.step_wait()
        self.assertEqual(stats.episodes, 1, "the stage's own arena is rated")
        self.assertGreater(stats.elo, 1500.0)
        env.set_sparring([None] * 4)
        env.step_async(acts)
        env.step_wait()
        self.assertEqual(br.sent[-1]["blue_ctrl"], [None] * 4)

    def test_selfplay_groups_skip_node_controlled_arenas(self):
        from rl.brains import fresh_model
        from rl.opponent import OpponentPool

        env, br, _ = self.make(4)
        model = fresh_model(load_settings(), seed=1)
        env.opponents = OpponentPool(model.policy, "cpu", 2, 0.2)
        env.opponents.refresh(model.policy)
        env.selfplay = True
        env.set_sparring([None, None, "scripted", CORE_ARCHETYPES[2]])
        self.assertEqual(env._assignment(), ["latest", "latest", "ctrl:scripted", f"ctrl:{CORE_ARCHETYPES[2]}"])


@unittest.skipUnless(HAVE_RL, "PyTorch / stable-baselines3 not installed")
class SessionHooks(unittest.TestCase):
    def test_entropy_floor_and_lr_on_a_session(self):
        from rl.train import Session

        settings = load_settings()
        model = SimpleNamespace(ent_coef=0.01, num_timesteps=0, learning_rate=3e-4, lr_schedule=None)
        s = SimpleNamespace(settings=settings, model=model, stats=SimpleNamespace(elo=3300.0), lr_scale=0.75)
        Session.anneal_entropy(s)
        self.assertEqual(model.ent_coef, 0.008, "schedule says 0.004 at 3,300 Elo; the floor keeps 0.008")
        lr = Session.apply_lr(s)
        self.assertAlmostEqual(lr, 3e-4 * 0.75)
        self.assertAlmostEqual(model.lr_schedule(0.3), lr)

    def test_fresh_model_uses_target_kl_and_the_masked_buffer(self):
        from stable_baselines3.common.vec_env import DummyVecEnv

        from rl.brains import _spaces_env
        from rl.frozen import MaskedRolloutBuffer
        from rl.train import _fresh_model

        settings = load_settings()
        env = DummyVecEnv([lambda: _spaces_env((172,), settings["env"]["action_dims"])])
        model, _ = _fresh_model(env, settings, 1, "cpu")
        self.assertEqual(model.target_kl, 0.03)
        self.assertIs(model.rollout_buffer_class, MaskedRolloutBuffer)
        self.assertTrue(math.isclose(model.learning_rate, 3e-4))


if __name__ == "__main__":
    unittest.main()
