"""1v1 Match (no training): a Red team brain fights a Blue team brain. STRICT INFERENCE ONLY.

Each team runs its own policy: a brain folder in models/ (loaded read-only) or a built-in baseline (`standing_dummy` stands
still, `random` presses random buttons). Actions are deterministic. Nothing here trains, fills a rollout buffer, updates Elo,
or writes to disk: the brains' weights.pt / metadata.json are only read, and no curriculum stage (LEARN 1/6) is involved.

Where it runs (the dashboard's server target):
  target "local"  - Localhost Only: one arena on the local PaperMC (127.0.0.1:25565, started on demand); join it to watch.
  target "server" - Connect to Server: the Red and Blue bots join host:port directly; no local PaperMC is started.
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True  # zero disk writes in a match

import time

import numpy as np

from rl.xray import XrayStreamer
from rl.bridge import BridgeError
from rl.brains import build_inference_model, ensure_brains
from rl.delay import FrameStacker, ObsDelay

BASELINES = ("standing_dummy", "random")
SIDES = ("red", "blue")


def neutral_action(env_cfg) -> list[int]:
    neutral = [0] * len(env_cfg["action_dims"])
    neutral[5] = env_cfg["yaw_bins_deg"].index(0)
    neutral[6] = env_cfg["pitch_bins_deg"].index(0)
    return neutral


class TeamPolicy:
    """One team's policy (read-only). `name` is a brain folder in models/ or a baseline."""

    def __init__(self, name: str, store, device, settings: dict, rng=None):
        env = settings["env"]
        self.name = name
        self.obs_dim = int(env["obs_dim"])
        self.action_dims = [int(d) for d in env["action_dims"]]
        self.neutral = neutral_action(env)
        self.rng = rng or np.random.default_rng()
        self.temperature = float(((settings.get("inference") or {}).get("temperature", 0.0)) or 0.0)  # 0 = argmax
        self.policy = None
        self.meta: dict = {}
        self.n_stack = 1
        if name in BASELINES:
            return
        from rl.inference import configure

        configure(settings)  # inference.compile: optional torch.compile fast path (silent eager fallback)
        model = build_inference_model(store, name, device, settings["training"]["net_arch"])  # ValueError on a bad brain
        model.rollout_buffer = None  # no experience can ever be stored
        self.policy = model.policy
        self.policy.set_training_mode(False)
        for p in self.policy.parameters():
            p.requires_grad_(False)
        flat = int(model.observation_space.shape[0])
        if flat % self.obs_dim:
            raise ValueError(f"brain '{name}' was trained with a different observation layout ({flat} inputs, this build uses {self.obs_dim} per tick)")
        self.n_stack = flat // self.obs_dim
        self.meta = store.read_meta(name)

    @property
    def kind(self) -> str:
        return "baseline" if self.policy is None else "brain"

    @property
    def elo(self):
        return self.meta.get("elo")

    def act(self, stacked: np.ndarray) -> np.ndarray:
        """stacked: [k, obs_dim * n_stack] -> [k, n_heads] (deterministic for brains)."""
        k = len(stacked)
        if self.name == "standing_dummy":
            return np.tile(np.asarray(self.neutral, dtype=np.int64), (k, 1))
        if self.name == "random":
            return np.stack([self.rng.integers(0, d, size=k) for d in self.action_dims], axis=1).astype(np.int64)
        from rl.inference import act

        return np.asarray(act(self.policy, stacked, True, self.temperature), dtype=np.int64).reshape(k, -1)


def resolve_brains(request: dict, settings: dict, store) -> dict:
    """{'red': name, 'blue': name}: "" means the active brain; a name that is neither a brain nor a baseline is an error."""
    saved = settings.get("match", {})
    out = {}
    for side in SIDES:
        name = str(request.get(f"{side}_brain", saved.get(f"{side}_brain", "")) or "").strip()
        if not name:
            name = store.selection().get("active") or ""
        if name not in BASELINES and not store.exists(name):
            raise ValueError(f"{side.capitalize()} Team Brain '{name or '(none)'}' is not in models/ - train a brain first or pick a baseline "
                             f"({', '.join(BASELINES)})")
        out[side] = name
    return out


class Team:
    """Observation history (frame stack + reaction delay) for the k bots of one side."""

    def __init__(self, policy: TeamPolicy, k: int, delay_ticks: int):
        self.policy = policy
        self.k = k
        self.stacker = FrameStacker(k, policy.obs_dim, policy.n_stack)
        self.delay = ObsDelay(k, policy.obs_dim, delay_ticks)
        self.was_ready = np.zeros(k, dtype=bool)
        self.actions = [list(policy.neutral) for _ in range(k)]
        self.side = "red"
        self.xray = None  # rl.xray.XrayStreamer (Brain X-Ray of this side's first bot), set by run_match

    def reset(self) -> None:
        self.was_ready[:] = False

    def prepare(self, bots: list, paused: bool):
        """Push this step's observations; returns (stacked [k, obs * n_stack], ready mask, wants an action)."""
        obs = np.zeros((self.k, self.policy.obs_dim), dtype=np.float32)
        ready = np.zeros(self.k, dtype=bool)
        for i, b in enumerate(bots[: self.k]):
            ready[i] = bool(b.get("ready"))
            if ready[i]:
                obs[i] = b["obs"]
        fresh = np.nonzero(ready & ~self.was_ready)[0]
        if fresh.size:
            self.delay.reset_rows(fresh, obs[fresh])
            self.stacker.reset_rows(fresh)
        stacked = self.stacker.push(self.delay.push(obs))
        self.was_ready = ready
        return stacked, ready, bool(ready.any() and not paused)

    def apply(self, acts, ready) -> None:
        for i in range(self.k):
            self.actions[i] = [int(x) for x in acts[i]] if acts is not None and ready[i] else list(self.policy.neutral)

    def step(self, bots: list, paused: bool) -> None:
        stacked, ready, want = self.prepare(bots, paused)
        self.apply(self.policy.act(stacked) if want else None, ready)
        if want and self.xray is not None and self.policy.policy is not None and ready[0]:
            self.xray.push(self.policy.policy, {self.side: stacked[0]}, 0, self.policy.name)


def step_teams(teams: list, bots: list, paused: list) -> int:
    """Batched step inference for several teams (the Pro Gauntlet's arenas): the stacked observations of every team that
    shares a policy go through ONE forward pass as a single contiguous float32 batch on the brain's device, instead of one
    call per arena. Returns the number of forward passes made."""
    prepared = [t.prepare(b, p) for t, b, p in zip(teams, bots, paused)]
    groups: dict = {}
    for i, (t, (_stacked, _ready, want)) in enumerate(zip(teams, prepared)):
        if want:
            groups.setdefault(id(t.policy), []).append(i)
    acts: dict = {}
    for rows in groups.values():
        policy = teams[rows[0]].policy
        batch = np.ascontiguousarray(np.concatenate([prepared[i][0] for i in rows]), dtype=np.float32)
        out = np.asarray(policy.act(batch))
        at = 0
        for i in rows:
            k = teams[i].k
            acts[i] = out[at:at + k]
            at += k
    for i, (t, (_stacked, ready, _want)) in enumerate(zip(teams, prepared)):
        t.apply(acts.get(i), ready)
    return len(groups)


def hud_match(teams: dict, score: dict, target: str, where: str, size: int) -> dict:
    return {"target": target, "where": where, "team_size": size, "deterministic": True, "training": False,
            "score": dict(score),
            **{side: {"brain": t.policy.name, "kind": t.policy.kind, "elo": t.policy.elo} for side, t in teams.items()}}


def match_delay_ticks(request: dict, settings: dict) -> int:
    """Reaction delay of a 1v1 Match: native tick responsiveness (0 ticks) unless explicitly overridden, by the request's
    ``reaction_delay_ticks`` or ``match.reaction_delay_ticks`` in config/settings.json (0-3). The training delay
    (top-level ``reaction_delay_ticks``, 1) is a training-time robustness margin and does not apply here."""
    for source in (request or {}, (settings or {}).get("match") or {}):
        value = source.get("reaction_delay_ticks")
        if value is None or value == "":
            continue
        try:
            return max(0, min(3, int(value)))
        except (TypeError, ValueError):
            continue
    return 0


def run_match(bridge, settings, device, request=None, terminal=None, store_factory=None) -> dict:
    """Mode request {"mode": "match", "target": "local"|"server", "host", "port", "team_size", "red_brain", "blue_brain", "kit"}
    (or {"mode": "gauntlet", "brain"}: the 50-Match Pro Gauntlet, rl/gauntlet.py)."""
    from rl.terminal import Terminal

    request = dict(request or {})
    if request.get("mode") == "gauntlet":
        from rl.gauntlet import run_gauntlet

        return run_gauntlet(bridge, settings, device, request, terminal, store_factory)
    if request.get("mode") == "tournament":
        from rl.tournament import run_tournament

        return run_tournament(bridge, settings, device, request, terminal, store_factory)
    terminal = terminal or Terminal(read_stdin=False, install_sigint=False)
    saved = settings.get("match", {})
    target = request.get("target") or saved.get("target") or "local"
    size = max(1, int(request.get("team_size") or saved.get("team_size") or 1))
    host = str(request.get("host") or saved.get("host") or "")
    port = int(request.get("port") or saved.get("port") or 25565)
    if target == "server" and not host:
        return _fail(bridge, "Connect to Server needs a Server Host / IP. Back to the menu.")
    store = (store_factory or ensure_brains)(settings)
    try:
        names = resolve_brains(request, settings, store)
        policies = {side: TeamPolicy(names[side], store, device, settings) for side in SIDES}
    except ValueError as exc:
        return _fail(bridge, f"Could not start the match: {exc}")
    where = f"{host}:{port}" if target == "server" else "localhost 127.0.0.1:25565"
    hello = {"type": "hello", "mode": "match", "target": target, "host": host, "port": port, "team_size": size, "n_arenas": 1}
    if request.get("kit"):
        hello["kit"] = request["kit"]
    try:
        ack = bridge.request(hello, timeout=900)
    except BridgeError as exc:
        if bridge.is_closed:
            raise
        return _fail(bridge, f"Could not start the match on {where}: {exc}. Back to the menu.")
    size = int(ack.get("team_size") or size)
    delay_ticks = match_delay_ticks(request, settings)
    teams = {side: Team(policies[side], size, delay_ticks) for side in SIDES}
    for side, team in teams.items():  # Brain X-Ray: the critic + action heads of each side's first bot (4 Hz per side)
        team.side = side
        team.xray = XrayStreamer(bridge)
    score = {"red": 0, "blue": 0, "draws": 0}
    print(f"1v1 MATCH (no training, deterministic, inference only) on {where}: {size}v{size} | "
          f"Red: {names['red']} (Elo {policies['red'].elo or '--'}) vs Blue: {names['blue']} (Elo {policies['blue'].elo or '--'}). "
          "Nothing is learned or saved.")
    paused = False
    last_hud = 0.0
    try:
        while True:
            cmds, events = terminal.poll(bridge)
            for ev in events:
                if ev.get("type") == "mode":
                    sys.stdout.write("\n")
                    return ev
            for cmd, _arg, _src in cmds:
                if cmd == "quit":
                    return {"mode": "quit"}
                if cmd in ("pause", "resume"):
                    paused = cmd == "pause"
                    bridge.request({"type": "pause", "value": paused}, timeout=10)
                elif cmd == "save":
                    print("\n[save] a match is inference-only and never writes to disk")
            res = bridge.request({"type": "step_all", "red": [teams["red"].actions], "blue": [teams["blue"].actions]}, timeout=30)["results"]
            r = res[0] if res else {}
            for side in SIDES:
                teams[side].step(r.get(side) or [], paused)
            if r.get("score"):  # Connect to Server: deaths counted by the bot server
                score.update(red=int(r["score"].get("red", 0)), blue=int(r["score"].get("blue", 0)))
            if r.get("done"):  # Localhost Only: the arena referee decided a round
                key = r.get("winner") if r.get("winner") in SIDES else "draws"
                score[key] += 1
                for t in teams.values():
                    t.reset()
            now = time.time()
            if now - last_hud > 1.0 or r.get("done"):
                last_hud = now
                bridge.notify({"type": "hud", "stage": "match", "deterministic": True, "paused": paused,
                               "match": hud_match(teams, score, target, where, size)})
                sys.stdout.write(f"\rMATCH {size}v{size} on {where} | Red {names['red']} {score['red']} : {score['blue']} "
                                 f"Blue {names['blue']} | draws {score['draws']} | inference only   ")
                sys.stdout.flush()
    finally:
        try:
            bridge.notify({"type": "hud", "match": None})
        except Exception:
            pass


def _fail(bridge, text: str) -> dict:
    print(f"\n{text}")
    bridge.notify({"type": "notice", "level": "error", "text": text})
    return {"mode": "idle"}
