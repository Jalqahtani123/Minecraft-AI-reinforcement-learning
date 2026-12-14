"""Training entry point (PPO on the Intel Arc iGPU via torch.xpu, float32).

    python -m rl.train --arenas 8                    # auto-curriculum, 8 parallel 1v1 arenas
    python -m rl.train --arenas 4 --team-size 2      # 4 arenas of 2v2 (8 learner bots per tick)
    python -m rl.train --mode mannequin --variant jump
    python -m rl.train --mode selfplay --arenas 20

Every learner bot of every arena is stepped in ONE batched request per 50 ms tick and the policy
runs on a single [total_bots, obs] tensor. Type commands while it trains (save, pause, duel, kit,
team, watch, status, quit) or use the dashboard at http://<LAN-IP>:3001. Ctrl+C saves
the active models/<brain>/ folder and exits cleanly; a second Ctrl+C forces the exit.
"""
from __future__ import annotations

import argparse
import time

import numpy as np
import torch

from rl.frozen import FrozenGuard, GuardedPPO, MaskedRolloutBuffer
from stable_baselines3.common.callbacks import BaseCallback
from stable_baselines3.common.vec_env import VecFrameStack

from rl.bridge import BridgeError
from rl.brains import clean_name, ensure_brains, read_json
from rl.config import CONFIG_DIR, DEFAULT_REACTION_DELAY_TICKS, ROOT, load_settings
from rl.curriculum import STAGE_NODE, WARMUP_HIT_PCT, WARMUP_STAGE, Curriculum, resolve_stage, team_size_for, warmup_done
from rl.dashboard import Dashboard
from rl.drills import DrillRun
from rl.xray import XrayStreamer
from rl.device import device_label, get_device, hud_info, memory_info, move_model, select_device
from rl.env import ArenaVecEnv
from rl.league import LAST_GOOD_ID, League, Snapshots, active_for, ckpt_key, due_milestones, prune_choice
from rl.netinfo import dashboard_banner
from rl.opponent import OpponentPool
from rl.scaling import pick_batch_size, player_slots_needed, server_max_players, validate_arenas, validate_team_size
from rl.stability import (STAGE_CTRL, benchmark_due, cfg_of, entropy_with_floor, hud_state, lr_for, min_ent_coef,
                          sparring_plan, training_cfg, warmup_phase)
from rl.stats import TrainingStats
from rl.terminal import HELP, Terminal

MANNEQUIN_STAGE = {"stand": "standing_dummy", "strafe": "strafing_dummy", "jump": "jump_dummy"}


GATE_DRILLS = ("aim_click", "range_spacing")  # drills that force the attack head and rely on the Smart Swing Gate to time the click


class Session:
    """Mutable training state shared by the callback, the duel loop and command handling."""

    def __init__(self, bridge, settings, venv, top, stats, cur, n, team, node, variant, stage, fixed, ckpts, terminal):
        self.bridge, self.settings, self.venv, self.top = bridge, settings, venv, top
        self.stats, self.cur, self.n, self.team = stats, cur, n, team
        self.node_mode, self.variant, self.stage, self.fixed = node, variant, stage, fixed
        self.ckpts, self.terminal = ckpts, terminal
        self.loaded_name = ckpts.selection()["active"]  # the brain folder this model is saved to
        self.kit = settings["kit"]["preset"]
        self.drills = DrillRun(None, settings["env"])  # (apply_drills at start loads settings["drills"]) micro-skill drills + action-head locks (rl/drills.py)
        self.kit_before_drill = None
        self.model = None
        self.pool = None
        self.league = None  # Pro League (PFSP over self-play, checkpoints and the 8 pro archetypes) in LEARN 6/6
        self.snaps = None
        self.league_last_snap = 0
        self.league_prev_elo = None
        self.paused = False
        self.warmed = False  # LEARN 1/6: the sparring partner has been replaced by neural self-play (survives restarts)
        self.deterministic = False
        self.next_request = None
        self.dash = None
        self.max_steps = None  # optional: stop after this many env steps
        self.gpu = None  # "Intel(R) Arc(TM) 140V GPU (xpu)", "CPU", ... for the dashboard badge
        self.device = "cpu"
        self.episodes_base = 0  # rounds played by the loaded brain before this session (metadata.json "episodes")
        self.pending_settings = False
        self.pending_device = None  # (compute_device, custom_device) from the dashboard, applied between rollouts
        self.hw = None  # ResolvedDevice of the last dashboard switch
        self.auto_gauntlet_at = None  # next step count for the scheduled 15-Match Pro Gauntlet (gauntlet.auto_interval_steps)
        # anti-forgetting / PPO stability (rl/stability.py)
        self.lr_scale = 1.0  # learning-rate scale after rollbacks (metadata.json stability.lr_scale)
        self.benchmark_at = None  # next step count for the fixed-seed stability benchmark
        self.last_benchmark_steps = None  # steps of the brain's newest benchmark_history entry (the schedule survives restarts)
        self.blend = None  # {"from": previous stage, "at": steps} after a curriculum promotion (20 % blending, fading out)
        self.spar_counts = {"pinned": 0, "blended": 0, "arenas": 0}
        self._stab_meta = ({}, 0.0)

    # ---- stage / opponents ---------------------------------------------------------------------
    def apply_stage(self, node_mode, variant, stage) -> None:
        self.bridge.request(
            {"type": "hello", "mode": node_mode, "variant": variant, "n_arenas": self.n,
             "team_size": self.team, "kit": self.kit},
            timeout=900,
        )
        self.node_mode, self.variant, self.stage = node_mode, variant, stage
        self.venv.mode = stage
        self.venv.selfplay = node_mode == "selfplay"
        if self.venv.selfplay:
            if self.pool.latest_sd is None:
                self.pool.refresh(self.model.policy)
            self.stats.set_opponent_rating(self.stats.elo)
        else:
            self.stats.set_opponent_rating(self.settings["elo"]["opponent_ratings"].get(stage, 700))
        self.stats.reset_results()
        print(f"\n[stage] {stage} ({node_mode}/{variant}) on {self.n} arena(s) of {self.team}v{self.team}")
        self.setup_league()
        self.apply_sparring(announce=True)

    def apply_sparring(self, announce: bool = False) -> None:
        """Pinned pro sparring (>= 25 % of the arenas, every stage but the LEARN 1/6 warm-up spar phase, a fixed mannequin run
        and the Pro League, whose PFSP already mixes the pros in) and the fading 20 % blend of the previous stage's opponent."""
        if self.drills.running:  # a drill's opponent is exactly the one it names: no pinned pros, no blended previous stage
            self.blend = None
            self.venv.set_sparring([None] * self.n)
            self.spar_counts = {"pinned": 0, "blended": 0, "arenas": self.n}
            return
        c = cfg_of(self.settings)
        steps = int(self.model.num_timesteps) if self.model is not None else 0
        blend = self.blend if isinstance(self.blend, dict) else None
        prev = STAGE_CTRL.get(blend.get("from")) if blend else None
        if prev is not None and prev == STAGE_CTRL.get(self.stage) and self.node_mode != "selfplay":
            prev = None  # the same opponent as now: nothing to blend
        elapsed = steps - int(blend.get("at", steps)) if blend else None
        plan = sparring_plan(self.n, c, warmup=self.fixed or warmup_phase(self), league=self.league is not None,
                             blend_ctrl=prev, blend_elapsed=elapsed)
        if blend and (elapsed is None or elapsed >= int(c["blend_steps"])):
            self.blend = None  # the previous stage has faded out
        self.venv.set_sparring(plan)
        counts = {"pinned": sum(1 for x in plan if isinstance(x, str) and x.startswith("Pro_")),
                  "blended": sum(1 for x in plan if x is not None and not str(x).startswith("Pro_")), "arenas": self.n}
        if announce or counts != self.spar_counts:
            if counts["pinned"] or counts["blended"]:
                print(f"\n[sparring] {counts['pinned']} pinned pro arena(s), {counts['blended']} blended {blend['from'] if blend else ''} "
                      f"arena(s) of {self.n} (unrated)")
        self.spar_counts = counts

    def apply_lr(self) -> float:
        """Cosine LR decay (training.learning_rate -> training.lr_end) x the rollback scale, never below training.min_lr."""
        lr = lr_for(int(self.model.num_timesteps), training_cfg(self.settings), self.lr_scale)
        self.model.learning_rate = lr
        self.model.lr_schedule = lambda _progress, _lr=lr: _lr  # SB3 reads it in train() -> _update_learning_rate
        return lr

    def benchmark_request(self, steps: int) -> dict | None:
        return benchmark_due(self, steps)

    def stability_info(self) -> dict:
        """info.stability for the dashboard (metadata.json is re-read at most every 15 s)."""
        meta, at = self._stab_meta
        if time.time() - at > 15.0:
            try:
                meta = self.ckpts.read_meta(self.loaded_name) if self.ckpts.exists(self.loaded_name) else {}
            except Exception:
                meta = {}
            self._stab_meta = (meta, time.time())
        t = training_cfg(self.settings)
        live = {"lr": float(self.model.learning_rate) if self.model is not None else None, "lr_scale": self.lr_scale,
                "target_kl": getattr(self.model, "target_kl", None), "ent_coef": float(getattr(self.model, "ent_coef", 0.0) or 0.0),
                "min_ent_coef": min_ent_coef(self.settings), "lr_end": t["lr_end"], "min_lr": t["min_lr"],
                "next_benchmark_at": self.benchmark_at, "sparring": dict(self.spar_counts)}
        return hud_state(meta, live)

    def anneal_entropy(self) -> None:
        """training.ent_anneal: the entropy bonus follows the brain's Elo (training.ent_schedule), applied between rollouts.
        It never drops below rl.min_ent_coef (0.008): a strong brain keeps exploring enough not to collapse onto one line."""
        t = self.settings["training"]
        if self.model is None:
            return
        base = ent_coef_for(float(self.stats.elo), t.get("ent_schedule"), t["ent_coef"]) if t.get("ent_anneal", False) else t["ent_coef"]
        want = round(entropy_with_floor(base, min_ent_coef(self.settings)), 5)
        if abs(float(self.model.ent_coef) - want) > 1e-6:
            if abs(float(self.model.ent_coef) - want) >= 0.0005:
                print(f"\n[ppo] entropy bonus {float(self.model.ent_coef):.4f} -> {want:.4f} (Elo {self.stats.elo:.0f})")
            self.model.ent_coef = want

    # ---- Pro League (rl/league.py) ------------------------------------------------------------------
    def league_cfg(self) -> dict:
        from rl.league import DEFAULTS

        return {**DEFAULTS, **(self.settings.get("league") or {})}

    def setup_league(self) -> None:
        """On in the league stages (LEARN 6/6) of self-play without a pinned sparring brain; off everywhere else."""
        pinned = bool(self.pool is not None and self.pool.pinned_sd is not None)
        on = self.venv.selfplay and self.pool is not None and active_for(self.settings, self.stage, pinned)
        if not on:
            if self.league is not None:
                self.close_league()
            return
        created = self.league is None
        if created:
            self.league = League(self.league_cfg())
            self.snaps = Snapshots(self.ckpts, self.loaded_name)
            loaded = 0
            for snap in self.snaps.list():
                try:
                    self.pool.add_net(ckpt_key(snap["id"]), self.snaps.load(snap["id"]))
                    self.league.add_checkpoint(snap["id"], snap["elo"])
                    loaded += 1
                except Exception as exc:  # an unreadable checkpoint is skipped, never deleted
                    print(f"[league] checkpoint {snap['id']} skipped: {exc}")
            self.league.import_stats(self.snaps.index()["stats"])
            self.league_last_snap = int(self.model.num_timesteps)
            self.league_prev_elo = float(self.stats.elo)
            if not loaded:
                self.league_snapshot("start")
            n_arch = len(self.league.of_kind("archetype"))
            print(f"[league] Pro League on: self-play, {len(self.league.of_kind('checkpoint'))} checkpoint(s), {n_arch} pro archetypes (PFSP)")
        self.sync_last_good()
        if created:  # (a settings reload only syncs last_good: the arenas keep their running opponents)
            self.venv.set_league(self.league)

    def sync_last_good(self) -> None:
        """League Mix: the brain's anti-forgetting last_good checkpoint is one more opponent of the league (read only); off again
        when League Mix is turned off. Its weights are never written here."""
        if self.league is None or self.snaps is None:
            return
        self.league.cfg["mix"] = bool(self.league_cfg().get("mix"))  # neural share + latency variation follow the toggle live
        key = ckpt_key(LAST_GOOD_ID)
        have = key in self.league.members
        if bool(self.league_cfg().get("mix")) and not have:
            try:
                got = self.snaps.load_last_good()
                if got is not None:
                    sd, elo = got
                    self.pool.add_net(key, sd)
                    self.league.add_checkpoint(LAST_GOOD_ID, float(elo if elo is not None else self.stats.elo))
                    print("[league] League Mix: last_good joins the arena opponents")
            except Exception as exc:  # an unreadable checkpoint is skipped, never deleted
                print(f"[league] last_good skipped: {exc}")
        elif have and not self.league_cfg().get("mix"):
            self.league.remove_checkpoint(LAST_GOOD_ID)
            self.pool.drop_net(key)
            self.venv.arena_opp = [self.league.pick() if k == key else k for k in self.venv.arena_opp]

    def close_league(self) -> None:
        self.save_league_stats()
        for m in self.league.of_kind("checkpoint"):
            self.pool.drop_net(m.key)
        self.league = None
        self.snaps = None
        self.venv.set_league(None)

    def save_league_stats(self) -> None:
        if self.league is None or self.snaps is None:
            return
        try:
            self.snaps.save_stats(self.league.export_stats())
        except Exception as exc:
            print(f"\n[league] could not save the league table: {exc}")

    def league_snapshot(self, tag: str = "periodic") -> None:
        """A new historical checkpoint of the live policy (models/<brain>/league/ only; the brain's own files are untouched)."""
        if self.league is None or self.snaps is None:
            return
        cfg = self.league_cfg()
        try:
            sd = self.model.policy.state_dict()
            entry, _ = self.snaps.add(sd, float(self.stats.elo), int(self.model.num_timesteps), int(cfg["max_snapshots"]), tag)
        except Exception as exc:
            print(f"\n[league] checkpoint not saved: {exc}")
            return
        self.pool.add_net(ckpt_key(entry["id"]), sd)
        self.league.add_checkpoint(entry["id"], entry["elo"])
        snaps = [{"id": m.key[5:], "elo": m.elo} for m in self.league.of_kind("checkpoint") if m.key[5:] != LAST_GOOD_ID]  # last_good is never pruned
        while len(snaps) > max(1, int(cfg["max_snapshots"])):
            victim = prune_choice(snaps)
            snaps = [x for x in snaps if x["id"] != victim]
            self.league.remove_checkpoint(victim)
            self.pool.drop_net(ckpt_key(victim))
            self.venv.arena_opp = [self.league.pick() if k == ckpt_key(victim) else k for k in self.venv.arena_opp]
        print(f"\n[league] checkpoint {entry['id']} ({tag}) added to the Pro League")

    def maybe_league_snapshot(self) -> None:
        if self.league is None:
            return
        cfg = self.league_cfg()
        steps, elo = int(self.model.num_timesteps), float(self.stats.elo)
        have = [m.elo for m in self.league.of_kind("checkpoint")]
        due = due_milestones(self.league_prev_elo if self.league_prev_elo is not None else elo, elo, cfg.get("snapshot_elos"), have)
        self.league_prev_elo = elo
        if due or steps - self.league_last_snap >= int(cfg["snapshot_every_steps"]):
            self.league_snapshot(f"milestone {due[0]}" if due else "periodic")
            self.league_last_snap = steps

    def refresh_opponent(self) -> None:
        self.pool.refresh(self.model.policy)
        self.stats.set_opponent_rating(self.stats.elo)

    def auto_gauntlet_request(self, steps: int) -> dict | None:
        """Scheduled background Pro Gauntlet: every gauntlet.auto_interval_steps (250k) steps of LEARN 6/6 (team_selfplay) the
        brain is saved and a quick deterministic gauntlet (gauntlet.auto_matches_per_archetype = 3 rounds x the 5 core pro
        archetypes = 15 matches) is played; the result goes to metadata.json and best_peak/ (a new win % record), then training
        resumes where it was. 0 turns it off. The first threshold is the next multiple after the session's start."""
        return auto_gauntlet_due(self, steps)

    def carry(self) -> dict:
        """State to resume with after a restart (team size / arena count change)."""
        kit = self.kit_before_drill if self.kit_before_drill is not None else self.kit  # a drill's own kit never outlives a restart
        base = {"arenas": self.n, "team_size": self.team, "kit": kit, "resume": True, "paused": self.paused,
                "warmed": self.warmed, "blend": self.blend}  # continue this model
        if self.fixed:
            return {**base, "mode": "mannequin", "variant": self.variant}
        return {**base, "mode": "train", "stage": self.cur.stage, "curriculum": self.cur.enabled}

    # ---- persistence -----------------------------------------------------------------------------
    def save(self, tag=None):
        """Autosave overwrites only the active brain folder; `save <tag>` writes a new brain folder."""
        name = clean_name(tag) if tag else self.loaded_name
        self.save_league_stats()
        return self.ckpts.save(self.model, name, elo=self.stats.elo, stage=None if self.fixed else self.cur.stage,
                               kit=self.kit, rewards=read_json(CONFIG_DIR / "rewards.json", None),
                               episodes=self.episodes_base + self.stats.episodes, device=self.device,
                               skills=self.venv.rewards.skills.enabled, skill_modes=self.venv.rewards.skills.modes,
                               history=None if tag else self.stats.history_point())

    def final_save(self, reason: str = "quit") -> str:
        """Flush everything for the active brain (weights, metadata, rewards snapshot, frozen-skill snapshots) and
        return the one-line report printed when training stops. Never raises: a failed save is reported, not hidden."""
        try:
            self.sync_frozen()  # a frozen skill gets its live snapshot even if no rollout finished since it was frozen
        except Exception as exc:
            print(f"\n[save] frozen-skill snapshot problem: {exc}")
        try:
            folder = self.save()
        except Exception as exc:
            return f"NOT saved ({reason}): {exc}. The previous save in models/{self.loaded_name}/ is untouched."
        snaps = ", ".join(sorted(self.ckpts.snapshots(self.loaded_name))) or "none"
        short = (f"Saved models/{folder.name}/ on {reason}: {int(self.model.num_timesteps):,} steps, "
                 f"Elo {round(float(self.stats.elo))}, frozen skills: {snaps}")
        try:  # also shown in the dashboard banner while it is still connected
            self.bridge.notify({"type": "notice", "level": "info", "text": short})
        except Exception:
            pass
        return f"{short}. Files: weights.pt, metadata.json, rewards_snapshot.json. {self.storage_line()}"

    def storage_line(self) -> str:
        names = ", ".join(self.ckpts.names()) or "none"
        return f"models/: {names} (no size or folder limit; active: {self.ckpts.selection()['active']})"

    # ---- commands (terminal, dashboard, chat) ---------------------------------------------------
    def _node(self, msg: dict, timeout: float = 30.0):
        """Request to Node that may legitimately fail (bad arena number...): print, don't crash."""
        try:
            return self.bridge.request(msg, timeout=timeout)
        except BridgeError as exc:
            if self.bridge.is_closed:
                raise
            print(f"\n[{msg['type']}] {exc}")
            return None

    def sync_frozen(self) -> None:
        """Frozen skills need a snapshot of the brain being trained; the guard then protects it in every PPO update."""
        self.venv.rewards.skills.reload()
        if self.model is None or not self.venv.rewards.skills.frozen:
            return
        if getattr(self.model, "guard", None) is None:
            t = self.settings["training"]
            self.model.guard = FrozenGuard(self.ckpts, lambda: self.loaded_name, lambda: self.venv.rewards.skills,
                                           t.get("frozen_kl_coef", 1.0), t.get("frozen_kl_steps", 16))
        try:
            for sid in self.model.guard.sync(self.model):
                print(f"\n[skills] {sid} frozen: snapshot saved in models/{self.loaded_name}/frozen_skills/{sid}/")
        except Exception as exc:  # protection problems must never stop training
            print(f"\n[skills] could not snapshot a frozen skill: {exc}")

    def notify_hud(self) -> None:
        sps = self.dash.sps if self.dash else None
        self.bridge.notify({
            "type": "hud", "elo": round(self.stats.elo), "stage": self.stage, "win_rate": self.stats.win_rate,
            "timesteps": int(self.model.num_timesteps),
            "curriculum": {"stage": self.cur.stage, "index": self.cur.index + 1, "of": len(self.cur.stages),
                           "auto": bool(self.cur.enabled and not self.fixed), "fixed": bool(self.fixed)},
            "sps": sps, "deterministic": self.deterministic, "paused": self.paused,
            "reward_breakdown": self.venv.rewards.breakdown(),
            "league": {"rows": self.league.table()} if self.league is not None else None,
            "stability": self.stability_info(),
            "drills": self.drills.hud(self.stats, int(self.model.num_timesteps)),
            **memory_info(self.device),
            **(self.hw.hud() if self.hw is not None and self.hw.device == self.device else hud_info(self.device)),
        })

    def apply_drills(self, cfg) -> None:
        """Dashboard drill / lock-matrix change (POST /api/drills, `{type: 'drills'}`): a new drill swaps in its scripted opponent and
        kit (and clears the old drill's rolling samples); locks are applied at once; no drill hands the curriculum stage back."""
        old = self.drills
        prev = old.active
        run = DrillRun(cfg, self.settings["env"])
        steps = int(self.model.num_timesteps) if self.model is not None else 0
        self.drills = run
        self.venv.drill_plan = run.plan()
        self.venv.drill_unrated = run.running  # drill rounds never move Elo / best_peak / the stability rollback
        if run.active == prev:  # only the lock matrix / ladder switch changed: the drill keeps running
            run.start_steps = old.start_steps
            if self.model is not None:
                self.notify_hud()
            return
        run.begin(steps)
        self.stats.reset_drill_windows()
        drill = run.drill
        if drill:
            if self.kit_before_drill is None:
                self.kit_before_drill = self.kit
            if drill["kit"]:
                self.kit = drill["kit"]
            elif self.kit_before_drill is not None:
                self.kit = self.kit_before_drill
            node, variant = STAGE_NODE[drill["opponent"]]
            if drill["id"] in GATE_DRILLS and not (self.settings.get("combat") or {}).get("smart_swing_gate", True):
                self.bridge.notify({"type": "notice", "level": "info",
                                    "text": f"Drill {drill['title']} needs combat.smart_swing_gate on: the gate times the swings (Tuning)."})
            print(f"\n[drill] {drill['title']}: opponent {drill['opponent']}, mastery {drill['metric']} {drill['op']} {drill['value']:g}")
            self.apply_stage(node, variant, drill["opponent"])
        else:
            if self.kit_before_drill is not None:
                self.kit, self.kit_before_drill = self.kit_before_drill, None
            node, variant = self.cur.node_mode()
            if self.warmed and self.cur.stage == WARMUP_STAGE:
                node, variant = "selfplay", "stand"
            print(f"\n[drill] off - back to {self.cur.stage}")
            self.apply_stage(node, variant, self.cur.stage)
        if self.model is not None:
            self.notify_hud()

    def reload_drills(self) -> None:
        try:
            fresh = load_settings()
        except Exception as exc:  # noqa: BLE001 - a half-edited file must not stop training
            print(f"\n[drill] could not reload config/settings.json: {exc}")
            return
        self.settings.clear()
        self.settings.update(fresh)
        self.apply_drills(fresh.get("drills"))

    def advance_drill(self, next_id: str) -> None:
        """Drill Ladder: the mastery metric is met - switch to the next drill ("" = ladder finished). Only the live HUD reports it:
        the dashboard server persists `drills.active` (runtime settings writers go through Node's updateSettings)."""
        old = self.drills.active
        cfg = self.settings.get("drills") if isinstance(self.settings.get("drills"), dict) else {}
        cfg = {**cfg, "active": next_id}
        self.settings["drills"] = cfg
        print(f"\n[drill] mastered {old} -> {next_id or 'ladder finished'}")
        self.apply_drills(cfg)

    def reload_brain(self) -> None:
        """Dashboard / launcher changed the active or sparring brain: save the current one, then switch live."""
        sel = self.ckpts.selection()
        if sel["active"] != self.loaded_name:
            try:
                if not self.ckpts.exists(sel["active"]):  # e.g. the active brain was deleted and no other one exists
                    raise ValueError(f"brain '{sel['active']}' does not exist")
                if self.ckpts.exists(self.loaded_name):  # (a brain deleted from the dashboard is not re-created)
                    self.save()  # progress made on the outgoing brain is kept in its own folder
                self.ckpts.load_into(self.model, sel["active"])
                self.lr_scale = float((self.ckpts.read_meta(sel["active"]).get("stability") or {}).get("lr_scale", 1.0) or 1.0)
                self.apply_lr()
            except Exception as exc:  # bad / incompatible / missing brain: keep training with the current one
                print(f"\n[brain] {exc}")
                self.bridge.notify({"type": "notice", "level": "error", "text": f"Could not load that brain: {exc}"})
                if self.ckpts.exists(self.loaded_name):
                    self.ckpts.select(active=self.loaded_name)
                else:  # the live brain's folder is gone: it stays the (pending) active brain and is saved again
                    self.ckpts.mark_pending(self.loaded_name)
                return
            self.loaded_name = sel["active"]
            meta = self.ckpts.read_meta(sel["active"])
            if meta.get("elo") is not None:
                self.stats.elo = float(meta["elo"])  # each brain keeps its own rating
            self.episodes_base = int(meta.get("episodes", 0)) - self.stats.episodes
            print(f"\n[brain] switched to {sel['active']}")
            if self.pool is not None:
                self.pool.attach(self.ckpts.pool_path(self.loaded_name))  # the new brain's own older selves
            self._stab_meta = ({}, 0.0)
        if self.pool is not None:
            self.pool.refresh(self.model.policy)
            self.pin_sparring()
            if self.league is not None and (self.snaps is None or self.snaps.brain != self.loaded_name or self.pool.pinned_sd is not None):
                self.close_league()  # the league's checkpoints belong to the outgoing brain
            self.setup_league()

    def pin_sparring(self) -> None:
        """Optional sparring brain: Team B plays against a frozen copy of it instead of the learner's own snapshots."""
        opp = self.ckpts.selection()["opponent"]
        if self.pool is None:
            return
        if not opp:
            self.pool.unpin()
            return
        try:
            self.pool.pin(self.ckpts.read_weights(opp)["policy_state_dict"])
            print(f"[brain] sparring against {opp} (frozen)")
        except Exception as exc:
            print(f"[brain] sparring brain {opp} not used: {exc}")

    def apply_pending_settings(self) -> None:
        """Re-read config/settings.json (combat / round / aim / reaction delay tuning) between rollouts."""
        if not self.pending_settings:
            return
        self.pending_settings = False
        try:
            fresh = load_settings()
        except Exception as exc:  # a half-edited file must not stop training
            print(f"\n[settings] could not reload config/settings.json: {exc}")
            return
        self.settings.clear()
        self.settings.update(fresh)
        self.venv.set_reaction_delay(int(fresh.get("reaction_delay_ticks", DEFAULT_REACTION_DELAY_TICKS)))
        if getattr(self, "league", None) is not None and isinstance(fresh.get("league"), dict):
            self.league.cfg.update(fresh["league"])  # e.g. the Coach's Anti-Overfit fix (league.archetype_share)
        try:  # League Mix (training bar): turn the league on / off for the current stage, add / drop last_good
            self.setup_league()
            self.apply_sparring()
        except Exception as exc:  # noqa: BLE001 - a settings reload never stops training
            print(f"\n[league] League Mix change skipped: {exc}")
        print("\n[settings] config/settings.json reloaded - new combat settings apply from this rollout")

    def apply_pending_device(self) -> None:
        """Compute Hardware Selector: move the model to the newly chosen device without restarting training."""
        if self.pending_device is None:
            return
        pref, custom = self.pending_device
        self.pending_device = None
        r = select_device(pref, custom)
        if r.device != self.device:
            move_model(self.model, r.device)
            if self.pool is not None:
                self.pool.to(r.device)
            self.device = r.device
            print(f"\n[device] now training on {r.label}")
        else:
            print(f"\n[device] already on {r.label}")
        self.gpu = r.label
        self.hw = r
        if self.dash is not None:
            self.dash.gpu = r.label
        self.notify_hud()

    def set_paused(self, value: bool) -> None:
        if self.paused == value:
            return
        self.paused = value
        self._node({"type": "pause", "value": value})  # Node releases every key while paused
        print("\n[paused] training is on hold (type 'resume')" if value else "\n[resumed]")
        self.notify_hud()

    def status(self) -> str:
        s = self.stats
        wr = "--" if s.win_rate is None else f"{s.win_rate:.0%}"
        lines = [
            f"stage {self.stage} ({self.node_mode}) | {self.n} arena(s) x {self.team}v{self.team} = {self.n * self.team} learner bots",
            f"steps {self.model.num_timesteps:,} | Elo {s.elo:.0f} | win {wr} over {s.episodes} rounds | kit {self.kit}",
            f"mode {'DUEL (deterministic)' if self.deterministic else 'TRAIN (stochastic)'}{' | PAUSED' if self.paused else ''}"
            f" | opponent pool {len(self.pool.history)}/{self.pool.history.maxlen} snapshots in RAM",
            self.storage_line(),
        ]
        if self.league is not None:
            rows = [r for r in self.league.table() if r["games"]]
            worst = sorted((r for r in rows if r["win_pct"] is not None), key=lambda r: r["win_pct"])[:3]
            lines.append("Pro League: " + (", ".join(f"{r['label']} {r['win_pct']:.0f}% ({r['games']})" for r in worst) or "no rounds yet")
                         + f" | {len(self.league.of_kind('checkpoint'))} checkpoint(s)")
        return "\n".join(lines)

    def handle_command(self, cmd, arg, source="terminal"):
        """Returns None to keep going, or a stop reason: 'duel', 'train', 'restart', 'quit'."""
        if cmd == "save":
            path = self.save(arg)
            print(f"\n[save] {path.name} written. {self.storage_line()}")
        elif cmd == "pause":
            self.set_paused(True)
        elif cmd == "resume":
            self.set_paused(False)
        elif cmd == "duel":
            if not self.deterministic:
                return "duel"
            print("\n[duel] already in deterministic duel mode")
        elif cmd == "train":
            if self.deterministic:
                return "train"
            print("\n[train] already training")
        elif cmd == "watch":
            res = self._node({"type": "watch", "arena": int(arg)})
            if res:
                print(f"\n[watch] {res.get('message')}")
        elif cmd == "kit":
            res = self._node({"type": "kit", "preset": arg})
            if res:
                self.kit = res.get("kit", arg)
                print(f"\n[kit] {self.kit} from the next round")
        elif cmd == "team":
            size = validate_team_size(arg)
            if size == self.team:
                print(f"\n[team] already {size}v{size}")
            else:
                print(f"\n[team] switching to {size}v{size}: saving and rebuilding the arenas...")
                self.next_request = {**self.carry(), "team_size": size}
                return "restart"
        elif cmd == "status":
            print("\n" + self.status())
        elif cmd == "quit":
            return "quit"
        return None

    def handle_event(self, ev):
        """In-game `!bot` events (mode / resize) and dashboard device changes. Returns a stop reason or None."""
        kind = ev.get("type")
        if kind == "brain":  # dashboard / launcher changed the active or sparring brain
            self.reload_brain()
            return None
        if kind == "settings":  # dashboard "Save": config/settings.json is re-read at the end of the rollout
            self.pending_settings = True
            return None
        if kind == "drills":  # dashboard Drills card (POST /api/drills): applied at once
            self.reload_drills()
            return None
        if kind == "device":  # applied at the end of the current rollout
            self.pending_device = (ev.get("compute_device", "auto"), ev.get("custom_device", ""))
            return None
        if kind == "resize":
            self.next_request = {**self.carry(), "arenas": int(ev["n"])}
            return "restart"
        if kind == "curriculum":  # dashboard Curriculum Stage Selector (POST /api/curriculum/stage)
            return self.set_curriculum(ev.get("stage"), ev.get("auto"))
        if kind != "mode":
            return None
        mode = ev.get("mode")
        if mode == "mannequin":
            variant = ev.get("variant", "stand")
            self.fixed = True
            self.cur.enabled = False
            self.apply_stage("mannequin", variant, MANNEQUIN_STAGE.get(variant, "jump_dummy"))
        elif mode == "train":
            self.fixed = False
            self.cur.enabled = ev.get("curriculum", True) is not False  # the Curriculum Stage Selector may pin the picked stage
            if ev.get("stage") in self.cur.stages:
                self.cur.index = self.cur.stages.index(ev["stage"])
            node, variant = self.cur.node_mode()
            self.apply_stage(node, variant, self.cur.stage)
        else:
            self.next_request = ev
            return "restart"
        return None

    def set_curriculum(self, stage=None, auto=None):
        """Manual Curriculum Stage Selector: jump straight to stage 1/6-6/6 (no 100 rounds at > 75 % first) and / or switch
        automatic promotion on or off. Auto on keeps promoting from the new stage; Auto off pins it. Returns a stop reason
        (a team stage needs bigger teams: the arenas are rebuilt with the same model) or None."""
        try:
            index = resolve_stage(self.cur.stages, stage)
        except ValueError as exc:
            self.bridge.notify({"type": "notice", "level": "error", "text": str(exc)})
            return None
        if auto is not None:
            self.cur.enabled = bool(auto)
        if index is None or (index == self.cur.index and not self.fixed):
            print(f"\n[curriculum] {self.cur.stage} ({self.cur.label()}), automatic promotion {'on' if self.cur.enabled else 'off'}")
            self.notify_hud()
            return None
        self.fixed = False  # a mannequin-only run becomes a curriculum run again
        new = self.cur.jump(index)
        self.blend = None  # a manual jump: every arena gets the new opponent at once (pinned pro sparring still applies)
        self.warmed = self.warmed and new != WARMUP_STAGE
        print(f"\n[curriculum] manual jump to {new} ({self.cur.label()}), automatic promotion {'on' if self.cur.enabled else 'off'}")
        size = team_size_for(new, self.team, self.cur.cfg)
        if size != self.team:
            self.next_request = {**self.carry(), "team_size": size}
            return "restart"
        node, variant = self.cur.node_mode(new)
        self.apply_stage(node, variant, new)
        self.notify_hud()
        return None

    def process(self):
        """Handle every pending command/event. Returns the first stop reason or None."""
        cmds, events = self.terminal.poll(self.bridge)
        for cmd, _arg, _source in cmds:  # pause / resume first: a restart in the same batch (arena resize) must carry the final state
            if cmd in ("pause", "resume"):
                self.set_paused(cmd == "pause")
        cmds = [c for c in cmds if c[0] not in ("pause", "resume")]
        for ev in events:
            reason = self.handle_event(ev)
            if reason:
                return reason
        for cmd, arg, source in cmds:
            try:
                reason = self.handle_command(cmd, arg, source)
            except ValueError as exc:
                print(f"\n[{cmd}] {exc}")
                continue
            if reason:
                return reason
        return None

    def wait_while_paused(self):
        last = 0.0
        while self.paused:
            reason = self.process()
            if reason:
                return reason
            if time.time() - last > 2.0:
                last = time.time()
                self.notify_hud()
            time.sleep(0.1)
        return None


def ent_coef_for(elo: float, schedule, default: float) -> float:
    """PPO entropy bonus annealed by Elo: piecewise-linear over training.ent_schedule [[elo, ent_coef], ...] (flat outside).
    A strong brain explores less (default: 0.01 up to 1500 Elo, 0.006 at 2500, 0.004 from 3000), a new one keeps 0.01."""
    pts = sorted((float(e), float(c)) for e, c in (schedule or []) if c is not None)
    if not pts:
        return float(default)
    if elo <= pts[0][0]:
        return pts[0][1]
    for (e0, c0), (e1, c1) in zip(pts, pts[1:]):
        if elo <= e1:
            return c0 + (c1 - c0) * (elo - e0) / (e1 - e0) if e1 > e0 else c1
    return pts[-1][1]


def auto_gauntlet_due(sess, steps: int) -> dict | None:
    cfg = sess.settings.get("gauntlet") or {}
    every = int(cfg.get("auto_interval_steps", 0) or 0)
    if every <= 0 or sess.fixed or sess.cur.stage != "team_selfplay" or sess.deterministic:
        return None
    if sess.pool is not None and getattr(sess.pool, "pinned_sd", None) is not None:
        return None  # sparring against a pinned brain: no unattended exams
    steps = int(steps)
    if sess.auto_gauntlet_at is None:
        sess.auto_gauntlet_at = (steps // every + 1) * every
        return None
    if steps < sess.auto_gauntlet_at:
        return None
    sess.auto_gauntlet_at = (steps // every + 1) * every
    per = max(1, int(cfg.get("auto_matches_per_archetype", 3) or 3))
    core = [a for a in (cfg.get("archetypes") or []) if isinstance(a, str)][:5]
    return {"mode": "gauntlet", "brain": sess.loaded_name, "matches_per_archetype": per, "archetypes": core or None,
            "auto": True, "resume": sess.carry()}


class TrainCallback(BaseCallback):
    """Commands, pause, dashboard/HUD, curriculum, opponent pool refresh, reward reload, autosave."""

    def __init__(self, sess: Session):
        super().__init__()
        self.sess = sess
        st = sess.settings
        self.every = st["storage"]["checkpoint_every_steps"]
        self.opp_every = st["opponent_pool"]["update_steps"]
        self._last_ckpt = self._last_opp = None
        self._last_hud = 0.0
        self.xray = XrayStreamer(sess.bridge)
        self.stop_reason = None

    def _on_training_start(self) -> None:
        if self._last_ckpt is None:
            self._last_ckpt = self._last_opp = self.num_timesteps

    def _stop(self, reason) -> bool:
        self.stop_reason = reason
        # Keep SB3's notion of "current observation" in sync with the env (the step already happened).
        self.model._last_obs = self.locals["new_obs"]
        self.model._last_episode_starts = self.locals["dones"]
        return False

    def _on_step(self) -> bool:
        s = self.sess
        if s.max_steps and self.num_timesteps >= s.max_steps:
            return self._stop("quit")
        reason = s.process() or s.wait_while_paused()
        if reason:
            return self._stop(reason)
        bench = s.benchmark_request(self.num_timesteps)
        auto = s.auto_gauntlet_request(self.num_timesteps)
        if bench is not None:
            if auto is not None:
                bench["resume"] = auto  # both due: benchmark, then the scheduled gauntlet, then training resumes
            print(f"\n[stability] {self.num_timesteps:,} steps: saving and running the fixed-seed "
                  f"{bench['matches_per_archetype'] * len(bench['archetypes'])}-match benchmark against last_good, then training resumes")
            s.next_request = bench
            return self._stop("restart")
        if auto is not None:
            print(f"\n[gauntlet] {self.num_timesteps:,} steps: saving and running the scheduled "
                  f"{auto['matches_per_archetype'] * len(auto['archetypes'] or [0] * 5)}-Match Pro Gauntlet, then training resumes")
            s.next_request = auto
            return self._stop("restart")
        if time.time() - self._last_hud >= 1.0:
            self._last_hud = time.time()
            if s.drills.running:  # a drill pins its own opponent: no curriculum promotion / warm-up swap meanwhile
                nxt = s.drills.advance(s.stats, int(self.num_timesteps))
                if nxt is not None:
                    s.advance_drill(nxt)
            elif s.cur.should_promote(s.stats.win_rate, s.stats.episodes):
                rate = s.stats.win_rate
                new = s.cur.promote()
                print(f"\n[curriculum] win rate {rate:.0%} > {s.cur.cfg['promote_win_rate']:.0%} -> promoting to {new}")
                size = team_size_for(new, s.team, s.cur.cfg)
                if size != s.team:  # team stage: rebuild the env with bigger teams, same model
                    s.blend = {"from": s.stage, "at": int(self.num_timesteps)}
                    print(f"[curriculum] {new} needs {size}v{size} teams - restarting the arenas")
                    s.next_request = {**s.carry(), "team_size": size}
                    return self._stop("restart")
                node, variant = s.cur.node_mode(new)
                s.blend = {"from": s.stage, "at": int(self.num_timesteps)}  # 20 % of the arenas keep the old opponent, fading out
                s.apply_stage(node, variant, new)
            elif (not s.fixed and s.node_mode == "scripted" and s.variant == "spar"
                  and warmup_done(s.cur.stage, s.stats.hit_pct, s.stats.swing_count)):
                print(f"\n[curriculum] hit {s.stats.hit_pct:.0f}% >= {WARMUP_HIT_PCT:.0f}% - sparring partner replaced by neural self-play")
                s.warmed = True
                s.apply_stage("selfplay", "stand", s.cur.stage)
            s.notify_hud()
        s.dash.tick(self.num_timesteps)
        self._xray()
        return True

    def _xray(self) -> None:
        """Brain X-Ray (Bot Eye View): the critic's Win-Confidence + action head probabilities of the watched arena's learner
        (Red bot 1), on the observation the policy acts on next. 4 Hz, one row, read-only (rl/xray.py)."""
        if not self.xray.due():
            return
        try:
            s = self.sess
            obs = self.locals.get("new_obs")
            arena = max(0, min(int(getattr(s.venv, "watch_index", 1) or 1) - 1, s.venv.n_arenas - 1))  # Node's watch index is 1-based
            row = arena * s.venv.team_size
            self.xray.kill_win = float(s.venv.rewards.values.get("kill_win", 15))
            self.xray.push(self.model.policy, {"red": np.asarray(obs)[row]}, arena, getattr(s, "loaded_name", ""))
        except Exception:  # noqa: BLE001 - never interrupts training
            pass

    def _on_rollout_end(self) -> None:
        s = self.sess
        s.apply_pending_device()
        s.apply_pending_settings()
        s.sync_frozen()
        if s.venv.rewards.reload():
            print("\n[rewards] config/rewards.json changed - new weights apply from this rollout")
        if s.venv.selfplay and self.num_timesteps - self._last_opp >= self.opp_every:
            s.refresh_opponent()
            self._last_opp = self.num_timesteps
        s.maybe_league_snapshot()
        s.anneal_entropy()
        s.apply_lr()
        s.apply_sparring()
        if self.num_timesteps - self._last_ckpt >= self.every:
            s.save()
            self._last_ckpt = self.num_timesteps


def run_duel(sess: Session, model):
    """Deterministic evaluation (no learning) until 'train', 'quit' or a restart is requested."""
    sess.deterministic = True
    sess.venv.mode = f"duel:{sess.stage}"
    print("\n[duel] deterministic=True: the policy plays its best moves, nothing is learned (type 'train' to resume)")
    sess.notify_hud()
    obs = model._last_obs
    dones = model._last_episode_starts
    steps = model.num_timesteps
    reason = None
    while True:
        reason = sess.process() or sess.wait_while_paused()
        if reason in ("train", "quit", "restart"):
            break
        sess.apply_pending_device()  # no rollout in duel mode: switch right away
        with torch.inference_mode():
            actions, _ = model.predict(obs, deterministic=True)
        obs, _, dones, _ = sess.top.step(actions)
        steps += sess.top.num_envs
        sess.dash.tick(steps)
    model._last_obs = obs
    model._last_episode_starts = dones
    sess.deterministic = False
    sess.venv.mode = sess.stage
    if reason == "train":
        print("\n[train] deterministic=False: learning resumed")
    sess.notify_hud()
    return reason


def _fresh_model(env, settings, n_envs, device):
    t = settings["training"]
    batch = pick_batch_size(t["n_steps"], n_envs, t["batch_size"])
    net = list(t["net_arch"])
    model = GuardedPPO(
        "MlpPolicy",
        env,
        learning_rate=t["learning_rate"],
        n_steps=t["n_steps"],  # rollout buffer lives in RAM only
        batch_size=batch,
        n_epochs=t["n_epochs"],
        gamma=t["gamma"],
        gae_lambda=t["gae_lambda"],
        clip_range=t["clip_range"],
        ent_coef=t["ent_coef"],
        target_kl=training_cfg(settings).get("target_kl"),  # early-stop an update's epochs past 1.5 x 0.03 KL
        rollout_buffer_class=MaskedRolloutBuffer,  # `ready: false` filler transitions never reach the loss
        policy_kwargs=dict(net_arch=dict(pi=net, vf=net)),
        device=device,  # "xpu" -> Intel Arc iGPU, float32
        seed=t["seed"],
        verbose=0,
        tensorboard_log=None,
    )
    return model, batch


def _make_model(env, settings, n_envs, device, ckpts, resume):
    """Fresh PPO, then (when resuming) the active brain's weights, Adam state and step count on top."""
    model, batch = _fresh_model(env, settings, n_envs, device)
    name = ckpts.selection()["active"]
    if resume and ckpts.exists(name):
        try:
            ckpts.load_into(model, name)
            print(f"Resumed from brain '{name}' ({model.num_timesteps:,} steps)")
        except Exception as exc:  # e.g. the observation layout changed: a half-loaded model is discarded
            model, batch = _fresh_model(env, settings, n_envs, device)
            new = ckpts.start_new(f"{name}-fresh")  # the unreadable brain is left exactly as it is, never overwritten
            print(f"Could not resume from brain '{name}': {exc}\nStarting a fresh model as new brain '{new}' ('{name}' is untouched).")
    return model, batch


def run_training(bridge, settings, device, request, resume=True, terminal=None) -> dict:
    """Train until quit / a restart is requested; returns the next mode request."""
    t, cc = settings["training"], settings["curriculum"]
    terminal = terminal or Terminal(read_stdin=False, install_sigint=False)
    n = validate_arenas(request.get("arenas") or settings["parallel_arenas"])
    team = validate_team_size(request.get("team_size") or settings["team_size"])
    ckpts = ensure_brains(settings)
    active = ckpts.selection()["active"]
    if not (resume or request.get("resume", False)) and ckpts.exists(active):
        # "start fresh" must never overwrite a trained brain: the fresh model gets a new brain folder of its own
        active = ckpts.start_new(f"{active}-fresh")
        print(f"Starting a fresh model as new brain '{active}' (your existing brain is untouched).")
    meta = ckpts.read_meta(active) if ckpts.exists(active) else {}

    if request["mode"] == "mannequin":
        variant = request.get("variant", "stand")
        cur = Curriculum(cc, start=meta.get("stage"), enabled=False)
        node, stage, fixed = "mannequin", MANNEQUIN_STAGE.get(variant, "jump_dummy"), True
    else:
        enabled = request.get("curriculum", cc["enabled"])
        cur = Curriculum(cc, start=request.get("stage") or meta.get("stage"), enabled=enabled)
        node, variant = cur.node_mode()
        stage, fixed = cur.stage, False
        if request.get("warmed") and stage == WARMUP_STAGE:  # an arena / team-size restart must not bring the sparring partner back
            node, variant = "selfplay", "stand"
        if not request.get("team_size"):
            team = team_size_for(stage, team, cc)

    n_bots = n * team
    slots = server_max_players(ROOT / settings["local_server"]["dir"] / "server.properties")
    if slots is not None and player_slots_needed(n, team) > slots:
        print(f"WARNING: {n} arena(s) x {team}v{team} need {player_slots_needed(n, team)} player slots but the local "
              f"server allows max-players={slots}. Use fewer arenas or re-run setup (max-players=250).")
    stats = TrainingStats(
        n_bots, win_window=cc["window"], elo_start=meta["elo"] if meta.get("elo") is not None else settings["elo"]["start"], elo_k=settings["elo"]["k"]
    )
    venv = ArenaVecEnv(bridge, settings, n, team, stats)
    top = VecFrameStack(venv, n_stack=settings["env"]["frame_stack"])
    sess = Session(bridge, settings, venv, top, stats, cur, n, team, node, variant, stage, fixed, ckpts, terminal)
    sess.episodes_base = int(meta.get("episodes", 0))
    if request.get("kit"):
        sess.kit = request["kit"]
    sess.max_steps = request.get("max_steps")
    sess.gpu = device_label(device)
    sess.device = str(device)
    model, batch = _make_model(top, settings, n_bots, device, ckpts, resume or request.get("resume", False))
    sess.model = model
    if sess.loaded_name != ckpts.selection()["active"]:  # a failed resume moved training to a new brain folder
        sess.loaded_name = ckpts.selection()["active"]
        sess.episodes_base = 0
    sess.pool = OpponentPool(model.policy, device, settings["opponent_pool"]["size"], settings["opponent_pool"]["arena_fraction"])
    loaded = sess.pool.attach(ckpts.pool_path(sess.loaded_name))
    if loaded:
        print(f"[pool] {loaded} older self(s) loaded from models/{sess.loaded_name}/pool/")
    venv.opponents = sess.pool
    stab_meta = ckpts.read_meta(sess.loaded_name) if ckpts.exists(sess.loaded_name) else {}
    sess.lr_scale = float((stab_meta.get("stability") or {}).get("lr_scale", 1.0) or 1.0)
    hist = [b for b in (stab_meta.get("benchmark_history") or []) if isinstance(b, dict) and b.get("steps") is not None]
    sess.last_benchmark_steps = int(hist[-1]["steps"]) if hist else None
    sess.blend = request.get("blend") if isinstance(request.get("blend"), dict) else None
    lr = sess.apply_lr()
    if sess.lr_scale < 1.0:
        print(f"[stability] learning rate {lr:.2e} (x{sess.lr_scale:.3f} after rollbacks)")
    sess.anneal_entropy()  # a 3,000+ Elo brain starts with its annealed entropy bonus, not the beginner one
    sess.pin_sparring()
    sess.apply_stage(node, variant, stage)  # also brings Node to N arenas of team v team
    sess.warmed = bool(request.get("warmed")) and stage == WARMUP_STAGE
    sess.apply_drills(settings.get("drills"))  # a saved drill / lock matrix is active from the first step (rl/drills.py)
    sess.paused = bool(request.get("paused"))  # a pause survives an arena / team-size restart
    sess._node({"type": "pause", "value": sess.paused})  # ...and Node always learns the truth (it would otherwise keep the old session's pause)
    print(
        f"{n} arena(s) x {team}v{team} -> one [{n_bots}, {venv.obs_dim * settings['env']['frame_stack']}] tensor per "
        f"{settings['episode']['step_ms']} ms tick on {device_label(device)}; rollout {t['n_steps'] * n_bots} steps, "
        f"batch_size {batch}; reaction delay {settings.get('reaction_delay_ticks', DEFAULT_REACTION_DELAY_TICKS)} tick(s)"
    )
    print(dashboard_banner(settings))
    print(HELP)

    sess.dash = Dashboard(device_label(device), n, stats, venv, t["dashboard_interval_s"], team)
    cb = TrainCallback(sess)
    reason = "quit"
    try:
        while True:
            cb.stop_reason = None
            model.learn(total_timesteps=10**12, callback=cb, reset_num_timesteps=False, progress_bar=False)
            reason = cb.stop_reason or "quit"
            if reason == "duel":
                reason = run_duel(sess, model)
                if reason == "train":
                    continue
            break
    except KeyboardInterrupt:
        reason = "quit"
    finally:
        sess.dash.finish()
        try:
            bridge.request({"type": "release_all_inputs"}, timeout=10)
        except Exception:
            pass
        print(sess.final_save(reason))
    if reason == "quit":
        return {"mode": "quit"}
    return sess.next_request or {"mode": "idle"}


def main(argv=None) -> None:
    settings = load_settings()
    p = argparse.ArgumentParser(description="Train the Minecraft PvP bot (PPO on Intel Arc iGPU)")
    p.add_argument("--arenas", type=int, default=None,
                   help=f"parallel arenas, any N >= 1 (default: parallel_arenas = {settings['parallel_arenas']})")
    p.add_argument("--team-size", type=int, default=None,
                   help=f"bots per team, 1-10 (default: team_size = {settings['team_size']})")
    p.add_argument("--mode", choices=["train", "mannequin", "selfplay"], default="train")
    p.add_argument("--variant", choices=["stand", "strafe", "jump"], default="stand")
    p.add_argument("--stage", choices=list(STAGE_NODE), default=None, help="curriculum stage to start from")
    p.add_argument("--kit", choices=["sword", "axe", "utility", "uhc", "smp", "mace", "potpvp"], default=None, help="kit preset")
    p.add_argument("--no-curriculum", action="store_true", help="stay on the chosen stage")
    p.add_argument("--no-resume", action="store_true", help="ignore the saved brain and start fresh")
    p.add_argument("--n-steps", type=int, default=None,
                   help=f"PPO rollout length per bot (default: training.n_steps = {settings['training']['n_steps']}; 16-4096)")
    args = p.parse_args(argv)
    if args.n_steps is not None:
        if not 16 <= args.n_steps <= 4096:
            p.error("--n-steps must be 16-4096")
        settings["training"]["n_steps"] = args.n_steps  # this run only (config/settings.json training.n_steps keeps the default)
    try:
        arenas = validate_arenas(args.arenas or settings["parallel_arenas"])
        team = validate_team_size(args.team_size or settings["team_size"])
    except ValueError as exc:
        p.error(str(exc))

    device = get_device(settings)  # config compute_device: auto / cpu / xpu / cuda / other (safe CPU fallback)
    torch.set_default_dtype(torch.float32)

    from rl.play import run_inference
    from rl.runner import run

    request = {"mode": args.mode, "arenas": arenas, "team_size": team, "variant": args.variant}
    if args.mode == "selfplay":
        request.update(mode="train", stage="parallel_selfplay")
    if args.stage:
        request["stage"] = args.stage
    if args.kit:
        request["kit"] = args.kit
    if args.no_curriculum:
        request["curriculum"] = False
    terminal = Terminal().start()
    run(request, settings, device, train_fn=run_training, play_fn=run_inference,
        resume=not args.no_resume, terminal=terminal)


if __name__ == "__main__":
    main()
