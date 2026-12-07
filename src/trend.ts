// Higher-timeframe trend, from real CMC candles only. Used as a hard guard on long plans
// (shorts are not filtered). All helpers use closed bars: a daily bar is closed at t + 24h,
// a 4h bar at t + 4h, so there is no look-ahead.
import { pivots } from "./levels";
import type { Candle } from "./types";

const D = 86_400_000, H4 = 4 * 3600_000;
export const EMA_N = 20; // single pre-chosen length; not swept

export type TrendFilter = { ok: boolean; id: string; label: string; detail: string; close?: number; ma?: number };

export function closedDaily(d1: Candle[], now: number): Candle[] {
  return d1.filter(b => b.t + D <= now).sort((a, b) => a.t - b.t);
}
export function closed4h(c4: Candle[], now: number): Candle[] {
  return c4.filter(b => b.t + H4 <= now).sort((a, b) => a.t - b.t);
}

export function ema(values: number[], n: number): number | null {
  if (values.length < n) return null;
  const k = 2 / (n + 1);
  let e = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  for (let i = n; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}
export function sma(values: number[], n: number): number | null {
  if (values.length < n) return null;
  return values.slice(-n).reduce((a, b) => a + b, 0) / n;
}

function cmp(id: string, label: string, close: number | undefined, ma: number | null, extra = ""): TrendFilter {
  const ok = close != null && ma != null && close > ma;
  const detail = close == null || ma == null ? "not enough closed bars to judge the trend" : `close ${+close.toPrecision(6)} vs ${extra || label} ${+ma.toPrecision(6)}${ok ? " (up)" : " (not up)"}`;
  return { ok, id, label, detail, close, ma: ma ?? undefined };
}

/** Last closed daily close above the 20-day EMA of closed daily closes. */
export function dailyCloseAboveEma20(d1: Candle[], now: number): TrendFilter {
  const d = closedDaily(d1, now), close = d.at(-1)?.c, ma = ema(d.map(b => b.c), EMA_N);
  return cmp("d1-ema20", "daily close above the 20-day EMA", close, ma, "EMA20");
}
/** Last closed daily close above the 20-day SMA of closed daily closes. */
export function dailyCloseAboveSma20(d1: Candle[], now: number): TrendFilter {
  const d = closedDaily(d1, now), close = d.at(-1)?.c, ma = sma(d.map(b => b.c), 20);
  return cmp("d1-sma20", "daily close above the 20-day SMA", close, ma, "SMA20");
}
/** Desk's existing daily "up" label: close > SMA20 > SMA50 on closed daily bars. Stricter than close vs SMA20 alone. */
export function dailyUpSma20AboveSma50(d1: Candle[], now: number): TrendFilter {
  const d = closedDaily(d1, now), close = d.at(-1)?.c, s20 = sma(d.map(b => b.c), 20), s50 = sma(d.map(b => b.c), 50);
  const ok = close != null && s20 != null && s50 != null && close > s20 && s20 > s50;
  const detail = s20 == null || s50 == null || close == null ? "not enough closed daily bars" : `close ${close} · SMA20 ${s20} · SMA50 ${s50}${ok ? " (up)" : " (not up)"}`;
  return { ok, id: "d1-up", label: "daily close above SMA20 and SMA20 above SMA50", detail, close, ma: s20 ?? undefined };
}
/** Last closed 4h close above the 20-bar 4h EMA. */
export function fourHourCloseAboveEma20(c4: Candle[], now: number): TrendFilter {
  const b = closed4h(c4, now), close = b.at(-1)?.c, ma = ema(b.map(x => x.c), EMA_N);
  return cmp("h4-ema20", "4h close above the 20-bar 4h EMA", close, ma, "4h EMA20");
}
/** Last two confirmed 4h swing highs and lows are both rising (pivot lookback 3, so the last pivot has 3 bars after it). */
export function fourHourHigherHighsLows(c4: Candle[], now: number): TrendFilter {
  const b = closed4h(c4, now), { hi, lo } = pivots(b, 3);
  const ok = hi.length >= 2 && lo.length >= 2 && hi.at(-1)!.p > hi.at(-2)!.p && lo.at(-1)!.p > lo.at(-2)!.p;
  const detail = hi.length < 2 || lo.length < 2 ? "not enough confirmed 4h swings" : `4h highs ${hi.at(-2)!.p} → ${hi.at(-1)!.p}, lows ${lo.at(-2)!.p} → ${lo.at(-1)!.p}${ok ? " (up)" : " (not up)"}`;
  return { ok, id: "h4-hhhl", label: "4h structure making higher highs and higher lows", detail };
}

export const LONG_FILTERS: Record<string, (d1: Candle[], c4: Candle[], now: number) => TrendFilter> = {
  "d1-ema20": (d1, _c4, now) => dailyCloseAboveEma20(d1, now),
  "d1-sma20": (d1, _c4, now) => dailyCloseAboveSma20(d1, now),
  "d1-up": (d1, _c4, now) => dailyUpSma20AboveSma50(d1, now),
  "h4-ema20": (_d1, c4, now) => fourHourCloseAboveEma20(c4, now),
  "h4-hhhl": (_d1, c4, now) => fourHourHigherHighsLows(c4, now),
};

/** The live / backtest default, set after the cached comparison. Empty string = no filter. */
export const LONG_TREND_RULE = "h4-ema20";
export const LONG_TREND_NOTE = "Long plans are only allowed when the last closed 4h close is above the 20-bar 4h EMA (4h bars are aggregated from real CMC hourly OHLCV). Shorts are not filtered. This is a hard guard: a long that fails it is rejected before Jev is asked, and the same rule is applied in the backtest. The EMA length is fixed at 20 (not swept). A daily close-versus-20-day-EMA filter was also tested on the same window; it blocked every long, so it was not used.";

export function longTrend(d1: Candle[], c4: Candle[], now: number, rule = LONG_TREND_RULE): TrendFilter {
  if (!rule) return { ok: true, id: "off", label: "no long trend filter", detail: "filter off" };
  return (LONG_FILTERS[rule] ?? LONG_FILTERS["d1-ema20"])(d1, c4, now);
}
export const longBlockedWhy = (f: TrendFilter) => `trend filter: ${f.label} not met (${f.detail})`;
