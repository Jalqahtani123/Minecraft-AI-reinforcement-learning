"""Control My Screen (rl/screen_control.py) with a fake keyboard/mouse, the starter brain (rl/starter.py) and
the screen-mode inference loop against a fake Node bridge. No Minecraft, no real input, CPU only."""
import contextlib
import copy
import io
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

import numpy as np

from rl.config import ROOT, load_settings
from rl.screen_control import OBS_INDEX, SCAN, ScreenController, ScreenError, counts_per_degree, make_screen_controller

try:
    import gymnasium as gym
    import torch  # noqa: F401
    from stable_baselines3 import PPO

    HAVE_SB3 = True
except ImportError:  # pragma: no cover
    HAVE_SB3 = False


class FakeInput:
    def __init__(self, title="Minecraft* 1.21.11 - Multiplayer (3rd-party Server)"):
        self.events = []
        self.title = title
        self.f8 = False

    def key(self, scan, down):
        self.events.append(("key", scan, down))

    def move(self, dx, dy):
        self.events.append(("move", dx, dy))

    def button(self, which, down):
        self.events.append(("button", which, down))

    def f8_pressed(self):
        return self.f8

    def foreground_title(self):
        return self.title

    def held(self):
        state = {}
        for e in self.events:
            if e[0] == "key":
                state[e[1]] = e[2]
            elif e[0] == "button":
                state[e[1]] = e[2]
        return {k for k, v in state.items() if v}


class Clock:
    def __init__(self):
        self.t = 100.0

    def __call__(self):
        return self.t


def action(fwd=0, side=0, jump=0, sprint=0, attack=0, yaw=4, pitch=3, shield=0, item=0):
    return [fwd, side, jump, sprint, attack, yaw, pitch, shield, item]


class ScreenControllerTests(unittest.TestCase):
    def setUp(self):
        self.s = load_settings()
        self.inp = FakeInput()
        self.clock = Clock()
        self.c = ScreenController(self.s, self.inp, clock=self.clock)

    def test_obs_indices_match_node(self):
        out = subprocess.run(["node", "-e", "process.stdout.write(JSON.stringify(require('./bot/obs').OBS_FIELDS))"],
                             cwd=ROOT, capture_output=True, text=True, check=True).stdout
        fields = json.loads(out)
        for name, idx in OBS_INDEX.items():
            self.assertEqual(fields.index(name), idx, name)

    def test_settings_and_sensitivity(self):
        sc = self.s["screen"]
        self.assertEqual((sc["observer_name"], sc["countdown_s"], sc["window_title"]), ("DriftEyes", 5, "Minecraft"))
        self.assertAlmostEqual(counts_per_degree(0.5), 1 / 0.15)  # GCD 0.15 deg per count at 100% sensitivity

    def test_countdown_then_keys(self):
        self.c.apply(action(fwd=1, sprint=1, jump=1))
        self.assertEqual(self.inp.events, [], "nothing is pressed during the countdown")
        self.assertIn("click into Minecraft", self.c.status())
        self.clock.t += 5.1
        self.c.apply(action(fwd=1, sprint=1, jump=1))
        self.assertEqual(self.inp.held(), {SCAN["forward"], SCAN["sprint"], SCAN["jump"]})
        self.assertEqual(self.c.status(), "in control")
        self.c.apply(action(fwd=2, sprint=1, side=1))
        self.assertEqual(self.inp.held(), {SCAN["back"], SCAN["left"]}, "no sprint while walking backwards")
        self.assertEqual(self.c.keys(), {"w": False, "a": True, "s": True, "d": False, "sprint": False, "jump": False,
                                         "lmb": False, "rmb": False}, "dashboard keystroke indicators")

    def test_mouse_direction_and_smoothing(self):
        self.clock.t += 6
        yaw_bins, pitch_bins = self.s["env"]["yaw_bins_deg"], self.s["env"]["pitch_bins_deg"]
        right = yaw_bins.index(-12)  # mineflayer: negative yaw delta = turn right
        down = pitch_bins.index(-4)
        self.c.apply(action(yaw=right, pitch=down))
        moves = [e for e in self.inp.events if e[0] == "move"]
        self.assertEqual(len(moves), 1)
        _, dx, dy = moves[0]
        self.assertGreater(dx, 0, "turn right = mouse right")
        self.assertGreater(dy, 0, "look down = mouse down")
        self.assertAlmostEqual(dx, 0.55 * 12 / 0.15, delta=1)  # eased: 55% of the request on the first tick
        for _ in range(30):
            self.c.apply(action(yaw=right, pitch=down))
        last = [e for e in self.inp.events if e[0] == "move"][-1]
        self.assertAlmostEqual(last[1], 12 / 0.15, delta=1, msg="converges to the requested turn")

    def test_attack_rate_shield_and_slots(self):
        self.clock.t += 6
        self.c.apply(action(attack=1))
        self.c.apply(action(attack=1))  # same instant: no second click
        clicks = [e for e in self.inp.events if e == ("button", "left", True)]
        self.assertEqual(len(clicks), 1)
        row = np.ones(43, dtype=np.float32)
        self.c.patch_obs(row)
        self.assertEqual(row[OBS_INDEX["cooldown"]], 0.0, "cooldown restarts after our own click")
        self.clock.t += 0.7
        self.c.patch_obs(row)
        self.assertEqual(row[OBS_INDEX["cooldown"]], 1.0)
        self.c.apply(action(shield=1))
        self.assertIn("right", self.inp.held())
        self.c.apply(action(shield=1, attack=1))
        self.assertNotIn("right", self.inp.held(), "shield lowered to swing")
        self.c.apply(action(item=2))
        self.assertIn(("key", SCAN["slot2"], True), self.inp.events)
        before = len(self.inp.events)
        self.c.apply(action(item=7))  # golden apple etc.: not used in screen mode
        hotbar = [e for e in self.inp.events[before:] if e[0] == "key" and e[1] in (SCAN["slot1"], SCAN["slot2"])]
        self.assertEqual(hotbar, [], "utility items are never selected in screen mode")

    def test_focus_loss_and_f8_release_everything(self):
        self.clock.t += 6
        self.c.apply(action(fwd=1, shield=1))
        self.assertTrue(self.inp.held())
        self.inp.title = "Discord"
        self.c.apply(action(fwd=1, shield=1))
        self.assertEqual(self.inp.held(), set(), "alt-tab releases every key")
        self.assertIn("not focused", self.c.status())
        self.inp.title = "Minecraft 1.21.11"
        self.c.apply(action(fwd=1, jump=1))
        self.assertTrue(self.inp.held())
        self.assertFalse(self.c.stop_requested())
        self.inp.f8 = True
        self.assertTrue(self.c.stop_requested())
        self.assertEqual(self.inp.held(), set(), "F8 releases every key and button")
        n = len(self.inp.events)
        self.c.apply(action(fwd=1))
        self.assertEqual(len(self.inp.events), n, "nothing is sent after F8")
        self.assertEqual(self.c.status(), "stopped (F8)")

    def test_none_action_releases(self):
        self.clock.t += 6
        self.c.apply(action(fwd=1))
        self.c.apply(None)
        self.assertEqual(self.inp.held(), set())

    @unittest.skipIf(os.name == "nt", "Windows has the real backend")
    def test_windows_only(self):
        env = dict(os.environ)
        os.environ.pop("DRIFTAI_FAKE_SCREEN", None)
        try:
            with self.assertRaises(ScreenError) as cm:
                make_screen_controller(self.s)
            self.assertIn("Windows only", str(cm.exception))
        finally:
            os.environ.clear()
            os.environ.update(env)


def _tiny_policy_zip(settings, path, net=(256, 256)):
    """A PPO model with DriftAI's real spaces, saved like the shipped starter brain."""
    from rl.starter import slim_save

    env_cfg = settings["env"]
    dim = env_cfg["obs_dim"] * env_cfg["frame_stack"]

    class Spaces(gym.Env):
        observation_space = gym.spaces.Box(-np.inf, np.inf, (dim,), np.float32)
        action_space = gym.spaces.MultiDiscrete(env_cfg["action_dims"])

        def reset(self, seed=None, options=None):
            return np.zeros(dim, np.float32), {}

        def step(self, a):
            return np.zeros(dim, np.float32), 0.0, False, False, {}

    model = PPO("MlpPolicy", Spaces(), n_steps=8, batch_size=8,
                policy_kwargs=dict(net_arch=dict(pi=list(net), vf=list(net))), device="cpu", verbose=0)
    return slim_save(model, path)


@unittest.skipUnless(HAVE_SB3, "torch / stable-baselines3 not installed")
class StarterAndScreenFlowTests(unittest.TestCase):
    def test_starter_brain_is_small_and_loads(self):
        from rl.checkpoints import STARTER, RollingCheckpoints

        s = load_settings()
        with tempfile.TemporaryDirectory() as tmp:
            path = _tiny_policy_zip(s, Path(tmp) / STARTER)
            size = path.stat().st_size
            self.assertLess(size, 2 * 1024 * 1024, f"starter_pro.zip is {size} bytes with net_arch 256x256")
            model = PPO.load(str(path), device="cpu", print_system_info=False)  # exact parameter match
            self.assertEqual(model.observation_space.shape, (s["env"]["obs_dim"] * s["env"]["frame_stack"],))
            ck = RollingCheckpoints(tmp)
            self.assertEqual(ck.latest().name, STARTER, "first run: the starter brain is loaded automatically")

    def test_shipped_starter_brain(self):
        from rl.checkpoints import STARTER

        path = ROOT / "models" / STARTER
        if not path.exists():
            self.skipTest("models/starter_pro.zip not built yet (python -m rl.starter)")
        self.assertLess(path.stat().st_size, 2 * 1024 * 1024)
        s = load_settings()
        model = PPO.load(str(path), device="cpu", print_system_info=False)
        self.assertEqual(model.observation_space.shape, (s["env"]["obs_dim"] * s["env"]["frame_stack"],))
        self.assertEqual(list(model.action_space.nvec), s["env"]["action_dims"])
        self.assertGreater(model.num_timesteps, 0)

    def test_screen_mode_inference_loop(self):
        from tests.test_batched_training import FakeNode
        from rl.play import run_inference
        from rl.terminal import Terminal

        s = copy.deepcopy(load_settings())
        with tempfile.TemporaryDirectory() as tmp:
            s["storage"]["model_dir"] = tmp
            _tiny_policy_zip(s, Path(tmp) / "starter_pro.zip", net=(16, 16))
            node = FakeNode(s)
            inp = FakeInput()
            made = []

            def factory(settings):
                c = ScreenController(settings, inp, countdown_s=0)
                made.append(c)
                return c

            real = node.request

            def request(msg, timeout=60):
                if msg["type"] == "step_all" and node.ticks >= 25:
                    inp.f8 = True  # the user hits F8
                return real(msg, timeout)

            node.request = request
            term = Terminal(read_stdin=False, install_sigint=False, out=io.StringIO())
            with contextlib.redirect_stdout(io.StringIO()) as out:
                nxt = run_inference(node, s, "cpu", {"mode": "screen", "player": "Steve", "host": "127.0.0.1", "port": 25565},
                                    term, controller_factory=factory)
            self.assertEqual(nxt, {"mode": "idle"}, out.getvalue())
            hello = next(m for m in node.sent if m["type"] == "hello")
            self.assertEqual(hello, {"type": "hello", "mode": "screen", "host": "127.0.0.1", "port": 25565, "player": "Steve"})
            self.assertTrue(any(e[0] in ("key", "move", "button") for e in inp.events), "the policy drove the input")
            self.assertEqual(inp.held(), set(), "everything released at the end")
            self.assertIn({"type": "notice", "level": "info",
                           "text": "Screen control stopped with F8 - all keys and mouse buttons were released."}, node.sent)
            self.assertTrue(any(m["type"] == "hud" and m.get("stage") == "screen" for m in node.sent))
            self.assertTrue(any(m["type"] == "hud" and m.get("gpu") == "CPU" for m in node.sent), "GPU badge")
            self.assertTrue(any(m["type"] == "hud" and set(m.get("keys", {})) == {"w", "a", "s", "d", "sprint", "jump", "lmb", "rmb"}
                                for m in node.sent), "live keystrokes")
            self.assertIn("F8", out.getvalue())
            self.assertEqual(sorted(p.name for p in Path(tmp).iterdir()), ["starter_pro.zip"], "screen mode writes nothing")

    def test_screen_mode_refused_off_windows(self):
        from tests.test_batched_training import FakeNode
        from rl.play import run_inference

        if os.name == "nt":
            self.skipTest("Windows has the real backend")
        s = copy.deepcopy(load_settings())
        with tempfile.TemporaryDirectory() as tmp:
            s["storage"]["model_dir"] = tmp
            _tiny_policy_zip(s, Path(tmp) / "starter_pro.zip", net=(16, 16))
            node = FakeNode(s)
            with contextlib.redirect_stdout(io.StringIO()):
                nxt = run_inference(node, s, "cpu", {"mode": "screen", "player": "Steve"})
            self.assertEqual(nxt, {"mode": "idle"})
            self.assertFalse(any(m["type"] == "hello" for m in node.sent), "no helper bot joins when input cannot work")
            self.assertTrue(any(m["type"] == "notice" and "Windows only" in m["text"] for m in node.sent))


if __name__ == "__main__":
    unittest.main()
