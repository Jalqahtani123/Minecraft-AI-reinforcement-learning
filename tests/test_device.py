"""Compute Hardware Selector: rl/device.py against fake torch builds, and live switching while training."""
import contextlib
import copy
import io
import tempfile
import types
import unittest
from unittest import mock

import rl.device as dev
from rl.config import load_settings
from rl.device import CPU_FALLBACK, PREFERENCE_LABELS, PREFERENCES, ResolvedDevice, resolve_device

try:
    import stable_baselines3  # noqa: F401
    import torch  # noqa: F401

    HAVE_SB3 = True
except ImportError:  # pragma: no cover
    HAVE_SB3 = False


def fake_torch(cuda=0, xpu=0, mps=False, hip=None, probe_fails=(), names=None):
    """A torch stand-in: `cuda` / `xpu` = number of devices; `probe_fails` = device kinds whose tensors fail."""
    names = names or {}

    def zeros(n, device="cpu"):
        if str(device).split(":")[0] in probe_fails:
            raise RuntimeError("driver error")
        return [0] * n

    return types.SimpleNamespace(
        cuda=types.SimpleNamespace(is_available=lambda: cuda > 0, device_count=lambda: cuda,
                                   get_device_name=lambda i: names.get("cuda", "NVIDIA GeForce RTX 4060")),
        xpu=types.SimpleNamespace(is_available=lambda: xpu > 0, device_count=lambda: xpu,
                                  get_device_name=lambda i: names.get("xpu", "Intel(R) Arc(TM) 140V GPU")),
        backends=types.SimpleNamespace(mps=types.SimpleNamespace(is_available=lambda: mps)),
        version=types.SimpleNamespace(hip=hip),
        zeros=zeros,
    )


def fake_dml(n=1):
    return types.SimpleNamespace(is_available=lambda: n > 0, device_count=lambda: n, device_name=lambda i: "AMD Radeon RX 7600")


def resolve(pref, custom="", torch=None, dml=None, platform="win32"):
    return resolve_device(pref, custom, torch_mod=torch or fake_torch(), directml=dml, platform=platform)


class ResolverTests(unittest.TestCase):
    def test_settings_defaults(self):
        s = load_settings()
        self.assertEqual((s["compute_device"], s["custom_device"]), ("auto", ""))
        self.assertEqual(PREFERENCES, ("auto", "cpu", "xpu", "cuda", "other"))
        self.assertEqual(PREFERENCE_LABELS["other"], "Other GPU (AMD / Apple / Custom)")

    def test_auto_order(self):
        everything = fake_torch(cuda=1, xpu=1, mps=True)
        self.assertEqual(resolve("auto", torch=everything, dml=fake_dml()).device, "cuda")
        self.assertEqual(resolve("auto", torch=fake_torch(xpu=1, mps=True), dml=fake_dml()).device, "xpu")
        self.assertEqual(resolve("auto", torch=fake_torch(mps=True), dml=fake_dml()).device, "mps")
        self.assertEqual(resolve("auto", dml=fake_dml()).device, "privateuseone:0")
        r = resolve("auto")
        self.assertEqual((r.device, r.label, r.warning), ("cpu", "CPU", None), "a PC without a GPU is not an error")

    def test_cpu_is_forced(self):
        r = resolve("cpu", torch=fake_torch(cuda=1, xpu=1))
        self.assertEqual((r.device, r.warning), ("cpu", None))

    def test_integrated_graphics(self):
        r = resolve("xpu", torch=fake_torch(xpu=1))
        self.assertEqual((r.device, r.label), ("xpu", "Intel(R) Arc(TM) 140V GPU (xpu)"))
        self.assertEqual(r.hud()["gpu"], "Intel(R) Arc(TM) 140V GPU (xpu)")
        self.assertEqual(resolve("xpu", dml=fake_dml()).device, "privateuseone:0", "DirectML on Windows")
        r = resolve("xpu", dml=fake_dml(), platform="linux")
        self.assertEqual(r.device, "cpu", "DirectML is Windows-only")
        self.assertIn("Intel Arc XPU", r.warning)
        self.assertTrue(r.warning.endswith(CPU_FALLBACK))

    def test_nvidia(self):
        self.assertEqual(resolve("cuda", torch=fake_torch(cuda=1)).device, "cuda")
        r = resolve("cuda", torch=fake_torch(xpu=1))
        self.assertEqual(r.device, "cpu")
        self.assertIn("No NVIDIA GPU (CUDA) was found", r.warning)
        self.assertEqual(r.preference, "cuda")
        r = resolve("cuda", torch=fake_torch(cuda=1, probe_fails=("cuda",)))
        self.assertEqual(r.device, "cpu", "a broken driver falls back instead of crashing")

    def test_other(self):
        self.assertEqual(resolve("other", torch=fake_torch(mps=True)).device, "mps")
        rocm = resolve("other", torch=fake_torch(cuda=1, hip="6.4", names={"cuda": "AMD Radeon RX 7900"}))
        self.assertEqual((rocm.device, rocm.label), ("cuda", "AMD Radeon RX 7900 [ROCm] (cuda)"))
        self.assertEqual(resolve("other", dml=fake_dml()).label, "AMD Radeon RX 7600 [DirectML] (privateuseone:0)")
        self.assertIn("No other GPU", resolve("other").warning)

    def test_custom_strings(self):
        two = fake_torch(cuda=2, xpu=1)
        self.assertEqual(resolve("other", "cuda:1", torch=two).device, "cuda:1")
        self.assertEqual(resolve("other", " XPU:0 ", torch=two).device, "xpu:0")
        self.assertEqual(resolve("other", "dml", dml=fake_dml()).device, "privateuseone:0")
        self.assertEqual(resolve("other", "privateuseone:0", dml=fake_dml()).device, "privateuseone:0")
        self.assertEqual(resolve("other", "cpu").device, "cpu")
        for bad, why in (("cuda:3", "not available"), ("privateuseone:0", "not available"), ("rm -rf /", "not a device"),
                         ("tpu", "not a device")):
            r = resolve("other", bad, torch=two)
            self.assertEqual(r.device, "cpu", bad)
            self.assertIn(why, r.warning)

    def test_unknown_and_aliases(self):
        r = resolve("quantum", torch=fake_torch(cuda=1))
        self.assertEqual((r.device, r.preference), ("cuda", "auto"))
        self.assertIn("Unknown compute_device", r.warning)
        self.assertEqual(resolve("NVIDIA", torch=fake_torch(cuda=1)).preference, "cuda")
        self.assertEqual(resolve("Intel", torch=fake_torch(xpu=1)).device, "xpu")

    def test_device_label_and_hud(self):
        try:
            dev.select_device("xpu", "", quiet=True, torch_mod=fake_torch(xpu=1), directml=None)
            self.assertEqual(dev.device_label("xpu"), "Intel(R) Arc(TM) 140V GPU (xpu)")
            self.assertEqual(dev.active_device("cpu"), "xpu")
            self.assertEqual(dev.hud_info("xpu")["gpu_device"], "xpu")
            self.assertEqual(dev.hud_info("cpu"), {"gpu": "CPU", "gpu_device": "cpu", "gpu_warning": None})
        finally:
            dev.CURRENT = None
        self.assertEqual(dev.active_device("cpu"), "cpu")

    def test_announce(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            dev.announce(ResolvedDevice("cpu", "CPU", "cuda", "", "No NVIDIA GPU (CUDA) was found." + CPU_FALLBACK))
        self.assertIn("Active Compute Device: CPU  [Compute Hardware: NVIDIA GPU (CUDA)]", out.getvalue())
        self.assertIn("WARNING: No NVIDIA GPU", out.getvalue())


@unittest.skipUnless(HAVE_SB3, "torch / stable-baselines3 not installed")
class LiveSwitchTests(unittest.TestCase):
    def tearDown(self):
        dev.CURRENT = None

    def test_real_torch_never_crashes(self):
        for pref in PREFERENCES:
            r = resolve_device(pref, "cuda:7")
            self.assertTrue(r.device, pref)
        self.assertEqual(resolve_device("cpu").device, "cpu")

    def test_move_model(self):
        import numpy as np
        from stable_baselines3 import PPO

        from tests.test_batched_training import FakeNode
        from rl.env import ArenaVecEnv

        s = load_settings()
        node = FakeNode(s)
        env = ArenaVecEnv(node, s, 1, 1)
        model = PPO("MlpPolicy", env, n_steps=4, batch_size=4, device="cpu", verbose=0)
        model.learn(8)  # creates Adam state
        dev.move_model(model, "cpu")
        self.assertEqual(str(model.device), "cpu")
        self.assertEqual(str(model.rollout_buffer.device), "cpu")
        self.assertTrue(all(str(p.device) == "cpu" for p in model.policy.parameters()))
        model.learn(8, reset_num_timesteps=False)  # still trains after the move
        self.assertTrue(np.isfinite(next(model.policy.parameters()).detach().numpy()).all())

    def test_dashboard_switch_while_training(self):
        from tests.test_batched_training import FakeNode, cmd
        from rl.opponent import OpponentPool
        from rl.terminal import Terminal
        from rl.train import run_training

        s = copy.deepcopy(load_settings())
        s["training"].update(n_steps=8, n_epochs=1, batch_size=16, net_arch=[16, 16])
        s["storage"]["checkpoint_every_steps"] = 10**9
        fake_gpu = ResolvedDevice("cuda", "NVIDIA GeForce RTX 4060", "cuda")
        moved = []
        with tempfile.TemporaryDirectory() as tmp:
            s["storage"]["model_dir"] = tmp
            script = [(3, {"type": "device", "compute_device": "cuda", "custom_device": "", "source": "dashboard"}),
                      (40, cmd("quit"))]
            node = FakeNode(s, script)
            term = Terminal(read_stdin=False, install_sigint=False, out=io.StringIO())
            with mock.patch("rl.train.select_device", return_value=fake_gpu), \
                    mock.patch("rl.train.move_model", side_effect=lambda m, d: moved.append(d)), \
                    mock.patch.object(OpponentPool, "to", lambda self, d: None), \
                    contextlib.redirect_stdout(io.StringIO()) as out:
                nxt = run_training(node, s, "cpu", {"mode": "train", "arenas": 1, "curriculum": False}, False, term)
        self.assertEqual(nxt, {"mode": "quit"})
        self.assertEqual(moved, ["cuda"], "moved once, between rollouts, without a restart")
        self.assertIn("[device] now training on NVIDIA GeForce RTX 4060 (cuda)", out.getvalue())
        huds = [m for m in node.sent if m["type"] == "hud" and m.get("gpu_device") == "cuda"]
        self.assertTrue(huds and huds[-1]["gpu"] == "NVIDIA GeForce RTX 4060 (cuda)", "dashboard shows the new hardware")

    def test_idle_switch(self):
        from rl.runner import wait_for_mode
        from rl.terminal import Terminal

        class Bridge:
            def __init__(self):
                self.sent = []
                self.events = [{"type": "device", "compute_device": "cpu", "custom_device": ""},
                               {"type": "mode", "mode": "train"}]

            def drain_events(self):
                out, self.events = self.events, []
                return out

            def notify(self, msg):
                self.sent.append(msg)

        b = Bridge()
        term = Terminal(read_stdin=False, install_sigint=False, out=io.StringIO())
        with contextlib.redirect_stdout(io.StringIO()):
            ev = wait_for_mode(b, term)
        self.assertEqual(ev["mode"], "train")
        self.assertEqual(b.sent[0]["gpu"], "CPU")
        self.assertEqual(b.sent[0]["compute_device"], "cpu")
        self.assertEqual(dev.active_device("xpu"), "cpu")


if __name__ == "__main__":
    unittest.main()
