"""8-Brain Round-Robin Tournament Bracket (Control Hub > Brains & Skills > Tournament Bracket, POST /api/tournament/start).

Up to 8 participants, any mix of:
    "<brain>"              a saved brain in models/
    "<brain>@best_peak"    that brain's best_peak/ snapshot (read-only)
    "arch:<Archetype>"     a built-in scripted pro archetype (bot/archetypes.js, ids in rl/league.py)
    "standing_dummy" / "random"   the baselines
play every other participant (n (n - 1) / 2 pairings) for `tournament.rounds_per_pair` rounds each (default 2),
deterministically (argmax, no learning, nothing written to any brain) on up to `tournament.arenas`
local arenas at once; an arena that finishes its pairing takes the next one. A scripted archetype plays through Node's
`blue_ctrl` / `red_ctrl` (two archetypes can meet). Every step of every arena that shares a brain is one batched forward pass.

The live leaderboard (HUD `tournament`, GET /api/tournament): Wins, Losses, Draws, Avg Combo, Damage Trade Ratio (dealt /
taken), ranked by wins, then damage trade ratio, then avg combo; rank 1 with at least one win gets the Champion badge.
"""
from __future__ import annotations

import itertools
import sys
import time
from pathlib import Path

import numpy as np

from rl.bridge import BridgeError
from rl.brains import BEST_PEAK, BrainStore, ensure_brains, now_iso
from rl.config import DEFAULT_REACTION_DELAY_TICKS
from rl.gauntlet import ArenaTally
from rl.league import ARCHETYPE_IDS, ARCHETYPE_LABELS
from rl.match import BASELINES, Team, TeamPolicy, _fail, neutral_action, step_teams

MAX_PARTICIPANTS = 8
PEAK_SUFFIX = "@" + BEST_PEAK
DEFAULTS = {"rounds_per_pair": 2, "arenas": 4, "max_participants": MAX_PARTICIPANTS}


def kind_of(spec: str) -> str:
    if spec.startswith("arch:"):
        return "archetype"
    if spec.endswith(PEAK_SUFFIX):
        return "peak"
    if spec in BASELINES:
        return "baseline"
    return "brain"


def label_of(spec: str) -> str:
    if spec.startswith("arch:"):
        return ARCHETYPE_LABELS.get(spec[5:], spec[5:])
    if spec.endswith(PEAK_SUFFIX):
        return f"{spec[: -len(PEAK_SUFFIX)]} (best_peak)"
    return spec


def validate(participants, store) -> list[str]:
    """Clean, de-duplicated participant ids (2-8). Raises ValueError with a plain message."""
    out = []
    for p in participants or []:
        p = str(p or "").strip()
        if p and p not in out:
            out.append(p)
    if not 2 <= len(out) <= MAX_PARTICIPANTS:
        raise ValueError(f"a tournament needs 2-{MAX_PARTICIPANTS} participants ({len(out)} picked)")
    for p in out:
        k = kind_of(p)
        if k == "archetype" and p[5:] not in ARCHETYPE_IDS:
            raise ValueError(f"unknown archetype '{p[5:]}'")
        if k == "peak":
            base = p[: -len(PEAK_SUFFIX)]
            if not (store.path(base) / BEST_PEAK / "weights.pt").is_file():
                raise ValueError(f"brain '{base}' has no best_peak/ snapshot yet")
        if k == "brain" and not store.exists(p):
            raise ValueError(f"brain '{p}' is not in models/")
    return out


def schedule(participants: list[str], rounds_per_pair: int = 2) -> list[dict]:
    """Every pairing once: {a, b, red, blue, rounds}. A scripted archetype always plays Blue against a network (Node drives it
    through blue_ctrl); between two networks or two archetypes, A is Red."""
    out = []
    for a, b in itertools.combinations(participants, 2):
        red, blue = a, b
        if kind_of(a) == "archetype" and kind_of(b) != "archetype":
            red, blue = b, a
        out.append({"a": a, "b": b, "red": red, "blue": blue, "rounds": max(1, int(rounds_per_pair))})
    return out


class Record:
    """One participant's tournament line."""

    def __init__(self, pid: str):
        self.id = pid
        self.wins = self.losses = self.draws = 0
        self.dealt = self.taken = 0.0
        self.chains: list[int] = []

    def add(self, tally: ArenaTally) -> None:
        self.wins += tally.wins
        self.losses += tally.losses
        self.draws += tally.draws
        self.dealt += tally.dealt
        self.taken += tally.taken
        self.chains.extend(tally.chains)

    def row(self) -> dict:
        return {
            "id": self.id, "label": label_of(self.id), "kind": kind_of(self.id),
            "wins": self.wins, "losses": self.losses, "draws": self.draws, "played": self.wins + self.losses + self.draws,
            "avg_combo": round(float(np.mean(self.chains)), 2) if self.chains else 0.0,
            "damage_ratio": None if self.taken <= 0 else round(self.dealt / self.taken, 2),
            "damage_dealt": round(self.dealt, 1), "damage_taken": round(self.taken, 1),
        }


def leaderboard(records: dict) -> list[dict]:
    """Ranked rows: wins, then damage trade ratio (no damage taken = best), then avg combo, then fewer losses."""
    rows = [r.row() for r in records.values()]
    ratio = lambda r: float("inf") if r["damage_ratio"] is None and r["damage_dealt"] > 0 else (r["damage_ratio"] or 0.0)
    rows.sort(key=lambda r: (-r["wins"], -ratio(r), -r["avg_combo"], r["losses"], r["label"]))
    for i, r in enumerate(rows):
        r["rank"] = i + 1
        r["champion"] = i == 0 and r["wins"] > 0
    return rows


class Slot:
    """One arena playing one pairing."""

    def __init__(self, pairing: dict, red, blue, delay: int):
        self.p = pairing
        self.red_pol, self.blue_pol = red, blue  # TeamPolicy or None (archetype)
        self.red_team = Team(red, 1, delay) if red is not None else None
        self.blue_team = Team(blue, 1, delay) if blue is not None else None
        self.red_tally = ArenaTally(pairing["red"], pairing["rounds"])  # from Red's side
        self.blue_tally = ArenaTally(pairing["blue"], pairing["rounds"])  # from Blue's side (winner swapped)

    @property
    def finished(self) -> bool:
        return self.red_tally.finished


def run_tournament(bridge, settings, device, request=None, terminal=None, store_factory=None) -> dict:
    from rl.terminal import Terminal

    request = dict(request or {})
    terminal = terminal or Terminal(read_stdin=False, install_sigint=False)
    cfg = {**DEFAULTS, **(settings.get("tournament") or {})}
    store = (store_factory or ensure_brains)(settings)
    try:
        people = validate(request.get("participants"), store)
    except ValueError as exc:
        return _fail(bridge, f"Tournament: {exc}")
    per = max(1, int(request.get("rounds_per_pair") or cfg["rounds_per_pair"]))
    pairings = schedule(people, per)
    det = {**settings, "inference": {"temperature": 0}}
    policies: dict = {}
    try:
        for p in people:
            k = kind_of(p)
            if k == "archetype":
                policies[p] = None
            elif k == "peak":
                base = p[: -len(PEAK_SUFFIX)]
                pol = TeamPolicy(BEST_PEAK, BrainStore(store.path(base)), device, det)
                pol.name = p
                policies[p] = pol
            else:
                policies[p] = TeamPolicy(p, store, device, det)
    except ValueError as exc:
        return _fail(bridge, f"Tournament: could not load a participant: {exc}")
    n_arenas = max(1, min(int(request.get("arenas") or cfg["arenas"]), len(pairings), 8))
    kit = request.get("kit") or (settings.get("kit") or {}).get("preset")
    hello = {"type": "hello", "mode": "selfplay", "variant": "stand", "n_arenas": n_arenas, "team_size": 1, "eval": True}
    if kit:
        hello["kit"] = kit
    try:
        bridge.request(hello, timeout=900)
    except BridgeError as exc:
        if bridge.is_closed:
            raise
        return _fail(bridge, f"Tournament could not start the arenas: {exc}")
    delay = int(settings.get("reaction_delay_ticks", DEFAULT_REACTION_DELAY_TICKS))
    neutral = neutral_action(settings["env"])
    queue = list(pairings)
    slots: list[Slot | None] = [None] * n_arenas
    records = {p: Record(p) for p in people}
    done_pairs = 0
    started = time.time()

    def take(i):
        nonlocal queue
        if queue:
            pr = queue.pop(0)
            slots[i] = Slot(pr, policies[pr["red"]], policies[pr["blue"]], delay)
        else:
            slots[i] = None

    def progress(state="running") -> dict:
        return {"state": state, "participants": [{"id": p, "label": label_of(p), "kind": kind_of(p)} for p in people],
                "pairings": len(pairings), "done": done_pairs, "rounds_per_pair": per, "arenas": n_arenas,
                "board": leaderboard(records), "live": [None if s is None else {"red": s.p["red"], "blue": s.p["blue"],
                                                                            "score": [s.red_tally.wins, s.red_tally.losses, s.red_tally.draws]}
                                                       for s in slots],
                "seconds": round(time.time() - started, 1), "at": now_iso()}

    for i in range(n_arenas):
        take(i)
    print(f"\nTOURNAMENT: {len(people)} participants, {len(pairings)} pairings x {per} round(s), {n_arenas} arena(s), deterministic.")
    bridge.notify({"type": "hud", "stage": "tournament", "deterministic": True, "tournament": progress()})
    last_hud = 0.0
    paused = False
    try:
        while any(s is not None for s in slots):
            cmds, events = terminal.poll(bridge)
            for ev in events:
                if ev.get("type") == "mode":
                    bridge.notify({"type": "notice", "level": "info", "text": "Tournament stopped before the end."})
                    bridge.notify({"type": "hud", "tournament": progress("stopped")})
                    return ev
            for cmd, _arg, _src in cmds:
                if cmd == "quit":
                    return {"mode": "quit"}
                if cmd in ("pause", "resume"):
                    paused = cmd == "pause"
                    bridge.request({"type": "pause", "value": paused}, timeout=10)
            red = [[list(s.red_team.actions[0]) if s and s.red_team else list(neutral)] for s in slots]
            blue = [[list(s.blue_team.actions[0]) if s and s.blue_team else list(neutral)] for s in slots]
            red_ctrl = [s.p["red"][5:] if s and s.red_team is None else None for s in slots]
            blue_ctrl = [s.p["blue"][5:] if s and s.blue_team is None else None for s in slots]
            msg = {"type": "step_all", "red": red, "blue": blue, "blue_ctrl": blue_ctrl, "red_ctrl": red_ctrl}
            res = bridge.request(msg, timeout=60)["results"]
            res = list(res[:n_arenas]) + [{}] * max(0, n_arenas - len(res))
            teams, bots, halt = [], [], []
            for i, s in enumerate(slots):
                if s is None:
                    continue
                for team, side in ((s.red_team, "red"), (s.blue_team, "blue")):
                    if team is not None:
                        teams.append(team)
                        bots.append(res[i].get(side) or [])
                        halt.append(paused or s.finished)
            if teams:
                step_teams(teams, bots, halt)  # one forward pass per brain over every arena it plays in
            for i, s in enumerate(list(slots)):
                if s is None:
                    continue
                r = res[i]
                rb = (r.get("red") or [{}])[0]
                bb = (r.get("blue") or [{}])[0]
                if r.get("ready") and rb.get("ready") and not s.finished:
                    s.red_tally.tick(rb, bb)
                    s.blue_tally.tick(bb, rb)
                if r.get("done") and r.get("reason") != "parked":
                    w = r.get("winner")
                    s.red_tally.round_end(w)
                    s.blue_tally.round_end({"red": "blue", "blue": "red"}.get(w, w))
                    for t in (s.red_team, s.blue_team):
                        if t is not None:
                            t.reset()
                if s.finished:
                    records[s.p["red"]].add(s.red_tally)
                    records[s.p["blue"]].add(s.blue_tally)
                    done_pairs += 1
                    take(i)
            now = time.time()
            if now - last_hud > 1.0:
                last_hud = now
                prog = progress()
                bridge.notify({"type": "hud", "stage": "tournament", "deterministic": True, "tournament": prog})
                top = prog["board"][0]
                sys.stdout.write(f"\rTOURNAMENT {done_pairs}/{len(pairings)} pairings | leader {top['label']} {top['wins']}-{top['losses']}   ")
                sys.stdout.flush()
    finally:
        try:
            bridge.request({"type": "release_all_inputs"}, timeout=10)
        except Exception:
            pass
    final = progress("done")
    champ = next((r for r in final["board"] if r["champion"]), None)
    text = (f"Tournament finished: {champ['label']} is the Champion ({champ['wins']}-{champ['losses']}-{champ['draws']})"
            if champ else "Tournament finished: no winner (every round was a draw)")
    print(f"\n{text}")
    bridge.notify({"type": "hud", "stage": "tournament", "tournament": final})
    bridge.notify({"type": "notice", "level": "info", "text": text})
    return {"mode": "idle"}
