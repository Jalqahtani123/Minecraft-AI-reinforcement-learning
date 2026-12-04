"""Mode loop shared by train.py and play.py.

Mode requests are dicts, e.g. {"mode": "train", "arenas": 20, "stage": ...},
{"mode": "mannequin", "variant": "jump"}, {"mode": "play"}, {"mode": "idle"}, {"mode": "quit"}.
In-game `!bot ...` commands arrive from the Node server as pushed events.
"""
from __future__ import annotations

import time

from rl.bridge import Bridge, BridgeError
from rl.config import bridge_url

TRAIN_MODES = ("train", "mannequin")


def wait_for_mode(bridge: Bridge) -> dict:
    print("Paused (!bot stop). Waiting for the next !bot command...")
    while True:
        for ev in bridge.drain_events():
            if ev.get("type") == "mode":
                return ev
        time.sleep(0.2)


def run(initial: dict, settings: dict, device: str, train_fn=None, play_fn=None, resume: bool = True) -> None:
    bridge = Bridge(bridge_url(settings))
    mode = dict(initial)
    try:
        while mode["mode"] != "quit":
            try:
                bridge.connect()
                while mode["mode"] != "quit":
                    m = mode["mode"]
                    if m in TRAIN_MODES and train_fn:
                        mode = train_fn(bridge, settings, device, mode, resume)
                    elif m == "play" and play_fn:
                        mode = play_fn(bridge, settings, device, mode)
                    elif m == "idle":
                        mode = wait_for_mode(bridge)
                    else:
                        print(f"'{m}' is not available in this process "
                              "(use scripts/train to train). Pausing.")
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
