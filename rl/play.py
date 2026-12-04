"""Mode C: pure real-match play. STRICT INFERENCE ONLY.

The trained DriftAI policy picks actions deterministically. Nothing here trains, fills a
rollout buffer, keeps experience, or writes to disk (bytecode writing is disabled too).
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True  # zero disk writes in play mode

import argparse
import time

import numpy as np
import torch
from stable_baselines3 import PPO

from rl.checkpoints import RollingCheckpoints
from rl.config import ROOT, load_settings
from rl.device import device_label, get_device


def run_inference(bridge, settings, device, request=None) -> dict:
    s = settings["storage"]
    ckpt = RollingCheckpoints(ROOT / s["model_dir"], "driftai", s["max_checkpoints"], s["max_total_mb"]).latest()
    if ckpt is None:
        print("No trained model found in models/. Run scripts/train_20x first. Pausing.")
        return {"mode": "idle"}

    # Read-only load: weights are copied to the device, the optimizer and the (unused)
    # rollout buffer are dropped so no experience can ever be stored.
    model = PPO.load(str(ckpt), device=device, print_system_info=False)
    model.rollout_buffer = None
    policy = model.policy
    policy.set_training_mode(False)
    print(f"Loaded {ckpt.name} for inference only: deterministic=True, 0 B of data collected.")

    env_cfg = settings["env"]
    neutral = [0] * len(env_cfg["action_dims"])
    neutral[5] = env_cfg["yaw_bins_deg"].index(0)
    neutral[6] = env_cfg["pitch_bins_deg"].index(0)
    action = np.asarray([neutral], dtype=np.int64)

    gpu = device_label(device)
    last_print, steps = 0.0, 0
    while True:
        req = bridge.poll_mode()
        if req:
            sys.stdout.write("\n")
            return req
        res = bridge.request({"type": "step", "red": action.tolist()}, timeout=30)
        arenas = res.get("arenas", [])
        if arenas and arenas[0].get("ready"):
            obs = np.asarray([arenas[0]["red"]["obs"]], dtype=np.float32)
            with torch.inference_mode():
                action, _ = policy.predict(obs, deterministic=True)
        else:
            action = np.asarray([neutral], dtype=np.int64)
        steps += 1
        now = time.time()
        if now - last_print > 1.0:
            last_print = now
            target = "duelling" if arenas and arenas[0].get("ready") else "waiting for an opponent"
            sys.stdout.write(f"\rGPU: {gpu} | Mode: play (inference-only) | {target} | Data collected: 0 B   ")
            sys.stdout.flush()


def main(argv=None) -> None:
    argparse.ArgumentParser(description="DriftAI real-match mode (inference only)").parse_args(argv)
    device = get_device()  # prints "Active Compute Device: Intel Arc iGPU (xpu)"
    torch.set_default_dtype(torch.float32)

    from rl.runner import run

    run({"mode": "play"}, load_settings(), device, train_fn=None, play_fn=run_inference)


if __name__ == "__main__":
    main()
