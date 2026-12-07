// Research only (no desk logic, no live record): compares candidate strategies on the cached ~30-day CMC hourly
// history (data/backtest-h1.json, 0 credits) with the desk's fee and risk rules: $1,000 account, $10 risk per trade,
// 0.05% fee per side, stop ≥0.4% from entry, max 6 open, one per coin and side. Writes data/research-ideas.json.
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { runBacktest, scoreStar, WARMUP } from "../src/backtest";
import { ROOT } from "../src/env";
import { atr, hoursIn, levelsFrom, to4h } from "../src/levels";
import { fourHourCloseAboveEma20 } from "../src/trend";
import type { Candle, Side } from "../src/types";
import { scoreZones } from "../src/zones";

const H = 3600_000, H4 = 4 * H, D = 24 * H, FEE = Number(process.env.FEE ?? 0.0005), BUF = Number(process.env.BUF ?? 0.25), RISK = 10, ACC = 1000, MAXOPEN = 6;
const DATA = join(ROOT, "data"), h1: Record<string, Candle[]> = JSON.parse(readFileSync(join(DATA, "backtest-h1.json"), "utf8")).h1;
const syms = Object.keys(h1); const d1: Record<string, Candle[]> = {};
for (const s of syms) { try { d1[s] = JSON.parse(readFileSync(join(DATA, "cache", `${s}.json`), "utf8")).d1 ?? []; } catch { d1[s] = []; } d1[s].sort((a, b) => a.t - b.t); h1[s].sort((a, b) => a.t - b.t); }
const lo = Math.min(...syms.map(s => h1[s][0].t)), hi = Math.max(...syms.map(s => h1[s].at(-1)!.t + H));
const testFrom = Math.min(...syms.map(s => h1[s][WARMUP]?.t ?? Infinity)), mid = testFrom + (hi - testFrom) / 2;

type T = { sym: string; side: Side; t: number; entry: number; stop: number; target: number; qty: number; exitT?: number; pnl?: number; r?: number; why?: string; partial?: boolean };
const qtyFor = (e: number, s: number) => RISK / (Math.abs(e - s) + e * FEE * 2);
const rsi = (c: number[], n = 14) => { if (c.length < n + 1) return 50; let g = 0, l = 0; for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; d > 0 ? g += d : l -= d; } g /= n; l /= n;
  for (let i = n + 1; i < c.length; i++) { const d = c[i] - c[i - 1]; g = (g * (n - 1) + Math.max(0, d)) / n; l = (l * (n - 1) + Math.max(0, -d)) / n; } return l === 0 ? 100 : 100 - 100 / (1 + g / l); };
const atr1 = (cs: Candle[], n = 14) => atr(cs, n);

/** Event simulator: signal(sym, i) may return an entry at bar i's close. Exits from bar i+1, stop before target in a bar. */
function sim(name: string, signal: (s: string, i: number) => { side: Side; stop: number; target: number } | null, o: { partial?: boolean; timeH?: number } = {}) {
  const trades: T[] = [], open: T[] = [], timeH = o.timeH ?? 72;
  const times = [...new Set(syms.flatMap(s => h1[s].map(b => b.t)))].sort((a, b) => a - b).filter(t => t >= testFrom);
  const idx: Record<string, Map<number, number>> = Object.fromEntries(syms.map(s => [s, new Map(h1[s].map((b, i) => [b.t, i]))]));
  const close = (t: T, px: number, at: number, why: string, part = 1) => { const dir = t.side === "long" ? 1 : -1, q = t.qty * part; const p = dir * (px - t.entry) * q - q * (t.entry + px) * FEE; t.pnl = (t.pnl ?? 0) + p; if (part === 1 || why !== "1R partial") { } return p; };
  for (const bt of times) {
    for (const t of [...open]) { const i = idx[t.sym].get(bt); if (i == null) continue; const b = h1[t.sym][i], L = t.side === "long", R1 = t.entry + (L ? 1 : -1) * Math.abs(t.entry - t.stop) * 1;
      const done = (px: number, why: string, part: number) => { close(t, px, bt + H, why, part); if (why !== "1R partial") { t.exitT = bt + H; t.why = why; t.r = t.pnl! / RISK; open.splice(open.indexOf(t), 1); trades.push(t); } };
      if (L ? b.l <= t.stop : b.h >= t.stop) { done(t.stop, t.partial ? "breakeven/trail" : "stop", t.partial ? 0.5 : 1); continue; }
      if (o.partial && !t.partial && (L ? b.h >= R1 : b.l <= R1)) { close(t, R1, bt + H, "1R partial", 0.5); t.partial = true; t.stop = t.entry; }
      if (L ? b.h >= t.target : b.l <= t.target) { done(t.target, "target", t.partial ? 0.5 : 1); continue; }
      if (bt + H - t.t >= timeH * H) done(b.c, "time", t.partial ? 0.5 : 1);
    }
    for (const s of syms) { const i = idx[s].get(bt); if (i == null || i < WARMUP) continue; if (open.length >= MAXOPEN) break;
      const sg = signal(s, i); if (!sg) continue; if (open.some(t => t.sym === s && t.side === sg.side)) continue;
      const e = h1[s][i].c; let stop = sg.stop; if (Math.abs(e - stop) < e * 0.004) stop = sg.side === "long" ? e * 0.996 : e * 1.004;
      const rr = (Math.abs(sg.target - e) - e * FEE * 2) / (Math.abs(e - stop) + e * FEE * 2); if (rr < 1.5 || (sg.side === "long" ? !(stop < e && e < sg.target) : !(sg.target < e && e < stop))) continue;
      open.push({ sym: s, side: sg.side, t: bt + H, entry: e, stop, target: sg.target, qty: qtyFor(e, stop) });
    }
  }
  return summary(name, trades, open.length);
}
function summary(name: string, tr: { side: string; pnl?: number; r?: number; t?: number; createdAt?: number; exitT?: number }[], still = 0) {
  const c = tr.filter(t => t.pnl != null).sort((a, b) => a.exitT! - b.exitT!); let eq = ACC, pk = ACC, dd = 0; for (const t of c) { eq += t.pnl!; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); }
  const agg = (rs: typeof c) => ({ n: rs.length, wins: rs.filter(t => t.pnl! > 0).length, totalR: +rs.reduce((s, t) => s + (t.r ?? t.pnl! / RISK), 0).toFixed(2), pnl: +rs.reduce((s, t) => s + t.pnl!, 0).toFixed(2) });
  const st = (t: any) => t.t ?? t.createdAt;
  const all = agg(c);
  return { name, ...all, winRate: all.n ? +(all.wins / all.n * 100).toFixed(1) : null, avgR: all.n ? +(all.totalR / all.n).toFixed(3) : null, maxDD: +dd.toFixed(2),
    longs: agg(c.filter(t => t.side === "long")), shorts: agg(c.filter(t => t.side === "short")), half1: agg(c.filter(t => st(t) < mid)), half2: agg(c.filter(t => st(t) >= mid)), still };
}
// FEE (per side, sim rows only; desk rows keep 0.05%) and BUF (stop buffer in 4h ATR) can be overridden for sensitivity runs.
// cached per-4h-round levels/zones (computed only from data closed at that time)
const zc = new Map<string, any>();
function zonesAt(s: string, i: number) {
  const b = h1[s][i], end4 = Math.floor((b.t + H) / H4) * H4, key = s + end4; if (zc.has(key)) return zc.get(key);
  const arr = h1[s].filter(x => x.t + H <= end4).slice(-320), c4 = to4h(arr).filter(x => x.t + H4 <= end4); if (c4.length < 30) { zc.set(key, null); return null; }
  const a4 = atr(c4), price = arr.at(-1)!.c, dd = d1[s].filter(x => x.t + D <= end4).slice(-365), levels = levelsFrom(c4.slice(-75), dd, price, a4), recent = arr.slice(-240);
  const zones = scoreZones(s, price, a4, levels, { funding: 0, liq: null, oiUsd: 0, oiChg4h: null, hoursIn: (l, h) => hoursIn(recent, l, h) }).map(z => ({ ...z, star: scoreStar(z.parts) }));
  const out = { a4, levels, zones, c4, end4 }; zc.set(key, out); return out;
}
const firstLevel = (side: Side, e: number, stop: number, levels: any[]) => { const R = Math.abs(e - stop); const c = levels.filter((l: any) => side === "long" ? l.price > e : l.price < e).map((l: any) => l.price).sort((a: number, b: number) => side === "long" ? a - b : b - a);
  for (const p of c) if ((Math.abs(p - e) - e * FEE * 2) / (R + e * FEE * 2) >= 1.5) return p; return side === "long" ? e + 2 * R : e - 2 * R; };
const trendUp = (s: string, i: number) => { const z = zonesAt(s, i); return z ? fourHourCloseAboveEma20(z.c4, z.end4).ok : false; };

/** Sweep-and-reclaim: the closed 1h bar traded through the zone's far edge and closed back inside/above it. Market entry at that close. */
function reclaim(opts: { trend?: boolean; shortsOnly?: boolean; v37?: boolean; fixed2R?: boolean } = {}) {
  return (s: string, i: number) => { const z = zonesAt(s, i); if (!z) return null; const b = h1[s][i], closes = h1[s].slice(Math.max(0, i - 60), i + 1).map(x => x.c);
    for (const zn of z.zones) { if (zn.star < 50) continue; const L = zn.side === "long"; if (opts.shortsOnly && L) continue;
      const swept = L ? b.l < zn.lo && b.c > zn.lo : b.h > zn.hi && b.c < zn.hi; if (!swept) continue;
      if (opts.trend && L && !trendUp(s, i)) continue;
      if (opts.v37) { const r = rsi(closes), roc = (closes.at(-1)! / closes.at(-6)! - 1) * 100; if (L ? !(roc > -0.2 && r < 45) : !(roc < 0.2 && r > 55)) continue; }
      const stop = L ? b.l - BUF * z.a4 : b.h + BUF * z.a4, e = b.c;
      return { side: zn.side as Side, stop, target: opts.fixed2R ? (L ? e + 2 * (e - stop) : e - 2 * (stop - e)) : firstLevel(zn.side, e, stop, z.levels) }; }
    return null; };
}
/** v37-style standalone: 1h ROC(5) and RSI(14) on closed bars, with the previous bar confirming. Stop 1.5 ATR(1h), target 2R. */
const v37 = (s: string, i: number) => { if (i < 30) return null; const cs = h1[s].slice(i - 60, i + 1), c = cs.map(x => x.c), r = rsi(c), rp = rsi(c.slice(0, -1)), roc = (c.at(-1)! / c.at(-6)! - 1) * 100, a = atr1(cs), e = c.at(-1)!;
  if (roc > 0.2 && r < 40 && rp < 40) return { side: "long" as Side, stop: e - 1.5 * a, target: e + 3 * a };
  if (roc < -0.2 && r > 60 && rp > 60) return { side: "short" as Side, stop: e + 1.5 * a, target: e - 3 * a }; return null; };

const bt = (name: string, x: any) => { const r = runBacktest(h1, d1, { fromT: lo, toT: hi, accountUsd: ACC, riskUsd: RISK, ...x });
  const s = summary(name, r.trades as any); return { ...s, placed: r.stats.placed, filled: r.summary.filled, expired: r.summary.expired }; };
const rows = [
  bt("A0 desk now (limits ≤8 ATR, 4h-EMA long filter)", {}),
  bt("A1 desk, no long filter", { longFilter: "" }),
  bt("A2 desk, shorts only (= F&G<40 regime here)", { sides: ["short"] }),
  bt("A3 desk, limits ≤2 ATR from price", { maxDistAtr: 2 }),
  bt("A4 desk, limits ≤2 ATR, shorts only", { maxDistAtr: 2, sides: ["short"] }),
  sim("B1 sweep-reclaim market entry, target = level ≥1.5R", reclaim()),
  sim("B2 sweep-reclaim + 4h-EMA long filter", reclaim({ trend: true })),
  sim("B3 sweep-reclaim, shorts only (risk-off)", reclaim({ shortsOnly: true })),
  sim("B4 sweep-reclaim + v37 RSI/ROC confirm", reclaim({ v37: true })),
  sim("B5 sweep-reclaim, fixed 2R target", reclaim({ fixed2R: true })),
  sim("B6 sweep-reclaim, half off at 1R, stop to entry", reclaim(), { partial: true }),
  sim("B7 sweep-reclaim shorts only, half at 1R", reclaim({ shortsOnly: true }), { partial: true }),
  sim("C1 v37 ROC/RSI standalone 1h (2R)", v37, { timeH: 24 }),
];
if (!process.env.FEE && !process.env.BUF) writeFileSync(join(DATA, "research-ideas.json"), JSON.stringify({ testFrom, mid, to: hi, coins: syms.length, rows }, null, 1));
const f = (x: any) => `${x.n}/${x.wins} ${x.totalR >= 0 ? "+" : ""}${x.totalR}R $${x.pnl}`;
console.log("window", new Date(testFrom).toISOString(), "→", new Date(hi).toISOString(), "split", new Date(mid).toISOString());
for (const r of rows) console.log([r.name.padEnd(52), String(r.n).padStart(3), String(r.winRate).padStart(5) + "%", String(r.avgR).padStart(7), String(r.totalR).padStart(7) + "R", ("$" + r.pnl).padStart(9), ("DD $" + r.maxDD).padStart(10), "| L " + f(r.longs), "| S " + f(r.shorts), "| H1 " + f(r.half1), "| H2 " + f(r.half2), (r as any).placed != null ? `| placed ${(r as any).placed} filled ${(r as any).filled}` : ""].join(" "));
