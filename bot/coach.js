'use strict';
// Live AI Combat Coach: watches the learner (Team A / Red) in the training arenas and diagnoses the last 100 engagements
// (one engagement = one finished round in one arena). Each finding has a 1-click fix that the dashboard applies through
// POST /api/coach/fix (config/rewards.json or config/settings.json; never a brain file):
//   early_swing      too many swings below the 0.90 charge        -> early_swing_penalty -0.30
//   retreat_bias     S after landing a hit instead of W           -> forward_pressure_bonus x1.5
//   crit_conversion  few falling crits per landed hit             -> falling_crit_bonus up, empty_jump_penalty stronger
//   tick_jitter      steps drop or lag at 20+ arenas              -> Auto Arena Optimizer on, starting at 5 arenas

const WINDOW = 100;
const MIN_ENGAGEMENTS = 20;
const LIMITS = { early: 12, retreat: 45, crit: 10, ack: 97, lag: 60, overfit_elo: 150, overfit_drop: 10 }; // %, %, %, %, ms, Elo, win % points

const blankRound = () => ({ swings: 0, early: 0, hits: 0, falling: 0, forward: 0, retreat: 0, empty: 0, chains: [], chain: 0, dealt: 0, taken: 0 });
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

  metrics() {
    const t = this.rounds.reduce((s, r) => {
      for (const k of ['swings', 'early', 'hits', 'falling', 'forward', 'retreat', 'empty', 'dealt', 'taken']) s[k] += r[k];
      s.chains.push(...r.chains);
      s.won += r.won ? 1 : 0;
      s.decided += r.won || r.lost ? 1 : 0;
      return s;
    }, { ...blankRound(), won: 0, decided: 0 });
    return {
      engagements: this.rounds.length,
      swings: t.swings,
      hits: t.hits,
      retreats: t.retreat,
      early_pct: pct(t.early, t.swings),
      hit_pct: pct(t.hits, t.swings),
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
        fix: nextCrit > crit || nextJump < jump
          ? { label: `Raise falling crit ${crit} -> ${nextCrit}, empty jump ${jump} -> ${nextJump}`, rewards: { falling_crit_bonus: nextCrit, empty_jump_penalty: nextJump } }
          : null,
        applied: null,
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
        fix: { label: 'Enable Auto Arena Optimizer (start at 5 arenas)', auto_optimize: { enabled: true, start: 5 } },
        applied: null,
      });
    }
    const anti = antiOverfit(ctx.gauntlet, ctx.league);
    if (anti) out.push(anti);
    return out;
  }

  summary(ctx = {}) {
    const metrics = this.metrics();
    return { window: this.window, min_engagements: this.min, since: this.since, metrics, findings: this.findings(ctx) };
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
    fix: next > cur ? { label: `Boost Pro League archetype sampling ${cur} -> ${next}`, settings: { league: { archetype_share: next } } } : null,
    applied: next > cur ? null : 'league.archetype_share is already at its maximum (0.6)',
  };
}

module.exports = { Coach, antiOverfit, COACH_LIMITS: LIMITS, COACH_WINDOW: WINDOW };
