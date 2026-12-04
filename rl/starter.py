"""Build models/checkpoint_starter.zip: a short headless warm-up so a first-time user never starts from a
completely random (spinning) policy.

    node scripts/launcher.js --local-server --bot "--arenas 4 --mode idle" -- python -m rl.starter

Trains a fresh PPO model for --steps (default 2,500) environment steps against the local Paper server
(no game window, no dashboard needed), then writes a slim copy to models/checkpoint_starter.zip: the
policy/value weights plus a fresh (empty) optimizer state, so the file stays well under 2 MB and fits
the 2-checkpoint / 10 MB cap next to checkpoint_latest.zip. Your own checkpoints are never touched: the warm-up
runs in a temporary folder.
"""
from __future__ import annotations

import argparse
import copy
import shutil
import tempfile
from pathlib import Path

import torch

from rl.checkpoints import STARTER
from rl.config import ROOT, load_settings

MAX_STARTER_BYTES = 2 * 1024 * 1024


def slim_save(model, path) -> Path:
    """Save `model` with an empty optimizer state (Adam moments would double the file size)."""
    policy = model.policy
    kwargs = dict(getattr(policy, "optimizer_kwargs", None) or {})
    policy.optimizer = policy.optimizer_class(policy.parameters(), lr=model.lr_schedule(1), **kwargs)
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.stem + ".tmp.zip")
    model.save(str(tmp))
    tmp.replace(path)
    return path


def warmup_settings(settings: dict, model_dir: Path, n_steps: int) -> dict:
    s = copy.deepcopy(settings)
    s["storage"]["model_dir"] = str(model_dir)
    s["storage"]["checkpoint_every_steps"] = 10**12  # one save at the end
    s["training"]["n_steps"] = n_steps
    s["opponent_pool"]["update_steps"] = 10**12
    return s


def main(argv=None) -> None:
    p = argparse.ArgumentParser(description="Build models/checkpoint_starter.zip with a short headless warm-up")
    p.add_argument("--steps", type=int, default=2500, help="environment steps (default 2,500)")
    p.add_argument("--arenas", type=int, default=4, help="parallel 1v1 arenas (default 4)")
    p.add_argument("--n-steps", type=int, default=128, help="PPO rollout length per bot (default 128)")
    p.add_argument("--stage", default="standing_dummy", help="curriculum stage to warm up on")
    p.add_argument("--out", default=str(ROOT / "models" / STARTER))
    args = p.parse_args(argv)

    from stable_baselines3 import PPO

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
        trained = tmp / "checkpoint_latest.zip"
        if not trained.exists():
            raise SystemExit("warm-up did not produce a checkpoint")
        model = PPO.load(str(trained), device="cpu", print_system_info=False)
        out = slim_save(model, args.out)
        size = out.stat().st_size
        print(f"\nWrote {out} ({size / 1024:.0f} KB, {model.num_timesteps:,} warm-up steps)")
        if size >= MAX_STARTER_BYTES:
            raise SystemExit(f"starter brain is {size / 1e6:.2f} MB - must stay under 2 MB")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
