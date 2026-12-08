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


if __name__ == "__main__":
    unittest.main()
