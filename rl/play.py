"""Mode C: pure real-match play. STRICT INFERENCE ONLY.

1-10 PvpBot bots (1v1 / 2v2 / 3v3 / NvN) fight on a LAN world or a server, alongside or against
humans. The same loop also runs Screen Control (mode "screen"): the policy's actions go to the
real keyboard / mouse of the focused Minecraft window instead of a bot (see rl/screen_control.py; F8 stops). The trained policy picks actions for all of them in one batched call per tick
(deterministic by default; `train` in the terminal switches to stochastic sampling, `duel` back). Nothing here trains, fills a
rollout buffer, keeps experience, or writes to disk (bytecode writing is disabled too).
`!bot skill <1-10>` only post-processes actions (reaction delay + aim smoothing).
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True  # zero disk writes in play mode

import argparse
import base64
import collections
import os
import shutil
import subprocess
import threading
import time

import numpy as np
import torch

from rl.bridge import BridgeError
from rl.brains import build_inference_model, ensure_brains
from rl.config import DEFAULT_REACTION_DELAY_TICKS, ROOT, load_settings
from rl.device import device_label, get_device, hud_info, select_device
from rl.delay import FrameStacker, ObsDelay, SkillController
from rl.screen_vision import VisionError
from rl.netinfo import dashboard_banner
from rl.inference import act as infer, configure as configure_inference, temperature_of
from rl.xray import XrayStreamer
from rl.overlay import make_overlay, overlay_frame
from rl.screen_control import ScreenError, make_screen_controller, untrained_warning
from rl.play_target import PlayTarget, TargetError, choose_target, choose_team_size, lan_target, parse_team_size, server_target
from rl.terminal import HELP, Terminal


def _neutral(env_cfg):
    neutral = [0] * len(env_cfg["action_dims"])
    neutral[5] = env_cfg["yaw_bins_deg"].index(0)
    neutral[6] = env_cfg["pitch_bins_deg"].index(0)
    return neutral


def _notice(bridge, text, level="error") -> None:
    """Show a message in the dashboard banner (fire-and-forget)."""
    bridge.notify({"type": "notice", "level": level, "text": text})


HELLO_KEYS = ("host", "port", "kit", "microsoft", "takeover", "username", "auto_hunt", "auto_requeue", "controller")


def screen_step(screen):
    """One Screen Control vision tick: capture -> detect -> the same observation vector as in arenas, plus the ~5 FPS preview JPEG.
    On standby (F8 / F9 not pressed yet) the detector still runs, so the dashboard shows the live preview and the target lock, but
    the brain gets no observation (seen is False) and nothing is pressed until control is on. Returns (row, seen, jpg)."""
    if not screen.pipeline.source.running:
        screen.pipeline.start()
    yaw_turn, pitch_turn = screen.take_turn() if screen.active else (0.0, 0.0)
    row, seen = screen.pipeline.step(own_turn_rad=yaw_turn, own_pitch_rad=pitch_turn)
    return row, bool(seen and screen.active), screen.pipeline.debug_jpeg()


def screen_subticks(screen, tick_start: float, on_frame=None, sleep=time.sleep, clock=time.monotonic) -> int:
    """Between two 20 Hz policy steps: screen.fps / 20 sub-ticks, each sending the next mouse slice of this tick's turn and
    feeding every newly captured frame to the tracker. A target on such a frame stops the Roam / Hunter search right there
    (ScreenController.on_frame), before the next sweep slice. Returns how many frames were processed."""
    n = max(1, int(getattr(screen, "subticks", 1)))
    frames = 0
    hook = getattr(screen, "on_frame", None)
    for i in range(1, n):
        sleep(max(0.0, tick_start + 0.05 * i / n - clock()))
        screen.subtick()
        yaw, pitch = screen.take_turn() if screen.active else (0.0, 0.0)
        if screen.pipeline.subtick(own_turn_rad=yaw, own_pitch_rad=pitch):
            frames += 1
            if callable(hook):
                hook()
            if on_frame is not None:
                on_frame()
    return frames


def _hud_update(overlay, screen, brain, elo, paused) -> None:
    """Fail-safe: the HUD overlay never stops Screen Control."""
    if overlay is None:
        return
    try:
        overlay.update(overlay_frame(screen, brain, elo, paused))
    except Exception:
        pass


def play_brain(ckpts, request) -> str:
    """The brain a Fight Bot / Bot Takeover session plays: the AI side of a 1v1 Match with Me (Human Player) names one
    (`brain`, read-only, never made active); otherwise, or when that folder is gone, the active brain."""
    want = str((request or {}).get("brain") or "").strip()
    if want and "/" not in want and "\\" not in want and not want.startswith(".") and ckpts.exists(want):
        return want
    return ckpts.selection()["active"]


def run_inference(bridge, settings, device, request=None, terminal=None, controller_factory=None) -> dict:
    """Drive k PvpBot bots (one team) - or your own Minecraft window in screen mode - with one batched
    policy call per 50 ms tick. Writes nothing."""
    request = request or {}
    mode = "screen" if request.get("mode") == "screen" else "play"
    terminal = terminal or Terminal(read_stdin=False, install_sigint=False)
    ckpts = ensure_brains(settings)  # also migrates legacy .zip checkpoints once
    ckpt = play_brain(ckpts, request)  # brain folder name: models/<name>/
    if not ckpts.exists(ckpt):
        print("No trained brain found in models/. Start the learning cycle first. Pausing.")
        _notice(bridge, "No trained model found in models/ - click Training (top of the dashboard) first.")
        return {"mode": "idle"}
    screen = None
    if mode == "screen":
        standby = bool(request.get("standby"))  # Screen Control (launcher --mode screen): wait for F8 / the dashboard button
        try:  # no server, no observer bot: the opponent is found on screen (rl/screen_vision.py)
            screen = (controller_factory or make_screen_controller)(settings, active=not standby)
        except (ScreenError, VisionError) as exc:
            print(f"\n{exc}")
            _notice(bridge, str(exc))
            return {"mode": "idle"}
    hello = {"type": "hello", "mode": mode}
    if request.get("bots") and mode == "play":
        hello["bots"] = int(request["bots"])
    hello.update({k: request[k] for k in HELLO_KEYS if request.get(k) not in (None, "")})
    try:
        ack = bridge.request(hello, timeout=900)
    except BridgeError as exc:
        if bridge.is_closed:
            raise
        print(f"\nCould not start {mode}: {exc}. Back to the menu.")
        return {"mode": "idle"}
    if screen is not None and screen.active:
        screen.arm()
    if screen is not None:
        problem = screen.startup_check()
        if problem:
            print(f"\n{problem}")
            _notice(bridge, problem)
    overlay = None
    if screen is not None:  # always-on-top mini HUD (rl/overlay.py): a no-op when headless or turned off
        overlay = make_overlay(settings).start()
        screen.overlay = overlay
    try:
        return _inference_loop(bridge, settings, device, terminal, ckpts, ckpt, ack, request, mode, screen)
    finally:
        if overlay is not None:
            overlay.stop()
        if screen is not None:
            screen.release()
            if screen.pipeline is not None:
                screen.pipeline.stop()


def _inference_loop(bridge, settings, device, terminal, ckpts, ckpt, ack, request, mode, screen) -> dict:
    env_cfg = settings["env"]

    # Read-only load: weights go to the device; the unused rollout buffer is dropped so no
    # experience can ever be stored.
    try:
        model = build_inference_model(ckpts, ckpt, device, settings["training"]["net_arch"])
    except ValueError as exc:
        print(f"\n{exc}")
        _notice(bridge, f"Could not load brain '{ckpt}': {exc}")
        return {"mode": "idle"}
    model.rollout_buffer = None
    policy = model.policy
    policy.set_training_mode(False)
    configure_inference(settings)  # inference.compile: optional torch.compile fast path

    obs_dim = env_cfg["obs_dim"]
    flat = int(model.observation_space.shape[0])
    if flat % obs_dim:
        msg = f"Brain {ckpt} was trained with a different observation layout ({flat} inputs, this build uses {obs_dim} per tick). Retrain it."
        print(msg)
        _notice(bridge, msg)
        return {"mode": "idle"}
    n_stack = flat // obs_dim
    k = 1 if screen is not None else max(1, int(ack.get("bots") or request.get("bots") or 1))
    # Screen Control reacts to the newest frame at once: the capture itself is the only latency (no reaction_delay_ticks)
    delay_ticks = 0 if screen is not None else int(settings.get("reaction_delay_ticks", DEFAULT_REACTION_DELAY_TICKS))
    neutral = _neutral(env_cfg)
    start_skill = ack.get("skill", settings["play"]["skill"])
    skills = [SkillController(env_cfg["yaw_bins_deg"], env_cfg["pitch_bins_deg"], neutral, start_skill) for _ in range(k)]
    stacker = FrameStacker(k, obs_dim, n_stack)
    delay = ObsDelay(k, obs_dim, delay_ticks)
    was_ready = np.zeros(k, dtype=bool)
    actions = [list(neutral) for _ in range(k)]
    deterministic = True  # argmax (or inference.temperature sampling); the `train` command switches to stochastic sampling
    temperature = temperature_of(settings)
    paused = False
    xray = XrayStreamer(bridge) if screen is None else None  # Brain X-Ray of Fight Bot / Bot Takeover bot 1 (4 Hz, read-only)
    meta = ckpts.read_meta(ckpt)  # read-only
    gpu = device_label(device)
    print(f"Loaded brain {ckpt} for inference only: {k} bot(s), {n_stack}-tick history, reaction delay "
          f"{delay_ticks} tick(s), deterministic=True, 0 B of data collected.")
    screen_warning = untrained_warning(meta) if screen is not None else None
    if screen is not None and hasattr(screen, "prewarm"):  # pre-warmed startup: F8 -> first input well under 150 ms
        warm_obs = np.zeros((k, flat), dtype=np.float32)
        ms = screen.prewarm(lambda: infer(policy, warm_obs, True, temperature))
        print(f"[screen] pre-warmed vision + brain in {ms:.0f} ms (standby until F8 / F9)")
    if screen_warning:
        print(f"\n{screen_warning}")
        _notice(bridge, screen_warning)
    if screen is not None:
        km = screen.keymap
        print(f"SCREEN CONTROL (real-time screen capture, no server): keybinds from {km['path'] or 'defaults (options.txt not found)'}. "
              f"{'Press F8 or F9 in Minecraft to start' if not screen.active else 'Running'}; press F8/F9 again to stop and take over.")
    print(dashboard_banner(settings))
    print(HELP)
    last_print = last_hud = 0.0
    tick_no = 0

    def hud():
        bridge.notify({"type": "hud", "elo": meta.get("elo"), "stage": mode, "skill": skills[0].skill,
                       "deterministic": deterministic, "paused": paused,
                       "screen": screen.status() if screen is not None else None,
                       "screen_active": screen.active if screen is not None else None,
                       "screen_warning": (screen.warning or screen_warning) if screen is not None else None,
                       "screen_binds": screen.binds_info() if screen is not None else None,
                       "screen_vision": screen.pipeline.info() if screen is not None else None,
                       "screen_roam": screen.roam_info() if screen is not None and hasattr(screen, "roam_info") else None,
                       "screen_profile": {"id": screen.profile, "reaction_ms": screen.reaction_ms(), "temperature": temperature}
                       if screen is not None else None, **hud_info(device)})

    while True:
        if screen is not None:
            warn = screen.take_warning()
            if warn:
                print(f"\n{warn}")
                _notice(bridge, warn, "info")
        hot = screen.poll_hotkey() if screen is not None else None
        if hot == "escaped":
            print("\nEsc pressed: every key and mouse button released at once - Screen Control is off. Press F8 or F9 to start again.")
            _notice(bridge, "Esc: Screen Control stopped and every input released. Press F8 or F9 in Minecraft to start again.", "info")
            hud()
        elif hot == "stopped":
            print("\nF8/F9 pressed: every key and mouse button released - you have manual control. Press F8 or F9 to start again.")
            _notice(bridge, "Screen Control stopped with F8/F9 - all keys and mouse buttons were released. Press F8 or F9 in Minecraft to start again.", "info")
            hud()
        elif hot == "started":
            print("\nF8/F9 pressed: Screen Control started.")
            hud()
        cmds, events = terminal.poll(bridge)
        for ev in events:
            if ev.get("type") == "mode":
                sys.stdout.write("\n")
                return ev
            if ev.get("type") == "screen_target" and screen is not None:  # Require Nameplate toggle from the dashboard
                screen.pipeline.require_nameplate = bool(ev.get("require_nameplate"))
                hud()
            if ev.get("type") == "screen_profile" and screen is not None:  # Tournament Pro / Human-Like Pro, live
                name = screen.set_profile(str(ev.get("profile", "tournament")))
                print(f"\n[screen] profile: {name} (reaction {screen.reaction_ms()} ms)")
                hud()
            if ev.get("type") == "screen_debug_wanted" and screen is not None:  # the dashboard polls /api/screen/debug.jpg
                screen.pipeline.want_debug()
            if ev.get("type") == "screen_roam" and screen is not None:  # Auto Search (Roam / Hunter) + Creator HUD, live
                if "auto_search" in ev:
                    screen.set_roam(ev.get("auto_search"))
                hud_pill = getattr(screen, "overlay", None)
                if "creator_hud" in ev and hud_pill is not None and hasattr(hud_pill, "set_creator"):
                    hud_pill.set_creator(bool(ev.get("creator_hud")))
                print(f"\n[screen] auto search {'on' if screen.auto_search else 'off'}")
                hud()
            if ev.get("type") == "screen_fps" and screen is not None:  # 30 / 60 / 120 / 144 / 240 FPS, live
                fps = screen.set_fps(ev.get("fps"))
                print(f"\n[screen] capture {fps} FPS, {screen.subticks} mouse slice(s) per 50 ms tick")
                hud()
            if ev.get("type") == "screen_test" and screen is not None:
                _notice(bridge, "Test Move: click into the Minecraft window now - the camera nudges in a moment.", "info")
                ok, msg = screen.self_test()
                print(f"\n{msg}")
                _notice(bridge, msg, "info" if ok else "error")
            if ev.get("type") == "skill":
                value = [sk.set_skill(ev.get("value", 10)) for sk in skills][0]
                print(f"\nSkill set to {value}/10")
            if ev.get("type") == "brain":  # dashboard "Use this brain": read-only reload of the active brain folder
                try:
                    ckpt = ckpts.selection()["active"]
                    ckpts.load_into(model, ckpt, optimizer=False)
                    meta = ckpts.read_meta(ckpt)
                    print(f"\n[brain] loaded {ckpt}")
                except Exception as exc:
                    _notice(bridge, f"Could not load that brain: {exc}")
            if ev.get("type") == "device":  # Compute Hardware Selector: move the policy live
                r = select_device(ev.get("compute_device", "auto"), ev.get("custom_device", ""))
                if r.device != device:
                    policy.to(r.device)
                    model.device = policy.device
                    device = r.device
                    print(f"\n[device] now playing on {r.label}")
                gpu = r.label
                hud()
        for cmd, arg, _src in cmds:
            if cmd == "quit":
                try:
                    bridge.request({"type": "release_all_inputs"}, timeout=10)
                except Exception:
                    pass
                print("\nAll inputs released. Play mode never writes to disk - nothing to save.")
                return {"mode": "quit"}
            if cmd in ("duel", "train"):
                deterministic = cmd == "duel"
                print(f"\n[{cmd}] deterministic={deterministic} (play mode never learns)")
            elif cmd in ("pause", "resume"):
                paused = cmd == "pause"
                bridge.request({"type": "pause", "value": paused}, timeout=10)
                print("\n[paused]" if paused else "\n[resumed]")
            elif cmd == "kit":
                bridge.request({"type": "kit", "preset": arg}, timeout=10)
                print(f"\n[kit] {arg} (applies where the server lets the bots receive items)")
            elif cmd == "save":
                print("\n[save] play mode is inference-only and never writes to disk")
            elif cmd == "team":
                print("\n[team] restart the fight to change the number of bots")
            elif cmd == "watch":
                print("\n[watch] the dashboard follows the MC-RL-bot bots in play mode")
            elif cmd == "status":
                print(f"\n{k} MC-RL-bot bot(s) |{ckpt} | skill {skills[0].skill}/10 | deterministic={deterministic}"
                      f"{' | PAUSED' if paused else ''} | Elo {meta.get('elo', '--')} | 0 B collected")
            hud()

        obs = np.zeros((k, obs_dim), dtype=np.float32)
        ready = np.zeros(k, dtype=bool)
        tick_start = time.monotonic()
        if screen is not None:
            row, seen, jpg = screen_step(screen)  # the newest frame (captured at screen.fps on its own thread)
            if seen:
                obs[0], ready[0] = row, True
                screen.patch_obs(obs[0])
            if jpg:
                bridge.notify({"type": "screen_debug", "jpg": base64.b64encode(jpg).decode("ascii")})
        else:
            res = bridge.request({"type": "step_all", "red": [actions], "blue": None}, timeout=30)["results"]
            bots = res[0]["red"] if res and res[0].get("red") else []
            for i, b in enumerate(bots[:k]):
                ready[i] = bool(b.get("ready"))
                if ready[i]:
                    obs[i] = b["obs"]
        fresh = np.nonzero(ready & ~was_ready)[0]
        if fresh.size:
            delay.reset_rows(fresh, obs[fresh])
            stacker.reset_rows(fresh)
        stacked = stacker.push(delay.push(obs))
        was_ready = ready
        if ready.any() and not paused:
            act = infer(policy, stacked, deterministic, temperature)
            if xray is not None and ready[0]:
                xray.push(policy, {"red": stacked[0]}, 0, ckpt)
        for i in range(k):
            if ready[i] and not paused:
                actions[i] = skills[i].process(act[i])
            else:
                skills[i].reset()
                actions[i] = list(neutral)
        if screen is not None:
            extra = screen.input_delay_s()  # Human-Like Pro: 15-35 ms on top of the 1-tick (50 ms) reaction
            if extra:
                time.sleep(extra)
            screen.apply(actions[0] if ready[0] and not paused else None,
                         "paused" if paused else None if ready[0] else screen.pipeline.status,
                         lost=not paused and not ready[0] and screen.active)  # nobody on screen: Roam / Hunter search
            hud_pill = getattr(screen, "overlay", None)
            _hud_update(hud_pill, screen, ckpt, meta.get("elo"), paused)
            screen_subticks(screen, tick_start, lambda: _hud_update(hud_pill, screen, ckpt, meta.get("elo"), paused))
            time.sleep(max(0.0, 0.05 - (time.monotonic() - tick_start)))  # the policy runs at the arenas' 20 ticks per second
            tick_no += 1
            if tick_no % 2 == 0:  # live W A S D SPRINT JUMP LMB RMB indicators on the dashboard
                bridge.notify({"type": "hud", "keys": screen.keys()})

        now = time.time()
        if now - last_hud > 2.0:
            last_hud = now
            hud()
        if now - last_print > 1.0:
            last_print = now
            fighting = int(ready.sum())
            what = f"screen: {screen.status()}" if screen is not None else f"Bots: {k} | Fighting: {fighting}/{k}"
            sys.stdout.write(
                f"\rGPU: {gpu} | Mode: {mode} ({'duel' if deterministic else 'stochastic'}, inference-only) | {what} "
                f"| Skill: {skills[0].skill}/10 | Data collected: 0 B   "
            )
            sys.stdout.flush()


def start_bot_server(target: PlayTarget):
    """Start the Node side: k PvpBot bots joining `target`. Returns (process, last_error_lines)."""
    node = shutil.which("node")
    if not node:
        raise SystemExit("Node.js was not found on PATH. Run scripts/setup first.")
    cmd = [node, str(ROOT / "bot" / "index.js"), *target.node_args()]
    # stdout stays silent (nothing is logged to disk); the Microsoft device-code prompt needs it visible.
    out = None if target.microsoft else subprocess.DEVNULL
    # Own process group: Ctrl+C reaches only this Python process, which releases every input first
    # and then stops the bot server itself.
    group = (dict(creationflags=subprocess.CREATE_NEW_PROCESS_GROUP) if os.name == "nt"
             else dict(start_new_session=True))
    proc = subprocess.Popen(cmd, cwd=str(ROOT), stdout=out, stderr=subprocess.PIPE, text=True, **group)
    tail: collections.deque = collections.deque(maxlen=3)

    def pump():
        for line in proc.stderr:  # in memory only
            tail.append(line.strip())

    threading.Thread(target=pump, daemon=True).start()
    return proc, tail


def watch_bot_server(proc, tail, terminal=None) -> None:
    def watchdog():
        proc.wait()
        if terminal is not None and terminal.stop_requested.is_set():
            return  # we are shutting down on purpose
        print("\nThe bot server stopped" + (f": {tail[-1]}" if tail else "") + ". Is the world open to LAN / the server reachable?")
        os._exit(1)

    threading.Thread(target=watchdog, daemon=True).start()


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="PvpBot real-match mode (inference only, 1-10 bots)")
    p.add_argument("--lan", metavar="PORT", help="Singleplayer world open to LAN: connect to 127.0.0.1:PORT")
    p.add_argument("--server", metavar="HOST:PORT", help="Multiplayer server address")
    p.add_argument("--microsoft", action="store_true", help="log in with a Microsoft account (online-mode servers)")
    p.add_argument("--bots", metavar="N", help="PvpBot bots on one team: 1 (1v1) .. 10 (10v10); asks when omitted")
    return p.parse_args(argv)


def resolve_target(args) -> PlayTarget:
    if args.lan and args.server:
        raise TargetError("use either --lan or --server, not both")
    if args.lan:
        target = lan_target(args.lan)
    elif args.server:
        target = server_target(args.server, args.microsoft)
    else:
        target = choose_target()
    bots = parse_team_size(args.bots) if args.bots else choose_team_size()
    return PlayTarget(target.host, target.port, target.microsoft or args.microsoft, bots)


def main(argv=None) -> None:
    args = parse_args(argv)
    try:
        target = resolve_target(args)
    except TargetError as exc:
        raise SystemExit(f"error: {exc}")
    settings = load_settings()
    device = get_device(settings)  # config compute_device (auto / cpu / xpu / cuda / other), safe CPU fallback
    torch.set_default_dtype(torch.float32)
    print(f"Connecting {target.bots} MC-RL-bot bot(s) ({target.bots}v{target.bots}) to {target.label()} "
          "- inference only, nothing is stored.")

    proc, tail = start_bot_server(target)
    terminal = Terminal(saves=False).start()
    watch_bot_server(proc, tail, terminal)
    from rl.runner import run

    try:
        run({"mode": "play", "bots": target.bots}, settings, device, train_fn=None, play_fn=run_inference,
            terminal=terminal)
    finally:
        terminal.stop_requested.set()
        proc.terminate()


if __name__ == "__main__":
    main()
