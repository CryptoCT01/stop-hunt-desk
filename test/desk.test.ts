import { describe, expect, test } from "bun:test";
import { CMC, parseDeriv, parseLiqList, parseOhlcv, parseQuotes, trim } from "../src/cmc";
import { scrub } from "../src/env";
import { guard, rrAfterCosts, RULES } from "../src/guard";
import { buildRequest, entryOptions, parseAnswer, targetOptions } from "../src/jev";
import { atr, chartBars, hoursIn, levelsFrom, liveHourly, pivots, to4h, toDaily } from "../src/levels";
import { estCreditsPerDay, SCHEDULE } from "../src/desk";
import { Paper, type Trade } from "../src/paper";
import { scoreZones, zoneBand } from "../src/zones";
import { liqBars, recordLiqHour, backfillLiqHours } from "../src/liqstrip";
import { evalRec, logZones, seedFromPlans, summarize, zoneEntryStop, type ZoneRec } from "../src/scorecard";
import { runBacktest, scoreStar } from "../src/backtest";
import { archiveStamp } from "../src/reset";
import { closed4h, closedDaily, dailyCloseAboveEma20, ema, fourHourCloseAboveEma20, longTrend, sma } from "../src/trend";
import { clampSettings, liqPrice, maxSafeLeverage, mmrFor, portfolio, riskUsdOf, sizeFor, tradeRisk } from "../src/sizing";
import type { Candle, Level, Zone } from "../src/types";

const H = 3600_000;
// test-only synthetic candles (never shown on the dashboard)
const mk = (t: number, o: number, h: number, l: number, c: number, v = 100): Candle => ({ t, o, h, l, c, v });
function wave(n: number, base = 100, amp = 10, period = 24): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < n; i++) { const m = base + amp * Math.sin((i / period) * 2 * Math.PI), p = base + amp * Math.sin(((i - 1) / period) * 2 * Math.PI);
    out.push(mk(Date.UTC(2026, 11, 1) + i * H, p, Math.max(p, m) + 0.5, Math.min(p, m) - 0.5, m, 1000)); }
  return out;
}
const lvl = (price: number, kind: Level["kind"], extra: Partial<Level> = {}): Level => ({ price, kind, touches: 2, tf: "4h", strength: 2, lastT: 0, wickLo: price - 1, wickHi: price + 1, body: kind === "support" ? price + 0.6 : price - 0.6, ...extra });

describe("levels (real candles → S/R)", () => {
  test("to4h aggregates hourly bars into UTC 4h candles", () => {
    const h = [mk(0, 1, 2, 0.5, 1.5, 10), mk(H, 1.5, 3, 1, 2, 10), mk(2 * H, 2, 2.5, 0.2, 1, 10), mk(3 * H, 1, 1.2, 0.9, 1.1, 10), mk(4 * H, 1.1, 1.3, 1, 1.2, 5)];
    const c4 = to4h(h);
    expect(c4.length).toBe(2);
    expect(c4[0]).toEqual({ t: 0, o: 1, h: 3, l: 0.2, c: 1.1, v: 40 });
    expect(c4[1].t).toBe(4 * H);
  });
  test("atr is the mean true range", () => { expect(atr([mk(0, 1, 2, 1, 2), mk(1, 2, 3, 2, 3), mk(2, 3, 4, 3, 4)])).toBeCloseTo(1); });
  test("pivots find swing highs/lows with body edges", () => {
    const p = pivots(to4h(wave(240)), 3);
    expect(p.hi.length).toBeGreaterThan(3); expect(p.lo.length).toBeGreaterThan(3);
    for (const x of p.lo) expect(x.body).toBeGreaterThanOrEqual(x.p);
  });
  test("levelsFrom classifies support below / resistance above price", () => {
    const h1 = wave(300), c4 = to4h(h1), price = h1.at(-1)!.c, ls = levelsFrom(c4, [], price, atr(c4));
    expect(ls.length).toBeGreaterThan(1);
    for (const l of ls) expect(l.kind).toBe(l.price < price ? "support" : "resistance");
    expect(ls.some(l => l.touches >= 2)).toBe(true);
  });
  test("hoursIn counts candles that traded through a band", () => {
    expect(hoursIn([mk(0, 10, 20, 10, 15), mk(H, 15, 16, 14, 15)], 12, 14.5)).toBe(2);
    expect(hoursIn([mk(0, 10, 20, 10, 15)], 30, 40)).toBe(0);
  });
});

describe("zones (real data only)", () => {
  test("band = real wick range, bounded by ATR", () => {
    const b = zoneBand(lvl(100, "support", { wickLo: 98, body: 101 }), 2);
    expect(b.lo).toBe(98); expect(b.hi).toBe(101); // lowest wick → median body edge
    const r = zoneBand(lvl(200, "resistance", { wickHi: 210, body: 199 }), 2);
    expect(r.hi - r.lo).toBeLessThanOrEqual(3 + 1e-9);
  });
  test("support → long zone, resistance → short; positive funding favours long-side hunts", () => {
    const levels = [lvl(95, "support"), lvl(105, "resistance")];
    const ctx = { oiUsd: 1e9, liq: { l1h: 0, s1h: 0, l4h: 80, s4h: 20, l24h: 0, s24h: 0, updated: "" }, hoursIn: () => 12 };
    const zs = scoreZones("BTC", 100, 2, levels, { ...ctx, funding: 0.0001 });
    const L = zs.find(z => z.side === "long")!, S = zs.find(z => z.side === "short")!;
    expect(L.hi).toBeLessThan(100); expect(S.lo).toBeGreaterThan(100);
    expect(L.parts.crowding).toBeGreaterThan(S.parts.crowding);
    expect(L.parts.flush).toBeCloseTo(12); expect(S.parts.flush).toBeCloseTo(3);
    expect(L.score).toBeGreaterThan(S.score);
    expect(Object.keys(L.parts).sort()).toEqual(["activity", "crowding", "flush", "oiBuild", "reach", "structure"]);
  });
  test("OI building over 4h adds points only when a real earlier reading exists", () => {
    const base = { funding: 0, oiUsd: 1, hoursIn: () => 1 };
    const none = scoreZones("B", 100, 2, [lvl(95, "support")], { ...base, oiChg4h: null })[0], up = scoreZones("B", 100, 2, [lvl(95, "support")], { ...base, oiChg4h: 5 })[0];
    expect(none.parts.oiBuild).toBe(0); expect(up.parts.oiBuild).toBe(10); expect(none.why).toContain("building");
  });
  test("no zones without a valid ATR", () => { expect(scoreZones("X", 1, 0, [lvl(0.9, "support")], { funding: 0, oiUsd: 0, hoursIn: () => 0 })).toEqual([]); });
});

describe("live chart candles", () => {
  test("forming hourly bars come from real quote ticks after the last closed bar, so the 4h candle moves", () => {
    const T = Date.UTC(2026, 11, 4, 16), h1 = [mk(T, 100, 101, 99, 100.5), mk(T + H, 100.5, 102, 100, 101)];
    const ticks = [{ t: T + H + 10, p: 999 }, { t: T + 2 * H + 60_000, p: 103 }, { t: T + 2 * H + 120_000, p: 98 }, { t: T + 3 * H + 1000, p: 99.5 }];
    const live = liveHourly(h1, ticks);
    expect(live.length).toBe(4);                              // tick inside a closed bar is ignored
    expect(live[2]).toMatchObject({ t: T + 2 * H, o: 101, h: 103, l: 98, c: 98 });
    expect(live[3]).toMatchObject({ t: T + 3 * H, o: 98, c: 99.5 });
    const c4 = to4h(live); expect(c4.at(-1)!.c).toBe(99.5); expect(c4.at(-1)!.h).toBe(103);
  });
});

describe("credit budget", () => {
  test("planned schedule stays under 85% of a 450k/month plan for 18 coins", () => {
    const perDay = estCreditsPerDay(18); expect(perDay * 30).toBeLessThan(450_000 * 0.85); expect(perDay).toBeGreaterThan(5000);
    expect(SCHEDULE.quotes.everyMs).toBe(60_000);
  });
});

describe("CMC parsing (shapes from real responses)", () => {
  test("quotes by id", () => {
    const q = parseQuotes({ data: { "1": { quote: { USD: { price: 49327.4, percent_change_1h: -0.5, percent_change_24h: -6.1, percent_change_7d: -15, volume_24h: 9e10, market_cap: 9.8e11, last_updated: "2026-12-04T19:30:00.000Z" } } } } }, [{ id: 1, symbol: "BTC", name: "Bitcoin" }]);
    expect(q.BTC.price).toBe(49327.4); expect(q.BTC.ch24h).toBe(-6.1);
  });
  test("ohlcv single-id and multi-id shapes", () => {
    const qs = [{ time_open: "2026-12-04T18:00:00.000Z", quote: { USD: { open: 1, high: 2, low: 0.5, close: 1.5, volume: 9 } } }];
    expect(parseOhlcv({ data: { id: 1, quotes: qs } })[0]).toEqual({ t: Date.parse(qs[0].time_open), o: 1, h: 2, l: 0.5, c: 1.5, v: 9 });
    expect(parseOhlcv({ data: { "1": { id: 1, quotes: qs } } }).length).toBe(1);
  });
  test("derivatives: sums perp OI, excludes outliers, OI-weights funding", () => {
    const p = (ex: string, oi: number, f: number, outlier = false) => ({ category: "perpetual", outlier_detected: outlier, exchange: { exchange_name: ex }, quotes: [{ open_interest: oi }], exchange_reported_quotes: [{ funding_rate: f }] });
    const d = parseDeriv({ data: { market_pairs: [p("Binance", 300, 0.0001), p("OKX", 100, -0.0003), p("Bad", 1e12, 0.01, true)] }, status: { timestamp: "x" } });
    expect(d.oiUsd).toBe(400); expect(d.fundingW).toBeCloseTo((300 * 0.0001 - 100 * 0.0003) / 400); expect(d.venues[0].ex).toBe("Binance"); expect(d.pairs).toBe(2);
  });
  test("liquidations keyed by crypto_id (symbols are not unique)", () => {
    const q = { long_liquidations_1h: 1, short_liquidations_1h: 2, long_liquidations_4h: 3, short_liquidations_4h: 4, long_liquidations_24h: 5, short_liquidations_24h: 6, last_updated: "t" };
    const m = parseLiqList({ data: { cryptocurrencies: [{ symbol: "BTC", crypto_id: 1, quotes: [q] }, { symbol: "BTC", crypto_id: 999, quotes: [{ ...q, long_liquidations_24h: 0 }] }] } });
    expect(m["1"].l24h).toBe(5); expect(m["999"].l24h).toBe(0);
  });
  test("client records evidence, counts credits and never stores the key", async () => {
    const KEY = "abcd1234abcd1234abcd1234abcd1234"; process.env.CMC_API_KEY = KEY;
    let seenHeader = "";
    const fake = async (url: string, init: any) => { seenHeader = init.headers["X-CMC_PRO_API_KEY"]; return new Response(JSON.stringify({ data: { echo: url + KEY }, status: { credit_count: 2, timestamp: "2026-12-04T19:31:16Z" } }), { status: 200 }); };
    const c = new CMC(KEY, fake as any);
    await c.get("/v2/cryptocurrency/quotes/latest", { id: "1" });
    expect(seenHeader).toBe(KEY);
    expect(c.evidence[0].credits).toBe(2); expect(c.evidence[0].status).toBe(200);
    expect(JSON.stringify(c.evidence)).not.toContain(KEY);
    expect(Object.values(c.creditsByDay)[0]).toBe(2);
  });
  test("client throws and records failures", async () => {
    const c = new CMC("k", (async () => new Response(JSON.stringify({ status: { error_message: "plan does not support", credit_count: 0 } }), { status: 403 })) as any);
    await expect(c.get("/v5/x")).rejects.toThrow("plan does not support");
    expect(c.endpointsUsed["/v5/x"].fail).toBe(1);
  });
  test("ohlcvMulti splits a multi-id response by id", async () => {
    const qs = [{ time_open: "2026-12-04T18:00:00.000Z", quote: { USD: { open: 1, high: 2, low: 0.5, close: 1.5, volume: 9 } } }];
    const c = new CMC("k", (async () => new Response(JSON.stringify({ data: { "1": { id: 1, quotes: qs }, "1027": { id: 1027, quotes: [...qs, ...qs] } }, status: { credit_count: 1 } }))) as any);
    const r = await c.ohlcvMulti([1, 1027], "hourly", 30); expect(r["1"].length).toBe(1); expect(r["1027"].length).toBe(2);
    expect(c.byDay[Object.keys(c.byDay)[0]]["/v2/cryptocurrency/ohlcv/historical"]).toEqual({ calls: 1, credits: 1 });
  });
  test("trim keeps evidence small", () => { expect(trim({ a: Array.from({ length: 50 }, (_, i) => i) })).toContain("more"); });
  test("scrub removes OpenRouter keys", () => { expect(scrub("x sk-or-v1-abc123 y")).toBe("x [key] y"); });
});

const zone = (side: "long" | "short", lo: number, hi: number): Zone => ({ id: "z", symbol: "BTC", side, lo, hi, level: lvl(side === "long" ? hi : lo, side === "long" ? "support" : "resistance"), hoursIn: 5, distAtr: 2, score: 70, parts: {}, why: "test" });
describe("Jev request/answer + guardrails", () => {
  const z = zone("long", 95, 97), lv = [lvl(99, "resistance"), lvl(104, "resistance"), lvl(110, "resistance")];
  test("entry options are zone near edge / middle / far wick", () => { expect(entryOptions(z)).toEqual({ NEAR: 97, MID: 96, FAR: 95 }); });
  test("targets: levels beyond entry + 1 ATR, nearest first", () => { expect(targetOptions(z, lv, 1, 100).map(l => l.price)).toEqual([99, 104, 110]); });
  test("request carries only real-data fields (no estimated liquidation clusters)", () => {
    const r = buildRequest({ zone: z, price: 100, a4: 1, trend4h: "down", trendD: "down", funding: 0.0001, oiUsd: 1e9, oiChg4hPct: null, venues: [], liq: null, targets: lv, ch24h: -5 });
    expect(JSON.stringify(r.state)).not.toMatch(/estimat/i);
    expect(Object.keys(r.questions)).toEqual(["action", "entry", "stop_buffer", "target"]);
  });
  test("parseAnswer maps choices to prices", () => {
    const r = buildRequest({ zone: z, price: 100, a4: 1, trend4h: "up", trendD: "up", funding: 0, oiUsd: 0, oiChg4hPct: null, venues: [], liq: null, targets: lv, ch24h: 0 });
    const d = parseAnswer(r, { action: { choice: "TAKE", probabilities: { TAKE: 0.7, SKIP: 0.3 }, confidence: 0.4 }, entry: { choice: "NEAR" }, stop_buffer: { score: 1 }, target: { choice: "T2" } }, z);
    expect(d).toMatchObject({ take: true, entry: 97, stopBufAtr: 0.5, target: 104, targetIdx: 1 });
  });
  test("guard: stop beyond zone, ≥1.5R (target steps out), fixed $ risk", () => {
    const d = { take: true, entry: 97, entryChoice: "NEAR", stopBufAtr: 0.5, target: 99, targetChoice: "T1", targetIdx: 0, confidence: 0.4, probs: "", reason: "" };
    const g = guard(d, z, 1, lv, []); expect(g.ok).toBe(true); if (!g.ok) return;
    expect(g.plan.stop).toBeCloseTo(94.5); expect(g.plan.target).toBe(104); expect(g.plan.rr).toBeGreaterThanOrEqual(1.5);
    const lossAtStop = (g.plan.entry - g.plan.stop) * g.plan.qty + g.plan.qty * g.plan.entry * RULES.feePct * 2; expect(lossAtStop).toBeCloseTo(RULES.riskUsd, 6);
  });
  test("guard rejects skips, low R:R, duplicates and caps", () => {
    const d = { take: true, entry: 97, entryChoice: "NEAR", stopBufAtr: 1, target: 98.5, targetChoice: "T1", targetIdx: 0, confidence: 0, probs: "", reason: "" };
    expect(guard({ ...d, take: false }, z, 1, lv, []).ok).toBe(false);
    expect(guard(d, z, 1, [lvl(98.5, "resistance")], [])).toMatchObject({ ok: false });
    expect(guard(d, z, 1, lv, [{ symbol: "BTC", side: "long", status: "pending" }])).toMatchObject({ ok: false });
    expect(guard(d, z, 1, lv, Array.from({ length: RULES.maxOpen }, (_, i) => ({ symbol: "C" + i, side: "long", status: "open" })))).toMatchObject({ ok: false });
  });
  test("rrAfterCosts includes fees", () => { expect(rrAfterCosts("long", 100, 99, 102, 0)).toBeCloseTo(2); expect(rrAfterCosts("long", 100, 99, 102)).toBeLessThan(2); });
});

describe("paper engine", () => {
  const T0 = Date.UTC(2026, 11, 4, 20);
  const tr = (o: Partial<Trade> = {}): Trade => ({ id: "t", zoneId: "z", symbol: "BTC", side: "long", status: "pending", entry: 100, stop: 98, target: 104, qty: 5, notional: 500, rrPlan: 2, riskUsd: 10, createdAt: T0, expiresAt: T0 + 24 * H, reason: "", jev: { probs: "", confidence: 0, entry: "NEAR", target: "T1", stopBufAtr: 0.5, cost: 0 }, notes: [], zoneScore: 60, ...o });
  test("limit fills on touch, then target closes with fees", () => {
    const p = new Paper(); p.trades.push(tr()); p.tick("BTC", 101, T0 + 1); expect(p.trades[0].status).toBe("pending");
    p.tick("BTC", 99.9, T0 + 2); expect(p.trades[0].status).toBe("open");
    p.tick("BTC", 104.2, T0 + 3); const t = p.trades[0];
    expect(t.status).toBe("closed"); expect(t.exitReason).toBe("target"); expect(t.pnl!).toBeCloseTo(5 * 4 - 5 * 204 * RULES.feePct, 6);
  });
  test("stop closes at the stop price; score counts it", () => {
    const p = new Paper(); p.launchedAt = T0; p.trades.push(tr({ status: "open", fillT: T0 })); p.tick("BTC", 97, T0 + 5);
    const s = p.score(); expect(s.trades).toBe(1); expect(s.wins).toBe(0); expect(s.pnl).toBeLessThan(0); expect(s.curve.length).toBe(2);
  });
  test("hourly bars: fill and stop in the same bar = stop (conservative)", () => {
    const p = new Paper(); p.trades.push(tr()); p.bars("BTC", [mk(T0 + H, 101, 105, 97, 103)]);
    expect(p.trades[0].status).toBe("closed"); expect(p.trades[0].exitReason).toContain("stop");
  });
  test("bars before the order are ignored", () => { const p = new Paper(); p.trades.push(tr()); p.bars("BTC", [mk(T0 - H, 101, 105, 90, 103)]); expect(p.trades[0].status).toBe("pending"); });
  test("pending orders expire and get cancelled when a 4h close breaks the stop", () => {
    const p = new Paper(); p.trades.push(tr(), tr({ id: "u", symbol: "ETH" }));
    p.tick("BTC", 101, T0 + 25 * H); expect(p.trades[0].status).toBe("expired");
    p.invalidate("ETH", [mk(T0 + 4 * H, 100, 101, 96, 97)]); expect(p.trades[1].status).toBe("cancelled");
  });
  test("short side mirrors", () => {
    const p = new Paper(); p.trades.push(tr({ side: "short", entry: 100, stop: 102, target: 96 })); p.tick("BTC", 100.1, T0 + 1); p.tick("BTC", 95.9, T0 + 2);
    expect(p.trades[0].exitReason).toBe("target"); expect(p.trades[0].pnl!).toBeGreaterThan(0);
  });
});

describe("chart candles", () => {
  const D = 86_400_000, t0 = Date.UTC(2026, 11, 1);
  test("toDaily appends a forming UTC day from live hourly bars after the last CMC daily bar", () => {
    const d1 = [mk(t0 - D, 90, 95, 85, 92), mk(t0, 92, 99, 91, 97)];
    const h = [mk(t0 + 23 * H, 97, 98, 96, 97.5), mk(t0 + D, 97.5, 101, 97, 100), mk(t0 + D + H, 100, 100.5, 94, 95)];
    const out = toDaily(d1, h);
    expect(out.length).toBe(3);
    expect(out[2]).toEqual({ t: t0 + D, o: 97.5, h: 101, l: 94, c: 95, v: 0 });
  });
  test("chartBars: 1h includes the live tick bar, 4h drops a leading partial bar, 1d ends with the forming day", () => {
    const h1 = Array.from({ length: 10 }, (_, i) => mk(t0 + 2 * H + i * H, 100 + i, 101 + i, 99 + i, 100.5 + i));
    const ticks = [{ t: t0 + 12 * H + 60_000, p: 111 }, { t: t0 + 12 * H + 120_000, p: 112 }];
    const b1 = chartBars(h1, [], ticks, "1h"); expect(b1.at(-1)!.t).toBe(t0 + 12 * H); expect(b1.at(-1)!.c).toBe(112);
    const b4 = chartBars(h1, [], ticks, "4h"); expect(b4[0].t).toBe(t0 + 4 * H); expect(b4.at(-1)!.c).toBe(112);
    const bd = chartBars(h1, [mk(t0 - D, 1, 2, 0.5, 1.5)], ticks, "1d"); expect(bd.length).toBe(2); expect(bd[1].c).toBe(112);
  });
});

describe("futures sizing", () => {
  test("risk = account × risk %, qty loses exactly that at the stop incl. fees", () => {
    const st = clampSettings({ accountUsd: 2500, riskPct: 2, leverage: 10 }); expect(riskUsdOf(st)).toBe(50);
    const { qty, notional } = sizeFor(100, 98, 50, 0.0005);
    expect(qty * (2 + 100 * 0.0005 * 2)).toBeCloseTo(50, 9); expect(notional).toBeCloseTo(qty * 100, 9);
  });
  test("settings are clamped to sane ranges", () => {
    expect(clampSettings({ accountUsd: -5, riskPct: 50, leverage: 400 })).toEqual({ accountUsd: 10, riskPct: 5, leverage: 125 });
    expect(clampSettings({ accountUsd: "x" as any })).toEqual({ accountUsd: 1000, riskPct: 1, leverage: 5 });
  });
  test("isolated liquidation approximation for long and short", () => {
    expect(liqPrice("long", 100, 10, 0.005)).toBeCloseTo(90.5, 9);   // 100 × (1 − 0.1 + 0.005)
    expect(liqPrice("short", 100, 10, 0.005)).toBeCloseTo(109.5, 9); // 100 × (1 + 0.1 − 0.005)
    expect(liqPrice("long", 50000, 20, 0.004)).toBeCloseTo(47700, 6);
    expect(mmrFor("BTC")).toBe(0.004); expect(mmrFor("DOGE")).toBe(0.005);
  });
  test("max safe leverage keeps liq ≥ 1.5× stop distance from entry", () => {
    // stop 2% away, mmr 0.5% → need 1/L − 0.005 ≥ 0.03 → L ≤ 28.57 → 28x
    expect(maxSafeLeverage(100, 98, 0.005)).toBe(28);
    expect(maxSafeLeverage(100, 102, 0.005)).toBe(28);
    for (const [e, s, side] of [[100, 98, "long"], [100, 103.3, "short"], [0.0585, 0.06028, "short"]] as const) {
      const m = maxSafeLeverage(e, s, 0.005), d = Math.abs(e - s);
      const at = Math.abs(liqPrice(side, e, m, 0.005) - e), over = Math.abs(liqPrice(side, e, m + 1, 0.005) - e);
      expect(at).toBeGreaterThanOrEqual(1.5 * d - 1e-9); expect(over).toBeLessThan(1.5 * d);
    }
    expect(maxSafeLeverage(100, 50, 0.005)).toBe(1);   // very wide stop: 1x
    expect(maxSafeLeverage(100, 99.9, 0.004)).toBe(125); // capped
  });
  test("tradeRisk flags unsafe leverage and portfolio sums margin / effective leverage", () => {
    const t = { symbol: "DOGE", side: "short" as const, entry: 0.0585, stop: 0.06028, qty: 10 / (0.00178 + 0.0585 * 0.001), status: "pending" };
    const ok = tradeRisk(t, 5), bad = tradeRisk(t, 50);
    expect(ok.safe).toBe(true); expect(ok.liqBeyondStop).toBe(true); expect(bad.safe).toBe(false); expect(bad.liqBeyondStop).toBe(false);
    expect(ok.margin).toBeCloseTo(ok.notional / 5, 9);
    const pf = portfolio([t, { ...t, symbol: "ETH", side: "long", entry: 1700, stop: 1650, qty: 0.2, status: "open" }], { accountUsd: 1000, riskPct: 1, leverage: 5 });
    expect(pf.notional).toBeCloseTo(t.qty * 0.0585 + 340, 6); expect(pf.effLev).toBeCloseTo(pf.notional / 1000, 9); expect(pf.margin).toBeCloseTo(pf.notional / 5, 9);
    expect(pf.overAccount).toBe(pf.margin > 1000);
  });
});

describe("liquidation strip (real hourly readings only)", () => {
  const t0 = Date.UTC(2026, 11, 5, 6);
  test("a rolling-1h reading near an hour close is stored as the hour that just ended; others are ignored", () => {
    let hr = recordLiqHour([], t0 + 3600_000 - 30_000, 100, 50);      // 29.5 min… 30 s before 07:00 → hour 06:00
    expect(hr).toEqual([{ t: t0, l: 100, s: 50, d: 30_000 }]);
    hr = recordLiqHour(hr, t0 + 1800_000, 999, 999); expect(hr.length).toBe(1);             // mid-hour: not an hour close
    hr = recordLiqHour(hr, t0 + 3600_000 + 10_000, 120, 60); expect(hr[0]).toEqual({ t: t0, l: 120, s: 60, d: 10_000 }); // closer reading wins
    hr = recordLiqHour(hr, t0 + 3600_000 - 60_000, 1, 1); expect(hr[0].l).toBe(120);       // a farther one does not replace it
  });
  test("backfill from 5-minute readings and alignment to 4h bars (no interpolation: gaps stay blank)", () => {
    const hist = [{ t: t0 + 3600_000 - 60_000, l1h: 10, s1h: 5 }, { t: t0 + 7200_000 - 60_000, l1h: 20, s1h: 8 }];
    const hr = backfillLiqHours([], hist); expect(hr.map(x => x.t)).toEqual([t0, t0 + 3600_000]);
    const b1 = liqBars(hr, [t0 - 3600_000, t0, t0 + 3600_000, t0 + 7200_000], 3600_000); expect(b1.map(x => x.t)).toEqual([t0, t0 + 3600_000]);
    const b4 = liqBars(hr, [t0 - 2 * 3600_000], 4 * 3600_000); expect(b4.length).toBe(1); expect(b4[0]).toMatchObject({ l: 30, s: 13, hours: 2, full: false });
  });
});

describe("zone scorecard", () => {
  const T = Date.UTC(2026, 11, 1, 0, 30), hb = (i: number, o: number, h: number, l: number, c: number) => mk(Date.UTC(2026, 11, 1, 1) + i * H, o, h, l, c);
  const rec = (over: Partial<ZoneRec> = {}): ZoneRec => ({ id: "x", t: T, symbol: "TST", side: "long", score: 60, lo: 98, hi: 102, level: 99, tf: "4h", touches: 3, entry: 100, stop: 96, r: 4, src: "live", status: "watching", ...over });
  test("long: touch, then +1R before the stop = hit; sweep beyond the far edge is recorded", () => {
    const r = rec(); evalRec(r, [hb(0, 103, 104, 100, 101), hb(1, 101, 102, 97.5, 101), hb(2, 101, 105, 100, 104.5)]);
    expect(r.status).toBe("hit"); expect(r.touchT).toBe(Date.UTC(2026, 11, 1, 1)); expect(r.swept).toBe(true);
  });
  test("the touch bar cannot count as a reversal; stop first = broke; 24h of nothing = neither; never reached = unreached", () => {
    const a = rec(); evalRec(a, [hb(0, 103, 105, 99, 104)]); expect(a.status).toBe("reached");     // touched and +1R in one bar: not counted
    const b = rec(); evalRec(b, [hb(0, 103, 104, 100, 101), hb(1, 101, 105, 95, 100)]); expect(b.status).toBe("broke");          // stop and target in one bar: stop first
    const c = rec(); evalRec(c, [hb(0, 103, 104, 100, 101), ...Array.from({ length: 26 }, (_, i) => hb(i + 1, 101, 102, 99.5, 101))]); expect(c.status).toBe("neither");
    const d = rec(); evalRec(d, Array.from({ length: 80 }, (_, i) => hb(i, 110, 112, 108, 110)), T + 80 * H); expect(d.status).toBe("unreached");
    const e = rec({ side: "short", lo: 98, hi: 102, entry: 100, stop: 104 }); evalRec(e, [hb(0, 98, 100.5, 97, 99), hb(1, 99, 99.5, 95.5, 96)]); expect(e.status).toBe("hit");
  });
  test("re-evaluating an open record from a stored touch gives the same answer", () => {
    const bars = [hb(0, 103, 104, 100, 101), hb(1, 101, 102, 99.5, 101), hb(2, 101, 105, 100, 104.5)], r = rec(); evalRec(r, bars.slice(0, 2)); expect(r.status).toBe("reached");
    evalRec(r, bars); expect(r.status).toBe("hit");
  });
  test("summary: hit rate over judged zones, by score bucket; dedupe of overlapping zones; seed from placed plans only", () => {
    const rs = [rec({ status: "hit", score: 75, touchT: 1 }), rec({ status: "broke", score: 75, touchT: 1 }), rec({ status: "hit", score: 55, touchT: 1 }), rec({ status: "neither", score: 40, touchT: 1 }), rec({ status: "unreached", score: 40 })];
    const s = summarize(rs); expect(s.overall.judged).toBe(4); expect(s.overall.hitRate).toBeCloseTo(0.5, 9);
    expect(s.buckets.find(b => b.label === "70+")!.hitRate).toBeCloseTo(0.5, 9); expect(s.buckets.find(b => b.label === "50–70")!.hitRate).toBe(1); expect(s.buckets.find(b => b.label === "<50")!.hit).toBe(0);
    const zone = { id: "TST-long-99", symbol: "TST", side: "long", lo: 98, hi: 102, level: { price: 99, tf: "4h", touches: 3 }, score: 70, distAtr: 2 } as any, recs: ZoneRec[] = [];
    expect(logZones(recs, [{ zone, a4: 2 }], T)).toBe(1); expect(logZones(recs, [{ zone: { ...zone, lo: 99, hi: 103 }, a4: 2 }], T + H)).toBe(0); expect(logZones(recs, [{ zone: { ...zone, distAtr: 12 }, a4: 2 }], T)).toBe(0);
    const seeded: ZoneRec[] = []; seedFromPlans(seeded, [{ outcome: "skipped", symbol: "A", side: "long", t: 1, zone: { lo: 1, hi: 2, score: 60 } }, { outcome: "placed", zoneId: "A-long-1.5", symbol: "A", side: "long", t: 2, zone: { lo: 1, hi: 2, score: 60 }, final: { entry: 1.5, stop: 1.2 } }]);
    expect(seeded.length).toBe(1); expect(seeded[0].level).toBe(1.5);
    const es = zoneEntryStop("long", 98, 102, 2); expect(es.entry).toBe(100); expect(es.stop).toBeCloseTo(97, 9);
  });
});

describe("backtest on candles", () => {
  // deterministic pseudo-random walk (test-only series; the dashboard backtest uses real CMC candles)
  const walk = (n: number, seed = 7) => { let x = seed, p = 100; const out: Candle[] = [];
    for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) % 2147483648; const r = (x / 2147483648 - 0.5) * 3, o = p; p = Math.max(5, p + r + 0.4 * Math.sin(i / 11)); out.push(mk(Date.UTC(2026, 8, 1) + i * H, o, Math.max(o, p) + 0.6, Math.min(o, p) - 0.6, p)); } return out; };
  const dailyOf = (h: Candle[]) => { const m = new Map<number, Candle>(); for (const b of h) { const k = Math.floor(b.t / 86400_000) * 86400_000, c = m.get(k); if (!c) m.set(k, { ...b, t: k }); else { c.h = Math.max(c.h, b.h); c.l = Math.min(c.l, b.l); c.c = b.c; } } return [...m.values()]; };
  test("score* uses only candle-derived parts, rescaled to 100", () => { expect(scoreStar({ structure: 25, activity: 15, reach: 20, crowding: 15, flush: 15, oiBuild: 10 })).toBe(100); expect(scoreStar({ structure: 15, activity: 6, reach: 9, crowding: 99 })).toBe(50); });
  test("no look-ahead: trades that closed before a cut-off are identical when the later candles are removed", () => {
    const A = walk(1500), B = walk(1500, 99), h1 = { AAA: A, BBB: B }, d1 = { AAA: dailyOf(A), BBB: dailyOf(B) };
    const full = runBacktest(h1, d1, { fromT: A[0].t, toT: A[1499].t + H, minScore: 30 });
    const cut = A[1100].t, part = runBacktest({ AAA: A.slice(0, 1100), BBB: B.slice(0, 1100) }, d1, { fromT: A[0].t, toT: cut, minScore: 30 });
    expect(full.summary.trades).toBeGreaterThan(0);
    const key = (r: any) => r.trades.filter((t: any) => t.exitT <= cut - 4 * H).map((t: any) => [t.id, t.entry, t.stop, t.target, t.exitT, t.exitReason, +t.pnl.toFixed(6)].join("|"));
    expect(key(part).length).toBeGreaterThan(0); expect(key(full).filter((k: string) => key(part).includes(k))).toEqual(key(part));
  });
  test("rules hold on every simulated trade: ≥1.5R after fees at plan time, stop beyond entry, $ risk, fees, caps", () => {
    const A = walk(1500, 3), r = runBacktest({ AAA: A }, { AAA: dailyOf(A) }, { fromT: A[0].t, toT: A[1499].t + H, minScore: 30, riskUsd: 10 });
    for (const t of r.trades) { expect(t.rr).toBeGreaterThanOrEqual(1.5); expect(t.side === "long" ? t.stop < t.entry && t.entry < t.target : t.target < t.entry && t.entry < t.stop).toBe(true);
      if (t.exitReason === "stop") expect(t.r).toBeLessThan(-0.99); if (t.exitReason === "target") expect(t.r).toBeGreaterThan(0.5); }
    expect(r.summary.maxDD).toBeGreaterThanOrEqual(0); expect(r.curve.at(-1)!.eq).toBeCloseTo(1000 + r.summary.pnl, 1);
  });
});

describe("CMC evidence raw ring", () => {
  test("keeps ids and the full response text of the last 40 calls only", async () => {
    const c = new CMC("test-key", async () => new Response(JSON.stringify({ data: { n: 1 }, status: { credit_count: 1, timestamp: "t" } }), { status: 200 }));
    for (let i = 0; i < 45; i++) await c.get("/v1/x", { i });
    expect(c.raw.size).toBe(40); const e = c.evidence[0]; expect(e.id).toBeGreaterThan(0); expect(JSON.parse(c.raw.get(e.id!)!).data.n).toBe(1);
    expect(c.evidence.every((x, i, a) => i === 0 || a[i - 1].id! > x.id!)).toBe(true);
  });
});

describe("long trend filter (hard guard)", () => {
  const D = 86_400_000, H4 = 4 * H;
  const days = (n: number, start: number, step: (i: number, p: number) => number) => { const out: Candle[] = []; let p = 100; for (let i = 0; i < n; i++) { const c = step(i, p), t = start + i * D; out.push(mk(t, p, Math.max(p, c) + 1, Math.min(p, c) - 1, c)); p = c; } return out; };
  test("EMA seeds on the SMA of the first n closes, then updates; SMA is the last n", () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toBe(4); expect(ema([1, 1, 1, 1], 3)).toBe(1);
    const e = ema([10, 10, 10, 16], 3)!; expect(e).toBeCloseTo(16 * 0.5 + 10 * 0.5, 9); // k = 2/4 = 0.5
  });
  test("a daily bar is closed only at t + 24h (no look-ahead)", () => {
    const t0 = Date.UTC(2026, 10, 1), d = days(30, t0, (i, p) => p + 1);
    expect(closedDaily(d, t0 + 30 * D - 1).length).toBe(29);
    expect(closedDaily(d, t0 + 30 * D).at(-1)!.t).toBe(t0 + 29 * D);
    const up = dailyCloseAboveEma20(d, t0 + 30 * D); expect(up.ok).toBe(true);
    const down = dailyCloseAboveEma20(days(30, t0, (i, p) => p - 1), t0 + 30 * D); expect(down.ok).toBe(false);
  });
  test("4h close versus 20-bar 4h EMA uses only closed 4h bars", () => {
    const t0 = Date.UTC(2026, 10, 1), up: Candle[] = [], down: Candle[] = []; let p = 100, q = 100;
    for (let i = 0; i < 40; i++) { p += 1; q -= 1; const t = t0 + i * H4; up.push(mk(t, p - 1, p + 0.2, p - 1.2, p)); down.push(mk(t, q + 1, q + 1.2, q - 0.2, q)); }
    const now = t0 + 40 * H4;
    expect(closed4h(up, now - 1).length).toBe(39); expect(fourHourCloseAboveEma20(up, now).ok).toBe(true); expect(fourHourCloseAboveEma20(down, now).ok).toBe(false);
  });
  test("guard rejects a long when the 4h-EMA filter fails, and still allows a short or an allowed long", () => {
    const z = zone("long", 95, 97), lv = [lvl(99, "resistance"), lvl(104, "resistance"), lvl(110, "resistance")];
    const d = { take: true, entry: 97, entryChoice: "NEAR" as const, stopBufAtr: 0.5, target: 99, targetChoice: "T1", targetIdx: 0, confidence: 0.4, probs: "", reason: "" };
    const blocked = { ok: false, id: "h4-ema20", label: "4h close above the 20-bar 4h EMA", detail: "not up" };
    expect(guard(d, z, 1, lv, [], { riskUsd: 10, maxNotionalUsd: 5000, longTrend: blocked }).ok).toBe(false);
    expect(guard(d, z, 1, lv, [], { riskUsd: 10, maxNotionalUsd: 5000, longTrend: { ...blocked, ok: true } }).ok).toBe(true);
    const zs = zone("short", 103, 105), lvs = [lvl(99, "support"), lvl(94, "support"), lvl(90, "support")];
    const ds = { ...d, entry: 105, target: 99, targetIdx: 0 };
    expect(guard(ds, zs, 1, lvs, [], { riskUsd: 10, maxNotionalUsd: 5000, longTrend: blocked }).ok).toBe(true);
  });
  test("Jev request states the hard guard when the filter is passed in", () => {
    const z = zone("long", 95, 97), lv = [lvl(99, "resistance"), lvl(104, "resistance")];
    const r = buildRequest({ zone: z, price: 100, a4: 1, trend4h: "down", trendD: "down", longTrend: { ok: false, label: "4h close above the 20-bar 4h EMA", detail: "not up" }, funding: 0, oiUsd: 0, oiChg4hPct: null, venues: [], liq: null, targets: lv, ch24h: 0 });
    expect((r.state as any).guards.longTrend).toMatchObject({ hard: true, allowed: false });
    expect(r.questions.action.instructions).toMatch(/HARD GUARD/i);
  });
  test("backtest with the 4h-EMA filter places no longs on a falling series", () => {
    const fall: Candle[] = []; let p = 200; const t0 = Date.UTC(2026, 8, 1);
    for (let i = 0; i < 900; i++) { const o = p; p -= 0.15; fall.push(mk(t0 + i * H, o, Math.max(o, p) + 0.4, Math.min(o, p) - 0.4, p)); }
    const d1 = (() => { const m = new Map<number, Candle>(); for (const b of fall) { const k = Math.floor(b.t / D) * D, c = m.get(k); if (!c) m.set(k, { ...b, t: k }); else { c.h = Math.max(c.h, b.h); c.l = Math.min(c.l, b.l); c.c = b.c; } } return [...m.values()]; })();
    const r = runBacktest({ AAA: fall }, { AAA: d1 }, { fromT: fall[0].t, toT: fall[899].t + H, minScore: 30, longFilter: "h4-ema20" });
    expect(r.summary.longs.trades).toBe(0);
    expect(longTrend(d1, [], fall[899].t + H, "h4-ema20").id).toBe("h4-ema20");
  });
  test("archive folder names are UK date-time stamps", () => {
    expect(archiveStamp(Date.UTC(2026, 11, 5, 8, 15, 30))).toBe("20261205-081530-UK");
  });
});

import { runSweepBacktest, sizeSr, SR, srScore, srStep, sweepPlan, sweepSignal, zonesAsOf, type SrTrade, type SrZone } from "../src/sweep";
import { limitDistOk, nearDistPct, staleToReplace } from "../src/guard";
describe("Sweep & Reclaim book (shared live/backtest rule)", () => {
  const zone = (side: "long" | "short", lo: number, hi: number, star = 70): SrZone => ({ id: `X-${side}-${lo}`, symbol: "X", side, lo, hi, level: lvl(side === "long" ? lo : hi, side === "long" ? "support" : "resistance"), hoursIn: 5, distAtr: 1, score: star, parts: {}, why: "", star });
  test("signal: a wick through the far edge that closes back inside; shorts first; longs only when allowed", () => {
    const zs = [zone("short", 110, 112), zone("long", 90, 92)];
    expect(sweepSignal(mk(0, 109, 113, 108, 111), zs, true)?.side).toBe("short");          // high > 112, close 111 < 112
    expect(sweepSignal(mk(0, 109, 113, 108, 112.5), zs, true)).toBeNull();                 // closed above the band: broke, not reclaimed
    expect(sweepSignal(mk(0, 93, 94, 89, 91), zs, true)?.side).toBe("long");
    expect(sweepSignal(mk(0, 93, 94, 89, 91), zs, false)).toBeNull();                       // long filter blocks
    expect(sweepSignal(mk(0, 109, 113, 89, 100), zs, true)?.side).toBe("short");           // both swept: short wins
    expect(sweepSignal(mk(0, 109, 113, 108, 111), [zone("short", 110, 112, 40)], true)).toBeNull(); // score* gate
  });
  test("plan: stop beyond the wick, ≥1.5R after fees, 2R fallback", () => {
    const p = sweepPlan("short", 111, mk(0, 109, 113, 108, 111), 2, [lvl(100, "support")])!;
    expect(p.stop).toBeCloseTo(113.5, 6); expect(p.target).toBe(100); expect(p.rr).toBeGreaterThanOrEqual(1.5);
    const q = sweepPlan("short", 111, mk(0, 109, 113, 108, 111), 2, [])!; expect(q.target).toBeCloseTo(111 - 2 * 2.5, 6);
    expect(sweepPlan("short", 114, mk(0, 109, 113, 108, 111), 2, [])).toBeNull();          // price already beyond the stop
  });
  const mkT = (side: "long" | "short", e: number, st: number, tg: number): SrTrade => { const qty = sizeSr(e, st, 10, 5000);
    return { id: "t", book: "sr", symbol: "X", side, status: "open", entry: e, stop: st, stop0: st, target: tg, qty, qtyOpen: qty, notional: qty * e, riskUsd: 10, rrPlan: 2, signalT: 0, createdAt: 0, fillT: 0, pnl: 0, fees: 0, zone: { id: "", lo: 0, hi: 0, star: 0, score: 0, level: 0, tf: "4h" }, sweep: { h: 0, l: 0, c: 0 }, reason: "", notes: [] }; };
  test("exits: full stop loses ~1R; half at 1R then stop at entry ≈ +0.5R; partial then target", () => {
    const a = mkT("long", 100, 98, 106); srStep(a, 97, 99, 98, H); expect(a.status).toBe("closed"); expect(a.r!).toBeCloseTo(-1, 1);
    const b = mkT("long", 100, 98, 106); srStep(b, 99, 102.5, 102, H); expect(b.partial).toBeTruthy(); expect(b.stop).toBe(100); expect(b.status).toBe("open");
    srStep(b, 99.5, 101, 100, 2 * H); expect(b.status).toBe("closed"); expect(b.exitReason).toContain("after 1R"); expect(b.r!).toBeGreaterThan(0.4); expect(b.r!).toBeLessThan(0.5);
    const c = mkT("short", 100, 102, 94); srStep(c, 97.5, 100.5, 98, H); srStep(c, 93, 99, 94, 2 * H); expect(c.exitReason).toBe("target"); expect(c.r!).toBeGreaterThan(1.8);
    const d = mkT("short", 100, 102, 94); srStep(d, 99.5, 100.5, 99.8, SR.timeStopH * H); expect(d.exitReason).toContain("time stop");
    expect(srScore([a, b, c], 1000, 0).trades).toBe(3);
  });
  test("backtest: no look-ahead (zones use bars closed before the signal bar opened) and the rule's invariants hold", () => {
    let x = 5, p = 100; const A: Candle[] = []; for (let i = 0; i < 1200; i++) { x = (x * 1103515245 + 12345) % 2147483648; const r = (x / 2147483648 - 0.5) * 3, o = p; p = Math.max(5, p + r + 0.5 * Math.sin(i / 9)); A.push(mk(Date.UTC(2026, 8, 1) + i * H, o, Math.max(o, p) + 1.2 * Math.abs(Math.sin(i)), Math.min(o, p) - 1.2 * Math.abs(Math.cos(i)), p)); }
    const d1: Candle[] = []; for (let i = 0; i + 24 <= A.length; i += 24) { const g = A.slice(i, i + 24); d1.push(mk(g[0].t, g[0].o, Math.max(...g.map(b => b.h)), Math.min(...g.map(b => b.l)), g[23].c)); }
    const s1 = zonesAsOf("T", A, d1, A[600].t), s2 = zonesAsOf("T2", A.slice(0, 600), d1, A[600].t);
    expect(JSON.stringify(s1?.zones.map(z => [z.lo, z.hi, z.star]))).toBe(JSON.stringify(s2?.zones.map(z => [z.lo, z.hi, z.star])));
    const r = runSweepBacktest({ T: A }, { T: d1 }, { fromT: A[0].t, toT: A.at(-1)!.t + H, longs: "on" });
    expect(r.summary.trades).toBeGreaterThan(0);
    for (const t of r.trades) { expect(t.rrPlan).toBeGreaterThanOrEqual(1.5); expect(t.fillT).toBeGreaterThan(t.signalT - 1); if (t.exitReason === "stop") expect(t.r!).toBeLessThan(-0.95); }
    expect(r.summary.half1.trades + r.summary.half2.trades).toBe(r.summary.trades);
  });
  test("limit-book gates: live defaults are 8 ATR / no % cap; tighter 2.5 ATR & 6% still work when passed in; stale-replace helper", () => {
    expect(nearDistPct({ side: "short", lo: 106, hi: 108 }, 100)).toBeCloseTo(0.06, 6);
    expect(limitDistOk({ side: "short", lo: 105, hi: 107, distAtr: 2 }, 100)).toBe(true);
    expect(limitDistOk({ side: "short", lo: 107, hi: 109, distAtr: 2 }, 100)).toBe(true); // 7% is fine under the live 8 ATR / no % cap
    expect(limitDistOk({ side: "short", lo: 103, hi: 104, distAtr: 3 }, 100)).toBe(true);
    expect(limitDistOk({ side: "short", lo: 109, hi: 111, distAtr: 9 }, 100)).toBe(false); // 9 ATR > 8
    expect(limitDistOk({ side: "short", lo: 107, hi: 109, distAtr: 2 }, 100, 2.5, 0.06)).toBe(false);
    expect(limitDistOk({ side: "short", lo: 103, hi: 104, distAtr: 3 }, 100, 2.5, 0.06)).toBe(false);
    const pend = Array.from({ length: 10 }, (_, i) => ({ status: "pending", entry: 100 + i + 1, symbol: "X" + i }));
    expect(staleToReplace(pend, () => 100, 103, 100)?.symbol).toBe("X9");
    expect(staleToReplace(pend, () => 100, 120, 100)).toBeNull();
    expect(staleToReplace(pend.slice(0, 9), () => 100, 101, 100)).toBeNull();
  });
});
