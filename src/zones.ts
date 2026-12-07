// Stop-hunt zones from REAL data only (no modelled liquidation prices):
//  • the level and its band come from real CMC candles: clustered 4h/1d swing pivots; the band is the wick range
//    of those pivots (support: lowest wick → median candle-body edge; resistance: mirror), where stops resting
//    beyond the level were actually swept before;
//  • the score uses real CMC derivatives data: OI-weighted funding (which side is crowded), real long/short
//    liquidation totals for the coin (which side is being flushed right now), how many real hourly candles traded in the band,
//    and the real 4h change in aggregate perp open interest (from the desk's stored CMC readings: new leverage = more stops to hunt).
import type { Level, Liq, Side, Zone } from "./types";

export type RealCtx = { funding: number; liq?: Liq | null; oiUsd: number; oiChg4h?: number | null; hoursIn: (lo: number, hi: number) => number };

export function zoneBand(lv: Level, a4: number): { lo: number; hi: number } {
  const maxW = a4 * 1.5, minW = a4 * 0.15;
  if (lv.kind === "support") { let lo = lv.wickLo, hi = Math.max(lv.price, Math.min(lv.body, lv.price + maxW)); if (hi - lo > maxW) lo = hi - maxW; if (hi - lo < minW) hi = lo + minW; return { lo, hi }; }
  let hi = lv.wickHi, lo = Math.min(lv.price, Math.max(lv.body, lv.price - maxW)); if (hi - lo > maxW) hi = lo + maxW; if (hi - lo < minW) lo = hi - minW; return { lo, hi };
}

export function scoreZones(symbol: string, price: number, a4: number, levels: Level[], ctx: RealCtx): Zone[] {
  if (!(a4 > 0)) return [];
  const maxStr = Math.max(1, ...levels.map(l => l.strength));
  const bands = levels.map(lv => ({ lv, ...zoneBand(lv, a4) })).filter(b => b.lv.kind === "support" ? b.hi < price : b.lo > price);
  const hrs = bands.map(b => ctx.hoursIn(b.lo, b.hi)), maxH = Math.max(1, ...hrs);
  const L = ctx.liq, l4 = L ? L.l4h + L.s4h : 0;
  const out: Zone[] = bands.map((b, i) => {
    const side: Side = b.lv.kind === "support" ? "long" : "short", near = side === "long" ? b.hi : b.lo, distAtr = Math.abs(price - near) / a4;
    const struct = Math.min(1, b.lv.strength / maxStr + b.lv.touches * 0.08);
    const reach = distAtr < 0.3 ? 0.3 : distAtr <= 4 ? 1 : Math.max(0, 1 - (distAtr - 4) / 6);
    // funding > 0: longs pay shorts => longs crowded => supports are where their stops get hunted
    const crowd = side === "long" ? (ctx.funding > 0 ? Math.min(1, 0.5 + ctx.funding * 5000) : 0.25) : (ctx.funding < 0 ? Math.min(1, 0.5 - ctx.funding * 5000) : 0.25);
    // share of the last 4h of real liquidations that hit this side (a flush in progress tends to run into the next level)
    const flush = l4 > 0 ? (side === "long" ? L!.l4h : L!.s4h) / l4 : 0.5;
    const act = Math.sqrt(hrs[i] / maxH);
    // OI building over 4h (+5% or more = full points); no points until the desk has a reading from ~4h ago
    const oiB = ctx.oiChg4h == null ? 0 : Math.max(0, Math.min(1, ctx.oiChg4h / 5));
    const parts = { structure: +(struct * 25).toFixed(1), activity: +(act * 15).toFixed(1), reach: +(reach * 20).toFixed(1), crowding: +(crowd * 15).toFixed(1), flush: +(flush * 15).toFixed(1), oiBuild: +(oiB * 10).toFixed(1) };
    const score = Math.round(Object.values(parts).reduce((s, x) => s + x, 0));
    return { id: `${symbol}-${side}-${+b.lv.price.toPrecision(6)}`, symbol, side, lo: b.lo, hi: b.hi, level: b.lv, hoursIn: hrs[i], distAtr: +distAtr.toFixed(2), score, parts,
      why: `${b.lv.tf} ${b.lv.kind}, ${b.lv.touches} touch${b.lv.touches > 1 ? "es" : ""}; ${hrs[i]} hourly candles traded in band (10d); funding ${(ctx.funding * 100).toFixed(4)}%; ${Math.round(flush * 100)}% of 4h liquidations were ${side}s; OI 4h ${ctx.oiChg4h == null ? "building" : (ctx.oiChg4h >= 0 ? "+" : "") + ctx.oiChg4h.toFixed(2) + "%"}` };
  });
  const sorted = out.sort((a, b) => b.score - a.score), kept: Zone[] = [];
  for (const z of sorted) if (!kept.some(k => k.side === z.side && k.lo <= z.hi && z.lo <= k.hi)) kept.push(z);
  return kept;
}
