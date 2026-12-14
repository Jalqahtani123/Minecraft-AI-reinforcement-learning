"""Batched multi-arena, multi-bot vector environment.

Every learner bot (Team A / Red) of every arena is one env slot: num_envs = n_arenas * team_size.
Each 50 ms tick is ONE `step_all` request to the Node server carrying every bot's action, and
returns every bot's observation, so the policy runs on a single [total_bots, obs] tensor on the
Intel Arc iGPU, and so do the self-play opponents (Team B) through the in-RAM opponent pool.

Observations pass through a `reaction_delay_ticks` ring buffer (simulated ping) before the
policy sees them. Arenas that finish reset in the background on the Node side; their bots
report `ready: false` filler ticks (zero obs, zero reward) until the next round starts. Those
steps carry info["filler"] = True and are left out of the PPO update (rl/frozen.py
MaskedRolloutBuffer). Reward weights are reloaded only between rollouts (rl/train.py
TrainCallback._on_rollout_end), never in the middle of one.

`spar` (rl/stability.py sparring_plan): per arena a Node-side Blue controller in every stage - a
pinned pro archetype (>= 25 % of the arenas) or the previous stage's opponent while a promotion
is blended in. Those rounds are unrated (no Elo, no curriculum win window).
"""
from __future__ import annotations

import numpy as np
from gymnasium import spaces
from stable_baselines3.common.vec_env import VecEnv

from rl.bridge import BridgeError
from rl.config import DEFAULT_REACTION_DELAY_TICKS
from rl.delay import FrameStacker, ObsDelay
from rl.drills import lock_actions
from rl.rewards import RewardCalculator
from rl.stability import is_archetype, next_archetype

OBS_LIMIT = 10.0  # matches the observation space bounds
REWARD_LIMIT = 100.0  # no single tick may pay or cost more than this (a bad custom hook / edited file cannot blow up the value loss)


def clean_obs(obs: np.ndarray) -> np.ndarray:
    """NaN / inf / out-of-range observations would turn into NaN gradients: replace them and clip to the space bounds."""
    return np.clip(np.nan_to_num(obs, nan=0.0, posinf=OBS_LIMIT, neginf=-OBS_LIMIT), -OBS_LIMIT, OBS_LIMIT).astype(np.float32, copy=False)


class ArenaVecEnv(VecEnv):
    def __init__(self, bridge, settings: dict, n_arenas: int, team_size: int, stats=None):
        ec = settings["env"]
        self.bridge = bridge
        self.settings = settings
        self.n_arenas = int(n_arenas)
        self.team_size = int(team_size)
        self.obs_dim = int(ec["obs_dim"])
        self.action_dims = [int(d) for d in ec["action_dims"]]
        n = self.n_arenas * self.team_size
        super().__init__(
            n,
            spaces.Box(-10.0, 10.0, (self.obs_dim,), dtype=np.float32),
            spaces.MultiDiscrete(self.action_dims),
        )
        delay = int(settings.get("reaction_delay_ticks", DEFAULT_REACTION_DELAY_TICKS))
        self.delay = ObsDelay(n, self.obs_dim, delay)
        self.blue_delay = ObsDelay(n, self.obs_dim, delay)
        self.blue_stack = FrameStacker(n, self.obs_dim, int(ec["frame_stack"]))
        self.rewards = RewardCalculator()
        self.drill_unrated = False  # a drill is running: every finished round is unrated (no Elo / win-window update)
        self.drill_plan: dict = {}  # {head index: forced value} from rl/drills.py (empty = no lock)
        self.stats = stats
        self.opponents = None  # OpponentPool when Team B is driven by the policy
        self.league = None  # rl.league.League in the Pro League stages (LEARN 6/6): per-arena PFSP opponents
        self.arena_opp = ["latest"] * self.n_arenas
        self.opp_lag = [0] * self.n_arenas  # League Mix: per-arena reaction latency (ticks) of the neural opponent this round
        self._prev_blue = None  # last tick's Blue actions (a lagged opponent repeats them)
        self.spar = [None] * self.n_arenas  # pinned pro archetype / blended stage controller per arena (None = the stage's own)
        self.selfplay = False
        self._actions = None
        self._ready = np.zeros(n, dtype=bool)
        self._blue_obs = np.zeros((n, self.obs_dim * int(ec["frame_stack"])), dtype=np.float32)
        self._ticks = 0
        # dashboard / terminal status
        self.active = 0
        self.mode = ""
        self.watch = None
        self.watch_index = 1  # 1-based, as in Node

    # ---- helpers ---------------------------------------------------------------------------
    def set_reaction_delay(self, ticks: int) -> None:
        """Dashboard tuning: new reaction latency for both sides from the next tick."""
        self.delay.set_delay(ticks)
        self.blue_delay.set_delay(ticks)

    def _split(self, results):
        """Arena results -> flat per-bot arrays for both teams."""
        red_obs = np.zeros((self.num_envs, self.obs_dim), dtype=np.float32)
        blue_obs = np.zeros_like(red_obs)
        bots, blues = [], []
        for i, res in enumerate(results):
            for k in range(self.team_size):
                j = i * self.team_size + k
                r = res["red"][k] if k < len(res.get("red", [])) else {"obs": None, "ready": False}
                b = res["blue"][k] if k < len(res.get("blue", [])) else {"obs": None, "ready": False}
                if r.get("obs") is not None:
                    red_obs[j] = r["obs"]
                if b.get("obs") is not None:
                    blue_obs[j] = b["obs"]
                bots.append(r)
                blues.append(b)
        return clean_obs(red_obs), clean_obs(blue_obs), bots, blues

    def set_league(self, league) -> None:
        """Turn the Pro League on (a League) or off (None); every arena gets a fresh opponent from its next tick."""
        self.league = league
        self.arena_opp = league.assign(self.n_arenas) if league is not None else ["latest"] * self.n_arenas
        self.opp_lag = [league.latency_ticks(k) for k in self.arena_opp] if league is not None else [0] * self.n_arenas

    def set_sparring(self, plan) -> None:
        """Pinned pro sparring / stage blending (rl/stability.py sparring_plan); a running round keeps its opponent's
        Node controller until it ends only where the plan is unchanged for that arena."""
        plan = list(plan or [])[: self.n_arenas]
        plan += [None] * (self.n_arenas - len(plan))
        for i, want in enumerate(plan):
            have = self.spar[i]
            if is_archetype(want) and is_archetype(have):
                continue  # still a pinned pro arena: it keeps rotating through the archetypes on its own
            self.spar[i] = want

    def _assignment(self) -> list:
        if self.league is not None:
            return list(self.arena_opp)
        base = self.opponents.assignment(self.n_arenas) if self.opponents else ["latest"] * self.n_arenas
        return [f"ctrl:{c}" if c else base[i] for i, c in enumerate(self.spar)]

    def _blue_ctrl(self) -> list:
        """Per-arena Blue controller for Node: an archetype id / stage controller, or None for the stage's own opponent. Always
        a full list, so Node drops a controller the moment an arena goes back to its stage's opponent."""
        if self.league is not None and self.selfplay:
            return [k[5:] if k.startswith("arch:") else None for k in self.arena_opp]
        return list(self.spar)

    def _round_ratings(self, res) -> list | None:
        """Per finished arena: the opponent's rating, or None for an unrated round (pinned pro sparring, a blended previous
        stage, a Pro League archetype). The pinned pro arenas move on to the next core archetype."""
        if self.drill_unrated:
            return [None] * len(res)
        league = self._league_round_end(res)
        if league is not None:
            return league
        if not any(self.spar):
            return None
        own = self.stats.opp_rating if self.stats is not None else 1000.0
        ratings = [own] * len(res)
        for i, r in enumerate(res):
            if i < self.n_arenas and self.spar[i]:
                ratings[i] = None
                if r.get("done") and r.get("reason") != "parked" and is_archetype(self.spar[i]):
                    self.spar[i] = next_archetype(self.spar[i])
        return ratings

    def _league_round_end(self, res) -> list | None:
        """Pro League bookkeeping for the arenas that just finished: per-opponent result, Elo rating of that opponent
        (None = unrated archetype), and a new PFSP opponent for the next round."""
        if self.league is None or not self.selfplay:
            return None
        own = self.stats.elo if self.stats is not None else 1000.0
        ratings = [None] * len(res)
        for i, r in enumerate(res):
            if not r.get("done") or i >= self.n_arenas:
                continue
            opp = self.arena_opp[i]
            if r.get("reason") == "parked":  # the Auto Arena Optimizer stopped this round: no result, same opponent later
                continue
            ratings[i] = self.league.rating(opp, own)
            w = r.get("winner")
            self.league.record(opp, "win" if w == "red" else "loss" if w == "blue" else "draw")
            self.arena_opp[i] = self.league.pick()
            self.opp_lag[i] = self.league.latency_ticks(self.arena_opp[i])
        self.league.set_facing(self.arena_opp)
        return ratings

    def _blue_actions(self):
        if not self.selfplay:
            return None
        groups = []
        assign = self._assignment()
        for i in range(self.n_arenas):
            groups += [assign[i]] * self.team_size
        if self.opponents is None:
            acts = np.stack([np.random.randint(0, d, self.num_envs) for d in self.action_dims], axis=1)
        else:
            acts = self.opponents.act(self._blue_obs, groups, self.action_dims)
        acts = acts.reshape(self.n_arenas, self.team_size, -1)
        if self.league is not None and any(self.opp_lag):  # League Mix: a lagged neural opponent acts one tick late
            prev = self._prev_blue
            fresh = acts.copy()
            if prev is not None and prev.shape == acts.shape:
                for i, lag in enumerate(self.opp_lag[: self.n_arenas]):
                    if lag:
                        acts[i] = prev[i]
            self._prev_blue = fresh
        else:
            self._prev_blue = None
        return acts.tolist()

    def _push_blue(self, blue_obs, fresh_rows=()):
        rows = np.asarray(list(fresh_rows), dtype=np.int64)
        if rows.size:
            self.blue_delay.reset_rows(rows, blue_obs[rows])
            self.blue_stack.reset_rows(rows)
        self._blue_obs = self.blue_stack.push(self.blue_delay.push(blue_obs)).copy()

    @staticmethod
    def _results(reply: dict) -> list:
        """The per-arena results of a reset_all / step_all reply. Anything else means the bot server is shutting down or
        switched mode mid-request: a clean BridgeError (the runner reconnects) instead of a KeyError traceback."""
        if "results" not in reply:
            raise BridgeError(f"bot server answered {reply.get('type', '?')!r} instead of arena results: {str(reply)[:200]}")
        return reply["results"]

    # ---- VecEnv API ---------------------------------------------------------------------------
    def reset(self):
        res = self._results(self.bridge.request({"type": "reset_all"}, timeout=900))
        red_obs, blue_obs, bots, _ = self._split(res)
        self._ready = np.array([bool(b.get("ready")) for b in bots])
        all_rows = np.arange(self.num_envs)
        self.delay.reset_rows(all_rows, red_obs)
        self._push_blue(blue_obs, all_rows)
        return self.delay.push(red_obs)

    def step_async(self, actions):
        acts = np.asarray(actions, dtype=np.int64).reshape(self.n_arenas, self.team_size, -1)
        self._actions = self.rewards.skills.mask_actions(acts)  # items of switched-off skills become "keep item"
        if self.drill_plan:  # micro-skill drills / the custom action-head lock matrix (rl/drills.py)
            self._actions = lock_actions(self._actions, self.drill_plan)

    def step_wait(self):
        msg = {"type": "step_all", "red": self._actions.tolist(), "blue": self._blue_actions(), "blue_ctrl": self._blue_ctrl()}
        reply = self.bridge.request(msg, timeout=120)
        res = self._results(reply)
        self.watch_index = reply.get("watch", self.watch_index)  # the arena the dashboard watches (Brain X-Ray follows it)
        self._ticks += 1  # (reward weights are reloaded between rollouts only: never in the middle of one)
        red_obs, blue_obs, bots, blues = self._split(res)

        n = self.num_envs
        rewards = np.zeros(n, dtype=np.float32)
        dones = np.zeros(n, dtype=bool)
        infos = [{} for _ in range(n)]
        events = []
        fresh = []
        blue_fresh = []
        acted_on_filler = ~self._ready  # this step's action was chosen on a filler observation (arena between rounds)
        for j, b in enumerate(bots):
            ready = bool(b.get("ready"))
            ev = b.get("events") or {}
            events.append(ev if ready else {})
            if ready:
                rewards[j] = self.rewards.compute(ev, j)
            if ready and not self._ready[j]:
                fresh.append(j)  # a new round started for this bot
            if bool(b.get("done")):
                dones[j] = True
                self.rewards.end_round(j)
                infos[j]["TimeLimit.truncated"] = res[j // self.team_size].get("reason") in ("timeout", "stalemate", "parked")
            infos[j]["ev"] = ev
            infos[j]["filler"] = bool(acted_on_filler[j]) and not dones[j]
            self._ready[j] = ready and not dones[j]
        for j, bl in enumerate(blues):
            if bl.get("done") or not bl.get("ready"):
                blue_fresh.append(j)

        for j in fresh:
            self.rewards.end_round(j)  # a new round: the per-round shaping budget starts over
        rewards = np.clip(np.nan_to_num(rewards, nan=0.0, posinf=REWARD_LIMIT, neginf=-REWARD_LIMIT), -REWARD_LIMIT, REWARD_LIMIT)
        if fresh:
            self.delay.reset_rows(fresh, red_obs[fresh])
        seen = self.delay.push(red_obs)
        for j in np.nonzero(dones)[0]:
            infos[j]["terminal_observation"] = seen[j].copy()
            self.delay.reset_rows([j], np.zeros(self.obs_dim, dtype=np.float32))
            seen[j] = 0.0
        self._push_blue(blue_obs, blue_fresh)

        ratings = self._round_ratings(res)
        if self.stats is not None:
            winners = [r.get("winner") if r.get("done") else None for r in res]
            try:
                self.stats.record_tick(rewards, events, dones, winners, ratings)
            except Exception as exc:  # noqa: BLE001 - telemetry is never worth interrupting training or play
                if not getattr(self, "_stats_warned", False):
                    self._stats_warned = True
                    print(f"WARNING: training stats skipped a tick ({type(exc).__name__}: {exc}); training goes on")
        self.active = sum(1 for r in res if r.get("ready"))
        return seen, rewards, dones, infos

    def close(self):
        pass

    # SB3 plumbing (this env has no per-slot gym.Env objects)
    def get_attr(self, attr_name, indices=None):
        return [getattr(self, attr_name, None)] * len(self._get_indices(indices))

    def set_attr(self, attr_name, value, indices=None):
        setattr(self, attr_name, value)

    def env_method(self, method_name, *method_args, indices=None, **method_kwargs):
        return [None] * len(self._get_indices(indices))

    def env_is_wrapped(self, wrapper_class, indices=None):
        return [False] * len(self._get_indices(indices))
