"""Fine-Tune on My Duels: behaviour cloning on the human demonstrations recorded by Learn From My Duels (bot/demos.js).

Every file in replays/human_demos/ holds one Fight Bot duel seen from the human: `obs` [n, 43] (the brain's own per-tick
observation layout) and `act` [n, 9] (the human's action heads). `stack_demo` turns a duel into the policy's real input: the
observation `reaction_delay_ticks` late, the last `frame_stack` (4) ticks oldest first, zero-padded at the start; exactly
what rl/delay.py + SB3's VecFrameStack give the learner, so the network contract (172 inputs, heads [3,3,2,2,2,9,7,2,10],
[256, 256]) never changes.

`finetune(...)` runs a short supervised pass: cross-entropy of the human's action on every head, plus a KL anchor to the
brain's weights before the pass (`demos.finetune_kl_coef`), so the brain learns the human's habits without forgetting
how it fights. Then the brain is saved through BrainStore.save (atomic; every metadata key kept; `finetune_history` gets
one entry). best_peak/ is protected: a brain without a snapshot keeps its pre-fine-tune weights there first (baseline), and
a fine-tune never counts as a new Elo peak. A self-play polish is the next Training run on the same brain.

    python -m rl.demos list                 the recorded duels
    python -m rl.demos finetune <brain> [--epochs 4] [--confirm]   (default_brain only with --confirm; clone it first)
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

from rl.config import ROOT, load_settings, read_json

DEFAULT_DIR = "replays/human_demos"
PROTECTED = "default_brain"
MIN_SAMPLES = 64


def demo_dir(settings: dict, root=None) -> Path:
    d = ((settings or {}).get("demos") or {}).get("dir") or DEFAULT_DIR
    return Path(root or ROOT) / d


def list_demos(folder) -> list[Path]:
    folder = Path(folder)
    if not folder.is_dir():
        return []
    return sorted(p for p in folder.glob("*.json") if p.is_file())


def read_demo(path, obs_dim: int, n_heads: int) -> tuple[np.ndarray, np.ndarray] | None:
    """(obs [n, obs_dim], act [n, n_heads]) of one file, or None when it does not match this build's layout."""
    data = read_json(path, None)
    if not isinstance(data, dict) or data.get("kind") != "human_demo":
        return None
    try:
        obs = np.asarray(data["obs"], dtype=np.float32)
        act = np.asarray(data["act"], dtype=np.int64)
    except (KeyError, TypeError, ValueError):
        return None
    n = min(len(obs), len(act))
    if n == 0 or obs.ndim != 2 or act.ndim != 2 or obs.shape[1] != obs_dim or act.shape[1] != n_heads:
        return None
    return obs[:n], act[:n]


def stack_demo(obs: np.ndarray, n_stack: int, delay: int) -> np.ndarray:
    """[n, d] per-tick observations -> [n, d * n_stack] policy inputs (delayed, oldest first, zero-padded at the start)."""
    n, d = obs.shape
    delay = max(0, int(delay))
    seen = np.concatenate([np.repeat(obs[:1], delay, axis=0), obs], axis=0)[:n] if delay else obs  # what the brain saw at t
    padded = np.concatenate([np.zeros((n_stack - 1, d), dtype=np.float32), seen], axis=0)
    return np.stack([padded[i : i + n_stack].reshape(-1) for i in range(n)]).astype(np.float32)


def load_dataset(settings: dict, folder=None) -> tuple[np.ndarray, np.ndarray, int]:
    """Every usable duel, stacked: (X [N, 172], A [N, 9], files used)."""
    env = settings["env"]
    obs_dim, n_stack, dims = int(env["obs_dim"]), int(env["frame_stack"]), [int(x) for x in env["action_dims"]]
    delay = int(settings.get("reaction_delay_ticks", 1) or 0)
    xs, ys, used = [], [], 0
    for path in list_demos(folder or demo_dir(settings)):
        got = read_demo(path, obs_dim, len(dims))
        if got is None:
            continue
        obs, act = got
        act = np.clip(act, 0, np.asarray(dims) - 1)
        xs.append(stack_demo(obs, n_stack, delay))
        ys.append(act)
        used += 1
    if not xs:
        return np.zeros((0, obs_dim * n_stack), np.float32), np.zeros((0, len(dims)), np.int64), 0
    return np.concatenate(xs), np.concatenate(ys), used


def bc_steps(model, X: np.ndarray, A: np.ndarray, epochs: int = 4, lr: float = 1e-4, kl_coef: float = 0.5, batch_size: int = 256,
             seed: int = 0) -> dict:
    """Supervised pass: sum over heads of -log pi(a_human | s) + kl_coef * KL(before || now). Returns before / after stats."""
    import torch
    from torch.distributions import kl_divergence

    from rl.frozen import clone_policy

    policy = model.policy
    ref = clone_policy(model)
    ref.set_training_mode(False)
    for p in ref.parameters():
        p.requires_grad_(False)
    device = policy.device
    Xt = torch.as_tensor(X, dtype=torch.float32, device=device)
    At = torch.as_tensor(A, dtype=torch.int64, device=device)
    opt = torch.optim.Adam(policy.parameters(), lr=float(lr))
    gen = torch.Generator(device="cpu").manual_seed(int(seed))

    def agreement() -> float:
        with torch.no_grad():
            acts = policy.get_distribution(Xt).get_actions(deterministic=True).reshape(len(Xt), -1)
            return float((acts == At).float().mean())

    before = agreement()
    policy.set_training_mode(True)
    losses = []
    for _ in range(max(1, int(epochs))):
        perm = torch.randperm(len(Xt), generator=gen).to(device)
        for i in range(0, len(Xt), batch_size):
            idx = perm[i : i + batch_size]
            x, a = Xt[idx], At[idx]
            dist = policy.get_distribution(x)
            nll = -dist.log_prob(a).mean()
            loss = nll
            if kl_coef > 0:
                with torch.no_grad():
                    old = ref.get_distribution(x).distribution
                kl = sum(kl_divergence(po, pc).mean() for po, pc in zip(old, dist.distribution))
                loss = loss + float(kl_coef) * kl
            if not bool(torch.isfinite(loss)):
                continue
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(policy.parameters(), 0.5)
            opt.step()
            losses.append(float(nll.detach()))
    policy.set_training_mode(False)
    return {"agreement_before": round(before, 4), "agreement_after": round(agreement(), 4),
            "nll_last": round(float(np.mean(losses[-10:])), 4) if losses else None, "samples": int(len(X))}


def finetune(store, name: str, settings: dict, folder=None, epochs=None, confirm=False, device="cpu", out=print) -> dict:
    """Behaviour-clone `name` on the recorded duels and save it. default_brain needs confirm=True (clone it instead)."""
    from rl.brains import fresh_model, now_iso

    if not store.exists(name):
        raise ValueError(f"brain '{name}' does not exist")
    if name == PROTECTED and not confirm:
        raise ValueError(f"{PROTECTED} is your main brain: Clone Brain first (Brains) and fine-tune the clone, or confirm")
    cfg = settings.get("demos") or {}
    X, A, files = load_dataset(settings, folder)
    if len(X) < MIN_SAMPLES:
        raise ValueError(f"not enough recorded duels yet ({len(X)} steps in {files} file(s); at least {MIN_SAMPLES} needed): turn on "
                         "Learn From My Duels in 1v1 Match > Server Bot and fight the bot first")
    model = fresh_model(settings, device=device)
    store.load_into(model, name, optimizer=False)  # shape-checked: a brain with another layout raises ValueError
    meta = store.read_meta(name)
    stats = bc_steps(model, X, A, epochs=int(epochs or cfg.get("finetune_epochs", 4)), lr=float(cfg.get("finetune_lr", 1e-4)),
                     kl_coef=float(cfg.get("finetune_kl_coef", 0.5)))
    entry = {"t": now_iso(), "files": files, **stats}
    store.save(model, name, elo=meta.get("elo"), peak_check=False)  # never a new Elo peak; best_peak/ keeps the pre-fine-tune weights
    store.add_meta_entry(name, "finetune_history", entry, 50)
    out(f"[fine-tune] {name}: {stats['samples']} human steps from {files} duel(s); agreement with your moves "
        f"{stats['agreement_before'] * 100:.1f}% -> {stats['agreement_after'] * 100:.1f}%")
    return {"brain": name, **entry}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m rl.demos")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    ft = sub.add_parser("finetune")
    ft.add_argument("brain")
    ft.add_argument("--epochs", type=int, default=None)
    ft.add_argument("--confirm", action="store_true")
    ft.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    settings = load_settings()
    if args.cmd == "list":
        files = list_demos(demo_dir(settings))
        for p in files:
            d = read_json(p, {}) or {}
            print(f"{p.name}: {d.get('player')} vs {d.get('bot')}, {d.get('frames')} steps, {d.get('reason')}")
        print(f"{len(files)} recorded duel(s) in {demo_dir(settings)}")
        return 0
    from rl.brains import ensure_brains

    try:
        res = finetune(ensure_brains(settings), args.brain, settings, epochs=args.epochs, confirm=args.confirm)
    except ValueError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}) if args.json else f"error: {exc}")
        return 2
    if args.json:
        print(json.dumps({"ok": True, **res}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
