'use strict';
// Live AI Combat Coach: watches the learner (Team A / Red) in the training arenas and diagnoses the last 100 engagements
// (one engagement = one finished round in one arena). Each finding has a 1-click fix that the dashboard applies through
// POST /api/coach/fix (config/rewards.json or config/settings.json; never a brain file):
//   early_swing      too many swings below the 0.90 charge        -> early_swing_penalty -0.30
//   retreat_bias     S after landing a hit instead of W           -> forward_pressure_bonus x1.5
//   crit_conversion  few falling crits per landed hit             -> falling_crit_bonus up, empty_jump_penalty stronger
//   tick_jitter      steps drop or lag at 20+ arenas              -> Auto Arena Optimizer on, starting at 5 arenas
//   low_hit_pct      HIT % < 30 over the last 20 rounds           -> Smart Swing Gate on + missed_swing_penalty -0.18
//   too_passive      HITS/MIN < 18 while HIT % > 50               -> forward_pressure_bonus and the combo chain bonuses up
// HIT % = landed / swung melee hits of the learner; HITS/MIN = landed hits per game minute per arena (20 steps = 1 s of game
// time, so 20x training does not inflate it).

const WINDOW = 100;
const MIN_ENGAGEMENTS = 20;
const LIMITS = { early: 12, retreat: 45, crit: 10, ack: 97, lag: 60, overfit_elo: 150, overfit_drop: 10, low_hit: 30, passive_hpm: 18, passive_hit: 50 }; // %, %, %, %, ms, Elo, win % points, %, hits/min, %
const RECENT = 20; // rounds behind the HIT % / HITS/MIN diagnostics
const TICK_S = 0.05; // one environment step = one game tick

const blankRound = () => ({ swings: 0, early: 0, hits: 0, falling: 0, forward: 0, retreat: 0, empty: 0, chains: [], chain: 0, dealt: 0, taken: 0, ticks: 0 });
const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);

class Coach {
  constructor({ window = WINDOW, minEngagements = MIN_ENGAGEMENTS } = {}) {
    this.window = window;
    this.min = minEngagements;
    this.rounds = []; // finished engagements, newest last
    this.open = new Map(); // arena index -> running round
    this.since = Date.now();
  }

  reset() {
    this.rounds = [];
    this.open.clear();
    this.since = Date.now();
  }

  /** One batched training step: every arena's result (bot/arena.js collect()). */
  record(arenas, results) {
    arenas.forEach((a, i) => {
      const r = results[i];
      if (!r || !r.ready || r.reason === 'parked') return;
      let cur = this.open.get(a.index);
      if (!cur) {
        cur = blankRound();
        this.open.set(a.index, cur);
      }
      cur.ticks += 1;
      for (const bot of r.red || []) {
        const ev = bot.events || {};
        if (ev.swing) cur.swings += 1;
        if (ev.early_swing) cur.early += 1;
        if (ev.forward_pressure) cur.forward += 1;
        if (ev.retreat) cur.retreat += 1;
        if (ev.empty_jump) cur.empty += 1;
        if (ev.hit) {
          cur.hits += 1;
          if (ev.falling_crit) cur.falling += 1;
          const combo = Number(ev.combo) || 1;
          if (combo <= 1 && cur.chain) cur.chains.push(cur.chain), (cur.chain = 0);
          cur.chain = Math.max(cur.chain + 1, combo);
        }
        const hurt = Number(ev.damage_taken) || 0;
        cur.taken += hurt;
        if (hurt > 0 && cur.chain) cur.chains.push(cur.chain), (cur.chain = 0);
      }
      for (const bot of r.blue || []) cur.dealt += Number((bot.events || {}).damage_taken) || 0;
      if (r.done) {
        if (cur.chain) cur.chains.push(cur.chain);
        this.rounds.push({ ...cur, chain: undefined, won: r.winner === 'red', lost: r.winner === 'blue', arena: a.index, at: Date.now() });
        if (this.rounds.length > this.window) this.rounds.splice(0, this.rounds.length - this.window);
        this.open.delete(a.index);
      }
    });
  }

  /** Window metrics; `last` = only the newest `last` rounds (the HIT % / HITS/MIN diagnostics use the last 20). */
  metrics(last = null) {
    const rounds = last ? this.rounds.slice(-last) : this.rounds;
    const t = rounds.reduce((s, r) => {
      for (const k of ['swings', 'early', 'hits', 'falling', 'forward', 'retreat', 'empty', 'dealt', 'taken', 'ticks']) s[k] += r[k] || 0;
      s.chains.push(...r.chains);
      s.won += r.won ? 1 : 0;
      s.decided += r.won || r.lost ? 1 : 0;
      return s;
    }, { ...blankRound(), won: 0, decided: 0 });
    return {
      engagements: rounds.length,
      swings: t.swings,
      hits: t.hits,
      retreats: t.retreat,
      early_pct: pct(t.early, t.swings),
      hit_pct: pct(t.hits, t.swings),
      hits_per_min: t.ticks ? Math.round((10 * t.hits) / ((t.ticks * TICK_S) / 60)) / 10 : null,
      game_minutes: round2((t.ticks * TICK_S) / 60),
      retreat_pct: pct(t.retreat, t.retreat + t.forward),
      crit_pct: pct(t.falling, t.hits),
      empty_jumps: t.empty,
      win_pct: pct(t.won, t.decided),
      avg_combo: t.chains.length ? round2(t.chains.reduce((a, b) => a + b, 0) / t.chains.length) : null,
      damage_ratio: t.taken > 0 ? round2(t.dealt / t.taken) : null,
    };
  }

  /**
   * Findings for the dashboard card. ctx: {rewards (current config/rewards.json values), arenas (connected arena count),
   * pacer (Pacer.state()), optimizer (ArenaOptimizer state)}.
   */
  findings(ctx = {}) {
    const m = this.metrics();
    const rw = ctx.rewards || {};
    const out = [];
    const enough = m.engagements >= this.min;
    if (enough && m.swings >= 50 && m.early_pct !== null && m.early_pct >= LIMITS.early) {
      const cur = Number(rw.early_swing_penalty);
      out.push({
        id: 'early_swing',
        severity: m.early_pct >= 25 ? 'high' : 'medium',
        title: 'Early swings',
        detail: `${m.early_pct}% of swings start below the 0.90 attack charge: weak hits, no crits and no sprint knockback.`,
        metric: { label: 'Early swings', unit: '%', before: m.early_pct, target: Math.round(LIMITS.early / 2), better: 'down', max: 100 },
        fix: cur > -0.3 ? { label: 'Set early-swing penalty to -0.30', rewards: { early_swing_penalty: -0.3 } } : null,
        applied: cur <= -0.3 ? 'early_swing_penalty is already -0.30 or stronger: give it a few rollouts' : null,
      });
    }
    if (enough && m.retreats >= 8 && m.retreat_pct !== null && m.retreat_pct >= LIMITS.retreat) {
      const cur = Number(rw.forward_pressure_bonus) || 0;
      const next = round2(Math.min(2, Math.max(cur * 1.5, cur + 0.15)));
      out.push({
        id: 'retreat_bias',
        severity: m.retreat_pct >= 65 ? 'high' : 'medium',
        title: 'Retreat bias',
        detail: `${m.retreat_pct}% of the time the brain backs off (S) after landing a hit instead of keeping pressure (W).`,
        metric: { label: 'Backs off after a hit', unit: '%', before: m.retreat_pct, target: 30, better: 'down', max: 100 },
        fix: next > cur ? { label: `Boost forward pressure ${cur} -> ${next}`, rewards: { forward_pressure_bonus: next } } : null,
        applied: next > cur ? null : 'forward_pressure_bonus is at its maximum',
      });
    }
    if (enough && m.hits >= 40 && m.crit_pct !== null && m.crit_pct < LIMITS.crit) {
      const crit = Number(rw.falling_crit_bonus) || 0;
      const jump = Number(rw.empty_jump_penalty) || 0;
      const nextCrit = round2(Math.min(5, crit * 1.25 + 0.2));
      const nextJump = round2(Math.max(-1, jump * 1.5 - 0.05));
      out.push({
        id: 'crit_conversion',
        severity: m.crit_pct < 4 ? 'high' : 'medium',
        title: 'Low crit conversion',
        detail: `Only ${m.crit_pct}% of landed hits are falling crits (${m.empty_jumps} empty jumps in the window).`,
        metric: { label: 'Falling crits per hit', unit: '%', before: m.crit_pct, target: Math.max(LIMITS.crit + 5, Math.round(m.crit_pct + 8)), better: 'up', max: 100 },
        fix: nextCrit > crit || nextJump < jump
          ? { label: `Raise falling crit ${crit} -> ${nextCrit}, empty jump ${jump} -> ${nextJump}`, rewards: { falling_crit_bonus: nextCrit, empty_jump_penalty: nextJump } }
          : null,
        applied: null,
      });
    }
    const recent = this.metrics(RECENT);
    const enoughRecent = recent.engagements >= RECENT;
    if (enoughRecent && recent.swings >= 30 && recent.hit_pct !== null && recent.hit_pct < LIMITS.low_hit) {
      const gateOn = ((ctx.combat || {}).smart_swing_gate) !== false;
      const miss = Number(rw.missed_swing_penalty);
      const need = !gateOn || !(miss <= -0.18);
      const nextMiss = Math.min(-0.18, Number.isFinite(miss) ? miss : -0.18);
      const fixRewards = { missed_swing_penalty: nextMiss };
      const early = Number(rw.early_swing_penalty);
      if (!(Number.isFinite(early) && early < nextMiss)) fixRewards.early_swing_penalty = round2(Math.max(-2, nextMiss - 0.1)); // spam-clicking keeps costing more than a miss
      out.push({
        id: 'low_hit_pct',
        severity: recent.hit_pct < 15 ? 'high' : 'medium',
        title: 'Excessive Out-of-Range Swings (Low Hit %)',
        detail: `Only ${recent.hit_pct}% of swings landed in the last ${recent.engagements} rounds (${recent.hits} / ${recent.swings}): the brain is air-clicking out of reach or off aim, which resets the weapon cooldown before it arrives.`,
        metric: { label: 'Hit %', unit: '%', before: recent.hit_pct, target: 50, better: 'up', max: 100 },
        fix: need ? { label: 'Enable Smart Swing Gate + missed-swing penalty -0.18', rewards: fixRewards, settings: { combat: { smart_swing_gate: true } } } : null,
        applied: need ? null : 'Smart Swing Gate is on and missed_swing_penalty is -0.18 or stronger: give it a few rollouts',
      });
    }
    if (enoughRecent && recent.hits >= 20 && recent.hit_pct !== null && recent.hit_pct > LIMITS.passive_hit && recent.hits_per_min !== null && recent.hits_per_min < LIMITS.passive_hpm) {
      const fp = Number(rw.forward_pressure_bonus) || 0;
      const next = {
        forward_pressure_bonus: round2(Math.min(2, Math.max(fp + 0.15, fp * 1.3))),
        combo_2_bonus: round2(Math.min(3, (Number(rw.combo_2_bonus) || 0) + 0.2)),
        combo_3_bonus: round2(Math.min(3, (Number(rw.combo_3_bonus) || 0) + 0.25)),
        combo_4_bonus: round2(Math.min(4, (Number(rw.combo_4_bonus) || 0) + 0.3)),
      };
      const grows = Object.entries(next).some(([k, v]) => v > (Number(rw[k]) || 0));
      out.push({
        id: 'too_passive',
        severity: recent.hits_per_min < 10 ? 'high' : 'medium',
        title: 'Too Passive (Low Hits/Min)',
        detail: `Accurate (${recent.hit_pct}% hit) but only ${recent.hits_per_min} hits per minute: the brain waits instead of chaining hits. Target: 18+ hits/min at 50-75 % hit.`,
        metric: { label: 'Hits per minute', unit: '', before: recent.hits_per_min, target: LIMITS.passive_hpm, better: 'up', max: 30 },
        fix: grows ? { label: `Boost forward pressure ${fp} -> ${next.forward_pressure_bonus} and the combo chain bonuses`, rewards: next } : null,
        applied: grows ? null : 'forward pressure and combo bonuses are at their maximum',
      });
    }
    const p = ctx.pacer || {};
    const arenas = Number(ctx.arenas) || 0;
    const opt = ctx.optimizer || {};
    const jitter = (p.ack_pct !== undefined && p.ack_pct !== null && p.ack_pct < LIMITS.ack) || (p.lag_ms !== undefined && p.lag_ms > LIMITS.lag);
    if (arenas >= 20 && jitter && !opt.enabled) {
      out.push({
        id: 'tick_jitter',
        severity: 'medium',
        title: `Tick jitter at ${arenas} arenas`,
        detail: `Only ${p.ack_pct ?? '--'}% of arenas answer each step (lag ${p.lag_ms ?? '--'} ms): this PC cannot keep ${arenas} arenas in step.`,
        metric: { label: 'Arenas answering each step', unit: '%', before: p.ack_pct ?? null, target: 99, better: 'up', max: 100 },
        fix: { label: 'Enable Auto Arena Optimizer (start at 5 arenas)', auto_optimize: { enabled: true, start: 5 } },
        applied: null,
      });
    }
    const anti = antiOverfit(ctx.gauntlet, ctx.league);
    if (anti) out.push(anti);
    const rb = stabilityRollback(ctx.stability, ctx.stability_cfg);
    if (rb) out.push(rb);
    return out;
  }

  summary(ctx = {}) {
    const metrics = this.metrics();
    return { window: this.window, min_engagements: this.min, since: this.since, metrics, recent: this.metrics(RECENT), findings: this.findings(ctx) };
  }
}

/**
 * Anti-Overfit Warning: self-play Elo rose by more than 150 between the two latest Pro Gauntlet runs while their win % fell by
 * more than 10 points: the brain is learning to beat itself, not real fighters. The 1-click fix raises the Pro League
 * archetype sampling share (league.archetype_share, config/settings.json) so more rounds are played against the scripted pros.
 * history: metadata.json gauntlet_history of the active brain (newest last); league: the league settings.
 */
function antiOverfit(history, league = {}) {
  const cards = (Array.isArray(history) ? history : []).filter((c) => c && Number.isFinite(Number(c.elo)) && Number.isFinite(Number(c.win_pct)));
  if (cards.length < 2) return null;
  const [a, b] = cards.slice(-2);
  const elo = round2(Number(b.elo) - Number(a.elo));
  const drop = round2(Number(a.win_pct) - Number(b.win_pct));
  if (!(elo > LIMITS.overfit_elo && drop > LIMITS.overfit_drop)) return null;
  const cur = Number((league || {}).archetype_share ?? 0.35);
  const next = round2(Math.min(0.6, Math.max(cur + 0.15, cur * 1.4)));
  return {
    id: 'anti_overfit',
    severity: 'high',
    title: 'Anti-Overfit Warning',
    detail: `Self-play Elo rose ${elo} (${Math.round(a.elo)} -> ${Math.round(b.elo)}) but the Pro Gauntlet win % fell ${drop} points (${a.win_pct}% -> ${b.win_pct}%): the brain is overfitting to its own self-play.`,
    metric: { label: 'Pro Gauntlet win %', unit: '%', before: Number(b.win_pct), target: Number(a.win_pct), better: 'up', max: 100 },
    fix: next > cur ? { label: `Boost Pro League archetype sampling ${cur} -> ${next}`, settings: { league: { archetype_share: next } } } : null,
    applied: next > cur ? null : 'league.archetype_share is already at its maximum (0.6)',
  };
}

/**
 * Stability rollback (rl/stability.py): the newest fixed-seed benchmark regressed against models/<brain>/last_good/, so the
 * trainer already restored last_good's weights + optimizer and cut the learning rate x0.75. Shown until a later benchmark
 * passes. Two or more rollbacks in a row: the 1-click fix raises the pinned pro sparring share (stability.archetype_share).
 * stab: {state, rollbacks, benchmarks} from Models.stability(active brain); cfg: the stability settings.
 */
function stabilityRollback(stab, cfg = {}) {
  if (!stab || !Array.isArray(stab.benchmarks) || !stab.benchmarks.length) return null;
  const bench = stab.benchmarks;
  if (bench[bench.length - 1].verdict !== 'rollback') return null;
  let streak = 0;
  for (let k = bench.length - 1; k >= 0 && bench[k].verdict === 'rollback'; k--) streak++;
  const last = (stab.rollbacks || [])[stab.rollbacks.length - 1] || {};
  const reasons = (last.reasons || bench[bench.length - 1].reasons || []).join(', ') || 'benchmark regression';
  const scale = Number((stab.state || {}).lr_scale ?? last.lr_scale ?? 1);
  const share = Number((cfg || {}).archetype_share ?? 0.25);
  const next = round2(Math.min(0.5, share + 0.1));
  return {
    id: 'stability_rollback',
    severity: streak >= 2 ? 'high' : 'medium',
    title: streak >= 2 ? `Stability Rollback x${streak}` : 'Stability Rollback',
    detail: `The fixed-seed benchmark regressed (${reasons}): weights and optimizer were rolled back to last_good` +
      `${last.restored_steps ? ` (${Math.round(last.restored_steps / 1000)}k steps)` : ''} and the learning rate scaled to x${round2(scale)}.`,
    fix: streak >= 2 && next > share ? { label: `More pinned pro sparring arenas ${share} -> ${next}`, settings: { stability: { archetype_share: next } } } : null,
    applied: streak >= 2 ? null : 'Rolled back automatically: training continues from last_good with a lower learning rate',
  };
}

module.exports = { Coach, antiOverfit, stabilityRollback, COACH_LIMITS: LIMITS, COACH_WINDOW: WINDOW, COACH_RECENT: RECENT };
