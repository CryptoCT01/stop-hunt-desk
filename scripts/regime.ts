// Regime test (research, paper only): a DAILY-bar version of the Sweep & Reclaim rule over ~26 months of real CMC daily OHLCV,
// with and without a long/short regime switch. Uses the same sweepSignal / sweepPlan / srStep as the live S&R book.
// Data (fetched once, cached in data/regime-cache.json): daily OHLCV for the 18-coin universe from 1 Sep 2024, 500 days of
// Fear & Greed (CMC100 history is capped at 10 rows per call, so it is not part of this test). Usage: bun scripts/regime.ts [--refetch]. Writes data/regime.json for the BACKTEST tab.
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { CMC } from "../src/cmc";
import { loadEnv, ROOT } from "../src/env";
import { atr, levelsFrom } from "../src/levels";
import { ema } from "../src/trend";
import { scoreStar, sizeSr, srStep, sweepPlan, sweepSignal, type SrTrade, type SrZone } from "../src/sweep";
import type { Candle, Side } from "../src/types";
import { scoreZones } from "../src/zones";

loadEnv();
const DATA = join(ROOT, "data"), CACHE = join(DATA, "regime-cache.json"), D = 86400_000, START = "2024-09-01";
const coins: { id: number; symbol: string }[] = JSON.parse(readFileSync(join(DATA, "state.json"), "utf8")).universe;
let cache: any = existsSync(CACHE) && !process.argv.includes("--refetch") ? JSON.parse(readFileSync(CACHE, "utf8")) : null;
if (!cache) {
  const cmc = new CMC(process.env.CMC_API_KEY!), k0 = await cmc.keyInfo(), days = Math.floor((Date.now() - Date.parse(START)) / D);
  const d1: Record<string, Candle[]> = {};
  for (let i = 0; i < coins.length; i += 3) { const cs = coins.slice(i, i + 3);
    const j = await cmc.get("/v2/cryptocurrency/ohlcv/historical", { id: cs.map(c => c.id).join(","), time_period: "daily", interval: "daily", time_start: START, count: days });
    for (const c of cs) { const q = j?.data?.[String(c.id)]?.quotes ?? []; d1[c.symbol] = q.map((x: any) => ({ t: Date.parse(x.time_open), o: x.quote.USD.open, h: x.quote.USD.high, l: x.quote.USD.low, c: x.quote.USD.close, v: x.quote.USD.volume })).filter((b: Candle) => b.t + D <= Date.now()); console.log(c.symbol, d1[c.symbol].length, "daily bars"); } }
  const fg = ((await cmc.get("/v3/fear-and-greed/historical", { limit: 500 }))?.data ?? []).map((x: any) => ({ t: +x.timestamp * 1000, v: +x.value })).sort((a: any, b: any) => a.t - b.t);
  // CMC100 history: the endpoint caps count at 10 per call (≈1 credit per 10 days), so a 26-month series would cost ~80 calls; it is not used here.
  const c100: any[] = [];
  const k1 = await cmc.keyInfo();
  cache = { fetchedAt: Date.now(), start: START, d1, fg, c100, credits: { charged: Object.values(cmc.creditsByDay).reduce((a, b) => a + b, 0), monthUsedBefore: k0?.usage?.current_month?.credits_used, monthUsedAfter: k1?.usage?.current_month?.credits_used } };
  writeFileSync(CACHE, JSON.stringify(cache));
}
const d1: Record<string, Candle[]> = cache.d1, syms = Object.keys(d1).filter(s => d1[s].length > 120);
const fgAt = (t: number) => { let v: number | null = null; for (const x of cache.fg) { if (x.t <= t) v = x.v; else break; } return v; };
const btc = d1.BTC ?? [], c100: { t: number; v: number }[] = cache.c100;
const aboveEma = (series: { t: number; v: number }[], t: number, n = 50) => { const xs = series.filter(x => x.t <= t).map(x => x.v); const e = ema(xs, n); return e == null ? null : xs[xs.length - 1] > e; };
const btcSeries = btc.map(b => ({ t: b.t + D, v: b.c })); // a daily bar is known at its close

type Gate = (t: number) => { long: boolean; short: boolean } | null;
const GATES: Record<string, { label: string; gate: Gate }> = {
  both: { label: "No regime switch (longs + shorts)", gate: () => ({ long: true, short: true }) },
  shorts: { label: "Shorts only", gate: () => ({ long: false, short: true }) },
  longs: { label: "Longs only", gate: () => ({ long: true, short: false }) },
  btc50: { label: "BTC daily close vs EMA50: above → longs only, below → shorts only", gate: t => { const a = aboveEma(btcSeries, t); return a == null ? null : { long: a, short: !a }; } },
  btc50s: { label: "BTC vs EMA50: above → both sides, below → shorts only", gate: t => { const a = aboveEma(btcSeries, t); return a == null ? null : { long: a, short: true }; } },
  fg: { label: "Fear & Greed: <40 → shorts only, >60 → longs only, else both", gate: t => { const v = fgAt(t); return v == null ? null : { long: v >= 40, short: v <= 60 }; } },
};
const WARM = 60, TIME_STOP_H = 10 * 24, RISK = 10, ACC = 1000;
function zonesDaily(sym: string, bars: Candle[], i: number): { a: number; levels: any[]; zones: SrZone[] } | null {
  const hist = bars.slice(Math.max(0, i - 365), i); if (hist.length < WARM) return null;   // bars closed BEFORE bar i opened
  const a = atr(hist), price = hist[hist.length - 1].c, recent = hist.slice(-30);
  const levels = levelsFrom([], hist, price, a);
  const zones = scoreZones(sym, price, a, levels, { funding: 0, liq: null, oiUsd: 0, oiChg4h: null, hoursIn: (lo, hi) => recent.filter(b => b.h >= lo && b.l <= hi).length }).map(z => ({ ...z, star: scoreStar(z.parts) }));
  return { a, levels, zones };
}
function run(key: string) {
  const g = GATES[key].gate, trades: SrTrade[] = [], idx: Record<string, Map<number, number>> = {};
  for (const s of syms) idx[s] = new Map(d1[s].map((b, i) => [b.t, i]));
  const days = [...new Set(syms.flatMap(s => d1[s].map(b => b.t)))].sort((a, b) => a - b);
  let gatedDays = 0;
  for (const t of days) {
    for (const s of syms) { const i = idx[s].get(t); if (i == null) continue; const b = d1[s][i]; for (const tr of trades) if (tr.symbol === s && tr.status === "open" && tr.fillT <= t) srStep(tr, b.l, b.h, b.c, t + D, TIME_STOP_H); }
    const gate = g(t + D); if (!gate) continue; gatedDays++;
    for (const s of syms) { const i = idx[s].get(t); if (i == null || i < WARM || i + 1 >= d1[s].length) continue;
      const b = d1[s][i], snap = zonesDaily(s, d1[s], i); if (!snap) continue;
      const zs = snap.zones.filter(z => (z.side === "long" ? gate.long : gate.short));
      const sg = sweepSignal(b, zs, gate.long); if (!sg) continue;
      const open = trades.filter(x => x.status === "open"); if (open.length >= 6 || open.some(x => x.symbol === s && x.side === sg.side)) continue;
      const nb = d1[s][i + 1], p = sweepPlan(sg.side as Side, nb.o, b, snap.a, snap.levels); if (!p) continue;
      const qty = sizeSr(nb.o, p.stop, RISK, ACC * 5), z = sg.zone;
      trades.push({ id: `${s}-${sg.side}-${nb.t}`, book: "sr", symbol: s, side: sg.side, status: "open", entry: nb.o, stop: p.stop, stop0: p.stop, target: p.target, qty, qtyOpen: qty, notional: qty * nb.o, riskUsd: RISK, rrPlan: p.rr,
        signalT: t + D, createdAt: nb.t, fillT: nb.t, pnl: 0, fees: 0, zone: { id: z.id, lo: z.lo, hi: z.hi, star: z.star, score: z.score, level: z.level.price, tf: z.level.tf }, sweep: { h: b.h, l: b.l, c: b.c }, reason: "regime test", notes: p.notes });
    }
  }
  const closed = trades.filter(x => x.status === "closed"), first = Math.min(...syms.map(s => d1[s][WARM]?.t ?? Infinity)), to = Math.max(...days) + D, mid = first + (to - first) / 2;
  const agg = (rs: SrTrade[]) => ({ trades: rs.length, wins: rs.filter(x => x.pnl > 0).length, winRate: rs.length ? +(rs.filter(x => x.pnl > 0).length / rs.length).toFixed(3) : null, totalR: +rs.reduce((a, x) => a + (x.r ?? 0), 0).toFixed(2), pnl: +rs.reduce((a, x) => a + x.pnl, 0).toFixed(2) });
  let eq = ACC, pk = ACC, dd = 0; const curve = [{ t: first, eq }]; for (const x of [...closed].sort((a, b) => a.exitT! - b.exitT!)) { eq += x.pnl; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); curve.push({ t: x.exitT!, eq: +eq.toFixed(2) }); }
  return { key, label: GATES[key].label, from: first, to, mid, gatedDays, ...agg(closed), maxDD: +dd.toFixed(2), longs: agg(closed.filter(x => x.side === "long")), shorts: agg(closed.filter(x => x.side === "short")),
    half1: agg(closed.filter(x => x.createdAt < mid)), half2: agg(closed.filter(x => x.createdAt >= mid)), curve };
}
const rows = Object.keys(GATES).map(run), base = rows.find(r => r.key === "both")!;
// robust = positive in BOTH halves AND better than "no regime switch" in BOTH halves
const robust = rows.filter(r => !["both", "shorts", "longs"].includes(r.key) && r.half1.pnl > 0 && r.half2.pnl > 0 && r.half1.pnl > base.half1.pnl && r.half2.pnl > base.half2.pnl);
const best = robust.sort((a, b) => b.pnl - a.pnl)[0] ?? null;
const out = { generatedAt: Date.now(), fetchedAt: cache.fetchedAt, credits: cache.credits, coins: syms, dailyBars: Object.fromEntries(syms.map(s => [s, d1[s].length])), fgDays: cache.fg.length, fgFrom: cache.fg[0]?.t, c100Days: c100.length, c100From: c100[0]?.t,
  rule: "Daily-bar Sweep & Reclaim: zones from daily swing pivots of the bars closed before the signal day (score* ≥ 50); signal = a daily bar wicks through a zone's far edge and closes back inside; entry at the next day's open; stop 0.25 × daily ATR beyond the wick (≥0.4%); target first level ≥1.5R after 0.05% fees per side (else 2R); half off at 1R, stop to entry; 10-day time stop; max 6 open, one per coin and side; $10 risk on $1,000. Regime is read at the signal day's close (no look-ahead).",
  robustRule: "robust = positive in both halves and better than the no-switch baseline in both halves", decision: best ? { use: best.key, label: best.label } : { use: "h4-ema20", label: "No regime switch was robust: the S&R book keeps the 4h EMA20 long filter" }, rows };
writeFileSync(join(DATA, "regime.json"), JSON.stringify(out));
const f = (x: any) => `${x.trades}/${x.wins} ${x.totalR >= 0 ? "+" : ""}${x.totalR}R $${x.pnl}`;
console.log("window", new Date(base.from).toISOString().slice(0, 10), "→", new Date(base.to).toISOString().slice(0, 10), "split", new Date(base.mid).toISOString().slice(0, 10), "| F&G days", out.fgDays, "from", new Date(out.fgFrom).toISOString().slice(0, 10), "| CMC100 days", out.c100Days, out.c100From ? new Date(out.c100From).toISOString().slice(0, 10) : "");
for (const r of rows) console.log(r.key.padEnd(7), f(r).padEnd(26), "DD $" + r.maxDD, "| H1", f(r.half1), "| H2", f(r.half2), "| L", f(r.longs), "| S", f(r.shorts), "| gated days", r.gatedDays);
console.log("decision", JSON.stringify(out.decision), "credits", JSON.stringify(cache.credits));
