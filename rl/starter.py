"""Build a small warm-up brain folder so a first-time user never starts from a completely random (spinning) policy.

    node scripts/supervisor.js --local-server --bot "--arenas 4 --mode idle" -- python -m rl.starter

Trains a fresh PPO model for --steps (default 2,500) environment steps against the local Paper server
(no game window, no dashboard needed) in a temporary folder, then copies the resulting brain to
models/starter_brain/ (weights.pt + metadata.json + rewards_snapshot.json). Your own brains are never touched.
"""
from __future__ import annotations

import argparse
import copy
import shutil
import tempfile
from pathlib import Path

import torch

from rl.brains import DEFAULT_BRAIN
from rl.config import ROOT, load_settings


def warmup_settings(settings: dict, model_dir: Path, n_steps: int) -> dict:
    s = copy.deepcopy(settings)
    s["storage"]["model_dir"] = str(model_dir)
    s["storage"]["checkpoint_every_steps"] = 10**12  # one save at the end
    s["training"]["n_steps"] = n_steps
    s["opponent_pool"]["update_steps"] = 10**12
    return s


def main(argv=None) -> None:
    p = argparse.ArgumentParser(description="Build models/starter_brain/ with a short headless warm-up")
    p.add_argument("--steps", type=int, default=2500, help="environment steps (default 2,500)")
    p.add_argument("--arenas", type=int, default=4, help="parallel 1v1 arenas (default 4)")
    p.add_argument("--n-steps", type=int, default=128, help="PPO rollout length per bot (default 128)")
    p.add_argument("--stage", default="standing_dummy", help="curriculum stage to warm up on")
    p.add_argument("--out", default=str(ROOT / "models" / "starter_brain"))
    args = p.parse_args(argv)

    from rl.device import get_device
    from rl.runner import run
    from rl.terminal import Terminal
    from rl.train import run_training

    device = get_device()
    torch.set_default_dtype(torch.float32)
    tmp = Path(tempfile.mkdtemp(prefix="pvprl_starter_"))
    try:
        settings = warmup_settings(load_settings(), tmp, args.n_steps)
        request = {"mode": "train", "arenas": args.arenas, "team_size": 1, "stage": args.stage,
                   "curriculum": True, "max_steps": args.steps}
        terminal = Terminal(read_stdin=False, install_sigint=True, saves=True).start()
        run(request, settings, device, train_fn=run_training, resume=False, terminal=terminal)
        trained = tmp / DEFAULT_BRAIN
        if not (trained / "weights.pt").exists():
            raise SystemExit("warm-up did not produce a brain")
        out = Path(args.out)
        shutil.rmtree(out, ignore_errors=True)
        shutil.copytree(trained, out)
        print(f"\nWrote {out} ({(out / 'weights.pt').stat().st_size / 1024:.0f} KB)")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
