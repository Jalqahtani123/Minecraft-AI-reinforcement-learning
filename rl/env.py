"""One gymnasium environment per arena, plus the vec-env factory.

Each ArenaEnv owns its own WebSocket connection to the Node bot server, so it works both
in-process (DummyVecEnv, N <= 8) and inside SubprocVecEnv workers (N > 8). This module must
not import torch / stable-baselines3 at import time: SubprocVecEnv workers import it.
"""
from __future__ import annotations

from functools import partial

import gymnasium as gym
import numpy as np
from gymnasium import spaces

from rl.bridge import Bridge
from rl.config import bridge_url
from rl.opponent import NumpyOpponent
from rl.rewards import RewardCalculator
from rl.scaling import vec_env_kind


class ArenaEnv(gym.Env):
    """Red (learner) vs Blue in arena `index` (0-based). Blue is scripted by the server unless
    the stage is self-play, in which case a numpy snapshot of the policy controls it."""

    metadata: dict = {}

    def __init__(self, index: int, settings: dict):
        super().__init__()
        ec = settings["env"]
        self.index = int(index)
        self.settings = settings
        self.obs_dim = int(ec["obs_dim"])
        self.n_stack = int(ec["frame_stack"])
        self.action_dims = list(ec["action_dims"])
        self.observation_space = spaces.Box(-10.0, 10.0, (self.obs_dim,), dtype=np.float32)
        self.action_space = spaces.MultiDiscrete(self.action_dims)
        self.rewards = RewardCalculator()
        self.bridge: Bridge | None = None
        self.stage_mode = "other"  # "selfplay" -> Python drives Blue
        self.opponent: NumpyOpponent | None = None
        self._obs = np.zeros(self.obs_dim, dtype=np.float32)
        self._blue_stack = np.zeros(self.obs_dim * self.n_stack, dtype=np.float32)
        self._fresh_obs: np.ndarray | None = None
        self._steps = 0

    # -- remote control hooks (called through VecEnv.env_method) --------------------
    def set_stage(self, node_mode: str) -> None:
        self.stage_mode = "selfplay" if node_mode == "selfplay" else "other"

    def set_opponent(self, weights: dict) -> None:
        self.opponent = NumpyOpponent(weights, self.action_dims, seed=self.index)

    # -- helpers --------------------------------------------------------------------
    def _bridge(self) -> Bridge:
        if self.bridge is None:
            self.bridge = Bridge(bridge_url(self.settings))
            self.bridge.connect()
        return self.bridge

    def _push_blue(self, obs) -> None:
        self._blue_stack = np.roll(self._blue_stack, -self.obs_dim)
        self._blue_stack[-self.obs_dim :] = np.asarray(obs, dtype=np.float32)

    def _blue_action(self) -> list:
        if self.stage_mode == "selfplay":
            if self.opponent is not None:
                return self.opponent.act(self._blue_stack).tolist()
            return [int(x) for x in self.action_space.sample()]
        return [0] * len(self.action_dims)

    # -- gymnasium API --------------------------------------------------------------
    def reset(self, *, seed=None, options=None):
        super().reset(seed=seed)
        self._steps = 0
        if self._fresh_obs is not None:  # the server already reset this arena after the kill
            self._obs, self._fresh_obs = self._fresh_obs, None
            return self._obs.copy(), {}
        res = self._bridge().request({"type": "reset", "arena": self.index}, timeout=600)
        self._obs = np.asarray(res["red"]["obs"], dtype=np.float32)
        self._blue_stack[:] = 0
        self._push_blue(res["blue"]["obs"])
        return self._obs.copy(), {}

    def send_step(self, action) -> None:
        """Non-blocking half of step(), so many envs can be stepped concurrently."""
        self._bridge().send(
            {
                "type": "step",
                "arena": self.index,
                "red": [int(x) for x in action],
                "blue": self._blue_action(),
            }
        )

    def recv_step(self):
        res = self._bridge().recv(timeout=60)
        self._steps += 1
        if self._steps % 200 == 0:
            self.rewards.reload()  # pick up edits to config/rewards.json
        ev = res["red"].get("events") or {}
        done = bool(res.get("done"))
        live = bool(res.get("ready")) or done
        reward = self.rewards.compute(ev) if live else 0.0
        info = {"ev": ev, "ready": bool(res.get("ready")), "watch": res.get("watch")}

        if done:
            terminal = np.asarray(res["red"]["terminal_obs"], dtype=np.float32)
            self._fresh_obs = np.asarray(res["red"]["obs"], dtype=np.float32)
            self._blue_stack[:] = 0
            self._push_blue(res["blue"]["obs"])
            terminated = res.get("reason") == "kill"
            return terminal, float(reward), terminated, not terminated, info
        if live:
            self._obs = np.asarray(res["red"]["obs"], dtype=np.float32)
            self._push_blue(res["blue"]["obs"])
        return self._obs.copy(), float(reward), False, False, info

    def step(self, action):
        self.send_step(action)
        return self.recv_step()

    def close(self):
        if self.bridge is not None:
            self.bridge.close()
            self.bridge = None


def make_vec_env(n_envs: int, settings: dict, stats):
    """Base vec env (+ stats wrapper). Dummy for N <= dummy_max_envs, Subproc above.

    SubprocVecEnv spawns worker processes, so the caller must be running under
    `if __name__ == "__main__":` (rl/train.py is).
    """
    from rl.vec import PipelinedDummyVecEnv, StatsVecEnv

    fns = [partial(ArenaEnv, i, settings) for i in range(n_envs)]
    kind = vec_env_kind(n_envs, settings["training"]["dummy_max_envs"])
    if kind == "dummy":
        base = PipelinedDummyVecEnv(fns)
    else:
        from stable_baselines3.common.vec_env import SubprocVecEnv

        base = SubprocVecEnv(fns)
    return StatsVecEnv(base, stats), kind
