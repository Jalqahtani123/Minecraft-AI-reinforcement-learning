"""Deterministic inference for 1v1 Match, Fight Bot, Screen Control and the Pro Gauntlet.

``inference.temperature`` (config/settings.json): 0 = pure argmax on every action head (the default: the brain always plays the
move it rates best), > 0 = sampling from softmax(logits / T) with a very low temperature (0.05 recommended for a hint of
variety without weak moves). Training keeps its own stochastic sampling; nothing here touches the weights.
"""
from __future__ import annotations

import numpy as np
import torch

MAX_TEMPERATURE = 0.5


def temperature_of(settings: dict) -> float:
    t = float(((settings or {}).get("inference") or {}).get("temperature", 0.0) or 0.0)
    return min(MAX_TEMPERATURE, max(0.0, t))


@torch.inference_mode()
def act(policy, obs: np.ndarray, deterministic: bool = True, temperature: float = 0.0) -> np.ndarray:
    """[n, stacked_obs] -> [n, n_heads] int actions."""
    if not deterministic:
        acts, _ = policy.predict(obs, deterministic=False)
        return np.asarray(acts)
    if temperature <= 0.0:
        acts, _ = policy.predict(obs, deterministic=True)
        return np.asarray(acts)
    x, _ = policy.obs_to_tensor(obs)
    dist = policy.get_distribution(x)
    heads = getattr(dist.distribution, "__iter__", None) and list(dist.distribution)
    if not heads:  # a single Categorical head
        heads = [dist.distribution]
    cols = [torch.distributions.Categorical(logits=h.logits / float(temperature)).sample() for h in heads]
    return torch.stack(cols, dim=1).cpu().numpy().astype(np.int64)
