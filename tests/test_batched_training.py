"""Batched env, reaction delay, opponent pool and the full train/duel/command flow against a fake
Node bridge (no Minecraft, CPU only)."""
import contextlib
import copy
import io
import tempfile
import unittest
from pathlib import Path

import numpy as np

from rl.config import load_settings
from rl.delay import FrameStacker, ObsDelay
from rl.opponent import pool_assignment

try:
    import torch  # noqa: F401
    from stable_baselines3 import PPO  # noqa: F401

    HAVE_SB3 = True
except ImportError:  # pragma: no cover
    HAVE_SB3 = False


class DelayTests(unittest.TestCase):
    def test_zero_delay_is_passthrough(self):
        d = ObsDelay(2, 3, 0)
        x = np.arange(6, dtype=np.float32).reshape(2, 3)
        np.testing.assert_array_equal(d.push(x), x)

    def test_one_tick_delay(self):
        d = ObsDelay(1, 2, 1)
        d.reset_rows([0], np.array([[1, 1]], dtype=np.float32))
        out = [d.push(np.full((1, 2), v, dtype=np.float32))[0, 0] for v in (2, 3, 4)]
        self.assertEqual(out, [1, 2, 3])  # the policy always sees the previous tick

    def test_two_tick_delay_and_row_reset(self):
        d = ObsDelay(2, 1, 2)
        for v in (1, 2, 3):
            seen = d.push(np.full((2, 1), v, dtype=np.float32))
        self.assertEqual(seen[:, 0].tolist(), [1, 1])
        d.reset_rows([1], np.array([[9]], dtype=np.float32))
        seen = d.push(np.full((2, 1), 4, dtype=np.float32))
        self.assertEqual(seen[:, 0].tolist(), [2, 9])  # fresh round: no stale history leaks in

    def test_frame_stacker(self):
        fs = FrameStacker(1, 2, 3)
        for v in (1, 2, 3, 4):
            out = fs.push(np.full((1, 2), v, dtype=np.float32))
        self.assertEqual(out[0].tolist(), [2, 2, 3, 3, 4, 4])
        fs.reset_rows([0])
        self.assertEqual(fs.stack.sum(), 0)


class PoolAssignmentTests(unittest.TestCase):
    def test_twenty_percent_of_arenas_spar_history(self):
        a = pool_assignment(20, 2, 0.2)
        self.assertEqual(a.count("latest"), 16)
        self.assertEqual(a.count("pool0") + a.count("pool1"), 4)
        self.assertEqual(set(a) - {"latest"}, {"pool0", "pool1"})

    def test_no_history_yet(self):
        self.assertEqual(pool_assignment(10, 0, 0.2), ["latest"] * 10)

    def test_small_counts(self):
        self.assertEqual(pool_assignment(1, 2, 0.2), ["latest"])
        self.assertEqual(pool_assignment(5, 1, 0.2), ["latest"] * 4 + ["pool0"])


class FakeNode:
    """Answers the bridge protocol like bot/bridge.js, with scripted pushed commands."""

    def __init__(self, settings, script=(), episode_ticks=12):
        self.obs_dim = settings["env"]["obs_dim"]
        self.n = 1
        self.team = 1
        self.ticks = 0
        self.episode_ticks = episode_ticks
        self.script = sorted(script, key=lambda x: x[0])
        self.sent = []
        self.pending = []
        self.mode = "idle"
        self.blue_seen = []
        self.is_closed = False
        self.rng = np.random.default_rng(0)

    def _bot(self, done):
        obs = self.rng.uniform(-1, 1, self.obs_dim).round(4).tolist()
        hit = bool(self.rng.random() < 0.3)
        return {"obs": obs, "ready": True, "done": done,
                "events": {"swing": hit, "hit": hit, "dist": 2.8, "angle_deg": 5.0, "win": done}}

    def _results(self):
        out = []
        for _ in range(self.n):
            done = self.ticks > 0 and self.ticks % self.episode_ticks == 0
            out.append({"ready": True, "done": done, "reason": "win" if done else None, "winner": "red" if done else None,
                        "red": [self._bot(done) for _ in range(self.team)],
                        "blue": [self._bot(done) for _ in range(self.team)]})
        return out

    def request(self, msg, timeout=60):
        self.sent.append(msg)
        t = msg["type"]
        if t == "hello":
            self.mode = msg["mode"]
            self.n = msg.get("n_arenas") or self.n
            self.team = msg.get("team_size") or self.team
            return {"type": "ack", "mode": self.mode, "n_arenas": self.n, "team_size": self.team}
        if t == "reset_all":
            return {"type": "reset_all_result", "results": self._results()}
        if t == "step_all":
            assert len(msg["red"]) == self.n and all(len(a) == self.team for a in msg["red"])
            self.blue_seen.append(msg["blue"] is not None)
            self.ticks += 1
            return {"type": "step_all_result", "results": self._results()}
        if t == "kit":
            return {"type": "ok", "kit": msg["preset"]}
        if t == "watch":
            return {"type": "ok", "message": f"dashboard now shows Arena{msg['arena']:02d}"}
        return {"type": "ok"}

    def notify(self, msg):
        self.sent.append(msg)

    def drain_events(self):
        out, self.pending = self.pending, []
        while self.script and self.script[0][0] <= self.ticks:
            ev = self.script.pop(0)[1]
            out.append(ev)
            if ev.get("cmd") == "pause":  # the user clicks Resume a moment later
                self.pending.append({"type": "command", "cmd": "resume", "arg": None, "source": "dashboard"})
        return out


def cmd(name, arg=None):
    return {"type": "command", "cmd": name, "arg": arg, "source": "dashboard"}


@unittest.skipUnless(HAVE_SB3, "torch / stable-baselines3 not installed")
class BatchedEnvTests(unittest.TestCase):
    def setUp(self):
        self.s = copy.deepcopy(load_settings())

    def test_one_tensor_for_every_bot(self):
        from rl.env import ArenaVecEnv
        from rl.stats import TrainingStats

        node = FakeNode(self.s, episode_ticks=5)
        node.n, node.team = 3, 2
        stats = TrainingStats(6)
        env = ArenaVecEnv(node, self.s, 3, 2, stats)
        self.assertEqual(env.num_envs, 6)
        obs = env.reset()
        self.assertEqual(obs.shape, (6, self.s["env"]["obs_dim"]))
        acts = np.zeros((6, len(self.s["env"]["action_dims"])), dtype=np.int64)
        for _ in range(5):
            env.step_async(acts)
            obs, rew, dones, infos = env.step_wait()
        self.assertEqual(sum(1 for m in node.sent if m["type"] == "step_all"), 5, "one request per tick for all bots")
        self.assertTrue(dones.all())
        self.assertIn("terminal_observation", infos[0])
        self.assertEqual(stats.episodes, 3, "each finished arena reports its winner once")
        self.assertEqual(stats.win_rate, 1.0)
        self.assertFalse(any(node.blue_seen), "Node drives Team B outside self-play")

    def test_selfplay_sends_blue_actions_from_the_pool(self):
        from stable_baselines3.common.vec_env import VecFrameStack

        from rl.env import ArenaVecEnv
        from rl.opponent import OpponentPool

        node = FakeNode(self.s)
        node.n, node.team = 5, 1
        env = ArenaVecEnv(node, self.s, 5, 1)
        top = VecFrameStack(env, n_stack=self.s["env"]["frame_stack"])
        model = PPO("MlpPolicy", top, n_steps=8, batch_size=8, device="cpu", verbose=0)
        pool = OpponentPool(model.policy, "cpu", size=2, fraction=0.2)
        for _ in range(3):
            pool.refresh(model.policy)
        self.assertEqual(len(pool.history), 2, "at most 2 historical policies in RAM")
        self.assertEqual(pool.assignment(5).count("latest"), 4)
        env.opponents, env.selfplay = pool, True
        top.reset()
        top.step(np.zeros((5, len(self.s["env"]["action_dims"])), dtype=np.int64))
        blue = node.sent[-1]["blue"]
        self.assertEqual(np.asarray(blue).shape, (5, 1, len(self.s["env"]["action_dims"])))
        dims = self.s["env"]["action_dims"]
        self.assertTrue(all(0 <= a < d for arena in blue for bot in arena for a, d in zip(bot, dims)))


@unittest.skipUnless(HAVE_SB3, "torch / stable-baselines3 not installed")
class TrainingFlowTests(unittest.TestCase):
    def test_commands_duel_pause_save_and_team_restart(self):
        from rl.terminal import Terminal
        from rl.train import run_training

        s = copy.deepcopy(load_settings())
        s["training"].update(n_steps=8, n_epochs=1, batch_size=16, net_arch=[16, 16])
        s["storage"]["checkpoint_every_steps"] = 10**9
        with tempfile.TemporaryDirectory() as tmp:
            s["storage"]["model_dir"] = tmp
            script = [
                (3, cmd("status")),
                (4, cmd("save", "first")),
                (5, cmd("kit", "axe")),
                (6, cmd("watch", "2")),
                (8, cmd("duel")),
                (14, cmd("train")),
                (20, cmd("pause")),
                (30, cmd("team", "2")),
            ]
            node = FakeNode(s, script)
            term = Terminal(read_stdin=False, install_sigint=False, out=io.StringIO())
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                nxt = run_training(node, s, "cpu", {"mode": "train", "arenas": 2, "team_size": 1, "curriculum": False}, False, term)
            log = out.getvalue()
            self.assertEqual(nxt["team_size"], 2, log)
            self.assertEqual(nxt["arenas"], 2)
            self.assertEqual(nxt["kit"], "axe")
            types = [m["type"] for m in node.sent]
            self.assertIn("release_all_inputs", types, "inputs are released before saving")
            self.assertIn({"type": "pause", "value": True}, node.sent)
            self.assertIn({"type": "pause", "value": False}, node.sent)
            self.assertTrue(any(m.get("deterministic") for m in node.sent if m["type"] == "hud"), "duel mode shown on the dashboard")
            for token in ("[duel]", "[train] deterministic=False", "[paused]", "[resumed]", "[kit] axe", "Arena02",
                          "[save] driftai_first.zip", "2 arena(s) x 1v1", "[team] switching to 2v2"):
                self.assertIn(token, log)
            files = sorted(p.name for p in Path(tmp).glob("*.zip"))
            self.assertEqual(files, ["driftai_first.zip", "latest.zip"])
            total = sum(p.stat().st_size for p in Path(tmp).iterdir())
            self.assertLess(total, 10 * 1024 * 1024)

            # Restart as 2v2 from latest.zip, then quit from the dashboard.
            node2 = FakeNode(s, [(3, cmd("quit"))])
            with contextlib.redirect_stdout(io.StringIO()) as out2:
                nxt2 = run_training(node2, s, "cpu", nxt, False, term)  # --no-resume only affects the first start
            self.assertEqual(nxt2, {"mode": "quit"})
            self.assertIn("Resumed from latest.zip", out2.getvalue())
            step = next(m for m in node2.sent if m["type"] == "step_all")
            self.assertEqual(np.asarray(step["red"]).shape[:2], (2, 2), "2 arenas x 2 learner bots")
            self.assertLessEqual(len(list(Path(tmp).glob("*.zip"))), 2)

    def test_promotion_to_team_stage_restarts_with_bigger_teams(self):
        from rl.terminal import Terminal
        from rl.train import run_training

        s = copy.deepcopy(load_settings())
        s["training"].update(n_steps=8, n_epochs=1, batch_size=16, net_arch=[16, 16])
        s["storage"]["checkpoint_every_steps"] = 10**9
        s["curriculum"]["min_episodes"] = 2
        with tempfile.TemporaryDirectory() as tmp:
            s["storage"]["model_dir"] = tmp
            node = FakeNode(s, episode_ticks=3)  # FakeNode's learners always win -> promotion
            term = Terminal(read_stdin=False, install_sigint=False, out=io.StringIO())
            with contextlib.redirect_stdout(io.StringIO()) as out:
                nxt = run_training(node, s, "cpu", {"mode": "train", "arenas": 2, "stage": "parallel_selfplay",
                                                    "max_steps": 200000}, False, term)
            log = out.getvalue()
            self.assertIn("promoting to team_selfplay", log)
            self.assertEqual(nxt["mode"], "train", log)
            self.assertEqual(nxt["stage"], "team_selfplay")
            self.assertEqual(nxt["team_size"], 2)
            self.assertTrue(nxt["resume"])


if __name__ == "__main__":
    unittest.main()
