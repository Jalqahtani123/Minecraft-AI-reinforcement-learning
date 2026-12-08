'use strict';
// "Tale of the Tape": the compact post-match scorecard of a 1v1 Match or a 50-Match Pro Gauntlet run (Elo, Hit %, Max Combo,
// Crit %, Win Rate per side). Pure and unit-tested (scripts/tests/brain-xray.test.js): bot/manager.js `_record` feeds it the
// per-step arena results (the same events the Combat Coach reads: swing, hit, crit, combo, win / loss), bot/viewer.js finishes
// it when the match / gauntlet ends and puts `snapshot()` into every frame as `frame.tape`; the dashboard shows it once as a
// dialog and keeps it behind the "Tale of the Tape" button. Nothing is written to disk and no brain is touched.

const SIDES = ['red', 'blue'];
const MAX_COMBO_CAP = 99;
const pct = (n, d) => (d > 0 ? Math.round((1000 * n) / d) / 10 : null);

class TapeTracker {
  constructor() {
    this.seq = 0;
    this.cur = null; // the run being recorded
    this.last = null; // the newest finished run
  }

  get running() {
    return !!this.cur;
  }

  /** Begin a new run (kind 'match' | 'gauntlet'). A run that is still open is dropped. */
  start(kind, meta = {}) {
    // held_*: clicks the Smart Swing Gate held (off_aim / out_of_reach / charging), close_off_aim: off-aim holds inside 2.2 blocks,
    // immune: clicks into the enemy's hurtTime (no damage) - the inputs of the per-fighter diagnosis (bot/coach.js tapeDiagnosis)
    const side = () => ({ swings: 0, hits: 0, crits: 0, max_combo: 0, wins: 0, losses: 0, held_off_aim: 0, held_reach: 0, held_charging: 0, close_off_aim: 0, immune: 0 });
    this.cur = { id: ++this.seq, kind, started_at: Date.now(), rounds: 0, draws: 0, meta: { ...meta }, red: side(), blue: side() };
    return this.cur;
  }

  /** Remember who plays (brain names and their Elo) while the run is open; the latest values win. */
  setMeta(meta) {
    if (this.cur && meta) this.cur.meta = { ...this.cur.meta, ...meta };
  }

  /** One batched step: results = [{ready, done, winner, red: [{ready, events}], blue: [...]}] (parked / not-ready arenas count nothing). */
  feed(results) {
    const c = this.cur;
    if (!c) return;
    for (const r of results || []) {
      if (!r || !r.ready) continue;
      for (const side of SIDES) {
        const t = c[side];
        for (const bot of r[side] || []) {
          const ev = (bot && bot.events) || {};
          if (ev.swing) t.swings += 1;
          if (ev.held === 'off_aim') {
            t.held_off_aim += 1;
            if (Number.isFinite(ev.dist) && ev.dist < 2.2) t.close_off_aim += 1;
          } else if (ev.held === 'out_of_reach') t.held_reach += 1;
          else if (ev.held === 'charging') t.held_charging += 1;
          if (ev.immune_hit) t.immune += 1;
          if (ev.hit) {
            t.hits += 1;
            if (ev.crit) t.crits += 1;
          }
          if (Number.isFinite(ev.combo) && ev.combo > t.max_combo) t.max_combo = Math.min(MAX_COMBO_CAP, ev.combo);
        }
      }
      if (r.done && r.reason !== 'parked') {
        c.rounds += 1;
        if (r.winner === 'red' || r.winner === 'blue') {
          c[r.winner].wins += 1;
          c[r.winner === 'red' ? 'blue' : 'red'].losses += 1;
        } else c.draws += 1;
      }
    }
  }

  /** Close the open run. Returns the finished card, or null when nothing was played (no round, no swing). */
  finish(meta = {}) {
    const c = this.cur;
    this.cur = null;
    if (!c) return null;
    if (!c.rounds && !c.red.swings && !c.blue.swings) return null;
    c.meta = { ...c.meta, ...meta };
    c.finished_at = Date.now();
    this.last = c;
    return this.card(c, true);
  }

  card(c, final) {
    const m = c.meta || {};
    const row = (side) => {
      const t = c[side];
      const who = m[side] || {};
      return {
        side,
        label: who.label || who.brain || (side === 'red' ? 'Red Team' : 'Blue Team'),
        brain: who.brain || null,
        elo: Number.isFinite(Number(who.elo)) ? Math.round(Number(who.elo)) : null,
        hit_pct: pct(t.hits, t.swings),
        max_combo: t.max_combo,
        crit_pct: pct(t.crits, t.hits),
        win_rate: pct(t.wins, c.rounds),
        wins: t.wins, losses: t.losses, swings: t.swings, hits: t.hits, crits: t.crits,
        held_off_aim: t.held_off_aim || 0, held_reach: t.held_reach || 0, held_charging: t.held_charging || 0, close_off_aim: t.close_off_aim || 0, immune: t.immune || 0,
      };
    };
    return {
      id: c.id, kind: c.kind, final: !!final, rounds: c.rounds, draws: c.draws, started_at: c.started_at, finished_at: c.finished_at || null,
      title: c.kind === 'gauntlet' ? '50-Match Pro Gauntlet' : '1v1 Match', note: m.note || null,
      sides: [row('red'), row('blue')],
    };
  }

  /** The card the dashboard shows: the live run while it is open (final false), else the newest finished one (final true), else null. */
  snapshot() {
    if (this.cur && (this.cur.rounds || this.cur.red.swings || this.cur.blue.swings)) return this.card(this.cur, false);
    return this.last ? this.card(this.last, true) : null;
  }
}

module.exports = { TapeTracker };
