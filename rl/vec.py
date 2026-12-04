"""Stable-Baselines3 vec-env helpers (imports torch, so never imported by env workers)."""
from __future__ import annotations

from copy import deepcopy

import numpy as np
from stable_baselines3.common.vec_env import DummyVecEnv, VecEnvWrapper


class PipelinedDummyVecEnv(DummyVecEnv):
    """DummyVecEnv that sends every arena's step first and then collects the replies,
    so N arenas advance concurrently on the server instead of one after another."""

    def step_async(self, actions):
        super().step_async(actions)
        for env, act in zip(self.envs, actions):
            env.send_step(act)

    def step_wait(self):
        for i, env in enumerate(self.envs):
            obs, rew, terminated, truncated, info = env.recv_step()
            self.buf_rews[i] = rew
            self.buf_dones[i] = terminated or truncated
            self.buf_infos[i] = info
            self.buf_infos[i]["TimeLimit.truncated"] = truncated and not terminated
            if self.buf_dones[i]:
                self.buf_infos[i]["terminal_observation"] = obs
                obs, self.reset_infos[i] = env.reset()
            self._save_obs(i, obs)
        return self._obs_from_buf(), np.copy(self.buf_rews), np.copy(self.buf_dones), deepcopy(self.buf_infos)


class StatsVecEnv(VecEnvWrapper):
    """Feeds per-step events from the (possibly out-of-process) envs into TrainingStats."""

    def __init__(self, venv, stats):
        super().__init__(venv)
        self.stats = stats
        self.active = 0
        self.watch = None
        self.mode = ""

    def reset(self):
        return self.venv.reset()

    def step_wait(self):
        obs, rewards, dones, infos = self.venv.step_wait()
        self.stats.record_vec_step(rewards, [i.get("ev", {}) for i in infos], dones)
        self.active = sum(1 for i in infos if i.get("ready"))
        for i in infos:
            if i.get("watch"):
                self.watch = i["watch"]
                break
        return obs, rewards, dones, infos
