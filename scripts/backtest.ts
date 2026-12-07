// Backtest runner (paper only, read-only CMC calls). Usage: bun scripts/backtest.ts [days=30.4] [--refetch]
// NOTE: this CMC plan serves only ~1 month of hourly candles (the API rejects older start dates), so ~30 days is the maximum.
// 1) fetches ~`days` of real CMC hourly OHLCV for the live universe ONCE (cached in data/backtest-h1.json; ~1 credit per 100 bars),
// 2) replays the desk's zone + plan rules over it (src/backtest.ts) and writes data/backtest.json for the dashboard's BACKTEST tab.
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { CMC } from "../src/cmc";
import { loadEnv, ROOT } from "../src/env";
import { runBacktest, WARMUP } from "../src/backtest";
import { runSweepBacktest } from "../src/sweep";

loadEnv();
const days = +(process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : 30.4), refetch = process.argv.includes("--refetch");
const DATA = join(ROOT, "data"), CACHE = join(DATA, "backtest-h1.json");
const state = JSON.parse(readFileSync(join(DATA, "state.json"), "utf8")), coins: { id: number; symbol: string }[] = state.universe;
const usage = async (cmc: CMC) => { const k = await cmc.keyInfo(); return { used: k?.usage?.current_month?.credits_used, left: k?.usage?.current_month?.credits_left, day: k?.usage?.current_day?.credits_used }; };
let h1: Record<string, any[]> = {}, fetchedAt = 0, credits = 0, before: any = null, after: any = null;
if (!process.env.CMC_API_KEY) throw new Error("CMC_API_KEY missing (.env)");
const cmc = new CMC(process.env.CMC_API_KEY);
before = await usage(cmc);
if (existsSync(CACHE) && !refetch) { const c = JSON.parse(readFileSync(CACHE, "utf8")); h1 = c.h1; fetchedAt = c.fetchedAt; credits = c.credits ?? 0; console.log("using cached history from", new Date(fetchedAt).toISOString()); }
else {
  const c0 = Object.values(cmc.creditsByDay).reduce((a, b) => a + b, 0), count = Math.floor(days * 24);
  for (let i = 0; i < coins.length; i += 3) {
    const ids = coins.slice(i, i + 3), res = await cmc.ohlcvMulti(ids.map(c => c.id), "hourly", count);
    for (const c of ids) { h1[c.symbol] = res[String(c.id)] ?? []; console.log(c.symbol, h1[c.symbol].length, "bars"); }
  }
  credits = Object.values(cmc.creditsByDay).reduce((a, b) => a + b, 0) - c0; fetchedAt = Date.now();
  writeFileSync(CACHE, JSON.stringify({ fetchedAt, credits, days, h1 }));
}
after = await usage(cmc);
const d1: Record<string, any[]> = {};
for (const c of coins) { try { d1[c.symbol] = JSON.parse(readFileSync(join(DATA, "cache", `${c.symbol}.json`), "utf8")).d1 ?? []; } catch { d1[c.symbol] = []; } }
const lo = Math.min(...Object.values(h1).map(a => a[0]?.t ?? Infinity)), hi = Math.max(...Object.values(h1).map(a => (a.at(-1)?.t ?? 0) + 3600_000));
const risk = JSON.parse(existsSync(join(DATA, "settings.json")) ? readFileSync(join(DATA, "settings.json"), "utf8") : "{}");
const account = risk.accountUsd ?? 1000, riskUsd = account * (risk.riskPct ?? 1) / 100;
const r = runBacktest(h1, d1, { fromT: lo, toT: hi, accountUsd: account, riskUsd });
const first = Math.min(...Object.values(h1).map(a => a[WARMUP]?.t ?? Infinity));
// the Limit book before the fix (8 ATR, no % cap, 24h expiry, no stale replacement), for the before/after comparison
const limitOld = runBacktest(h1, d1, { fromT: lo, toT: hi, accountUsd: account, riskUsd, maxDistAtr: 8, maxDistPct: 99, ttlH: 24, replaceStale: false });
// the Sweep & Reclaim book: same src/sweep.ts functions as the live book; "filter" = the live long rule (4h EMA20), plus the two variants for reference
const sr = runSweepBacktest(h1, d1, { fromT: lo, toT: hi, accountUsd: account, riskUsd, longs: "filter" });
const srVariants = (["off", "on"] as const).map(L => { const x = runSweepBacktest(h1, d1, { fromT: lo, toT: hi, accountUsd: account, riskUsd, longs: L }); return { longs: L, summary: x.summary, stats: x.stats }; });
const mid = first + (hi - first) / 2, half = (tr: any[]) => { const f = (rs: any[]) => ({ trades: rs.length, wins: rs.filter(t => t.pnl > 0).length, totalR: +rs.reduce((a, t) => a + t.r, 0).toFixed(2), pnl: +rs.reduce((a, t) => a + t.pnl, 0).toFixed(2) }); return { half1: f(tr.filter(t => t.createdAt < mid)), half2: f(tr.filter(t => t.createdAt >= mid)) }; };
const out = { ...r, testFrom: first, generatedAt: Date.now(), fetchedAt, historyDays: +(((hi - lo) / 86400_000)).toFixed(1), coins: coins.map(c => c.symbol), hourlyBars: Object.fromEntries(Object.entries(h1).map(([k, v]) => [k, v.length])),
  credits: { historyFetch: credits, keyInfoBefore: before, keyInfoAfter: after },
  inputs: { used: ["CMC hourly OHLCV (/v2/cryptocurrency/ohlcv/historical, interval hourly)", "CMC daily OHLCV (365 bars, same endpoint) for 1d levels", "zone score parts that come from candles: structure (25), activity (15), reach (20) → rescaled ×100/60 as score*", "long trend filter: last closed 4h close above the 20-bar 4h EMA (hard guard; shorts not filtered)"],
    dropped: ["crowding (OI-weighted funding, 15): CMC history not available at our plan", "flush (liquidation share, 15): CMC history not available at our plan (liquidations are rolling totals only)", "OI build (10): no OI history", "Jev decisions: replaced by a fixed rule (entry MID of band, stop 0.5 ATR beyond the far edge, first target ≥1.5R)", "daily close-versus-20-day-EMA long filter: tested on this window; it blocked every long, so it was not used"] } };
Object.assign(out, { mid, halves: half(r.trades), limitBefore: { summary: limitOld.summary, stats: limitOld.stats, ...half(limitOld.trades), curve: limitOld.curve }, sr: { ...sr, trades: sr.trades.slice(-200) }, srVariants });
writeFileSync(join(DATA, "backtest.json"), JSON.stringify(out));
const s = out.summary;
console.log("LIMIT before", JSON.stringify({ ...limitOld.summary, ...half(limitOld.trades) }));
console.log("LIMIT after ", JSON.stringify({ ...out.summary, ...out.halves, replaced: out.stats.replaced }));
console.log("S&R         ", JSON.stringify(sr.summary), JSON.stringify(sr.stats));
for (const v of srVariants) console.log("S&R longs=" + v.longs, JSON.stringify(v.summary));
console.log(JSON.stringify({ range: [new Date(out.testFrom).toISOString(), new Date(hi).toISOString()], historyDays: out.historyDays, summary: s, stats: out.stats, byScore: out.byScore, credits: out.credits }, null, 1));
