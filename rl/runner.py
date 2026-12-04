"""Mode loop shared by train.py and play.py.

Mode requests are dicts: {"mode": "mannequin"|"selfplay"|"play"|"idle"|"quit", "variant": ...}.
In-game `!bot ...` commands arrive from the Node server as pushed mode messages.
"""
from __future__ import annotations

import time

from rl.bridge import Bridge, BridgeError
from rl.config import bridge_url


def wait_for_mode(bridge: Bridge) -> dict:
    print("Paused (!bot stop). Waiting for the next !bot command...")
    while True:
        req = bridge.poll_mode()
        if req:
            return req
        time.sleep(0.2)


def run(initial: dict, settings: dict, device: str, train_fn=None, play_fn=None, resume: bool = True) -> None:
    bridge = Bridge(bridge_url(settings))
    mode = dict(initial)
    try:
        while mode["mode"] != "quit":
            try:
                bridge.connect()
                ack = bridge.request(
                    {"type": "hello", "mode": mode["mode"], "variant": mode.get("variant", "stand")},
                    timeout=900,
                )
                if train_fn and ack.get("n_arenas") != settings["training"]["n_envs"]:
                    raise SystemExit(
                        "config/settings.json: training.n_envs must equal arenas.count "
                        f"(got {settings['training']['n_envs']} vs {ack.get('n_arenas')})"
                    )
                while mode["mode"] != "quit":
                    m = mode["mode"]
                    if m in ("mannequin", "selfplay") and train_fn:
                        mode = train_fn(bridge, settings, device, mode, resume)
                    elif m == "play" and play_fn:
                        mode = play_fn(bridge, settings, device)
                    elif m == "idle":
                        mode = wait_for_mode(bridge)
                    else:
                        print(f"'{m}' is not available in this process "
                              "(use scripts/train_20x or scripts/train_mannequin to train). Pausing.")
                        mode = wait_for_mode(bridge)
            except BridgeError as exc:
                print(f"\nBridge problem: {exc}. Reconnecting in 3s...")
                bridge.close()
                time.sleep(3)
    except KeyboardInterrupt:
        print("\nInterrupted.")
    finally:
        try:
            bridge.request({"type": "hello", "mode": "idle"}, timeout=10)
        except Exception:
            pass
        bridge.close()
