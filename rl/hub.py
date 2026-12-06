"""START.bat backend: one Python process that waits for the dashboard's welcome wizard.

    1. Start Learning Cycle  -> the 6-stage curriculum, resumed where it left off (rl.train.run_training)
    2. Fight Bot             -> 1-10 PvpBot bots join the chosen server (rl.play.run_inference)
    3. Control My Screen     -> the policy drives your Minecraft window (rl.play.run_inference + rl.screen_control)

Starts idle: open http://localhost:3001 and click a card. Terminal commands (save, pause, duel, ...)
work as in the terminal; Ctrl+C saves the active models/<brain>/ folder if training and exits cleanly.

    python -m rl.hub [--request '{"mode": "train"}']   # scripts/launcher.js passes the menu choice here
"""
from __future__ import annotations

import argparse
import json

import torch

from rl.config import load_settings


def main(argv=None) -> None:
    p = argparse.ArgumentParser(description="MC-PvP-RL-Bot hub")
    p.add_argument("--request", default="", help='first mode request as JSON, e.g. {"mode": "train"} (default: idle)')
    args = p.parse_args(argv)
    initial = json.loads(args.request) if args.request else {"mode": "idle"}
    if not isinstance(initial, dict) or initial.get("mode") not in ("idle", "train", "play", "screen", "mannequin"):
        p.error("--request must be a JSON object with a valid mode")
    from rl.device import get_device
    from rl.netinfo import dashboard_banner
    from rl.play import run_inference
    from rl.runner import run
    from rl.terminal import Terminal
    from rl.train import run_training

    settings = load_settings()
    device = get_device(settings)  # config compute_device (auto / cpu / xpu / cuda / other), safe CPU fallback
    torch.set_default_dtype(torch.float32)
    print(dashboard_banner(settings))
    print("Pick 1. Start Learning Cycle, 2. Fight Bot or 3. Control My Screen in the browser. Ctrl+C here stops everything.")
    terminal = Terminal().start()
    run(initial, settings, device, train_fn=run_training, play_fn=run_inference, terminal=terminal)


if __name__ == "__main__":
    main()
