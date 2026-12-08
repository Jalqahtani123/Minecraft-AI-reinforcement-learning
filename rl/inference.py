"""Deterministic inference for 1v1 Match, Fight Bot, Screen Control, the Pro Gauntlet and the Tournament Bracket.

``inference.temperature`` (config/settings.json): 0 = pure argmax on every action head (the default: the brain always plays the
move it rates best), > 0 = sampling from softmax(logits / T) with a very low temperature (0.05 recommended for a hint of
variety without weak moves). Training keeps its own stochastic sampling; nothing here touches the weights.

Speed (``InferenceEngine``, one per policy, cached):

* a pre-allocated, contiguous ``torch.float32`` observation buffer on the policy's device (``xpu`` / ``cuda`` / ``cpu``) is
  reused for every multi-arena step batch: one host -> device copy into it, no new tensor per step (it grows in powers of
  two when more arenas join; on CUDA the host side is a pinned staging buffer);
* the actor runs under ``torch.inference_mode()`` and only the actor (features -> pi MLP -> action logits) is evaluated: the
  value head is skipped;
* ``inference.compile`` (default off) adds a ``torch.compile(actor, mode="reduce-overhead")`` fast path. The batch is padded
  to the buffer's size so the compiled graph sees a few fixed shapes. If the platform cannot compile (no Triton / C++
  compiler, Windows Intel XPU, an old PyTorch), the first call fails quietly and that policy stays on eager PyTorch.
"""
from __future__ import annotations

import weakref

import numpy as np
import torch

MAX_TEMPERATURE = 0.5
MIN_CAPACITY = 8

_COMPILE = False  # inference.compile, set by configure(settings)
_ENGINES: "weakref.WeakKeyDictionary" = weakref.WeakKeyDictionary()


def temperature_of(settings: dict) -> float:
    t = float(((settings or {}).get("inference") or {}).get("temperature", 0.0) or 0.0)
    return min(MAX_TEMPERATURE, max(0.0, t))


def compile_of(settings: dict) -> bool:
    return bool(((settings or {}).get("inference") or {}).get("compile", False))


def configure(settings: dict) -> None:
    """Apply inference.compile from the settings to engines created from now on."""
    global _COMPILE
    _COMPILE = compile_of(settings)


def _capacity(n: int) -> int:
    cap = MIN_CAPACITY
    while cap < n:
        cap *= 2
    return cap


class _Actor(torch.nn.Module):
    """features -> pi latent -> concatenated action logits of every head (exactly what SB3's deterministic predict uses)."""

    def __init__(self, policy):
        super().__init__()
        self.policy = policy

    def forward(self, x):
        p = self.policy
        extractor = getattr(p, "pi_features_extractor", None) or p.features_extractor
        latent = p.mlp_extractor.forward_actor(extractor(x))
        return p.action_net(latent)


class InferenceEngine:
    """Reusable device buffer + (optionally compiled) actor for one policy. Not thread-safe (one per policy and process)."""

    def __init__(self, policy, compile: bool | None = None):
        self.policy = policy
        self.device = getattr(policy, "device", None) or next(policy.parameters()).device
        self.dims = self._head_dims(policy)
        self.buf: torch.Tensor | None = None
        self.host: torch.Tensor | None = None  # pinned staging buffer (CUDA only)
        self.allocations = 0
        self.actor = _Actor(policy)
        self.compiled = None
        self.compile_error: str | None = None
        self.want_compile = _COMPILE if compile is None else bool(compile)
        if self.want_compile:
            self._try_compile()

    @staticmethod
    def _head_dims(policy) -> list[int]:
        space = policy.action_space
        nvec = getattr(space, "nvec", None)
        if nvec is not None:
            return [int(d) for d in np.asarray(nvec).reshape(-1)]
        return [int(space.n)]

    # ---- buffers ----------------------------------------------------------------------------------------
    def _ensure(self, n: int, width: int) -> None:
        if self.buf is not None and self.buf.shape[0] >= n and self.buf.shape[1] == width:
            return
        cap = _capacity(max(n, self.buf.shape[0] if self.buf is not None and self.buf.shape[1] == width else 0))
        with torch.inference_mode():
            self.buf = torch.zeros((cap, width), dtype=torch.float32, device=self.device)
        self.host = None
        if self.device.type == "cuda":
            try:
                self.host = torch.zeros((cap, width), dtype=torch.float32).pin_memory()
            except RuntimeError:
                self.host = None
        self.allocations += 1

    def stage(self, obs: np.ndarray) -> torch.Tensor:
        """Copy obs [n, width] into the reusable device buffer and return the [n, width] view of it."""
        obs = np.ascontiguousarray(obs, dtype=np.float32)
        if obs.ndim == 1:
            obs = obs.reshape(1, -1)
        n, width = obs.shape
        self._ensure(n, width)
        src = torch.from_numpy(obs)
        with torch.inference_mode():
            if self.host is not None:
                self.host[:n].copy_(src)
                self.buf[:n].copy_(self.host[:n], non_blocking=True)
            else:
                self.buf[:n].copy_(src)
        return self.buf[:n]

    # ---- compile fast path ------------------------------------------------------------------------------
    def _try_compile(self) -> None:
        fn = getattr(torch, "compile", None)
        if fn is None:
            self.compile_error = "torch.compile is not available in this PyTorch"
            return
        try:
            self.compiled = fn(self.actor, mode="reduce-overhead", dynamic=False)
        except Exception as exc:  # noqa: BLE001 - any backend problem means eager
            self.compiled, self.compile_error = None, f"{type(exc).__name__}: {exc}"

    def _logits(self, n: int) -> torch.Tensor:
        if self.compiled is not None:
            try:
                return self.compiled(self.buf)[:n]  # the full (padded) buffer: a fixed shape per capacity
            except Exception as exc:  # noqa: BLE001 - e.g. inductor needs a C++ compiler / Triton: silent eager fallback
                self.compiled, self.compile_error = None, f"{type(exc).__name__}: {exc}"
        return self.actor(self.buf[:n])

    @property
    def mode(self) -> str:
        return "compiled" if self.compiled is not None else "eager"

    # ---- actions ----------------------------------------------------------------------------------------
    def act(self, obs: np.ndarray, temperature: float = 0.0) -> np.ndarray:
        """[n, stacked_obs] -> [n, n_heads] int64: argmax per head (temperature 0) or softmax(logits / T) sampling."""
        with torch.inference_mode():
            x = self.stage(obs)
            n = x.shape[0]
            logits = self._logits(n)
            heads = torch.split(logits, self.dims, dim=1)
            if temperature <= 0.0:
                cols = [h.argmax(dim=1) for h in heads]
            else:
                cols = [torch.distributions.Categorical(logits=h.float() / float(temperature)).sample() for h in heads]
            return torch.stack(cols, dim=1).cpu().numpy().astype(np.int64)


def engine_for(policy, compile: bool | None = None) -> InferenceEngine:
    eng = _ENGINES.get(policy)
    if eng is None or (compile is not None and bool(compile) != eng.want_compile):
        eng = InferenceEngine(policy, compile)
        _ENGINES[policy] = eng
    return eng


def act(policy, obs: np.ndarray, deterministic: bool = True, temperature: float = 0.0) -> np.ndarray:
    """[n, stacked_obs] -> [n, n_heads] int actions."""
    if not deterministic:
        with torch.inference_mode():
            acts, _ = policy.predict(obs, deterministic=False)
        return np.asarray(acts)
    return engine_for(policy).act(obs, temperature)
