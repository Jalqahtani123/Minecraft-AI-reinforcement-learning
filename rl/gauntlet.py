"""50-Match Pro Gauntlet: a deterministic exam of one brain against the scripted pro archetypes (bot/archetypes.js).

    Control Hub > Brains & Skills (or Telemetry) > Run 50-Match Pro Gauntlet   ->   POST /api/gauntlet/start
    -> {"mode": "gauntlet", "brain": ""}  (runner: rl.match.run_match dispatches here)

One local arena per archetype (gauntlet.archetypes, default Pro_WTap_Rusher, Pro_HitSelect_Baiter, Pro_Crit_JumpReset,
Pro_Strafe_Mixup, Pro_Shield_Axe_Breaker), gauntlet.matches_per_archetype (10) rounds each, all in parallel. The brain plays
Red with argmax actions (inference only: no rollout buffer, no weight change, no Elo change); Blue is the archetype.

Scorecard: tier F / D / C / B / A / S / S+, overall win %, win % per archetype, average combo length, max combo streak, falling
crit rate % (falling crits / landed hits), damage dealt / taken ratio, cooldown accuracy % (swings at >= 0.90 charge) and
shield-break conversion % (shield stuns followed by a landed hit within 1.5 s). The card is added to the brain's
metadata.json `gauntlet_history` (newest last, at most 20; every other key and weights.pt untouched).

Stability benchmark (request `benchmark: true`, scheduled by rl/stability.py every 125,000 training steps): the same exam with
the 5 core archetypes x stability.matches_per_archetype (6) = 30 matches and the archetypes seeded (hello `seed`). Its card goes
to metadata.json `benchmark_history` instead, and rl/stability.py apply_benchmark either makes the weights the new
models/<brain>/last_good/ or rolls weights.pt back to it (learning rate x 0.75). Training then resumes.
"""
from __future__ import annotations

import sys
import time

import numpy as np

from rl.bridge import BridgeError
from rl.brains import ensure_brains, now_iso
from rl.config import DEFAULT_REACTION_DELAY_TICKS
from rl.match import Team, TeamPolicy, _fail, step_teams

DEFAULT_ARCHETYPES = ["Pro_WTap_Rusher", "Pro_HitSelect_Baiter", "Pro_Crit_JumpReset", "Pro_Strafe_Mixup", "Pro_Shield_Axe_Breaker"]
TIERS = [(92.0, "S+"), (80.0, "S"), (65.0, "A"), (50.0, "B"), (35.0, "C"), (20.0, "D"), (0.0, "F")]
SHIELD_FOLLOW_TICKS = 30  # 1.5 s at 20 ticks/s
CHARGE_OK = 0.90


def tier_for(win_pct: float, cooldown_pct: float | None = None) -> str:
    """Overall win % -> tier. S+ also needs cooldown discipline (>= 90 % of swings at >= 0.90 charge)."""
    for floor, tier in TIERS:
        if win_pct >= floor:
            if tier == "S+" and cooldown_pct is not None and cooldown_pct < 90.0:
                return "S"
            return tier
    return "F"


class ArenaTally:
    """Per-arena KPI counters for the learner (Red) side of one archetype's rounds."""

    def __init__(self, archetype: str, target: int):
        self.archetype, self.target = archetype, int(target)
        self.wins = self.losses = self.draws = 0
        self.hits = self.falling = self.swings = self.charged = self.early = 0
        self.dealt = self.taken = 0.0
        self.chains: list[int] = []
        self.chain = 0
        self.max_combo = 0
        self.stuns = self.converted = 0
        self.open_stun = None  # ticks left to convert the last shield stun

    @property
    def played(self) -> int:
        return self.wins + self.losses + self.draws

    @property
    def finished(self) -> bool:
        return self.played >= self.target

    def _close_chain(self) -> None:
        if self.chain:
            self.chains.append(self.chain)
        self.chain = 0

    def tick(self, red: dict, blue: dict) -> None:
        ev = red.get("events") or {}
        bev = blue.get("events") or {}
        if ev.get("swing"):
            self.swings += 1
            ch = ev.get("charge")
            if (ch >= CHARGE_OK) if ch is not None else not ev.get("early_swing"):
                self.charged += 1
            if ev.get("early_swing"):
                self.early += 1
        if self.open_stun is not None:
            self.open_stun -= 1
            if ev.get("hit"):
                self.converted += 1
                self.open_stun = None
            elif self.open_stun <= 0:
                self.open_stun = None
        if ev.get("shield_disable"):
            self.stuns += 1
            self.open_stun = SHIELD_FOLLOW_TICKS
        if ev.get("hit"):
            self.hits += 1
            self.falling += 1 if ev.get("falling_crit") else 0
            combo = int(ev.get("combo") or 1)
            if combo <= 1:
                self._close_chain()
            self.chain = max(self.chain + 1, combo)
            self.max_combo = max(self.max_combo, self.chain)
        if float(ev.get("damage_taken") or 0) > 0:
            self._close_chain()
        self.taken += float(ev.get("damage_taken") or 0)
        self.dealt += float(bev.get("damage_taken") or 0)

    def round_end(self, winner) -> None:
        self._close_chain()
        self.open_stun = None
        if self.finished:
            return
        if winner == "red":
            self.wins += 1
        elif winner == "blue":
            self.losses += 1
        else:
            self.draws += 1


def scorecard(brain: str, tallies: list[ArenaTally], meta: dict | None = None, kit: str | None = None, seconds: float = 0.0) -> dict:
    """The gauntlet result card (also what metadata.json gauntlet_history stores)."""
    pct = lambda a, b: None if not b else round(100.0 * a / b, 1)
    played = sum(t.played for t in tallies)
    wins = sum(t.wins for t in tallies)
    hits = sum(t.hits for t in tallies)
    swings = sum(t.swings for t in tallies)
    chains = [c for t in tallies for c in t.chains]
    taken = sum(t.taken for t in tallies)
    dealt = sum(t.dealt for t in tallies)
    stuns = sum(t.stuns for t in tallies)
    win_pct = pct(wins, played) or 0.0
    cooldown = pct(sum(t.charged for t in tallies), swings)
    meta = meta or {}
    return {
        "at": now_iso(),
        "brain": brain,
        "elo": meta.get("elo"),
        "steps": meta.get("total_steps"),
        "kit": kit,
        "deterministic": True,
        "matches": played,
        "tier": tier_for(win_pct, cooldown),
        "win_pct": win_pct,
        "wins": wins,
        "losses": sum(t.losses for t in tallies),
        "draws": sum(t.draws for t in tallies),
        "per_archetype": {t.archetype: {"played": t.played, "wins": t.wins, "losses": t.losses, "draws": t.draws,
                                        "win_pct": pct(t.wins, t.played)} for t in tallies},
        "avg_combo": round(float(np.mean(chains)), 2) if chains else 0.0,
        "max_combo": max((t.max_combo for t in tallies), default=0),
        "falling_crit_pct": pct(sum(t.falling for t in tallies), hits),
        "damage_ratio": None if taken <= 0 else round(dealt / taken, 2),
        "damage_dealt": round(dealt, 1),
        "damage_taken": round(taken, 1),
        "cooldown_accuracy_pct": cooldown,
        "early_swing_pct": pct(sum(t.early for t in tallies), swings),
        "draw_pct": pct(sum(t.draws for t in tallies), played),
        "shield_break_conversion_pct": pct(sum(t.converted for t in tallies), stuns),
        "seconds": round(seconds, 1),
    }


def _progress(tallies, brain, started, card=None, state="running") -> dict:
    total = sum(t.target for t in tallies)
    done = sum(min(t.played, t.target) for t in tallies)
    return {"state": state, "brain": brain, "done": done, "total": total, "elapsed_s": round(time.time() - started, 1),
            "rows": [{"archetype": t.archetype, "played": t.played, "target": t.target, "wins": t.wins, "losses": t.losses,
                      "draws": t.draws} for t in tallies],
            "card": card}


def run_gauntlet(bridge, settings, device, request=None, terminal=None, store_factory=None) -> dict:
    from rl.terminal import Terminal

    request = dict(request or {})
    terminal = terminal or Terminal(read_stdin=False, install_sigint=False)
    cfg = settings.get("gauntlet") or {}
    pick = request.get("archetypes") or cfg.get("archetypes") or DEFAULT_ARCHETYPES
    archetypes = [a for a in pick if isinstance(a, str)] or list(DEFAULT_ARCHETYPES)
    auto = bool(request.get("auto"))  # the scheduled 15-Match gauntlet of LEARN 6/6: training resumes afterwards
    bench = bool(request.get("benchmark"))  # the anti-forgetting stability benchmark (rl/stability.py): last_good or rollback
    seed = int(request.get("seed") or 0) if bench else None
    resume = request.get("resume") if auto and isinstance(request.get("resume"), dict) else None
    after = resume or {"mode": "idle"}

    def bail(text: str) -> dict:
        _fail(bridge, text)
        return after  # a scheduled gauntlet that cannot run never stops training
    per = max(1, int(request.get("matches_per_archetype") or cfg.get("matches_per_archetype") or 10))
    store = (store_factory or ensure_brains)(settings)
    brain = str(request.get("brain") or "").strip() or store.selection().get("active") or ""
    if not store.exists(brain):
        return bail(f"Pro Gauntlet: brain '{brain or '(none)'}' has no saved weights in models/ - train it first.")
    try:
        policy = TeamPolicy(brain, store, device, {**settings, "inference": {"temperature": 0}})  # pure argmax: a fair, repeatable exam
    except ValueError as exc:
        return bail(f"Pro Gauntlet: could not load '{brain}': {exc}")
    kit = request.get("kit") or cfg.get("kit") or (settings.get("kit") or {}).get("preset")
    n = len(archetypes)
    hello = {"type": "hello", "mode": "selfplay", "variant": "stand", "n_arenas": n, "team_size": 1, "eval": True}
    if bench:
        hello["seed"] = seed  # the archetypes' random choices repeat: a fixed-seed benchmark
    if kit:
        hello["kit"] = kit
    try:
        bridge.request(hello, timeout=900)
    except BridgeError as exc:
        if bridge.is_closed:
            raise
        return bail(f"Pro Gauntlet could not start the arenas: {exc}")
    delay = int(settings.get("reaction_delay_ticks", DEFAULT_REACTION_DELAY_TICKS))
    teams = [Team(policy, 1, delay) for _ in range(n)]
    tallies = [ArenaTally(a, per) for a in archetypes]
    started = time.time()
    meta = store.read_meta(brain)
    title = (f"{per * n}-MATCH STABILITY BENCHMARK (seed {seed})" if bench
             else f"{per * n}-MATCH PRO GAUNTLET{' (scheduled)' if auto else ''}")
    print(f"\n{title}: {brain} (Elo {meta.get('elo', '--')}) vs {', '.join(archetypes)} - {per} rounds each, "
          "deterministic, inference only.")
    bridge.notify({"type": "hud", "stage": "gauntlet", "deterministic": True, "gauntlet": _progress(tallies, brain, started)})
    last_hud = 0.0
    paused = False
    try:
        while not all(t.finished for t in tallies):
            cmds, events = terminal.poll(bridge)
            for ev in events:
                if ev.get("type") == "mode":
                    bridge.notify({"type": "notice", "level": "info", "text": "Pro Gauntlet stopped before the end: nothing was saved."})
                    return ev
            for cmd, _arg, _src in cmds:
                if cmd == "quit":
                    return {"mode": "quit"}
                if cmd in ("pause", "resume"):
                    paused = cmd == "pause"
                    bridge.request({"type": "pause", "value": paused}, timeout=10)
            # a finished arena keeps standing (Team.step below gives it neutral actions) until the slowest archetype is done
            msg = {"type": "step_all", "red": [t.actions for t in teams], "blue": [[list(policy.neutral)] for _ in teams],
                   "blue_ctrl": archetypes}
            res = bridge.request(msg, timeout=60)["results"]
            res = list(res[:n]) + [{}] * max(0, n - len(res))
            # every arena's observation in one batched forward pass (5 arenas, one brain)
            step_teams(teams, [r.get("red") or [] for r in res], [paused or t.finished for t in tallies])
            for i, r in enumerate(res):
                rb = (r.get("red") or [{}])[0]
                bb = (r.get("blue") or [{}])[0]
                if r.get("ready") and rb.get("ready") and not tallies[i].finished:
                    tallies[i].tick(rb, bb)
                if r.get("done") and r.get("reason") != "parked":
                    tallies[i].round_end(r.get("winner"))
                    teams[i].reset()
            now = time.time()
            if now - last_hud > 1.0:
                last_hud = now
                prog = _progress(tallies, brain, started)
                bridge.notify({"type": "hud", "stage": "gauntlet", "deterministic": True, "gauntlet": prog})
                sys.stdout.write(f"\rGAUNTLET {prog['done']}/{prog['total']} | " +
                                 " ".join(f"{t.archetype[4:]} {t.wins}-{t.losses}-{t.draws}" for t in tallies) + "   ")
                sys.stdout.flush()
    finally:
        try:
            bridge.request({"type": "release_all_inputs"}, timeout=10)
        except Exception:
            pass
    card = scorecard(brain, tallies, meta, kit, time.time() - started)
    if bench:
        return _finish_benchmark(bridge, store, brain, card, seed, settings, tallies, started, after)
    if auto:
        card["auto"] = True
    try:
        store.record_gauntlet(brain, card)
        saved = f"saved to models/{brain}/metadata.json gauntlet_history"
    except Exception as exc:  # the result is still shown; the brain's files are never at risk
        saved = f"not saved ({exc})"
    text = (f"Pro Gauntlet {brain}: tier {card['tier']}, {card['win_pct']:.0f}% wins ({card['wins']}-{card['losses']}-{card['draws']}), "
            f"cooldown accuracy {card['cooldown_accuracy_pct'] if card['cooldown_accuracy_pct'] is not None else '--'}% ({saved})")
    print(f"\n{text}")
    bridge.notify({"type": "hud", "stage": "gauntlet", "gauntlet": _progress(tallies, brain, started, card, "done")})
    bridge.notify({"type": "notice", "level": "info", "text": text + (" - training resumes" if resume else "")})
    return after


def _finish_benchmark(bridge, store, brain, card, seed, settings, tallies, started, after) -> dict:
    """Stability benchmark: last_good promotion or rollback (rl/stability.py), reported to the HUD, the terminal and the Coach."""
    from rl.stability import apply_benchmark, hud_state

    card.update({"benchmark": True, "seed": seed})
    try:
        verdict = apply_benchmark(store, brain, card, settings)
    except Exception as exc:  # the brain's files stay as they were; training resumes
        text = f"Stability benchmark {brain}: not applied ({exc})"
        print(f"\n{text}")
        bridge.notify({"type": "notice", "level": "error", "text": text})
        return after
    m = verdict["metrics"]
    if verdict["action"] == "rollback":
        text = (f"Stability rollback {brain}: {', '.join(verdict['reasons'])} - weights and optimizer restored from last_good "
                f"({verdict.get('restored_steps') or 0:,} steps), learning rate x{verdict['lr_scale']:.3f} = {verdict['lr']:.2e}")
        level = "warn"
    else:
        text = (f"Stability benchmark {brain}: {m['win_pct']:.0f}% wins, composite {m['composite']:.3f} - "
                f"{'first last_good saved' if verdict.get('first') else 'new last_good'}")
        level = "info"
    print(f"\n{text}")
    meta = store.read_meta(brain) if store.exists(brain) else {}
    bridge.notify({"type": "hud", "stage": "gauntlet", "gauntlet": _progress(tallies, brain, started, card, "done"),
                   "stability": hud_state(meta, {"verdict": verdict["action"], "reasons": verdict["reasons"]})})
    bridge.notify({"type": "notice", "level": level, "text": text + (" - training resumes" if after.get("mode") != "idle" else "")})
    return after
