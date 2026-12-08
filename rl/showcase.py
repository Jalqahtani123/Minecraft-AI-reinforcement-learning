"""Python half of the end-to-end showcase test (scripts/e2e_showcase_test.js, `npm run test:showcase`).

    python -m rl.showcase categories --settings <settings.json> --rewards <rewards.json>
    python -m rl.showcase ppo [--steps 2048] [--arenas 8]   (npm run test:showcase; the defaults are 256 steps on 4 arenas)
    python -m rl.showcase throughput [--arenas 1,20,60] [--steps 60]
    python -m rl.showcase screen [--frames 120]          (MCPVP_FAKE_SCREEN=1 on Linux / macOS: no key or mouse is sent)

Each prints ONE JSON line: {"checks": [{"name", "ok", "detail"}], ...measurements}. Everything is written to a temp folder (a
throw-away models/ store for the PPO run): the repository's models/, config/ and the external vault are never touched. The
contract is the shipped one (config/settings.default.json): 43 fields x 4 frames = 172 inputs, heads [3,3,2,2,2,9,7,2,10],
pi / vf [256, 256].
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
CONTRACT = {"obs_dim": 43, "frame_stack": 4, "action_dims": [3, 3, 2, 2, 2, 9, 7, 2, 10], "net_arch": [256, 256]}


def shipped_settings() -> dict:
    """The shipped defaults (never your local settings.json): the showcase measures the product as it ships."""
    return json.loads((ROOT / "config" / "settings.default.json").read_text(encoding="utf-8"))


def check(out: list, name: str, ok, detail="") -> bool:
    out.append({"name": name, "ok": bool(ok), "detail": str(detail)[:300]})
    return bool(ok)


class FakeBridge:
    """Stands in for the bot server's step_all: n arenas, one learner bot each, 43-field observations, a few hits, a round end
    every ~40 steps (alternating winners)."""

    def __init__(self, n: int, seed: int = 0):
        self.n, self.t, self.rng = n, 0, np.random.default_rng(seed)

    def request(self, msg, timeout=0):
        self.t += 1
        res = []
        for i in range(self.n):
            done = msg.get("type") == "step_all" and (self.t + i) % 40 == 0
            obs = np.clip(self.rng.normal(0, 0.4, 43), -1, 1).round(4).tolist()
            ev = {"swing": bool(self.rng.random() < 0.3)}
            ev["hit"] = ev["swing"] and bool(self.rng.random() < 0.6)
            bot = {"obs": obs, "events": ev, "ready": True, "done": done}
            res.append({"ready": True, "done": done, "winner": ("red" if (self.t // 40) % 2 else "blue") if done else None,
                        "reason": "win" if done else None, "red": [dict(bot)], "blue": [dict(bot, events={})]})
        return {"type": "results", "results": res}


def make_env(settings: dict, n: int, seed: int = 0):
    from stable_baselines3.common.vec_env import VecFrameStack

    from rl.env import ArenaVecEnv
    from rl.stats import TrainingStats

    stats = TrainingStats(n, elo_start=1000.0)
    venv = ArenaVecEnv(FakeBridge(n, seed), settings, n, 1, stats)
    return VecFrameStack(venv, n_stack=int(settings["env"]["frame_stack"])), stats


# ---- categories: frozen reward categories pay 0 ------------------------------------------------------------------------
def run_categories(settings_file: str, rewards_file: str) -> dict:
    from rl.rewards import EVENT_REWARD, RewardCalculator
    from rl.skills import REWARD_CATEGORIES, SkillSet

    out: list = []
    calc = RewardCalculator(rewards_file)
    calc.skills = SkillSet(settings_file=Path(settings_file))
    events = [{flag: True} for flag in EVENT_REWARD] + [{"hit": True, "combo": 4}, {"damage_taken": 3.0},
                                                         {"angle_deg": 120, "dist": 3.0}, {"angle_deg": 5, "dist": 8.0}]
    paid = {json.dumps(ev): calc.compute(ev, 0) for ev in events}
    for _ in range(int(calc.values["stall_grace_s"] / 0.05) + 5):  # past the passive-stall grace window
        paid["stall"] = calc.compute({"angle_deg": 5, "dist": 8.0}, 1)
    keys = {k for v in REWARD_CATEGORIES.values() for k in v}
    blocked = calc.skills.blocked_by_category
    check(out, "every category frozen in settings.json", blocked == keys, f"{len(blocked)}/{len(keys)} reward keys blocked")
    nonzero = {k: v for k, v in paid.items() if v != 0.0}
    check(out, "every reward event evaluates to 0", not nonzero, nonzero or f"{len(paid)} events, total 0.0")
    check(out, "saved slider weights are kept", calc.values["kill_win"] != 0.0, f"kill_win weight {calc.values['kill_win']}")
    return {"checks": out, "events": len(paid), "blocked_keys": len(blocked)}


# ---- ppo: a real short PPO run, then promote / rollback with LR x0.75 -----------------------------------------------------
def run_ppo(steps: int = 256, arenas: int = 4) -> dict:
    import torch

    from rl.brains import WEIGHTS, BrainStore, fresh_model
    from rl.device import apply_runtime
    from rl.stability import apply_benchmark, lr_for, min_ent_coef, training_cfg
    from rl.train import Session, _fresh_model

    out: list = []
    settings = shipped_settings()
    applied = apply_runtime(settings, torch)
    check(out, "torch runtime (rl.cpu_threads, matmul precision)", applied["cpu_threads"], applied)
    env_cfg, t = settings["env"], settings["training"]
    check(out, "contract in the shipped settings", [env_cfg["obs_dim"], env_cfg["frame_stack"], env_cfg["action_dims"], t["net_arch"]]
          == [CONTRACT["obs_dim"], CONTRACT["frame_stack"], CONTRACT["action_dims"], CONTRACT["net_arch"]], "43 x 4, 9 heads, [256, 256]")
    t.update(n_steps=max(16, steps // arenas // 2), batch_size=64, n_epochs=2)
    env, stats = make_env(settings, arenas)
    model, batch = _fresh_model(env, settings, arenas, "cpu")
    check(out, "observation 172 inputs", tuple(model.observation_space.shape) == (172,), model.observation_space.shape)
    heads = [int(x) for x in model.action_space.nvec]
    check(out, "MultiDiscrete heads", heads == CONTRACT["action_dims"], heads)
    t0 = time.perf_counter()
    model.learn(total_timesteps=steps)
    secs = time.perf_counter() - t0
    check(out, f"PPO learned {model.num_timesteps} steps", model.num_timesteps >= steps, f"{secs:.1f} s, {model.num_timesteps / secs:.0f} steps/s")
    params = [p for p in model.policy.parameters()]
    check(out, "weights stay finite", all(bool(torch.isfinite(p).all()) for p in params), f"{sum(p.numel() for p in params):,} parameters")
    check(out, "stats recorded the rounds", stats.errors == 0 and stats.swing_count > 0, f"hit % {stats.hit_pct:.1f}, errors {stats.errors}")

    # entropy floor: even a 3,300 Elo brain keeps rl.min_ent_coef
    probe = SimpleNamespace(ent_coef=0.01, num_timesteps=0, learning_rate=3e-4, lr_schedule=None)
    Session.anneal_entropy(SimpleNamespace(settings=settings, model=probe, stats=SimpleNamespace(elo=3300.0)))
    check(out, "entropy never below rl.min_ent_coef", probe.ent_coef >= min_ent_coef(settings) == 0.008, f"ent_coef {probe.ent_coef}")

    with tempfile.TemporaryDirectory() as tmp:
        store = BrainStore(Path(tmp) / "models")
        store.dir.mkdir(parents=True)
        model.num_timesteps = 125_000
        store.save(model, name="showcase", elo=1500.0)
        good = {k: v.clone() for k, v in model.policy.state_dict().items()}

        def card(win, at):
            return {"win_pct": win, "matches": 30, "wins": int(win * 0.3), "draws": 0, "damage_dealt": 50.0, "damage_taken": 50.0,
                    "cooldown_accuracy_pct": 90.0, "early_swing_pct": 2.0, "steps": at, "elo": 1500.0, "tier": "B", "seed": 1234}

        v1 = apply_benchmark(store, "showcase", card(60, 125_000), settings)
        check(out, "benchmark 1 promotes to last_good/", v1["action"] == "promote" and store.read_last_good("showcase"), v1["reasons"])
        drift = fresh_model(settings, seed=99)
        drift.num_timesteps = 250_000
        store.save(drift, name="showcase", elo=1700.0)
        v2 = apply_benchmark(store, "showcase", card(30, 250_000), settings)
        check(out, "a regression rolls back", v2["action"] == "rollback", v2["reasons"])
        check(out, "LR x0.75 after the rollback", math.isclose(v2["lr_scale"], 0.75)
              and math.isclose(v2["lr"], lr_for(250_000, training_cfg(settings), 0.75)), f"lr_scale {v2['lr_scale']}, lr {v2['lr']:.2e}")
        data = store.read_weights("showcase")
        same = all(torch.equal(data["policy_state_dict"][k], v) for k, v in good.items())
        check(out, "last_good weights restored", same, f"{len(good)} tensors")
        meta = store.read_meta("showcase")
        sig = meta.get("shape_signature") or {}
        check(out, "saved shape signature = contract", list(sig.get("obs_shape") or []) == [172] and list(sig.get("action_dims") or []) == CONTRACT["action_dims"]
              and (sig.get("net_arch") or {}).get("pi") == CONTRACT["net_arch"], {k: sig.get(k) for k in ("obs_shape", "action_dims", "net_arch")})
        files = [p.name for p in store.dir.rglob("*")]
        check(out, "no .zip / .tmp in the models store", not [f for f in files if f.endswith((".zip", ".tmp"))], f"{len(files)} files")
        check(out, "weights.pt loads on the CPU", (store.path("showcase") / WEIGHTS).is_file()
              and torch.load(store.path("showcase") / WEIGHTS, map_location="cpu", weights_only=True) is not None)
    env.close()
    return {"checks": out, "ppo_steps": int(model.num_timesteps), "ppo_seconds": round(secs, 2), "batch": batch}


# ---- throughput: the Python side of 1-60 arenas (fake bridge) -------------------------------------------------------------
def run_throughput(arenas=(1, 20, 60), steps: int = 60) -> dict:
    import torch

    from rl.brains import fresh_model
    from rl.device import apply_runtime
    from rl.inference import InferenceEngine

    out: list = []
    settings = shipped_settings()
    apply_runtime(settings, torch)
    policy = fresh_model(settings, seed=0).policy
    engine = InferenceEngine(policy, compile=False)
    rows = {}
    for n in arenas:
        env, stats = make_env(settings, n, seed=n)
        obs = env.reset()
        t0 = time.perf_counter()
        for _ in range(steps):
            act = engine.act(obs, temperature=1.0)
            env.step_async(act)
            obs, _, _, _ = env.step_wait()
        secs = time.perf_counter() - t0
        rows[n] = round(n * steps / secs)
        env.close()
        check(out, f"{n} arena(s): env + policy loop", obs.shape == (n, 172) and stats.errors == 0, f"{rows[n]} learner steps/s")
    check(out, "one pre-allocated inference buffer (powers of two)", engine.allocations <= len(arenas), f"{engine.allocations} allocations")
    return {"checks": out, "steps_per_s": rows}


# ---- screen: Screen Control dry run at 120 FPS ---------------------------------------------------------------------------
W, H = 854, 480


def _frame(x: float, top: float = 150, h: float = 200) -> np.ndarray:
    """Sky + grass with a Steve-like figure centred at x (BGR)."""
    f = np.zeros((H, W, 3), np.uint8)
    f[: H // 2] = (235, 206, 135)
    f[H // 2:] = (60, 150, 70)
    u = h / 32.0

    def box(x0, y0, x1, y1, color):
        f[int(y0):int(y1), int(x0):int(x1)] = color
    box(x - 4 * u, top, x + 4 * u, top + 8 * u, (130, 160, 210))
    box(x - 4 * u, top + 8 * u, x + 4 * u, top + 20 * u, (200, 90, 30))
    box(x - 8 * u, top + 8 * u, x - 4 * u, top + 20 * u, (130, 160, 210))
    box(x + 4 * u, top + 8 * u, x + 8 * u, top + 20 * u, (130, 160, 210))
    box(x - 4 * u, top + 20 * u, x + 4 * u, top + 32 * u, (120, 40, 60))
    return f


def run_screen(frames: int = 120) -> dict:
    from rl.overlay import overlay_frame, overlay_scene
    from rl.play import screen_step, screen_subticks
    from rl.screen_control import make_screen_controller
    from rl.screen_vision import OBS_DIM, ListSource, title_matches

    out: list = []
    check(out, "MCPVP_FAKE_SCREEN=1 dry run (no input is sent)", os.name == "nt" or os.environ.get("MCPVP_FAKE_SCREEN"))
    settings = shipped_settings()
    check(out, "screen.fps ships at 120", settings["screen"]["fps"] == 120, settings["screen"]["fps"])
    shots = [_frame(W / 2 + 60 * math.sin(i / 9.0)) for i in range(frames)]
    ctl = make_screen_controller(settings, active=True, source=ListSource(shots))
    check(out, "120 FPS capture -> 6 mouse sub-ticks per 20 Hz step", ctl.fps == 120 and ctl.subticks == 6, f"fps {ctl.fps}, subticks {ctl.subticks}")
    for _ in range(5):  # warm-up: capture thread start, first allocations
        screen_step(ctl)
    seen_rows, t0 = [], time.perf_counter()
    for _ in range(frames // 2):
        row, seen, _ = screen_step(ctl)
        if seen:
            seen_rows.append(row)
    vision_s = time.perf_counter() - t0
    vision_fps = (frames // 2) / vision_s
    check(out, "detector keeps up with 120 FPS", vision_fps >= 120, f"{vision_fps:.0f} frames/s processed")
    info = ctl.pipeline.info()
    check(out, "target locked", info.get("target_found"), {k: info.get(k) for k in ("target_found", "target_fps", "capture", "tracking")})
    check(out, "pipeline reports target_fps 120 and Kalman tracking", info.get("target_fps") == 120 and info.get("tracking") == "kalman")
    row = seen_rows[-1] if seen_rows else None
    filled = int(np.count_nonzero(np.asarray(row))) if row is not None else 0
    check(out, "observation has all 43 fields, finite", row is not None and len(row) == OBS_DIM == 43 and bool(np.isfinite(row).all()),
          f"{filled}/43 non-zero")
    sub = screen_subticks(ctl, time.monotonic(), sleep=lambda s: None)
    check(out, "sub-ticks feed newly captured frames", sub >= 0, f"{sub} frames between two steps")
    titles = {"Minecraft 1.21.11": True, "Minecraft* 1.21.11 - Singleplayer": True, "Minecraft": True,
              "Minecraft Launcher": False, "Minecraft Wiki - Google Chrome": False, "minecraft pvp tips - YouTube - Firefox": False,
              "Minecraft Dungeons": False}
    wrong = {t: want for t, want in titles.items() if title_matches(t) != want}
    check(out, "window title rejection (launcher, browsers, other games)", not wrong, wrong or f"{len(titles)} titles")
    hud = overlay_frame(ctl, "showcase_brain", 1500.0)
    prims = overlay_scene(hud, W, H)
    kinds = sorted({p[0] for p in prims})
    check(out, "full-client overlay scene", prims and "text" in kinds, f"{len(prims)} primitives: {kinds}")
    broken = overlay_frame(SimpleNamespace(), None, None)
    check(out, "overlay is fail-safe", isinstance(broken, dict), sorted(broken)[:6])
    ctl.release()
    return {"checks": out, "vision_fps": round(vision_fps), "observations": len(seen_rows)}


def main(argv=None) -> None:
    p = argparse.ArgumentParser(prog="python -m rl.showcase")
    p.add_argument("cmd", choices=["categories", "ppo", "throughput", "screen"])
    p.add_argument("--settings")
    p.add_argument("--rewards")
    p.add_argument("--steps", type=int)
    p.add_argument("--arenas")
    p.add_argument("--frames", type=int, default=120)
    a = p.parse_args(argv)
    t0 = time.perf_counter()
    try:
        if a.cmd == "categories":
            res = run_categories(a.settings, a.rewards)
        elif a.cmd == "ppo":
            res = run_ppo(a.steps or 256, int(a.arenas or 4))
        elif a.cmd == "throughput":
            res = run_throughput(tuple(int(x) for x in (a.arenas or "1,20,60").split(",")), a.steps or 60)
        else:
            res = run_screen(a.frames)
    except Exception as exc:  # report, never hang the Node runner
        import traceback

        res = {"checks": [{"name": f"{a.cmd} crashed", "ok": False, "detail": f"{type(exc).__name__}: {exc}"}],
               "trace": traceback.format_exc()[-1500:]}
    res["seconds"] = round(time.perf_counter() - t0, 2)
    print(json.dumps(res))
    sys.exit(0 if all(c["ok"] for c in res["checks"]) else 1)


if __name__ == "__main__":
    main()
