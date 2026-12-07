// Compare pre-chosen long-trend filters on the cached 20-day CMC hourly window (no refetch, 0 credits).
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { runBacktest, WARMUP } from "../src/backtest";
import { ROOT } from "../src/env";

const DATA = join(ROOT, "data"), CACHE = join(DATA, "backtest-h1.json");
if (!existsSync(CACHE)) throw new Error("missing " + CACHE);
const { h1 } = JSON.parse(readFileSync(CACHE, "utf8"));
const state = JSON.parse(readFileSync(join(DATA, "state.json"), "utf8"));
const coins: { symbol: string }[] = state.universe;
const d1: Record<string, any[]> = {};
for (const c of coins) { try { d1[c.symbol] = JSON.parse(readFileSync(join(DATA, "cache", `${c.symbol}.json`), "utf8")).d1 ?? []; } catch { d1[c.symbol] = []; } }
const lo = Math.min(...Object.values(h1).map((a: any) => a[0]?.t ?? Infinity));
const hi = Math.max(...Object.values(h1).map((a: any) => (a.at(-1)?.t ?? 0) + 3600_000));
const rules = ["off", "d1-ema20", "d1-sma20", "d1-up", "h4-ema20", "h4-hhhl"];
const row = (id: string, s: any, st: any) => ({
  id, trades: s.trades, wins: s.wins, winRate: s.winRate, avgR: s.avgR, totalR: s.totalR, pnl: s.pnl,
  maxDD: s.maxDD, maxDDPct: s.maxDDPct, returnPct: s.returnPct, profitFactor: s.profitFactor,
  longs: s.longs, shorts: s.shorts, filled: s.filled, expired: s.expired, placed: st.placed, longBlocked: st.longBlocked ?? 0,
});
const rows = rules.map(id => {
  const r = runBacktest(h1, d1, { fromT: lo, toT: hi, accountUsd: 1000, riskUsd: 10, longFilter: id === "off" ? "" : id });
  return row(id, r.summary, r.stats);
});
const out = { testFrom: Math.min(...Object.values(h1).map((a: any) => a[WARMUP]?.t ?? Infinity)), to: hi, rows };
writeFileSync(join(DATA, "filter-compare.json"), JSON.stringify(out, null, 2));
const fmt = (r: any) => [r.id.padEnd(10), String(r.trades).padStart(3), (r.winRate == null ? "–" : (r.winRate * 100).toFixed(1) + "%").padStart(7),
  (r.avgR >= 0 ? "+" : "") + r.avgR.toFixed(3), (r.totalR >= 0 ? "+" : "") + r.totalR.toFixed(2), "$" + r.pnl.toFixed(2),
  "$" + r.maxDD.toFixed(2), `L ${r.longs.trades}/${r.longs.wins} ${(r.longs.totalR >= 0 ? "+" : "") + r.longs.totalR.toFixed(2)}R`,
  `S ${r.shorts.trades}/${r.shorts.wins} ${(r.shorts.totalR >= 0 ? "+" : "") + r.shorts.totalR.toFixed(2)}R`, "blocked " + r.longBlocked].join("  ");
console.log("id         n   win%     avgR    totalR   pnl      maxDD   longs                    shorts                   blocked");
for (const r of rows) console.log(fmt(r));
