"""Brain X-Ray: what the policy is thinking right now, for the dashboard's Bot Eye View feature strip.

For ONE bot (the watched arena's learner, or either side of a 1v1 Match / Fight Bot) this evaluates the critic and the action
heads on the very observation the policy is about to act on and streams the result at ``XRAY_HZ``:

* ``win``   0-100 % **Win-Confidence**: the critic's value estimate squashed with ``50 + 50 * tanh(value / scale)``
  (``scale`` = half of ``kill_win``: a value of half a kill_win reads about 88 %, minus half about 12 %, 0 is 50 %).
* ``heads`` the probability vectors of the six heads a player understands: move (none / forward / back), strafe (none / left /
  right), jump, sprint, attack and use / shield (off / on). Yaw, pitch and item are left out of the strip.

It is read-only and adds nothing to the network or the observation: the frozen contract (172 inputs, MultiDiscrete
``[3,3,2,2,2,9,7,2,10]``, pi / vf ``[256,256]``) is untouched. One extra forward pass of a single row at 4 Hz is negligible.
"""
from __future__ import annotations

import time

import numpy as np
import torch

XRAY_HZ = 4.0
DEFAULT_KILL_WIN = 15.0
# head index in the MultiDiscrete action -> key of the strip (bot/obs.js decodeAction)
HEAD_KEYS = {0: "move", 1: "strafe", 3: "sprint", 2: "jump", 4: "attack", 7: "shield"}


def win_confidence(value: float, kill_win: float = DEFAULT_KILL_WIN) -> float:
    """Critic value (reward units) -> 0-100 % Win-Confidence (see the module docstring)."""
    scale = max(1.0, abs(float(kill_win))) / 2.0
    if not np.isfinite(value):
        return 50.0
    return float(50.0 + 50.0 * np.tanh(float(value) / scale))


def xray_rows(policy, obs, kill_win: float = DEFAULT_KILL_WIN) -> list[dict]:
    """obs [n, stacked_obs] -> one {win, value, heads} per row. Never raises into the caller's loop (returns [] on a problem)."""
    try:
        with torch.inference_mode():
            x = torch.as_tensor(np.ascontiguousarray(obs, dtype=np.float32).reshape(-1, np.asarray(obs).shape[-1]))
            x = x.to(getattr(policy, "device", None) or next(policy.parameters()).device)
            p = policy
            pi_f = getattr(p, "pi_features_extractor", None) or p.features_extractor
            vf_f = getattr(p, "vf_features_extractor", None) or p.features_extractor
            latent_pi = p.mlp_extractor.forward_actor(pi_f(x))
            latent_vf = p.mlp_extractor.forward_critic(vf_f(x))
            values = p.value_net(latent_vf).reshape(-1).float().cpu().numpy()
            logits = p.action_net(latent_pi)
            dims = [int(d) for d in np.asarray(p.action_space.nvec).reshape(-1)]
            heads = [torch.softmax(h.float(), dim=1).cpu().numpy() for h in torch.split(logits, dims, dim=1)]
    except Exception:  # noqa: BLE001 - telemetry is never worth interrupting training or play
        return []
    out = []
    for r in range(len(values)):
        out.append({
            "value": round(float(values[r]), 3),
            "win": round(win_confidence(values[r], kill_win), 1),
            "heads": {key: [round(float(v), 3) for v in heads[idx][r]] for idx, key in HEAD_KEYS.items() if idx < len(heads)},
        })
    return out


class XrayStreamer:
    """Rate-limited sender: `push(policy, obs_row, ...)` forwards at most XRAY_HZ evaluations per second to the dashboard."""

    def __init__(self, bridge, hz: float = XRAY_HZ, kill_win: float = DEFAULT_KILL_WIN):
        self.bridge = bridge
        self.every = 1.0 / max(0.5, float(hz))
        self.kill_win = kill_win
        self._last = 0.0
        self.sent = 0

    def due(self) -> bool:
        return time.monotonic() - self._last >= self.every

    def push(self, policy, rows: dict, arena: int = 0, brain: str = "") -> bool:
        """rows: {side: obs row [stacked_obs]} (e.g. {"red": row}). True when a message went out."""
        if policy is None or not rows or not self.due():
            return False
        self._last = time.monotonic()
        sides = list(rows)
        res = xray_rows(policy, np.stack([np.asarray(rows[s], dtype=np.float32) for s in sides]), self.kill_win)
        if len(res) != len(sides):
            return False
        try:
            self.bridge.notify({"type": "xray", "arena": int(arena), "brain": brain,
                                "sides": {s: r for s, r in zip(sides, res)}})
        except Exception:  # noqa: BLE001
            return False
        self.sent += 1
        return True
