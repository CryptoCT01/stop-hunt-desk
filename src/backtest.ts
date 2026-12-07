// Backtest of the desk's zone + plan rules over REAL CMC hourly history (no Jev, no invented inputs).
//  Used (all from CMC OHLCV candles): 4h/1d swing levels, zone bands, the structure/activity/reach parts of the zone score.
//  Dropped: crowding (funding), flush (liquidations) and OI build. CMC has no history of those at our plan, so they are not
//  in the backtest score. The remaining 60 of 100 points are rescaled to 0–100 ("score*") and the live ≥50 gate is applied to it.
//  Jev's judgement is replaced by one fixed rule: entry = middle of the band, stop 0.5 ATR beyond the far edge, first target that gives ≥1.5R
//  after fees (the guard steps further out like it does live). Everything else is the live rulebook (src/guard.ts): $ risk per trade
//  from the sizing settings, 0.05% fees per side, 12h order expiry (opts.ttlH), candidates within 2.5 ATR and 6% of price, stale far orders replaced by nearer ones, cancel on a 4h close beyond the stop, 72h time stop, caps 6 open / 10 pending.
import { guard, limitDistOk, RULES, staleToReplace } from "./guard";
import { targetOptions, type Draft } from "./jev";
import { atr, hoursIn, levelsFrom, to4h } from "./levels";
import { LONG_TREND_RULE, longBlockedWhy, longTrend } from "./trend";
import type { Candle, Side } from "./types";
import { scoreZones } from "./zones";

const H = 3600_000, H4 = 4 * H, D = 24 * H;
/** hours of history needed before the first simulated round (CMC's plan only serves ~30 days of hourly candles, so this is kept short) */
export const WARMUP = 240;
export type BtTrade = { id: string; symbol: string; side: Side; status: "pending" | "open" | "closed" | "expired" | "cancelled"; entry: number; stop: number; target: number; qty: number; notional: number;
  riskUsd: number; createdAt: number; expiresAt: number; fillT?: number; exitT?: number; exitPx?: number; exitReason?: string; pnl?: number; r?: number; score: number; rr: number };
export type BtOpts = { fromT: number; toT: number; minScore?: number; maxCalls?: number; accountUsd?: number; riskUsd?: number; stopBufAtr?: number; longFilter?: string; maxDistAtr?: number; maxDistPct?: number; ttlH?: number; replaceStale?: boolean; sides?: Side[] };
export { scoreStar } from "./sweep";
import { scoreStar } from "./sweep";

export function runBacktest(h1: Record<string, Candle[]>, d1: Record<string, Candle[]>, o: BtOpts) {
  const minScore = o.minScore ?? 50, maxCalls = o.maxCalls ?? 16, account = o.accountUsd ?? 1000, riskUsd = o.riskUsd ?? 10, buf = o.stopBufAtr ?? 0.5, maxNotionalUsd = account * 5;
  const syms = Object.keys(h1), arr: Record<string, Candle[]> = {}, idx: Record<string, Map<number, number>> = {}, byT: Record<string, Map<number, Candle>> = {};
  for (const s of syms) { arr[s] = [...h1[s]].sort((a, b) => a.t - b.t); idx[s] = new Map(arr[s].map((b, i) => [b.t, i])); byT[s] = new Map(arr[s].map(b => [b.t, b])); }
  const trades: BtTrade[] = [], stats = { rounds: 0, zonesSeen: 0, candidates: 0, placed: 0, rejected: {} as Record<string, number>, longFilter: o.longFilter !== undefined ? o.longFilter : LONG_TREND_RULE, longBlocked: 0, replaced: 0 as number };
  const dsort: Record<string, Candle[]> = Object.fromEntries(syms.map(s => [s, [...(d1[s] ?? [])].sort((a, b) => a.t - b.t)]));
  const close = (t: BtTrade, px: number, at: number, why: string) => {
    const dir = t.side === "long" ? 1 : -1, fees = t.qty * (t.entry + px) * RULES.feePct;
    t.status = "closed"; t.exitPx = px; t.exitT = at; t.exitReason = why; t.pnl = dir * (px - t.entry) * t.qty - fees; t.r = t.pnl / t.riskUsd;
  };
  const fill = (t: BtTrade, at: number) => { t.status = "open"; t.fillT = at; };
  const active = () => trades.filter(t => t.status === "pending" || t.status === "open");

  const start = Math.ceil(o.fromT / H) * H;
  for (let bt = start; bt < o.toT; bt += H) {
    const end = bt + H;
    for (const s of syms) {
      const b = byT[s].get(bt); if (!b) continue;
      for (const t of trades) {
        if (t.symbol !== s) continue; const long = t.side === "long";
        if (t.status === "pending") {
          if (bt < t.createdAt) continue;
          if (bt >= t.expiresAt) { t.status = "expired"; t.exitT = t.expiresAt; continue; }
          if (long ? b.l <= t.entry : b.h >= t.entry) { fill(t, end); if (long ? b.l <= t.stop : b.h >= t.stop) close(t, t.stop, end, "stop (same bar as fill)"); }
        } else if (t.status === "open") {
          if (bt < (t.fillT ?? 0)) continue;
          if (long ? b.l <= t.stop : b.h >= t.stop) close(t, t.stop, end, "stop");
          else if (long ? b.h >= t.target : b.l <= t.target) close(t, t.target, end, "target");
          else if (end - (t.fillT ?? end) >= RULES.timeStopH * H) close(t, b.c, end, `time stop ${RULES.timeStopH}h`);
        }
      }
    }
    if (end % H4 !== 0 || end >= o.toT + 1) continue;
    // 4h close: cancel unfilled orders whose zone broke, then plan
    stats.rounds++;
    const cands: { z: ReturnType<typeof scoreZones>[number]; star: number; a4: number; levels: ReturnType<typeof levelsFrom>; price: number }[] = [];
    for (const s of syms) {
      const i = idx[s].get(bt); if (i == null || i < WARMUP) continue; // warm-up: 240 h of band activity (the live window) and ≥60 closed 4h bars for levels
      const price = arr[s][i].c;
      for (const t of trades) if (t.symbol === s && t.status === "pending" && t.createdAt <= end - H4 && (t.side === "long" ? price < t.stop : price > t.stop)) { t.status = "cancelled"; t.exitT = end; }
      let a = Math.max(0, i + 1 - 4 * 80); while (a < i && arr[s][a].t % H4 !== 0) a++;
      const c4 = to4h(arr[s].slice(Math.max(0, a), i + 1)); if (c4.length < 30) continue;
      const a4 = atr(c4), dd = dsort[s].filter(x => x.t + D <= end).slice(-365), recent = arr[s].slice(Math.max(0, i - 239), i + 1);
      const levels = levelsFrom(c4.slice(-75), dd, price, a4);
      const zones = scoreZones(s, price, a4, levels, { funding: 0, liq: null, oiUsd: 0, oiChg4h: null, hoursIn: (lo, hi) => hoursIn(recent, lo, hi) });
      stats.zonesSeen += zones.length;
      for (const side of (o.sides ?? ["long", "short"]) as Side[]) { const z = zones.filter(x => x.side === side && limitDistOk(x, price, o.maxDistAtr ?? RULES.maxDistAtr, o.maxDistPct ?? RULES.maxDistPct))[0]; if (z) { const star = scoreStar(z.parts); if (star >= minScore) cands.push({ z, star, a4, levels, price }); } }
    }
    cands.sort((a, b) => b.star - a.star);
    for (const c of cands.slice(0, maxCalls)) {
      const z = c.z; stats.candidates++;
      if (z.side === "long") {
        const i = idx[z.symbol].get(bt)!;
        let a = Math.max(0, i + 1 - 4 * 80); while (a < i && arr[z.symbol][a].t % H4 !== 0) a++;
        const c4 = to4h(arr[z.symbol].slice(Math.max(0, a), i + 1));
        const f = longTrend(dsort[z.symbol], c4, end, o.longFilter !== undefined ? o.longFilter : LONG_TREND_RULE);
        if (!f.ok) { stats.longBlocked++; const k = longBlockedWhy(f).replace(/[\d.]+/g, "#"); stats.rejected[k] = (stats.rejected[k] ?? 0) + 1; continue; }
      }
      if (active().some(t => t.symbol === z.symbol && t.side === z.side)) continue;
      const targets = targetOptions(z, c.levels, c.a4, c.price), entry = (z.lo + z.hi) / 2;
      const act = active(), w = (o.replaceStale ?? RULES.replaceStale) ? staleToReplace(act, sym => byT[sym].get(bt)?.c, entry, c.price) : null;
      const d: Draft = { take: true, entry, entryChoice: "MID", stopBufAtr: buf, target: targets[0].price, targetChoice: "T1", targetIdx: 0, confidence: 0, probs: "", reason: "backtest rule" };
      const g = guard(d, z, c.a4, targets, w ? act.filter(x => x !== w) : act, { riskUsd, maxNotionalUsd });
      if (!g.ok) { const k = g.why.replace(/[\d.]+/g, "#"); stats.rejected[k] = (stats.rejected[k] ?? 0) + 1; continue; }
      if (w) { w.status = "cancelled"; w.exitT = end; w.exitReason = "replaced by a nearer candidate"; stats.replaced++; }
      const p = g.plan, t: BtTrade = { id: `${z.symbol}-${z.side}-${end}`, symbol: z.symbol, side: z.side, status: "pending", entry: p.entry, stop: p.stop, target: p.target, qty: p.qty, notional: p.notional, riskUsd, createdAt: end, expiresAt: end + (o.ttlH ?? RULES.pendingTtlH) * H, score: c.star, rr: p.rr };
      trades.push(t); stats.placed++;
      if (z.side === "long" ? c.price <= t.entry : c.price >= t.entry) fill(t, end);
    }
  }
  return summarizeBacktest(trades, stats, account, o);
}

export function summarizeBacktest(trades: BtTrade[], stats: any, account: number, o: BtOpts) {
  const closed = trades.filter(t => t.status === "closed").sort((a, b) => a.exitT! - b.exitT!);
  const agg = (rs: BtTrade[]) => { const n = rs.length, w = rs.filter(t => (t.pnl ?? 0) > 0).length, pnl = rs.reduce((s, t) => s + (t.pnl ?? 0), 0), totR = rs.reduce((s, t) => s + (t.r ?? 0), 0);
    return { trades: n, wins: w, winRate: n ? w / n : null, avgR: n ? totR / n : null, totalR: +totR.toFixed(3), pnl: +pnl.toFixed(2) }; };
  let eq = account, peak = account, dd = 0; const curve = [{ t: o.fromT, eq }];
  for (const t of closed) { eq += t.pnl!; curve.push({ t: t.exitT!, eq: +eq.toFixed(2) }); peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  const perCoin = [...new Set(closed.map(t => t.symbol))].sort().map(s => ({ symbol: s, ...agg(closed.filter(t => t.symbol === s)) }));
  const bucket = (lo: number, hi: number) => agg(closed.filter(t => t.score >= lo && t.score < hi));
  const gp = closed.filter(t => t.pnl! > 0).reduce((s, t) => s + t.pnl!, 0), gl = -closed.filter(t => t.pnl! <= 0).reduce((s, t) => s + t.pnl!, 0);
  return { from: o.fromT, to: o.toT, account, riskUsd: o.riskUsd ?? 10, summary: { ...agg(closed), equity: +eq.toFixed(2), maxDD: +dd.toFixed(2), maxDDPct: +(dd / account * 100).toFixed(2), returnPct: +((eq / account - 1) * 100).toFixed(2), profitFactor: gl ? +(gp / gl).toFixed(2) : null,
      longs: agg(closed.filter(t => t.side === "long")), shorts: agg(closed.filter(t => t.side === "short")),
      filled: trades.filter(t => t.fillT != null).length, expired: trades.filter(t => t.status === "expired").length, cancelled: trades.filter(t => t.status === "cancelled").length,
      stillOpen: trades.filter(t => t.status === "open").length, stillPending: trades.filter(t => t.status === "pending").length },
    byScore: [["50–94", 50, 95], ["95–99", 95, 100], ["100", 100, 1000]].map(([l, lo, hi]) => ({ label: l, ...bucket(lo as number, hi as number) })),
    perCoin, stats, curve, trades: closed.slice(-400).map(t => ({ ...t })) };
}
