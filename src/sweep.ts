// Sweep & Reclaim book (paper only). ONE deterministic rule, shared by the live desk and the backtest:
//  • zones come from candles closed by the last 4h close before the bar opened (same levels/bands as the Limit book; score* = candle-only parts),
//  • on each CLOSED 1h bar: price wicked through a zone's far edge and closed back inside it (a stop hunt that failed),
//  • enter at market on the next bar's open (live: the CMC quote right after the close), stop 0.25 × 4h ATR beyond the sweep wick,
//    target = the first S/R level giving ≥ 1.5R after fees (else 2R), half off at 1R and the stop moves to entry, 72h time stop,
//  • shorts are checked first; longs only when the long filter allows. Live default is shorts only (SR_LONGS=off).
import { rrAfterCosts, RULES } from "./guard";
import { atr, hoursIn, levelsFrom, to4h } from "./levels";
import { longTrend, type TrendFilter } from "./trend";
import type { Candle, Level, Side, Zone } from "./types";
import { scoreZones } from "./zones";

const H = 3600_000, H4 = 4 * H, D = 24 * H;
/** long rule of the live S&R book: "off" (default: shorts only), "filter" (longs only if 4h EMA20) or "on" (longs unfiltered); env SR_LONGS */
export const SR_LONGS = ((process.env.SR_LONGS || "off") as "filter" | "off" | "on");
export const SR = { minScore: 50, stopBufAtr: 0.25, partialAtR: 1, partialFrac: 0.5, fallbackR: 2, timeStopH: 72, maxOpen: 6, minRR: RULES.minRR };
export const SR_NOTE = "Sweep & Reclaim: on each closed CMC 1h bar, if price wicked through a scored zone's far edge and closed back inside, enter at market on the next bar (live: the CMC quote right after the close). Stop 0.25 × 4h ATR beyond the sweep wick (≥0.4% from entry), target = first S/R level giving ≥1.5R after 0.05% fees per side (else 2R). Half is closed at +1R and the stop moves to entry; the rest runs to the target or the 72h time stop. The live book is shorts only (SR_LONGS=off); set SR_LONGS=filter to also take longs when the last closed 4h close is above the 4h EMA20, or SR_LONGS=on for unfiltered longs. Zones and score* (structure + activity + reach, rescaled to 100, gate ≥50) come only from candles closed by the last 4h close, so the live book and the backtest run the same code. Max 6 open, one per coin and side, $ risk = account × risk %. Jev is asked about every entry but runs in shadow mode by default: its call is logged, it does not change the trade (set SR_JEV_VETO=on to let a Jev SKIP veto).";
export const scoreStar = (parts: Record<string, number>) => Math.round(((parts.structure ?? 0) + (parts.activity ?? 0) + (parts.reach ?? 0)) * 100 / 60);

export type SrZone = Zone & { star: number };
export type ZoneSnap = { end: number; a4: number; price: number; levels: Level[]; zones: SrZone[]; longOk: TrendFilter };
const snapCache = new Map<string, ZoneSnap | null>();
/** Zones as of the 4h close `end`, from hourly candles closed by then (no look-ahead). Cached per coin and 4h close. */
export function zonesAsOf(sym: string, h1: Candle[], d1: Candle[], end: number): ZoneSnap | null {
  const key = `${sym}|${end}|${h1.length ? h1[0].t : 0}`; if (snapCache.has(key)) return snapCache.get(key)!;
  let j = h1.length; while (j > 0 && h1[j - 1].t + H > end) j--;
  let a = Math.max(0, j - 320); while (a < j && h1[a].t % H4 !== 0) a++;
  const arr = h1.slice(a, j), c4 = to4h(arr).filter(b => b.t + H4 <= end);
  let out: ZoneSnap | null = null;
  if (c4.length >= 30 && arr.length) {
    const a4 = atr(c4), price = arr[arr.length - 1].c, dd = d1.filter(x => x.t + D <= end).slice(-365), recent = arr.slice(-240);
    const levels = levelsFrom(c4.slice(-75), dd, price, a4);
    const zones = scoreZones(sym, price, a4, levels, { funding: 0, liq: null, oiUsd: 0, oiChg4h: null, hoursIn: (lo, hi) => hoursIn(recent, lo, hi) }).map(z => ({ ...z, star: scoreStar(z.parts) }));
    out = { end, a4, price, levels, zones, longOk: longTrend(dd, c4, end) };
  }
  snapCache.set(key, out); if (snapCache.size > 6000) for (const k of [...snapCache.keys()].slice(0, 2000)) snapCache.delete(k);
  return out;
}
/** zones for a bar = the snapshot at the last 4h close at or before the bar OPENED (the bar itself is never part of its own zones) */
export const lastClose4h = (barT: number) => Math.floor(barT / H4) * H4;

/** The closed bar swept a zone and reclaimed it? Shorts are checked first, then longs (only if `longOk`). */
export function sweepSignal(b: Candle, zones: SrZone[], longOk: boolean): { zone: SrZone; side: Side } | null {
  const byStar = zones.filter(z => z.star >= SR.minScore).sort((x, y) => y.star - x.star);
  for (const z of byStar) if (z.side === "short" && b.h > z.hi && b.c < z.hi) return { zone: z, side: "short" };
  if (longOk) for (const z of byStar) if (z.side === "long" && b.l < z.lo && b.c > z.lo) return { zone: z, side: "long" };
  return null;
}
/** Every sweep-and-reclaim on the closed bars (for chart markers), with whether the long filter blocked it. */
export function sweepEvents(sym: string, h1: Candle[], d1: Candle[], lastN = 240) {
  const out: { t: number; side: Side; px: number; zone: [number, number]; star: number; blocked?: string }[] = [];
  for (let i = Math.max(0, h1.length - lastN); i < h1.length; i++) {
    const b = h1[i], snap = zonesAsOf(sym, h1, d1, lastClose4h(b.t)); if (!snap) continue;
    const s = sweepSignal(b, snap.zones, true); if (!s) continue;
    out.push({ t: b.t, side: s.side, px: s.side === "short" ? b.h : b.l, zone: [s.zone.lo, s.zone.hi], star: s.zone.star, ...(s.side === "long" && !snap.longOk.ok ? { blocked: "long filter" } : {}) });
  }
  return out;
}
/** Stop beyond the sweep wick, first level target ≥ 1.5R after fees (else 2R). null = no valid plan. */
export function sweepPlan(side: Side, entry: number, sweepBar: Candle, a4: number, levels: Level[]) {
  const L = side === "long", notes: string[] = [];
  let stop = L ? sweepBar.l - SR.stopBufAtr * a4 : sweepBar.h + SR.stopBufAtr * a4;
  if (Math.abs(entry - stop) < entry * RULES.minStopPct) { stop = L ? entry * (1 - RULES.minStopPct) : entry * (1 + RULES.minStopPct); notes.push(`stop widened to ${RULES.minStopPct * 100}%`); }
  if (L ? stop >= entry : stop <= entry) return null;
  const R = Math.abs(entry - stop), cands = levels.map(l => l.price).filter(p => L ? p > entry : p < entry).sort((a, b) => L ? a - b : b - a);
  let target = cands.find(p => rrAfterCosts(side, entry, stop, p) >= SR.minRR);
  if (target == null) { target = L ? entry + SR.fallbackR * R : entry - SR.fallbackR * R; notes.push(`no level ≥${SR.minRR}R: fixed ${SR.fallbackR}R target`); }
  const rr = rrAfterCosts(side, entry, stop, target); if (rr < SR.minRR) return null;
  return { stop, target, rr: +rr.toFixed(2), notes };
}

export type SrTrade = {
  id: string; book: "sr"; symbol: string; side: Side; status: "open" | "closed"; entry: number; stop: number; stop0: number; target: number;
  qty: number; qtyOpen: number; notional: number; riskUsd: number; rrPlan: number; accountUsd?: number; riskPct?: number;
  signalT: number; createdAt: number; fillT: number; exitT?: number; exitPx?: number; exitReason?: string; pnl: number; r?: number; fees: number;
  partial?: { t: number; px: number; pnl: number }; zone: { id: string; lo: number; hi: number; star: number; score: number; level: number; tf: string };
  sweep: { h: number; l: number; c: number }; reason: string; notes: string[]; jev?: { mode: string; choice: string; probs: string; confidence: number; cost: number | null; veto?: boolean; error?: string };
};
export const sizeSr = (entry: number, stop: number, riskUsd: number, maxNotionalUsd: number) => {
  let qty = riskUsd / (Math.abs(entry - stop) + entry * RULES.feePct * 2); if (qty * entry > maxNotionalUsd) qty = maxNotionalUsd / entry; return qty; };
function closePart(t: SrTrade, px: number, q: number) {
  const dir = t.side === "long" ? 1 : -1, fee = q * (t.entry + px) * RULES.feePct, p = dir * (px - t.entry) * q - fee;
  t.pnl = +(t.pnl + p).toFixed(6); t.fees = +(t.fees + fee).toFixed(6); t.qtyOpen -= q; return p;
}
/** Manage one open trade over a price range [lo, hi] ending at `at` (a closed bar, or a single quote with lo = hi = px).
 *  Conservative order: stop first, then the 1R partial (stop → entry), then the target; time stop on the close. Returns events. */
export function srStep(t: SrTrade, lo: number, hi: number, close: number, at: number, timeStopH = SR.timeStopH): string[] {
  if (t.status !== "open") return [];
  const L = t.side === "long", ev: string[] = [], R = Math.abs(t.entry - t.stop0), oneR = L ? t.entry + SR.partialAtR * R : t.entry - SR.partialAtR * R;
  const fin = (px: number, why: string) => { closePart(t, px, t.qtyOpen); t.status = "closed"; t.exitT = at; t.exitPx = px; t.exitReason = why; t.r = +(t.pnl / t.riskUsd).toFixed(3); ev.push(why); };
  if (L ? lo <= t.stop : hi >= t.stop) { fin(t.stop, t.partial ? "stop at entry (after 1R partial)" : "stop"); return ev; }
  if (!t.partial && (L ? hi >= oneR : lo <= oneR)) { const p = closePart(t, oneR, t.qty * SR.partialFrac); t.partial = { t: at, px: oneR, pnl: +p.toFixed(4) }; t.stop = t.entry; ev.push("1R partial"); }
  if (L ? hi >= t.target : lo <= t.target) { fin(t.target, "target"); return ev; }
  if (at - t.fillT >= timeStopH * H) fin(close, `time stop ${timeStopH}h`);
  return ev;
}
export function srScore(trades: SrTrade[], startEquity: number, since: number, prices: Record<string, number> = {}) {
  const closed = trades.filter(t => t.status === "closed").sort((a, b) => (a.exitT ?? 0) - (b.exitT ?? 0)), open = trades.filter(t => t.status === "open");
  const wins = closed.filter(t => t.pnl > 0).length, pnl = closed.reduce((s, t) => s + t.pnl, 0);
  const upnl = open.reduce((s, t) => { const p = prices[t.symbol]; return p ? s + t.pnl + (t.side === "long" ? 1 : -1) * (p - t.entry) * t.qtyOpen : s + t.pnl; }, 0);
  let eq = startEquity; const curve = [{ t: since, eq }]; for (const t of closed) { eq += t.pnl; curve.push({ t: t.exitT!, eq: +eq.toFixed(2) }); }
  let peak = startEquity, dd = 0; for (const p of curve) { peak = Math.max(peak, p.eq); dd = Math.max(dd, peak - p.eq); }
  return { since, trades: closed.length, wins, losses: closed.length - wins, winRate: closed.length ? wins / closed.length : null, avgR: closed.length ? closed.reduce((s, t) => s + (t.r ?? 0), 0) / closed.length : null,
    totalR: closed.reduce((s, t) => s + (t.r ?? 0), 0), pnl: +pnl.toFixed(2), pnlPct: +(pnl / startEquity * 100).toFixed(3), openPnl: +upnl.toFixed(2), openPnlPct: +(upnl / startEquity * 100).toFixed(3),
    equity: +(startEquity + pnl).toFixed(2), maxDD: +dd.toFixed(2), maxDDPct: +(dd / startEquity * 100).toFixed(3), curve, open: open.length, pending: 0, startEquity };
}

export type SrBtOpts = { fromT: number; toT: number; accountUsd?: number; riskUsd?: number; longs?: "filter" | "off" | "on"; warmup?: number };
/** Backtest of the S&R rule on closed CMC hourly candles: the same zonesAsOf / sweepSignal / sweepPlan / srStep as the live book. */
export function runSweepBacktest(h1: Record<string, Candle[]>, d1: Record<string, Candle[]>, o: SrBtOpts) {
  const account = o.accountUsd ?? 1000, riskUsd = o.riskUsd ?? 10, warm = o.warmup ?? 240, syms = Object.keys(h1), trades: SrTrade[] = [];
  const arr: Record<string, Candle[]> = {}, idx: Record<string, Map<number, number>> = {}, dd: Record<string, Candle[]> = {};
  for (const s of syms) { arr[s] = [...h1[s]].sort((a, b) => a.t - b.t); idx[s] = new Map(arr[s].map((b, i) => [b.t, i])); dd[s] = [...(d1[s] ?? [])].sort((a, b) => a.t - b.t); }
  const stats = { bars: 0, sweeps: 0, longBlocked: 0, capBlocked: 0, dupBlocked: 0, noPlan: 0, entered: 0 };
  for (let bt = Math.ceil(o.fromT / H) * H; bt < o.toT; bt += H) {
    for (const s of syms) { const i = idx[s].get(bt); if (i == null) continue; const b = arr[s][i];
      for (const t of trades) if (t.symbol === s && t.status === "open" && t.fillT <= bt) srStep(t, b.l, b.h, b.c, bt + H); }
    for (const s of syms) { const i = idx[s].get(bt); if (i == null || i < warm || i + 1 >= arr[s].length) continue; stats.bars++;
      const b = arr[s][i], snap = zonesAsOf(s, arr[s], dd[s], lastClose4h(b.t)); if (!snap) continue;
      const longOk = o.longs === "on" ? true : o.longs === "off" ? false : snap.longOk.ok;
      const any = sweepSignal(b, snap.zones, true); if (any) stats.sweeps++;
      const sg = sweepSignal(b, snap.zones, longOk); if (!sg) { if (any) stats.longBlocked++; continue; }
      const open = trades.filter(t => t.status === "open");
      if (open.length >= SR.maxOpen) { stats.capBlocked++; continue; }
      if (open.some(t => t.symbol === s && t.side === sg.side)) { stats.dupBlocked++; continue; }
      const nb = arr[s][i + 1], entry = nb.o, p = sweepPlan(sg.side, entry, b, snap.a4, snap.levels); if (!p) { stats.noPlan++; continue; }
      const qty = sizeSr(entry, p.stop, riskUsd, account * 5), z = sg.zone;
      trades.push({ id: `${s}-${sg.side}-${nb.t}`, book: "sr", symbol: s, side: sg.side, status: "open", entry, stop: p.stop, stop0: p.stop, target: p.target, qty, qtyOpen: qty, notional: qty * entry, riskUsd, rrPlan: p.rr,
        signalT: b.t + H, createdAt: nb.t, fillT: nb.t, pnl: 0, fees: 0, zone: { id: z.id, lo: z.lo, hi: z.hi, star: z.star, score: z.score, level: z.level.price, tf: z.level.tf }, sweep: { h: b.h, l: b.l, c: b.c }, reason: "backtest rule", notes: p.notes });
      stats.entered++;
    }
  }
  const closed = trades.filter(t => t.status === "closed"), first = Math.min(...syms.map(s => arr[s][warm]?.t ?? Infinity)), mid = first + (o.toT - first) / 2;
  const agg = (rs: SrTrade[]) => { const n = rs.length, w = rs.filter(t => t.pnl > 0).length, totR = rs.reduce((s, t) => s + (t.r ?? 0), 0), pnl = rs.reduce((s, t) => s + t.pnl, 0);
    return { trades: n, wins: w, winRate: n ? w / n : null, avgR: n ? totR / n : null, totalR: +totR.toFixed(3), pnl: +pnl.toFixed(2) }; };
  const sorted = [...closed].sort((a, b) => a.exitT! - b.exitT!); let eq = account, peak = account, mdd = 0; const curve = [{ t: first, eq }];
  for (const t of sorted) { eq += t.pnl; peak = Math.max(peak, eq); mdd = Math.max(mdd, peak - eq); curve.push({ t: t.exitT!, eq: +eq.toFixed(2) }); }
  const gp = closed.filter(t => t.pnl > 0).reduce((s, t) => s + t.pnl, 0), gl = -closed.filter(t => t.pnl <= 0).reduce((s, t) => s + t.pnl, 0);
  return { from: first, to: o.toT, mid, account, riskUsd, rule: SR_NOTE, longs: o.longs ?? "filter",
    summary: { ...agg(closed), equity: +eq.toFixed(2), maxDD: +mdd.toFixed(2), maxDDPct: +(mdd / account * 100).toFixed(2), returnPct: +((eq / account - 1) * 100).toFixed(2), profitFactor: gl ? +(gp / gl).toFixed(2) : null,
      longs: agg(closed.filter(t => t.side === "long")), shorts: agg(closed.filter(t => t.side === "short")), partials: closed.filter(t => t.partial).length, stillOpen: trades.length - closed.length,
      half1: agg(closed.filter(t => t.createdAt < mid)), half2: agg(closed.filter(t => t.createdAt >= mid)) },
    stats, curve, trades: sorted.slice(-400) };
}
