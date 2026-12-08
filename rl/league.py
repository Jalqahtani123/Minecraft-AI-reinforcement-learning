"""LEARN 6/6 Pro League: Prioritized Fictitious Self-Play (PFSP) over three kinds of opponents.

* ``latest``          the frozen copy of the current policy (plain self-play, ``league.self_play_share`` of the rounds).
* ``ckpt:<id>``       historical checkpoints of this brain (e.g. taken at 2000 / 2500 / 2800 / 3100+ Elo and every
                      ``league.snapshot_every_steps``), kept in ``models/<brain>/league/`` (policy weights only, written
                      atomically; weights.pt, metadata.json, rewards_snapshot.json and frozen_skills/ are never touched).
* ``arch:<Name>``     the 8 scripted pro archetypes of bot/archetypes.js (``league.archetype_share`` of the rounds).

Within the checkpoint and archetype groups an opponent is drawn with probability proportional to ``(1 - win_rate) + 0.05``
(win_rate = the learner's rolling win rate against it, draws count half), so the league keeps feeding the opponents the
brain still loses to. Every opponent has live (last 10 rounds) and rolling (last 50) win-rate telemetry for the dashboard.

Elo: self-play rounds are rated against the learner's own Elo, checkpoint rounds against the checkpoint's frozen Elo, and
archetype rounds are not rated at all (scripted bots have no rating, so beating them can never inflate the ~3,100 Elo).
"""
from __future__ import annotations

import random
import re
import time
from collections import deque
from pathlib import Path

ARCHETYPE_IDS = [
    "Pro_WTap_Rusher",
    "Pro_HitSelect_Baiter",
    "Pro_Crit_JumpReset",
    "Pro_Strafe_Mixup",
    "Pro_Shield_Axe_Breaker",
    "Pro_Aggro_Punisher",
    "Pro_Utility_Duelist",
    "Pro_Adaptive_Hybrid",
]
ARCHETYPE_LABELS = {
    "Pro_WTap_Rusher": "W-Tap Rusher",
    "Pro_HitSelect_Baiter": "Hit-Select Baiter",
    "Pro_Crit_JumpReset": "Crit & Jump-Reset",
    "Pro_Strafe_Mixup": "Strafe Mix-up",
    "Pro_Shield_Axe_Breaker": "Shield & Axe Breaker",
    "Pro_Aggro_Punisher": "Aggro Punisher",
    "Pro_Utility_Duelist": "Utility Duelist",
    "Pro_Adaptive_Hybrid": "Adaptive Hybrid",
}
MIX_STAGES = ("parallel_selfplay", "team_selfplay")  # League Mix: every self-play stage
LAST_GOOD_ID = "last_good"  # the anti-forgetting checkpoint joins the pool as ckpt:last_good while League Mix is on
# League Mix: at least this share of the arenas spar against the neural milestones (last_good + league checkpoints) instead of
# the frozen latest copy, and every neural opponent of a mixed league plays with a random 0-MIX_LATENCY_MS reaction latency.
MIX_CHECKPOINT_SHARE = 0.35
MIX_LATENCY_MS = 60
DEFAULTS = {
    "enabled": True,
    "mix": False,
    "stages": ["team_selfplay"],
    "self_play_share": 0.35,
    "archetype_share": 0.35,
    "snapshot_every_steps": 204800,
    "max_snapshots": 6,
    "snapshot_elos": [2000, 2500, 2800, 3100],
    "prior_games": 5,
}
LIVE_N = 10
ROLLING_N = 50
FLOOR = 0.05  # every opponent keeps a small chance, even one the brain always beats
LEAGUE_DIR = "league"
INDEX = "index.json"
OUTCOME = {"win": 1.0, "draw": 0.5, "loss": 0.0}


def arch_key(name: str) -> str:
    return f"arch:{name}"


def ckpt_key(cid: str) -> str:
    return f"ckpt:{cid}"


class Member:
    __slots__ = ("key", "kind", "label", "elo", "live", "rolling", "games", "wins", "losses", "draws")

    def __init__(self, key: str, kind: str, label: str, elo: float | None = None):
        self.key, self.kind, self.label, self.elo = key, kind, label, elo
        self.live: deque = deque(maxlen=LIVE_N)
        self.rolling: deque = deque(maxlen=ROLLING_N)
        self.games = self.wins = self.losses = self.draws = 0

    def win_rate(self, prior_games: int = 0):
        """Rolling win rate; with fewer than `prior_games` rounds it is pulled toward 0.5 (an unknown opponent is a coin flip)."""
        n = len(self.rolling)
        if n == 0:
            return None if not prior_games else 0.5
        s = sum(self.rolling)
        if n < prior_games:
            s += 0.5 * (prior_games - n)
            n = prior_games
        return s / n

    def stats(self) -> dict:
        return {"rolling": list(self.rolling), "games": self.games, "wins": self.wins, "losses": self.losses, "draws": self.draws}

    def load(self, d: dict) -> None:
        for v in (d.get("rolling") or [])[-ROLLING_N:]:
            if v in (0, 0.5, 1, 0.0, 1.0):
                self.rolling.append(float(v))
        self.live.extend(list(self.rolling)[-LIVE_N:])
        for k in ("games", "wins", "losses", "draws"):
            setattr(self, k, max(0, int(d.get(k, 0) or 0)))


class League:
    def __init__(self, cfg: dict | None = None, archetypes=ARCHETYPE_IDS, rng: random.Random | None = None):
        self.cfg = {**DEFAULTS, **(cfg or {})}
        self.rng = rng or random.Random()
        self.members: dict[str, Member] = {"latest": Member("latest", "self", "Self-play (latest)")}
        for a in archetypes:
            self.members[arch_key(a)] = Member(arch_key(a), "archetype", ARCHETYPE_LABELS.get(a, a))
        self.facing: dict[str, int] = {}

    # ---- membership ---------------------------------------------------------------------------
    def add_checkpoint(self, cid: str, elo: float, label: str | None = None) -> Member:
        key = ckpt_key(cid)
        m = self.members.get(key)
        if m is None:
            m = self.members[key] = Member(key, "checkpoint", label or f"Checkpoint {round(elo)} Elo", float(elo))
        return m

    def remove_checkpoint(self, cid: str) -> None:
        self.members.pop(ckpt_key(cid), None)

    def of_kind(self, kind: str) -> list[Member]:
        return [m for m in self.members.values() if m.kind == kind]

    # ---- PFSP -----------------------------------------------------------------------------------
    def weight(self, m: Member) -> float:
        wr = m.win_rate(int(self.cfg["prior_games"]))
        return (1.0 - (0.5 if wr is None else wr)) + FLOOR

    def _draw(self, group: list[Member]) -> str:
        weights = [self.weight(m) for m in group]
        return self.rng.choices(group, weights=weights, k=1)[0].key

    def shares(self) -> tuple[float, float, float]:
        """(self-play, archetype, checkpoint) shares of the rounds. League Mix raises the checkpoint share to at least
        MIX_CHECKPOINT_SHARE (taken from self-play first), so >= 35 % of the arenas spar against neural milestones."""
        sp, ap = float(self.cfg["self_play_share"]), float(self.cfg["archetype_share"])
        cp = max(0.0, 1.0 - sp - ap)
        if self.cfg.get("mix") and cp < MIX_CHECKPOINT_SHARE:
            cp = MIX_CHECKPOINT_SHARE
            sp = max(0.0, 1.0 - ap - cp)
            ap = 1.0 - sp - cp
        return sp, ap, cp

    def pick(self) -> str:
        """The opponent of one arena's next round."""
        r = self.rng.random()
        sp, ap, _cp = self.shares()
        archs, ckpts = self.of_kind("archetype"), self.of_kind("checkpoint")
        if r < sp:
            return "latest"
        if r < sp + ap and archs:
            return self._draw(archs)
        if ckpts:
            return self._draw(ckpts)
        return self._draw(archs) if archs and r < sp + ap else "latest"

    def assign(self, n_arenas: int) -> list[str]:
        out = [self.pick() for _ in range(int(n_arenas))]
        self.set_facing(out)
        return out

    def set_facing(self, assignment) -> None:
        self.facing = {}
        for k in assignment:
            self.facing[k] = self.facing.get(k, 0) + 1

    def latency_ticks(self, key: str) -> int:
        """Reaction latency (whole ticks) of a neural opponent for its next round: 0-MIX_LATENCY_MS drawn at random while League
        Mix is on (a draw of d ms becomes floor(d / 50) ticks plus one more with probability (d mod 50) / 50, so 0-60 ms
        about 29 ms on average, at most one tick), 0 otherwise and for the scripted archetypes (their controllers run in Node)."""
        if not self.cfg.get("mix") or key.startswith("arch:"):
            return 0
        ms = self.rng.uniform(0.0, float(MIX_LATENCY_MS))
        ticks = int(ms // 50)
        return min(1, ticks + (1 if self.rng.random() < (ms % 50) / 50.0 else 0))  # the env holds an opponent at most one tick

    def record(self, key: str, outcome: str) -> None:
        """One finished round against `key`, from the learner's side: 'win', 'loss' or 'draw' (timeout / stalemate)."""
        m = self.members.get(key)
        if m is None or outcome not in OUTCOME:
            return
        v = OUTCOME[outcome]
        m.live.append(v)
        m.rolling.append(v)
        m.games += 1
        m.wins += outcome == "win"
        m.losses += outcome == "loss"
        m.draws += outcome == "draw"

    def rating(self, key: str, own_elo: float):
        """Opponent rating for the learner's Elo update, or None for an unrated (scripted) opponent."""
        m = self.members.get(key)
        if m is None or m.kind == "self":
            return float(own_elo)
        if m.kind == "checkpoint":
            return float(m.elo)
        return None

    # ---- dashboard / persistence ------------------------------------------------------------------
    def table(self) -> list[dict]:
        groups = {"archetype": self.of_kind("archetype"), "checkpoint": self.of_kind("checkpoint")}
        totals = {k: sum(self.weight(m) for m in v) or 1.0 for k, v in groups.items()}
        sp, ap, cp = self.shares()
        share = {"archetype": ap, "checkpoint": cp}
        if not groups["checkpoint"]:
            share["checkpoint"] = 0.0
        rows = []
        for m in self.members.values():
            pct = lambda q: None if not q else round(100.0 * sum(q) / len(q), 1)
            if m.kind == "self":
                p = sp + (0.0 if groups["checkpoint"] else cp)
            else:
                p = share[m.kind] * self.weight(m) / totals[m.kind]
            rows.append({"id": m.key, "kind": m.kind, "label": m.label, "elo": None if m.elo is None else round(m.elo),
                         "games": m.games, "wins": m.wins, "losses": m.losses, "draws": m.draws,
                         "live_win_pct": pct(m.live), "win_pct": pct(m.rolling), "pick_pct": round(100.0 * p, 1),
                         "arenas": self.facing.get(m.key, 0)})
        return rows

    def export_stats(self) -> dict:
        return {k: m.stats() for k, m in self.members.items() if m.games}

    def import_stats(self, data: dict) -> None:
        for k, d in (data or {}).items():
            if k in self.members and isinstance(d, dict):
                self.members[k].load(d)


def active_for(settings: dict, stage: str, pinned: bool = False) -> bool:
    """The league runs in the configured self-play stages (LEARN 6/6 by default) unless a sparring brain is pinned."""
    cfg = {**DEFAULTS, **(settings.get("league") or {})}
    if pinned:
        return False
    if cfg.get("mix"):  # League Mix (training bar toggle): the league runs in every self-play stage, not only LEARN 6/6
        return stage in MIX_STAGES or stage in set(cfg.get("stages") or [])
    return bool(cfg.get("enabled")) and stage in set(cfg.get("stages") or [])


class Snapshots:
    """Historical policy checkpoints of one brain in models/<brain>/league/ (<id>.pt + index.json).

    Only this folder is ever written: each file goes through the brain store's atomic temp-file + fsync + rename, and
    index.json through write_json_atomic. Pruning (above `max_snapshots`) removes the checkpoint closest in Elo to another
    one, never the newest, so the pool keeps its Elo spread. A brain that has not been saved yet keeps its pool in RAM."""

    def __init__(self, store, brain: str):
        self.store, self.brain = store, brain

    @property
    def dir(self) -> Path:
        return self.store.path(self.brain) / LEAGUE_DIR

    def _on_disk(self) -> bool:
        return self.store.exists(self.brain)

    def index(self) -> dict:
        from rl.config import read_json

        data = read_json(self.dir / INDEX, None) if self._on_disk() else None
        if not isinstance(data, dict):
            data = {}
        snaps = [s for s in data.get("snapshots") or [] if isinstance(s, dict) and re.match(r"^[A-Za-z0-9_-]{1,64}$", str(s.get("id", "")))]
        return {"snapshots": snaps, "stats": data.get("stats") if isinstance(data.get("stats"), dict) else {}}

    def _write_index(self, data: dict) -> None:
        from rl.config import write_json_atomic

        self.dir.mkdir(parents=True, exist_ok=True)
        write_json_atomic(self.dir / INDEX, data)

    def list(self) -> list[dict]:
        return [s for s in self.index()["snapshots"] if (self.dir / f"{s['id']}.pt").is_file()]

    def add(self, policy_state: dict, elo: float, steps: int, max_n: int = 6, tag: str = "periodic") -> tuple[dict, list[str]]:
        """Save a checkpoint; returns (its entry, ids pruned)."""
        cid = f"elo{int(round(elo))}_s{int(steps)}"
        entry = {"id": cid, "elo": round(float(elo), 1), "steps": int(steps), "tag": tag,
                 "created": time.strftime("%Y-%m-%dT%H:%M:%S")}
        if not self._on_disk():
            return entry, []
        cpu = {k: v.detach().to("cpu", copy=True) for k, v in policy_state.items()}
        self.store._write_weights_payload({"format": 1, "league_checkpoint": True, "policy_state_dict": cpu,
                                           "elo": entry["elo"], "num_timesteps": entry["steps"]}, self.dir / f"{cid}.pt")
        idx = self.index()
        snaps = [s for s in idx["snapshots"] if s["id"] != cid] + [entry]
        pruned = []
        while len(snaps) > max(1, int(max_n)):
            victim = prune_choice(snaps)
            snaps = [s for s in snaps if s["id"] != victim]
            pruned.append(victim)
        idx["snapshots"] = snaps
        self._write_index(idx)
        for vid in pruned:
            (self.dir / f"{vid}.pt").unlink(missing_ok=True)
        return entry, pruned

    def load(self, cid: str) -> dict:
        import torch

        data = torch.load(self.dir / f"{cid}.pt", map_location="cpu", weights_only=True)
        if not isinstance(data, dict) or "policy_state_dict" not in data:
            raise ValueError(f"league checkpoint {cid} is not a policy file")
        return data["policy_state_dict"]

    def load_last_good(self):
        """(policy state dict, elo) of models/<brain>/last_good/weights.pt (read only), or None when the brain has none yet."""
        import torch

        from rl.config import read_json

        folder = self.store.path(self.brain) / LAST_GOOD_ID
        if not self._on_disk() or not (folder / "weights.pt").is_file():
            return None
        data = torch.load(folder / "weights.pt", map_location="cpu", weights_only=True)
        if not isinstance(data, dict) or "policy_state_dict" not in data:
            return None
        meta = read_json(folder / "metadata.json", None) or {}
        return data["policy_state_dict"], meta.get("elo")

    def save_stats(self, stats: dict) -> None:
        if not self._on_disk() or not self.dir.is_dir():
            return
        idx = self.index()
        idx["stats"] = stats
        self._write_index(idx)


def prune_choice(snaps: list[dict]) -> str:
    """The checkpoint to drop: the one whose Elo is nearest to another checkpoint's (oldest on a tie), never the newest."""
    if len(snaps) < 2:
        return snaps[0]["id"]
    candidates = snaps[:-1]
    best, best_gap = None, None
    for s in candidates:
        gap = min(abs(float(s["elo"]) - float(o["elo"])) for o in snaps if o is not s)
        if best_gap is None or gap < best_gap:
            best, best_gap = s, gap
    return best["id"]


def due_milestones(prev_elo: float, elo: float, milestones, have) -> list[int]:
    """Elo milestones crossed upward since the last check that have no checkpoint within 50 Elo yet."""
    out = []
    for m in milestones or []:
        if prev_elo < m <= elo and not any(abs(float(h) - m) < 50 for h in have):
            out.append(int(m))
    return out
