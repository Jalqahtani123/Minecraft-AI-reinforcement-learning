"""Training entry point.

Mode A: python -m rl.train --mode mannequin --variant stand|strafe|jump
Mode B: python -m rl.train --mode selfplay          (20 parallel arenas)
"""
from __future__ import annotations

import argparse

import torch
from stable_baselines3 import PPO
from stable_baselines3.common.callbacks import BaseCallback

from rl.checkpoints import RollingCheckpoints
from rl.config import ROOT, load_settings
from rl.dashboard import Dashboard
from rl.device import device_label, get_device
from rl.envs import MineflayerVecEnv
from rl.rewards import RewardCalculator
from rl.stats import TrainingStats

TRAIN_MODES = ("mannequin", "selfplay")


class TrainCallback(BaseCallback):
    """Dashboard, in-game mode switching, opponent refresh and rolling checkpoints."""

    def __init__(self, env, bridge, dashboard, ckpts, settings):
        super().__init__()
        self.env = env
        self.bridge = bridge
        self.dashboard = dashboard
        self.ckpts = ckpts
        self.every = settings["storage"]["checkpoint_every_steps"]
        self.opp_every = settings["training"]["opponent_update_steps"]
        self._last_ckpt = 0
        self._last_opp = 0
        self.next_request = None

    def _on_step(self) -> bool:
        req = self.bridge.poll_mode()
        if req:
            if req.get("mode") in TRAIN_MODES:
                self.env.set_mode(req["mode"], req.get("variant"))
                self.dashboard.mode = req["mode"]
            else:
                self.next_request = req
                return False
        self.dashboard.tick(self.num_timesteps)
        return True

    def _on_rollout_end(self) -> None:
        self.env.reward_calc.reload()  # pick up edits to config/rewards.json
        if self.num_timesteps - self._last_opp >= self.opp_every:
            self.env.opponent.sync(self.model.policy)
            self._last_opp = self.num_timesteps
        if self.num_timesteps - self._last_ckpt >= self.every:
            self.ckpts.save(self.model, self.num_timesteps)
            self._last_ckpt = self.num_timesteps


def _make_model(env, settings, device, ckpts, resume):
    t = settings["training"]
    overrides = dict(n_steps=t["n_steps"], batch_size=t["batch_size"], learning_rate=t["learning_rate"])
    latest = ckpts.latest() if resume else None
    if latest is not None:
        try:
            model = PPO.load(str(latest), env=env, device=device, custom_objects=overrides, print_system_info=False)
            print(f"Resumed from {latest.name} ({model.num_timesteps:,} steps)")
            return model
        except Exception as exc:  # e.g. architecture changed in settings.json
            print(f"Could not resume from {latest.name}: {exc}\nStarting a fresh model.")
    net = list(t["net_arch"])
    return PPO(
        "MlpPolicy",
        env,
        learning_rate=t["learning_rate"],
        n_steps=t["n_steps"],  # rollout buffer lives in RAM only
        batch_size=t["batch_size"],
        n_epochs=t["n_epochs"],
        gamma=t["gamma"],
        gae_lambda=t["gae_lambda"],
        clip_range=t["clip_range"],
        ent_coef=t["ent_coef"],
        policy_kwargs=dict(net_arch=dict(pi=net, vf=net)),
        device=device,  # "xpu" -> Intel Arc iGPU, float32
        seed=t["seed"],
        verbose=0,
        tensorboard_log=None,
    )


def run_training(bridge, settings, device, request, resume=True) -> dict:
    """Train until a chat command asks for another mode; returns that next mode request."""
    t, s = settings["training"], settings["storage"]
    mode, variant = request["mode"], request.get("variant", "stand")
    rewards = RewardCalculator()
    stats = TrainingStats(t["n_envs"])
    env = MineflayerVecEnv(bridge, settings, rewards, stats, mode=mode, variant=variant)
    ckpts = RollingCheckpoints(ROOT / s["model_dir"], "driftai", s["max_checkpoints"], s["max_total_mb"])
    model = _make_model(env, settings, device, ckpts, resume)
    env.opponent.sync(model.policy)

    dash = Dashboard(device_label(device), t["n_envs"], stats, env, t["dashboard_interval_s"])
    dash.mode = mode
    cb = TrainCallback(env, bridge, dash, ckpts, settings)
    interrupted = False
    try:
        model.learn(
            total_timesteps=10**12,
            callback=cb,
            reset_num_timesteps=False,
            progress_bar=False,
        )
    except KeyboardInterrupt:
        interrupted = True
    finally:
        dash.finish()
        path = ckpts.save(model, int(model.num_timesteps))
        print(f"Saved {path.name} (keeping the newest {s['max_checkpoints']}, "
              f"{ckpts.total_bytes() / 1024:.0f} KB on disk)")
    if interrupted:
        return {"mode": "quit"}
    return cb.next_request or {"mode": "idle"}


def main(argv=None) -> None:
    p = argparse.ArgumentParser(description="Train the Minecraft PvP bot (PPO on Intel Arc iGPU)")
    p.add_argument("--mode", choices=TRAIN_MODES, default="selfplay")
    p.add_argument("--variant", choices=["stand", "strafe", "jump"], default="stand")
    p.add_argument("--no-resume", action="store_true", help="ignore existing checkpoints")
    args = p.parse_args(argv)

    device = get_device()  # prints "Active Compute Device: Intel Arc iGPU (xpu)"
    torch.set_default_dtype(torch.float32)

    from rl.play import run_inference
    from rl.runner import run

    run(
        {"mode": args.mode, "variant": args.variant},
        load_settings(),
        device,
        train_fn=run_training,
        play_fn=run_inference,
        resume=not args.no_resume,
    )


if __name__ == "__main__":
    main()
