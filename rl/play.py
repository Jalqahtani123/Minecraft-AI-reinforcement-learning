"""Mode C: pure real-match play. STRICT INFERENCE ONLY.

The trained DriftAI policy picks actions deterministically. Nothing here trains, fills a
rollout buffer, keeps experience, or writes to disk (bytecode writing is disabled too).
`!bot skill <1-10>` only post-processes actions (reaction delay + aim smoothing).
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True  # zero disk writes in play mode

import argparse
import collections
import os
import shutil
import subprocess
import threading
import time

import numpy as np
import torch
from stable_baselines3 import PPO

from rl.checkpoints import RollingCheckpoints
from rl.config import ROOT, load_settings
from rl.device import device_label, get_device
from rl.play_target import PlayTarget, TargetError, choose_target, lan_target, server_target
from rl.skill import SkillController


def run_inference(bridge, settings, device, request=None) -> dict:
    s, env_cfg = settings["storage"], settings["env"]
    ckpts = RollingCheckpoints(ROOT / s["model_dir"], "driftai", s["max_checkpoints"], s["max_total_mb"])
    ckpt = ckpts.latest()
    ack = bridge.request({"type": "hello", "mode": "play"}, timeout=900)
    if ckpt is None:
        print("No trained model found in models/. Run scripts/train first. Pausing.")
        return {"mode": "idle"}

    # Read-only load: weights go to the device; the unused rollout buffer is dropped so no
    # experience can ever be stored.
    model = PPO.load(str(ckpt), device=device, print_system_info=False)
    model.rollout_buffer = None
    policy = model.policy
    policy.set_training_mode(False)

    obs_dim = env_cfg["obs_dim"]
    flat = int(model.observation_space.shape[0])
    if flat % obs_dim:
        print(f"{ckpt.name} was trained with a different observation layout. Retrain with scripts/train.")
        return {"mode": "idle"}
    n_stack = flat // obs_dim
    print(f"Loaded {ckpt.name} for inference only: deterministic=True, {n_stack}-tick history, "
          "0 B of data collected.")

    neutral = [0] * len(env_cfg["action_dims"])
    neutral[5] = env_cfg["yaw_bins_deg"].index(0)
    neutral[6] = env_cfg["pitch_bins_deg"].index(0)
    skill = SkillController(
        env_cfg["yaw_bins_deg"], env_cfg["pitch_bins_deg"], neutral,
        ack.get("skill", settings["play"]["skill"]),
    )
    meta = ckpts.read_meta()  # read-only
    stack = np.zeros(obs_dim * n_stack, dtype=np.float32)
    action = list(neutral)
    gpu = device_label(device)
    last_print = last_hud = 0.0

    while True:
        for ev in bridge.drain_events():
            if ev.get("type") == "mode":
                sys.stdout.write("\n")
                return ev
            if ev.get("type") == "skill":
                print(f"\nSkill set to {skill.set_skill(ev.get('value', 10))}/10")
        res = bridge.request({"type": "step", "arena": 0, "red": action}, timeout=30)
        ready = bool(res.get("ready"))
        if ready:
            stack = np.roll(stack, -obs_dim)
            stack[-obs_dim:] = np.asarray(res["red"]["obs"], dtype=np.float32)
            with torch.inference_mode():
                act, _ = policy.predict(stack[None, :], deterministic=True)
            action = skill.process(act[0])
        else:
            stack[:] = 0
            skill.reset()
            action = list(neutral)
        now = time.time()
        if now - last_hud > 2.0:
            last_hud = now
            bridge.notify({"type": "hud", "elo": meta.get("elo"), "stage": "play", "skill": skill.skill})
        if now - last_print > 1.0:
            last_print = now
            target = "duelling" if ready else "waiting for an opponent"
            sys.stdout.write(
                f"\rGPU: {gpu} | Mode: play (inference-only) | Skill: {skill.skill}/10 | {target} "
                "| Data collected: 0 B   "
            )
            sys.stdout.flush()


def start_bot_server(target: PlayTarget):
    """Start the Node side: ONE bot (DriftAI) joining `target`. Returns (process, last_error_lines)."""
    node = shutil.which("node")
    if not node:
        raise SystemExit("Node.js was not found on PATH. Run scripts/setup first.")
    cmd = [node, str(ROOT / "bot" / "index.js"), *target.node_args()]
    # stdout stays silent (nothing is logged to disk); the Microsoft device-code prompt needs it visible.
    out = None if target.microsoft else subprocess.DEVNULL
    proc = subprocess.Popen(cmd, cwd=str(ROOT), stdout=out, stderr=subprocess.PIPE, text=True)
    tail: collections.deque = collections.deque(maxlen=3)

    def pump():
        for line in proc.stderr:  # in memory only
            tail.append(line.strip())

    threading.Thread(target=pump, daemon=True).start()
    return proc, tail


def watch_bot_server(proc, tail) -> None:
    def watchdog():
        proc.wait()
        print("\nThe bot server stopped" + (f": {tail[-1]}" if tail else "") + ". Is the world open to LAN / the server reachable?")
        os._exit(1)

    threading.Thread(target=watchdog, daemon=True).start()


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="DriftAI real-match mode (inference only, one bot)")
    p.add_argument("--lan", metavar="PORT", help="Singleplayer world open to LAN: connect to 127.0.0.1:PORT")
    p.add_argument("--server", metavar="HOST:PORT", help="Multiplayer server address")
    p.add_argument("--microsoft", action="store_true", help="log in with a Microsoft account (online-mode servers)")
    return p.parse_args(argv)


def resolve_target(args) -> PlayTarget:
    if args.lan and args.server:
        raise TargetError("use either --lan or --server, not both")
    if args.lan:
        return lan_target(args.lan)
    if args.server:
        return server_target(args.server, args.microsoft)
    target = choose_target()
    return PlayTarget(target.host, target.port, target.microsoft or args.microsoft)


def main(argv=None) -> None:
    args = parse_args(argv)
    try:
        target = resolve_target(args)
    except TargetError as exc:
        raise SystemExit(f"error: {exc}")
    device = get_device()  # prints "Active Compute Device: Intel Arc iGPU (xpu)"
    torch.set_default_dtype(torch.float32)
    print(f"Connecting ONE bot (DriftAI) to {target.label()} - inference only, nothing is stored.")

    proc, tail = start_bot_server(target)
    watch_bot_server(proc, tail)
    from rl.runner import run

    try:
        run({"mode": "play"}, load_settings(), device, train_fn=None, play_fn=run_inference)
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
