"""START.bat backend: one Python process that waits for the dashboard's welcome wizard.

    1. Start Learning Cycle  -> the 6-stage curriculum, resumed where it left off (rl.train.run_training)
    2. Fight Bot             -> 1-10 PvpBot bots join the chosen server (rl.play.run_inference)
    3. Control My Screen     -> the policy drives your Minecraft window (rl.play.run_inference + rl.screen_control)

Starts idle: open http://localhost:3001 and click a card. Terminal commands (save, pause, duel, ...)
work as in the terminal; Ctrl+C saves models/checkpoint_latest.zip if training and exits cleanly.
"""
from __future__ import annotations

import torch

from rl.config import load_settings


def main() -> None:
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
    run({"mode": "idle"}, settings, device, train_fn=run_training, play_fn=run_inference, terminal=terminal)


if __name__ == "__main__":
    main()
