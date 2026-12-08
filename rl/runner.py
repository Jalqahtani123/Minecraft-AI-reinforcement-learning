"""Mode loop shared by train.py and play.py.

Mode requests are dicts, e.g. {"mode": "train", "arenas": 20, "team_size": 2, "stage": ...},
{"mode": "mannequin", "variant": "jump"}, {"mode": "play", "bots": 2, "host": ..., "port": ...},
{"mode": "match", "target": "local"|"server", "red_brain": ..., "blue_brain": ...} (1v1 Match, no training),
{"mode": "gauntlet", "brain": ...} (50-Match Pro Gauntlet, inference only),
{"mode": "tournament", "participants": [...]} (8-Brain Round-Robin Tournament Bracket, inference only),
{"mode": "screen"}, {"mode": "idle"}, {"mode": "quit"}.
In-game `!bot ...` chat, dashboard buttons and the mode switch arrive from the Node server as pushed
events; terminal commands come from rl.terminal.
"""
from __future__ import annotations

import time

from rl.bridge import Bridge, BridgeError
from rl.config import bridge_url
from rl.device import active_device, hud_info, select_device
from rl.terminal import Terminal

TRAIN_MODES = ("train", "mannequin")
PLAY_MODES = ("play", "screen")
MATCH_MODES = ("match", "gauntlet", "tournament")  # inference only: never reaches train_fn


def wait_for_mode(bridge: Bridge, terminal: Terminal) -> dict:
    """Block until a mode request. Compute Hardware changes made while idle are applied right away."""
    print("Idle. Pick Training / 1v1 Match / Fight Bot / Screen Control at the top of the dashboard "
          "(http://localhost:3001), use a !bot command in-game, or type 'quit'...")
    while True:
        cmds, events = terminal.poll(bridge)
        for cmd, _arg, _src in cmds:
            if cmd == "quit":
                return {"mode": "quit"}
        for ev in events:
            if ev.get("type") == "mode":
                return ev
            if ev.get("type") == "device":
                r = select_device(ev.get("compute_device", "auto"), ev.get("custom_device", ""))
                bridge.notify({"type": "hud", **r.hud()})
        time.sleep(0.2)


def run(initial: dict, settings: dict, device: str, train_fn=None, play_fn=None, resume: bool = True,
        terminal: Terminal | None = None, match_fn=None) -> None:
    terminal = terminal or Terminal(read_stdin=False, install_sigint=False)
    bridge = Bridge(bridge_url(settings))
    mode = dict(initial)
    try:
        while mode["mode"] != "quit" and not (terminal.stop_requested.is_set() and mode["mode"] == "idle"):
            try:
                bridge.connect()
                bridge.notify({"type": "hud", **hud_info(active_device(device))})  # dashboard GPU badge
                while mode["mode"] != "quit":
                    m = mode["mode"]
                    device = active_device(device)  # the dashboard may have switched hardware
                    if m in TRAIN_MODES and train_fn:
                        mode = train_fn(bridge, settings, device, mode, resume, terminal)
                    elif m in PLAY_MODES and play_fn:
                        mode = play_fn(bridge, settings, device, mode, terminal)
                    elif m in MATCH_MODES and match_fn:
                        mode = match_fn(bridge, settings, device, mode, terminal)
                    elif m == "idle":
                        bridge.request({"type": "hello", "mode": "idle"}, timeout=60)  # play / screen bots leave
                        mode = wait_for_mode(bridge, terminal)
                    else:
                        print(f"'{m}' is not available in this process (use scripts/train to train). Pausing.")
                        mode = wait_for_mode(bridge, terminal)
            except BridgeError as exc:
                if terminal.stop_requested.is_set():
                    break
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
        terminal.close()
