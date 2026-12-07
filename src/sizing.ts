// Futures position sizing for the paper engine (USDT-M perpetuals, isolated margin assumed). Paper only: nothing here
// talks to an exchange. Liquidation prices use the standard isolated-margin approximation, not an exchange's exact
// tiered formula (which also depends on position size tier, fees and funding).
import { RULES } from "./guard";
import type { Side } from "./types";

export type Settings = { accountUsd: number; riskPct: number; leverage: number };
export const DEFAULT_SETTINGS: Settings = { accountUsd: 1000, riskPct: 1, leverage: 5 };
export const LEV_PRESETS = [1, 3, 5, 10, 20, 50];
export const MAX_LEV = 125;
/** Liquidation must sit at least this many stop-distances further out than the stop (0.5 → liq ≥ 1.5× stop distance from entry). */
export const SAFE_BUFFER = 0.5;

/** Maintenance margin rate by coin tier (first-tier rates on major USDT-M venues, used as an approximation). */
export const MMR_TIERS = { major: 0.004, other: 0.005 } as const;
const MAJORS = new Set(["BTC", "ETH"]);
export const mmrFor = (symbol: string) => (MAJORS.has(symbol) ? MMR_TIERS.major : MMR_TIERS.other);

export function clampSettings(x: Partial<Settings> | null | undefined): Settings {
  const n = (v: any, d: number, lo: number, hi: number) => { const f = Number(v); return Number.isFinite(f) ? Math.min(hi, Math.max(lo, f)) : d; };
  const d = DEFAULT_SETTINGS;
  return { accountUsd: +n(x?.accountUsd, d.accountUsd, 10, 10_000_000).toFixed(2), riskPct: +n(x?.riskPct, d.riskPct, 0.05, 5).toFixed(3), leverage: Math.round(n(x?.leverage, d.leverage, 1, MAX_LEV)) };
}
export const riskUsdOf = (s: Settings) => +(s.accountUsd * s.riskPct / 100).toFixed(4);
/** Desk-wide notional cap: 5× the account (the old fixed $5k on the $1k account). */
export const maxNotionalOf = (s: Settings) => s.accountUsd * 5;

/** Quantity so that a stop-out loses riskUsd including fees on both sides. */
export function sizeFor(entry: number, stop: number, riskUsd: number, feePct = RULES.feePct) {
  const perUnit = Math.abs(entry - stop) + entry * feePct * 2; const qty = perUnit > 0 ? riskUsd / perUnit : 0;
  return { qty, notional: qty * entry };
}
/** Isolated USDT-M approximation: long liq ≈ entry×(1 − 1/lev + mmr), short liq ≈ entry×(1 + 1/lev − mmr). */
export function liqPrice(side: Side, entry: number, lev: number, mmr: number) {
  return side === "long" ? entry * (1 - 1 / lev + mmr) : entry * (1 + 1 / lev - mmr);
}
/** Highest whole leverage whose liquidation stays beyond the stop by SAFE_BUFFER × the stop distance. */
export function maxSafeLeverage(entry: number, stop: number, mmr: number, buffer = SAFE_BUFFER) {
  const d = Math.abs(entry - stop) / entry, need = (1 + buffer) * d + mmr; // liq distance fraction = 1/lev − mmr ≥ (1+buffer)·d
  return Math.max(0, Math.min(MAX_LEV, Math.floor(1 / need + 1e-9)));
}
export type TradeRisk = { notional: number; qty: number; margin: number; lev: number; mmr: number; liq: number; stopPct: number; liqPct: number; stopToLiqPct: number; maxSafe: number; safe: boolean; liqBeyondStop: boolean };
export function tradeRisk(t: { symbol: string; side: Side; entry: number; stop: number; qty: number }, lev: number): TradeRisk {
  const mmr = mmrFor(t.symbol), liq = liqPrice(t.side, t.entry, lev, mmr), notional = t.qty * t.entry, dir = t.side === "long" ? 1 : -1;
  const maxSafe = maxSafeLeverage(t.entry, t.stop, mmr);
  return { notional, qty: t.qty, margin: notional / lev, lev, mmr, liq, stopPct: Math.abs(t.entry - t.stop) / t.entry * 100, liqPct: Math.abs(t.entry - liq) / t.entry * 100,
    stopToLiqPct: dir * (t.stop - liq) / t.entry * 100, maxSafe, safe: maxSafe >= 1 && lev <= maxSafe, liqBeyondStop: dir * (t.stop - liq) > 0 };
}
/** Margin and effective leverage across open + pending trades at the chosen leverage. */
export function portfolio(active: { symbol: string; side: Side; entry: number; stop: number; qty: number; status: string }[], s: Settings) {
  const rows = active.map(t => ({ t, r: tradeRisk(t, s.leverage) }));
  const sum = (f: (x: typeof rows[number]) => number, st?: string) => rows.filter(x => !st || x.t.status === st).reduce((a, x) => a + f(x), 0);
  const margin = sum(x => x.r.margin), notional = sum(x => x.r.notional);
  return { margin, marginOpen: sum(x => x.r.margin, "open"), marginPending: sum(x => x.r.margin, "pending"), notional, effLev: notional / s.accountUsd,
    marginPct: margin / s.accountUsd * 100, overAccount: margin > s.accountUsd, unsafe: rows.filter(x => !x.r.safe).length, count: rows.length };
}
