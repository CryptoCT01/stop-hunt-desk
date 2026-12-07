// Rule guardrails applied to every Jev draft before it becomes a paper order.
import type { Draft } from "./jev";
import { longBlockedWhy, type TrendFilter } from "./trend";
import type { Level, Zone } from "./types";

export const RULES = {
  riskUsd: +(process.env.RISK_USD || 10),   // fallback $ risk; the desk sizes from account × risk % (src/sizing.ts)
  minRR: 1.5,                               // after costs
  feePct: 0.0005,                           // 0.05% per side of notional (paper cost model)
  maxOpen: 6, maxPending: 10,                // caps across the desk
  maxNotionalUsd: 5000,
  pendingTtlH: +(process.env.LIMIT_TTL_H || 24), timeStopH: 72,   // limit orders expire after 24h
  maxDistAtr: +(process.env.LIMIT_MAX_DIST_ATR || 8), maxDistPct: +(process.env.LIMIT_MAX_DIST_PCT || 99), replaceStale: (process.env.LIMIT_REPLACE_STALE || "off") === "on", // live default: 8 × 4h ATR, no practical % cap, no stale-order replacement (the 2.5 ATR / 6% / 12h / replace experiment lost money)
  minStopPct: 0.004,                        // stop never tighter than 0.4% of entry
};
export type Plan = { side: "long" | "short"; entry: number; stop: number; target: number; rr: number; qty: number; notional: number; notes: string[] };

export function rrAfterCosts(side: "long" | "short", entry: number, stop: number, target: number, feePct = RULES.feePct) {
  const risk = Math.abs(entry - stop) + entry * feePct * 2, reward = Math.abs(target - entry) - entry * feePct * 2;
  return reward / risk;
}
export function guard(d: Draft, z: Zone, a4: number, targets: Level[], active: { symbol: string; side: string; status: string }[],
  sz: { riskUsd: number; maxNotionalUsd: number; longTrend?: TrendFilter } = { riskUsd: RULES.riskUsd, maxNotionalUsd: RULES.maxNotionalUsd }): { ok: true; plan: Plan } | { ok: false; why: string } {
  if (!d.take) return { ok: false, why: "Jev skipped" };
  if (z.side === "long" && sz.longTrend && !sz.longTrend.ok) return { ok: false, why: longBlockedWhy(sz.longTrend) };
  const notes: string[] = [];
  if (active.filter(a => a.status === "open").length >= RULES.maxOpen) return { ok: false, why: `cap: ${RULES.maxOpen} open trades` };
  if (active.filter(a => a.status === "pending").length >= RULES.maxPending) return { ok: false, why: `cap: ${RULES.maxPending} pending orders` };
  if (active.some(a => a.symbol === z.symbol && a.side === z.side)) return { ok: false, why: `already active ${z.symbol} ${z.side}` };
  const long = z.side === "long", far = long ? z.lo : z.hi, e = d.entry;
  let stop = long ? far - d.stopBufAtr * a4 : far + d.stopBufAtr * a4;
  // stop must be beyond the zone's far edge (rule), and not tighter than minStopPct
  if (long ? stop >= far : stop <= far) { stop = long ? far - 0.25 * a4 : far + 0.25 * a4; notes.push("stop pushed beyond zone"); }
  if (Math.abs(e - stop) < e * RULES.minStopPct) { stop = long ? e * (1 - RULES.minStopPct) : e * (1 + RULES.minStopPct); notes.push(`stop widened to ${RULES.minStopPct * 100}%`); }
  // target: Jev's pick, or the next one out if it gives < minRR
  let ti = d.targetIdx, rr = rrAfterCosts(z.side, e, stop, targets[ti].price);
  while (rr < RULES.minRR && ti + 1 < targets.length) { ti++; rr = rrAfterCosts(z.side, e, stop, targets[ti].price); if (rr >= RULES.minRR) notes.push(`target moved to T${ti + 1} for ≥${RULES.minRR}R`); }
  if (rr < RULES.minRR) return { ok: false, why: `reward:risk ${rr.toFixed(2)} < ${RULES.minRR} after costs` };
  const target = targets[ti].price;
  if (long ? !(stop < e && e < target) : !(target < e && e < stop)) return { ok: false, why: "prices out of order" };
  let qty = sz.riskUsd / (Math.abs(e - stop) + e * RULES.feePct * 2), notional = qty * e;
  if (notional > sz.maxNotionalUsd) { qty = sz.maxNotionalUsd / e; notional = sz.maxNotionalUsd; notes.push("size capped by max notional"); }
  return { ok: true, plan: { side: z.side, entry: e, stop, target, rr: +rr.toFixed(2), qty, notional, notes } };
}

/** % distance from price to the zone edge nearest price (what a resting limit has to travel to start filling) */
export const nearDistPct = (z: { side: string; lo: number; hi: number }, price: number) => Math.abs((z.side === "long" ? z.hi : z.lo) / price - 1);
/** Limit-book candidate gate (live and backtest): near enough in ATR and in % that a resting order can fill before it expires. */
export const limitDistOk = (z: { side: string; lo: number; hi: number; distAtr: number }, price: number, maxAtr = RULES.maxDistAtr, maxPct = RULES.maxDistPct) => z.distAtr <= maxAtr && nearDistPct(z, price) <= maxPct;
/** When the pending cap is full: the pending order farthest from its coin's price, if a fresher candidate is nearer than it (so far orders can't hold every slot). */
export function staleToReplace<T extends { status: string; entry: number; symbol: string }>(active: T[], priceOf: (sym: string) => number | undefined, candEntry: number, candPrice: number): T | null {
  const pend = active.filter(a => a.status === "pending"); if (pend.length < RULES.maxPending) return null;
  let worst: T | null = null, wd = -1;
  for (const p of pend) { const px = priceOf(p.symbol); if (!px) continue; const d = Math.abs(p.entry / px - 1); if (d > wd) { wd = d; worst = p; } }
  return worst && wd > Math.abs(candEntry / candPrice - 1) ? worst : null;
}
