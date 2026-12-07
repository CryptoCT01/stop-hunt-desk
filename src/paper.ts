// Paper-trade engine. No exchange orders anywhere: fills are simulated on CMC prices
// (latest quotes every couple of minutes + CMC hourly candle highs/lows to catch wicks between quotes).
import { RULES } from "./guard";
import type { Candle, Side } from "./types";

export type Trade = {
  id: string; zoneId: string; symbol: string; side: Side; status: "pending" | "open" | "closed" | "cancelled" | "expired";
  entry: number; stop: number; target: number; qty: number; notional: number; rrPlan: number; riskUsd: number; accountUsd?: number; riskPct?: number;
  createdAt: number; expiresAt: number; fillT?: number; exitT?: number; exitPx?: number; exitReason?: string;
  r?: number; pnl?: number; fees?: number; reason: string; jev: { probs: string; confidence: number; entry: string; target: string; stopBufAtr: number; cost: number | null; model?: string }; notes: string[]; zoneScore: number;
};
export type JournalEv = { t: number; type: string; tradeId?: string; symbol?: string; msg: string; data?: any };

export class Paper {
  trades: Trade[] = [];
  journal: JournalEv[] = [];
  startEquity = 1000; launchedAt = Date.now();
  constructor(public onJournal?: (e: JournalEv) => void) {}
  log(e: Omit<JournalEv, "t"> & { t?: number }) { const ev = { t: e.t ?? Date.now(), ...e } as JournalEv; this.journal.unshift(ev); this.journal = this.journal.slice(0, 500); this.onJournal?.(ev); }
  active() { return this.trades.filter(t => t.status === "pending" || t.status === "open"); }

  private close(t: Trade, px: number, at: number, why: string) {
    const dir = t.side === "long" ? 1 : -1, fees = t.qty * (t.entry + px) * RULES.feePct;
    t.status = "closed"; t.exitPx = px; t.exitT = at; t.exitReason = why; t.fees = fees;
    t.pnl = +(dir * (px - t.entry) * t.qty - fees).toFixed(4); t.r = +(t.pnl / t.riskUsd).toFixed(3);
    this.log({ t: at, type: "closed", tradeId: t.id, symbol: t.symbol, msg: `${t.symbol} ${t.side} closed (${why}) at ${px} → ${t.pnl >= 0 ? "+" : ""}$${t.pnl.toFixed(2)} (${t.r}R)` });
  }
  private fill(t: Trade, at: number) { t.status = "open"; t.fillT = at; this.log({ t: at, type: "filled", tradeId: t.id, symbol: t.symbol, msg: `${t.symbol} ${t.side} limit filled at ${t.entry}` }); }

  /** a price observation (quote) */
  tick(symbol: string, px: number, at = Date.now()) {
    for (const t of this.trades) {
      if (t.symbol !== symbol) continue;
      const long = t.side === "long";
      if (t.status === "pending") {
        if (at > t.expiresAt) { t.status = "expired"; t.exitT = at; this.log({ t: at, type: "expired", tradeId: t.id, symbol, msg: `${symbol} ${t.side} order expired unfilled after ${RULES.pendingTtlH}h` }); continue; }
        if (long ? px <= t.entry : px >= t.entry) { this.fill(t, at); }
      }
      if (t.status === "open") {
        if (long ? px <= t.stop : px >= t.stop) this.close(t, t.stop, at, "stop");
        else if (long ? px >= t.target : px <= t.target) this.close(t, t.target, at, "target");
        else if (t.fillT && at - t.fillT > RULES.timeStopH * 3600_000) this.close(t, px, at, `time stop ${RULES.timeStopH}h`);
      }
    }
  }
  /** closed CMC hourly bars: catch fills/stops/targets that happened between quotes. Conservative: stop before target within a bar. */
  bars(symbol: string, h1: Candle[]) {
    for (const t of this.trades) {
      if (t.symbol !== symbol || !(t.status === "pending" || t.status === "open")) continue;
      const long = t.side === "long";
      for (const b of h1) {
        const end = b.t + 3600_000;
        if (t.status === "pending") {
          if (b.t < t.createdAt) continue;           // only bars that started after the order was placed
          if (b.t > t.expiresAt) break;
          if (long ? b.l <= t.entry : b.h >= t.entry) { this.fill(t, end); if (long ? b.l <= t.stop : b.h >= t.stop) { this.close(t, t.stop, end, "stop (same bar as fill)"); break; } continue; }
        } else if (t.status === "open") {
          if (b.t < (t.fillT ?? 0)) continue;
          if (long ? b.l <= t.stop : b.h >= t.stop) { this.close(t, t.stop, end, "stop"); break; }
          if (long ? b.h >= t.target : b.l <= t.target) { this.close(t, t.target, end, "target"); break; }
        }
      }
    }
  }
  /** cancel unfilled orders whose zone failed: a closed 4h candle beyond the stop */
  invalidate(symbol: string, c4closed: Candle[]) {
    for (const t of this.trades) {
      if (t.symbol !== symbol || t.status !== "pending") continue;
      const b = c4closed.filter(c => c.t >= t.createdAt).at(-1); if (!b) continue;
      if (t.side === "long" ? b.c < t.stop : b.c > t.stop) { t.status = "cancelled"; t.exitT = Date.now(); this.log({ type: "cancelled", tradeId: t.id, symbol, msg: `${symbol} ${t.side} order cancelled: 4h close beyond the stop before fill (zone broke)` }); }
    }
  }
  score(prices: Record<string, number> = {}) {
    const closed = this.trades.filter(t => t.status === "closed").sort((a, b) => (a.exitT ?? 0) - (b.exitT ?? 0));
    const wins = closed.filter(t => (t.pnl ?? 0) > 0).length, pnl = closed.reduce((s, t) => s + (t.pnl ?? 0), 0);
    const open = this.trades.filter(t => t.status === "open");
    const upnl = open.reduce((s, t) => { const p = prices[t.symbol]; return p ? s + (t.side === "long" ? 1 : -1) * (p - t.entry) * t.qty : s; }, 0);
    let eq = this.startEquity; const curve = [{ t: this.launchedAt, eq }];
    for (const t of closed) { eq += t.pnl ?? 0; curve.push({ t: t.exitT!, eq: +eq.toFixed(2) }); }
    let peak = this.startEquity, dd = 0; for (const p of curve) { peak = Math.max(peak, p.eq); dd = Math.max(dd, peak - p.eq); }
    return { since: this.launchedAt, trades: closed.length, wins, losses: closed.length - wins, winRate: closed.length ? wins / closed.length : null,
      avgR: closed.length ? closed.reduce((s, t) => s + (t.r ?? 0), 0) / closed.length : null, totalR: closed.reduce((s, t) => s + (t.r ?? 0), 0),
      pnl: +pnl.toFixed(2), pnlPct: +(pnl / this.startEquity * 100).toFixed(3), openPnlPct: +(upnl / this.startEquity * 100).toFixed(3), maxDDPct: +(dd / this.startEquity * 100).toFixed(3), openPnl: +upnl.toFixed(2), equity: +(this.startEquity + pnl).toFixed(2), maxDD: +dd.toFixed(2), curve,
      open: open.length, pending: this.trades.filter(t => t.status === "pending").length, startEquity: this.startEquity };
  }
}
