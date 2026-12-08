"""rl.device.probe (npm run doctor: `python -m rl.device --json`): what this PC's PyTorch build can run on. Fake torch modules
only: nothing here needs a GPU."""
import json
import subprocess
import sys
import types
import unittest
from pathlib import Path

from rl import device

ROOT = Path(__file__).resolve().parents[2]


def fake_torch(cuda=False, xpu=False, mps=False, hip=None):
    t = types.SimpleNamespace(__version__="2.9.0+test")
    t.get_num_threads = lambda: 8
    t.cuda = types.SimpleNamespace(is_available=lambda: cuda, device_count=lambda: 1 if cuda else 0,
                                   get_device_name=lambda i=0: "NVIDIA GeForce RTX 4070")
    t.xpu = types.SimpleNamespace(is_available=lambda: xpu, device_count=lambda: 1 if xpu else 0,
                                  get_device_name=lambda i=0: "Intel(R) Arc(TM) 140V GPU")
    t.backends = types.SimpleNamespace(mps=types.SimpleNamespace(is_available=lambda: mps))
    t.version = types.SimpleNamespace(hip=hip)
    return t


class ProbeTests(unittest.TestCase):
    def test_cpu_only(self):
        p = device.probe(fake_torch(), directml=None)
        self.assertEqual(p["torch"], "2.9.0+test")
        self.assertEqual(p["best"], "cpu")
        self.assertFalse(p["cuda"] or p["xpu"] or p["mps"] or p["directml"])
        self.assertEqual(p["cpu_threads"], 8)

    def test_cuda_wins_then_xpu_then_mps(self):
        self.assertEqual(device.probe(fake_torch(cuda=True, xpu=True), directml=None)["best"], "cuda")
        x = device.probe(fake_torch(xpu=True), directml=None)
        self.assertEqual((x["best"], x["xpu_name"]), ("xpu", "Intel(R) Arc(TM) 140V GPU"))
        self.assertEqual(device.probe(fake_torch(mps=True), directml=None)["best"], "mps")
        rocm = device.probe(fake_torch(cuda=True, hip="6.4"), directml=None)
        self.assertTrue(rocm["rocm"])
        self.assertIn("[ROCm]", rocm["cuda_name"])

    def test_broken_torch_never_raises(self):
        t = fake_torch()
        t.cuda.is_available = lambda: (_ for _ in ()).throw(RuntimeError("driver crashed"))
        self.assertEqual(device.probe(t, directml=None)["best"], "cpu")

    def test_cli_prints_one_json_line(self):
        out = subprocess.run([sys.executable, "-m", "rl.device", "--json"], cwd=ROOT, capture_output=True, text=True,
                             timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr)
        data = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertIn(data["best"], ("cpu", "cuda", "xpu", "mps", "privateuseone"))


class RuntimeTests(unittest.TestCase):
    """rl.cpu_threads (default 4) and rl.matmul_precision (default "high") reach torch; bad values never raise."""

    def test_options_are_clamped(self):
        import os

        cores = os.cpu_count() or 1
        self.assertEqual(device.runtime_options({}), (min(4, cores), "high"))
        self.assertEqual(device.runtime_options({"rl": {"cpu_threads": 10_000}})[0], cores)
        self.assertEqual(device.runtime_options({"rl": {"cpu_threads": "x", "matmul_precision": "turbo"}}), (min(4, cores), "high"))
        self.assertEqual(device.runtime_options({"rl": {"cpu_threads": 1, "matmul_precision": "Highest"}}), (1, "highest"))

    def test_apply_runtime_sets_torch_and_never_raises(self):
        calls = []
        t = types.SimpleNamespace(set_num_threads=lambda n: calls.append(("threads", n)),
                                  set_float32_matmul_precision=lambda p: calls.append(("matmul", p)))
        out = device.apply_runtime({"rl": {"cpu_threads": 1, "matmul_precision": "medium"}}, t)
        self.assertEqual(calls, [("threads", 1), ("matmul", "medium")])
        self.assertEqual(out, {"cpu_threads": 1, "matmul_precision": "medium"})
        boom = types.SimpleNamespace(set_num_threads=lambda n: 1 / 0)
        self.assertEqual(device.apply_runtime({}, boom), {"cpu_threads": None, "matmul_precision": None})

    def test_shipped_defaults(self):
        settings = json.loads((ROOT / "config" / "settings.default.json").read_text())
        self.assertEqual((settings["rl"]["cpu_threads"], settings["rl"]["matmul_precision"]), (4, "high"))
        self.assertIn("apply_runtime(settings, torch)", (ROOT / "rl" / "device.py").read_text())


class FrameStackerReuseTests(unittest.TestCase):
    def test_same_result_as_np_roll_without_allocating(self):
        import numpy as np

        from rl.delay import FrameStacker

        n, dim, k = 3, 43, 4
        fs = FrameStacker(n, dim, k)
        ref = np.zeros((n, dim * k), dtype=np.float32)
        rng = np.random.default_rng(0)
        seen = set()
        for step in range(9):
            obs = rng.standard_normal((n, dim)).astype(np.float32)
            ref = np.roll(ref, -dim, axis=1)
            ref[:, -dim:] = obs
            out = fs.push(obs)
            np.testing.assert_array_equal(out, ref)
            self.assertIs(out, fs.stack)
            seen.add(id(out))
            if step == 4:
                fs.reset_rows([1])
                ref[1] = 0.0
                np.testing.assert_array_equal(fs.stack, ref)
        self.assertEqual(len(seen), 2, "two pre-allocated buffers, swapped on every push")
        one = FrameStacker(2, 5, 1)  # n_stack 1: just the latest observation
        np.testing.assert_array_equal(one.push(np.ones((2, 5), np.float32)), np.ones((2, 5), np.float32))


class StatsFailSafeTests(unittest.TestCase):
    def test_bad_input_never_raises(self):
        from rl.stats import TrainingStats

        st = TrainingStats(2)
        st.record_tick([1.0, float("nan"), "x", 2.0], [{"swing": True, "hit": True}, None, 5, {}], [False, True, False, True])
        self.assertEqual(st.errors, 0, "a resize (4 bots instead of 2), None / non-dict events and NaN rewards are handled")
        self.assertEqual(st.hit_pct, 100.0)
        st.record_tick(None, None, None)
        self.assertEqual(st.errors, 1)
        self.assertIsNotNone(st.last_error)
        self.assertIsInstance(st.history_point(), dict)


if __name__ == "__main__":
    unittest.main()
