"""Skill freezing: keep a learned skill while training other things (anti catastrophic forgetting).

When a skill is switched to `frozen`, the brain's current policy is stored in models/<name>/frozen_skills/<id>/.
The network is one shared MLP, so a skill cannot be isolated by freezing "its" weights. Instead, after every PPO update
GuardedPPO runs a few behavioural-cloning steps that minimise KL(frozen snapshot || current policy) on the states of the
rollout that was just trained on, restricted to the action heads the skill owns (`heads` in skill.json, empty = all).
New rewards for other skills can therefore still move the policy, but not away from what the frozen skill does.
(The skill's own rewards are not paid while it is frozen, see rl/skills.py.) Unfreezing ("active") drops the guard.
"""
from __future__ import annotations

import numpy as np
import torch
from stable_baselines3 import PPO
from stable_baselines3.common.buffers import RolloutBuffer


class MaskedRolloutBuffer(RolloutBuffer):
    """Rollout buffer that leaves the `ready: false` filler transitions out of the PPO update.

    While an arena resets between rounds its bots report filler ticks (zero observation, zero reward). They stay in the
    buffer (GAE still sees the episode boundaries) but no minibatch ever contains them: they add nothing to the policy,
    value or entropy loss, nor to the advantage normalisation. `valid[t, env]` is set by GuardedPPO from each step's
    info["filler"]; a rollout of only filler falls back to every transition (PPO always gets at least one minibatch)."""

    def reset(self) -> None:
        super().reset()
        self.valid = np.ones((self.buffer_size, self.n_envs), dtype=bool)
        self.last_filler = 0

    def mark(self, pos: int, valid) -> None:
        if 0 <= pos < self.buffer_size:
            self.valid[pos] = np.asarray(valid, dtype=bool).reshape(-1)[: self.n_envs]

    def get(self, batch_size=None):
        assert self.full, ""
        total = self.buffer_size * self.n_envs
        keep = np.flatnonzero(self.valid.swapaxes(0, 1).reshape(total))  # the same order as swap_and_flatten
        self.last_filler = total - keep.size
        if keep.size in (0, total):
            yield from super().get(batch_size)
            return
        if not self.generator_ready:
            for tensor in ("observations", "actions", "values", "log_probs", "advantages", "returns"):
                self.__dict__[tensor] = self.swap_and_flatten(self.__dict__[tensor])
            self.generator_ready = True
        indices = np.random.permutation(keep)
        batch_size = batch_size or indices.size
        for start in range(0, indices.size, batch_size):
            yield self._get_samples(indices[start: start + batch_size])


def clone_policy(model):
    """A new policy object with the same architecture (deepcopy fails once the optimizer holds state)."""
    twin = model.policy.__class__(**model.policy._get_constructor_parameters()).to(model.device)
    twin.load_state_dict(model.policy.state_dict())
    return twin


class FrozenGuard:
    """Holds the reference policies of the frozen skills of one brain and applies the preservation loss."""

    def __init__(self, store, brain_getter, skills_getter, coef=1.0, steps=16, batch_size=256):
        self.store, self.brain_getter, self.skills_getter = store, brain_getter, skills_getter
        self.coef, self.steps, self.batch_size = float(coef), int(steps), int(batch_size)
        self._refs: dict[tuple, object] = {}
        self.last_kl: float | None = None

    # ---- snapshots ----------------------------------------------------------------------------------
    def sync(self, model) -> list[str]:
        """Make sure every frozen skill of the active brain has a snapshot (a live one replaces a provisional disk copy)."""
        brain, sk = self.brain_getter(), self.skills_getter()
        created = []
        if not self.store.exists(brain):
            return created
        for sid in sk.frozen:
            before = self.store.skill_snapshot(brain, sid)
            self.store.freeze_skill(brain, sid, model=model, heads=sk.manifests[sid].get("heads"))
            after = self.store.skill_snapshot(brain, sid)
            if after and (not before or before.get("provisional")):
                created.append(sid)
        return created

    def _ref(self, model, brain, sid):
        snap = self.store.skill_snapshot(brain, sid)
        if snap is None:
            return None
        key = (brain, sid, snap.get("created_at"))
        if key not in self._refs:
            self._refs = {k: v for k, v in self._refs.items() if k[0] == brain}
            ref = clone_policy(model)
            ref.load_state_dict(self.store.read_frozen_policy(brain, sid))
            ref.set_training_mode(False)
            for p in ref.parameters():
                p.requires_grad_(False)
            self._refs[key] = ref
        return self._refs[key]

    # ---- preservation loss ----------------------------------------------------------------------------
    def preserve(self, model) -> float | None:
        """A few BC steps toward every frozen snapshot, on the observations of the rollout buffer. Returns the mean KL."""
        import torch
        from torch.distributions import kl_divergence

        brain, sk = self.brain_getter(), self.skills_getter()
        frozen = [sid for sid in sk.frozen if self.store.skill_snapshot(brain, sid)] if self.store.exists(brain) else []
        if not frozen or self.coef <= 0:
            return None
        buf = model.rollout_buffer
        obs = torch.as_tensor(buf.observations.reshape(-1, *buf.obs_shape), device=model.device)
        refs = [(self._ref(model, brain, sid), sk.manifests[sid].get("heads") or None) for sid in frozen]
        total, n = 0.0, 0
        model.policy.set_training_mode(True)
        for _ in range(self.steps):
            idx = torch.randint(0, obs.shape[0], (min(self.batch_size, obs.shape[0]),), device=obs.device)
            batch = obs[idx]
            cur = model.policy.get_distribution(batch).distribution
            loss = 0.0
            for ref, heads in refs:
                with torch.no_grad():
                    old = ref.get_distribution(batch).distribution
                pairs = list(zip(old, cur))
                for h, (po, pc) in enumerate(pairs):
                    if heads is None or h in heads:
                        loss = loss + kl_divergence(po, pc).mean()
            if not torch.is_tensor(loss):  # none of the skill's heads exist in this policy: nothing to preserve
                break
            loss = self.coef * loss
            if not bool(torch.isfinite(loss)):  # KL against a (near) zero probability: skip, never feed NaN into the optimizer
                continue
            model.policy.optimizer.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.policy.parameters(), 0.5)
            model.policy.optimizer.step()
            total += float(loss.detach()) / self.coef
            n += 1
        self.last_kl = total / n if n else None
        return self.last_kl


class GuardedPPO(PPO):
    """PPO whose every update is followed by the frozen-skill preservation steps (guard is attached by the trainer).
    With rollout_buffer_class=MaskedRolloutBuffer the `ready: false` filler transitions are left out of every update."""

    guard: FrozenGuard | None = None

    def _update_info_buffer(self, infos, dones=None) -> None:
        """Called by collect_rollouts right before the step is added to the buffer: mark which slots were filler."""
        buf = getattr(self, "rollout_buffer", None)
        if isinstance(buf, MaskedRolloutBuffer) and infos is not None:
            buf.mark(buf.pos, [not (isinstance(i, dict) and i.get("filler")) for i in infos])
        super()._update_info_buffer(infos, dones)

    def collect_rollouts(self, env, callback, rollout_buffer, n_rollout_steps) -> bool:
        """Batched step inference. SB3 evaluates every arena's observation in ONE forward pass per step: the stacked
        observations of all n_envs bots are one contiguous [n_envs, 172] float32 array, moved to the policy's device
        (xpu / cuda / cpu) as a single tensor. Here that forward pass also runs under torch.inference_mode() (no autograd
        bookkeeping, no version counters: faster than SB3's no_grad). Only the forward call is wrapped: the callbacks (brain
        swaps, league snapshots, autosaves) run in normal mode, so no module or snapshot ever holds inference-only tensors,
        and the PPO update afterwards is untouched."""
        policy = self.policy
        forward = policy.forward
        own = policy.__dict__.get("forward")  # an instance-level forward set by someone else is put back afterwards

        def fast_forward(*args, **kwargs):
            with torch.inference_mode():
                return forward(*args, **kwargs)

        policy.forward = fast_forward
        try:
            return super().collect_rollouts(env, callback, rollout_buffer, n_rollout_steps)
        finally:
            if own is not None:
                policy.forward = own
            else:
                policy.__dict__.pop("forward", None)

    def train(self) -> None:
        super().train()
        if self.guard is not None:
            try:
                self.guard.preserve(self)
            except Exception as exc:  # protection problems must never stop training
                print(f"\n[skills] frozen-skill protection skipped this update: {exc}")
