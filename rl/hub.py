"""START.bat backend: one Python process that waits for a mode request (the launcher's --request, or the dashboard's mode switch).

    Training                 -> the 6-stage curriculum, resumed where it left off (rl.train.run_training)
    1v1 Match                -> Red brain vs Blue brain, inference only, localhost or a server (rl.match.run_match)
    Fight Bot                -> 1-10 PvpBot bots join the chosen server (rl.play.run_inference)
    Screen Control           -> the policy drives your Minecraft window (rl.play.run_inference + rl.screen_control)

Starts idle (START.bat / start.sh: the dashboard's mode picker) or with the launcher's --mode request (train, Screen Control standby); the dashboard's top-bar switch changes mode. Terminal commands (save, pause, duel, ...)
work as in the terminal; Ctrl+C saves the active models/<brain>/ folder if training and exits cleanly.

    python -m rl.hub [--request '{"mode": "train"}']   # scripts/launcher.js passes the --mode request here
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
    if not isinstance(initial, dict) or initial.get("mode") not in ("idle", "train", "match", "play", "screen", "mannequin"):
        p.error("--request must be a JSON object with a valid mode")
    from rl.device import get_device
    from rl.netinfo import dashboard_banner
    from rl.match import run_match
    from rl.play import run_inference
    from rl.runner import run
    from rl.terminal import Terminal
    from rl.train import run_training

    settings = load_settings()
    device = get_device(settings)  # config compute_device (auto / cpu / xpu / cuda / other), safe CPU fallback
    torch.set_default_dtype(torch.float32)
    print(dashboard_banner(settings))
    print("Pick Training, 1v1 Match, Fight Bot or Screen Control at the top of the dashboard. Ctrl+C here stops everything.")
    terminal = Terminal().start()
    run(initial, settings, device, train_fn=run_training, play_fn=run_inference, terminal=terminal, match_fn=run_match)


if __name__ == "__main__":
    main()
