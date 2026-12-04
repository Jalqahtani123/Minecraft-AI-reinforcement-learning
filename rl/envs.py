"""Vectorised gymnasium-style environment backed by the 20 mineflayer arenas.

One WebSocket round-trip steps all arenas at once. Each arena's learner is the Red bot;
the Blue bot is driven by a frozen in-RAM snapshot of the policy (self-play) or by the
scripted mannequin (Mode A, handled inside the Node server).
"""
from __future__ import annotations

import copy
import time

import numpy as np
from gymnasium import spaces
from stable_baselines3.common.vec_env import VecEnv


class OpponentPolicy:
    """In-memory copy of the learner used to control the Blue bots. Never touches disk."""

    def __init__(self, action_space):
        self.policy = None
        self.action_space = action_space

    def sync(self, policy) -> None:
        self.policy = copy.deepcopy(policy)
        self.policy.set_training_mode(False)

    def act(self, obs: np.ndarray) -> np.ndarray:
        if self.policy is None:
            return np.stack([self.action_space.sample() for _ in range(len(obs))])
        actions, _ = self.policy.predict(obs, deterministic=False)
        return np.asarray(actions)


class MineflayerVecEnv(VecEnv):
    def __init__(self, bridge, settings, reward_calc, stats, mode="selfplay", variant="stand"):
        env_cfg = settings["env"]
        self.n_actions = len(env_cfg["action_dims"])
        n_envs = settings["training"]["n_envs"]
        obs_space = spaces.Box(-10.0, 10.0, (env_cfg["obs_dim"],), dtype=np.float32)
        act_space = spaces.MultiDiscrete(env_cfg["action_dims"])
        super().__init__(n_envs, obs_space, act_space)

        self.bridge = bridge
        self.reward_calc = reward_calc
        self.stats = stats
        self.mode = mode
        self.variant = variant
        self.opponent = OpponentPolicy(act_space)
        self.active = 0
        self.watch = None
        self._obs = np.zeros((n_envs, env_cfg["obs_dim"]), dtype=np.float32)
        self._blue_obs = np.zeros_like(self._obs)
        self._actions = None
        self.last_step_time = time.time()

    def set_mode(self, mode: str, variant: str | None = None) -> None:
        self.mode = mode
        if variant:
            self.variant = variant

    # ------------------------------------------------------------------ VecEnv API
    def reset(self):
        res = self.bridge.request({"type": "reset"}, timeout=600)
        arenas = res.get("arenas", [])
        if len(arenas) == self.num_envs:
            for i, a in enumerate(arenas):
                self._obs[i] = a["red"]["obs"]
                self._blue_obs[i] = a["blue"]["obs"]
        return self._obs.copy()

    def step_async(self, actions) -> None:
        self._actions = np.asarray(actions)

    def _blue_actions(self) -> np.ndarray:
        if self.mode == "selfplay":
            return self.opponent.act(self._blue_obs)
        return np.zeros((self.num_envs, self.n_actions), dtype=np.int64)

    def step_wait(self):
        res = self.bridge.request(
            {
                "type": "step",
                "red": self._actions.tolist(),
                "blue": self._blue_actions().tolist(),
            },
            timeout=60,
        )
        arenas = res.get("arenas", [])
        self.active = res.get("active", 0)
        self.watch = res.get("watch")
        n = self.num_envs
        rewards = np.zeros(n, dtype=np.float32)
        dones = np.zeros(n, dtype=bool)
        infos = [{} for _ in range(n)]
        events_list = [{} for _ in range(n)]

        if len(arenas) != n:  # server paused / switching mode: hold still
            time.sleep(0.05)
            return self._obs.copy(), rewards, dones, infos

        for i, a in enumerate(arenas):
            red, blue = a["red"], a["blue"]
            ev = red.get("events") or {}
            events_list[i] = ev
            live = a.get("ready", False) or a.get("done", False)
            if live:
                rewards[i] = self.reward_calc.compute(ev)
                self._obs[i] = red["obs"]
                self._blue_obs[i] = blue["obs"]
            if a.get("done"):
                dones[i] = True
                infos[i]["terminal_observation"] = np.asarray(red["terminal_obs"], dtype=np.float32)
                infos[i]["TimeLimit.truncated"] = a.get("reason") == "timeout"
        self.stats.record_vec_step(rewards, events_list, dones)
        return self._obs.copy(), rewards, dones, infos

    def close(self) -> None:
        pass

    def get_attr(self, attr_name, indices=None):
        return [getattr(self, attr_name, None)] * len(self._indices(indices))

    def set_attr(self, attr_name, value, indices=None) -> None:
        setattr(self, attr_name, value)

    def env_method(self, method_name, *method_args, indices=None, **method_kwargs):
        return [None] * len(self._indices(indices))

    def env_is_wrapped(self, wrapper_class, indices=None):
        return [False] * len(self._indices(indices))

    def get_images(self):
        return [None] * self.num_envs

    def _indices(self, indices):
        if indices is None:
            return range(self.num_envs)
        if isinstance(indices, int):
            return [indices]
        return list(indices)
