"""Training entry point (PPO on the Intel Arc iGPU via torch.xpu).

    python -m rl.train --arenas 8                 # auto-curriculum, 8 parallel arenas
    python -m rl.train --mode mannequin --variant jump
    python -m rl.train --mode selfplay --arenas 20

The 4-stage curriculum (standing_dummy -> strafing_dummy -> scripted_pvp_bot ->
parallel_selfplay) promotes automatically when the rolling win rate exceeds 75%.
"""
from __future__ import annotations

import argparse
import time

import numpy as np
import torch
from stable_baselines3 import PPO
from stable_baselines3.common.callbacks import BaseCallback
from stable_baselines3.common.vec_env import VecFrameStack

from rl.checkpoints import RollingCheckpoints
from rl.config import ROOT, load_settings
from rl.curriculum import STAGE_NODE, Curriculum
from rl.dashboard import Dashboard
from rl.device import device_label, get_device
from rl.env import make_vec_env
from rl.scaling import pick_batch_size, validate_arenas
from rl.stats import TrainingStats

MANNEQUIN_STAGE = {"stand": "standing_dummy", "strafe": "strafing_dummy", "jump": "jump_dummy"}


def extract_opponent_weights(policy) -> dict:
    """Plain numpy copy of the actor MLP (Tanh) for the self-play opponent. RAM only."""
    linears = [m for m in policy.mlp_extractor.policy_net if isinstance(m, torch.nn.Linear)]
    grab = lambda m: (m.weight.detach().cpu().numpy().copy(), m.bias.detach().cpu().numpy().copy())
    return {"layers": [grab(m) for m in linears], "action": grab(policy.action_net)}


class Session:
    """Mutable training state shared with the callback."""

    def __init__(self, bridge, settings, venv, top, stats, cur, n, node, variant, stage, fixed):
        self.bridge, self.settings, self.venv, self.top = bridge, settings, venv, top
        self.stats, self.cur, self.n = stats, cur, n
        self.node_mode, self.variant, self.stage, self.fixed = node, variant, stage, fixed
        self.model = None

    def apply_stage(self, node_mode, variant, stage) -> None:
        self.bridge.request(
            {"type": "hello", "mode": node_mode, "variant": variant, "n_arenas": self.n}, timeout=900
        )
        self.top.env_method("set_stage", node_mode)
        self.node_mode, self.variant, self.stage = node_mode, variant, stage
        self.venv.mode = stage
        ratings = self.settings["elo"]["opponent_ratings"]
        if node_mode == "selfplay":
            self.sync_opponent()
        else:
            self.stats.set_opponent_rating(ratings.get(stage, 700))
        self.stats.reset_results()
        print(f"\n[stage] {stage} ({node_mode}/{variant}) on {self.n} arenas")

    def sync_opponent(self) -> None:
        if self.model is None:
            return
        self.top.env_method("set_opponent", extract_opponent_weights(self.model.policy))
        self.stats.set_opponent_rating(self.stats.elo)

    def carry(self) -> dict:
        """State to resume with after a live resize."""
        if self.fixed:
            return {"mode": "mannequin", "variant": self.variant}
        return {"mode": "train", "stage": self.cur.stage, "curriculum": self.cur.enabled}


class TrainCallback(BaseCallback):
    """Dashboard, curriculum, in-game commands, opponent refresh and rolling checkpoints."""

    def __init__(self, sess: Session, dashboard, ckpts):
        super().__init__()
        self.sess, self.dashboard, self.ckpts = sess, dashboard, ckpts
        st = sess.settings
        self.every = st["storage"]["checkpoint_every_steps"]
        self.opp_every = st["training"]["opponent_update_steps"]
        self._last_ckpt = self._last_opp = 0
        self._last_hud = 0.0
        self.next_request = None

    def save(self) -> None:
        s = self.sess
        self.ckpts.save(self.model, int(self.model.num_timesteps))
        meta = self.ckpts.read_meta()
        meta["elo"] = round(s.stats.elo, 1)
        if not s.fixed:
            meta["stage"] = s.cur.stage
        self.ckpts.write_meta(meta)

    def _handle_event(self, ev) -> bool:
        """Returns False to stop training."""
        s = self.sess
        kind = ev.get("type")
        if kind == "resize":
            self.next_request = {**s.carry(), "arenas": int(ev["n"])}
            return False
        if kind != "mode":
            return True
        mode = ev.get("mode")
        if mode == "mannequin":
            variant = ev.get("variant", "stand")
            s.fixed = True
            s.cur.enabled = False
            s.apply_stage("mannequin", variant, MANNEQUIN_STAGE.get(variant, "jump_dummy"))
        elif mode == "train":
            s.fixed = False
            s.cur.enabled = True
            if ev.get("stage") in s.cur.stages:
                s.cur.index = s.cur.stages.index(ev["stage"])
            node, variant = s.cur.node_mode()
            s.apply_stage(node, variant, s.cur.stage)
        else:
            self.next_request = ev
            return False
        return True

    def _on_step(self) -> bool:
        s = self.sess
        for ev in s.bridge.drain_events():
            if not self._handle_event(ev):
                return False
        if time.time() - self._last_hud >= 2.0:
            self._last_hud = time.time()
            if s.cur.should_promote(s.stats.win_rate, s.stats.episodes):
                rate = s.stats.win_rate
                new = s.cur.promote()
                print(f"\n[curriculum] win rate {rate:.0%} > {s.cur.cfg['promote_win_rate']:.0%} -> promoting to {new}")
                node, variant = s.cur.node_mode(new)
                s.apply_stage(node, variant, new)
            s.bridge.notify(
                {
                    "type": "hud",
                    "elo": round(s.stats.elo),
                    "stage": s.stage,
                    "win_rate": s.stats.win_rate,
                    "arenas": s.n,
                }
            )
        self.dashboard.tick(self.num_timesteps)
        return True

    def _on_rollout_end(self) -> None:
        if self.sess.node_mode == "selfplay" and self.num_timesteps - self._last_opp >= self.opp_every:
            self.sess.sync_opponent()
            self._last_opp = self.num_timesteps
        if self.num_timesteps - self._last_ckpt >= self.every:
            self.save()
            self._last_ckpt = self.num_timesteps


def _make_model(env, settings, n_envs, device, ckpts, resume):
    t = settings["training"]
    batch = pick_batch_size(t["n_steps"], n_envs, t["batch_size"])
    overrides = dict(n_steps=t["n_steps"], batch_size=batch, learning_rate=t["learning_rate"])
    latest = ckpts.latest() if resume else None
    if latest is not None:
        try:
            model = PPO.load(str(latest), env=env, device=device, custom_objects=overrides, print_system_info=False)
            print(f"Resumed from {latest.name} ({model.num_timesteps:,} steps)")
            return model, batch
        except Exception as exc:  # e.g. observation layout changed
            print(f"Could not resume from {latest.name}: {exc}\nStarting a fresh model.")
    net = list(t["net_arch"])
    model = PPO(
        "MlpPolicy",
        env,
        learning_rate=t["learning_rate"],
        n_steps=t["n_steps"],  # rollout buffer lives in RAM only
        batch_size=batch,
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
    return model, batch


def run_training(bridge, settings, device, request, resume=True) -> dict:
    """Train until a chat command asks for another mode; returns that next mode request."""
    t, s, cc = settings["training"], settings["storage"], settings["curriculum"]
    n = validate_arenas(request.get("arenas") or settings["parallel_arenas"])
    ckpts = RollingCheckpoints(ROOT / s["model_dir"], "driftai", s["max_checkpoints"], s["max_total_mb"])
    meta = ckpts.read_meta()

    if request["mode"] == "mannequin":
        variant = request.get("variant", "stand")
        cur = Curriculum(cc, start=meta.get("stage"), enabled=False)
        node, stage, fixed = "mannequin", MANNEQUIN_STAGE.get(variant, "jump_dummy"), True
    else:
        enabled = request.get("curriculum", cc["enabled"])
        cur = Curriculum(cc, start=request.get("stage") or meta.get("stage"), enabled=enabled)
        node, variant = cur.node_mode()
        stage, fixed = cur.stage, False

    stats = TrainingStats(
        n, win_window=cc["window"], elo_start=meta.get("elo", settings["elo"]["start"]), elo_k=settings["elo"]["k"]
    )
    # Bring the bot server to N arenas in the chosen stage before any env connects.
    bridge.request({"type": "hello", "mode": node, "variant": variant, "n_arenas": n}, timeout=900)

    venv, kind = make_vec_env(n, settings, stats)  # Dummy (N<=8) or Subproc (N>8)
    top = VecFrameStack(venv, n_stack=settings["env"]["frame_stack"])
    sess = Session(bridge, settings, venv, top, stats, cur, n, node, variant, stage, fixed)
    venv.mode = stage
    model, batch = _make_model(top, settings, n, device, ckpts, resume)
    sess.model = model
    print(
        f"{n} parallel arena(s): {'DummyVecEnv' if kind == 'dummy' else 'SubprocVecEnv'}, "
        f"4-tick frame stack, rollout {t['n_steps'] * n} steps, batch_size {batch}"
    )
    sess.apply_stage(node, variant, stage)

    dash = Dashboard(device_label(device), n, stats, venv, t["dashboard_interval_s"])
    dash.mode = stage
    cb = TrainCallback(sess, dash, ckpts)
    cb.model = model
    interrupted = False
    try:
        model.learn(total_timesteps=10**12, callback=cb, reset_num_timesteps=False, progress_bar=False)
    except KeyboardInterrupt:
        interrupted = True
    finally:
        dash.finish()
        try:
            cb.save()
            print(f"Saved checkpoint (keeping the newest {s['max_checkpoints']}, "
                  f"{ckpts.total_bytes() / 1024:.0f} KB on disk)")
        finally:
            top.close()
    if interrupted:
        return {"mode": "quit"}
    return cb.next_request or {"mode": "idle"}


def main(argv=None) -> None:
    settings = load_settings()
    p = argparse.ArgumentParser(description="Train the Minecraft PvP bot (PPO on Intel Arc iGPU)")
    p.add_argument("--arenas", type=int, default=None,
                   help=f"parallel arenas, any N >= 1 (default: parallel_arenas = {settings['parallel_arenas']})")
    p.add_argument("--mode", choices=["train", "mannequin", "selfplay"], default="train")
    p.add_argument("--variant", choices=["stand", "strafe", "jump"], default="stand")
    p.add_argument("--stage", choices=list(STAGE_NODE), default=None, help="curriculum stage to start from")
    p.add_argument("--no-curriculum", action="store_true", help="stay on the chosen stage")
    p.add_argument("--no-resume", action="store_true", help="ignore existing checkpoints")
    args = p.parse_args(argv)
    try:
        arenas = validate_arenas(args.arenas or settings["parallel_arenas"])
    except ValueError as exc:
        p.error(str(exc))

    device = get_device()  # prints "Active Compute Device: Intel Arc iGPU (xpu)"
    torch.set_default_dtype(torch.float32)

    from rl.play import run_inference
    from rl.runner import run

    request = {"mode": args.mode, "arenas": arenas, "variant": args.variant}
    if args.mode == "selfplay":
        request.update(mode="train", stage="parallel_selfplay")
    if args.stage:
        request["stage"] = args.stage
    if args.no_curriculum:
        request["curriculum"] = False
    run(request, settings, device, train_fn=run_training, play_fn=run_inference, resume=not args.no_resume)


if __name__ == "__main__":  # required: SubprocVecEnv spawns workers that re-import this module
    from multiprocessing import freeze_support

    freeze_support()
    main()
