// Per-hour liquidation volume for the chart strip, from REAL CMC readings only.
// CMC's liquidation endpoints give rolling totals (1h/4h/24h, long and short) for the coin, not a history. The desk stores the
// rolling-1h reading taken nearest to each hour close: that reading covers the hour that just ended. Hours the desk was not
// running have no data and stay blank (nothing is interpolated or estimated).
export type LiqHour = { t: number; l: number; s: number; d: number }; // t = hour start; l/s = long/short liquidated USD; d = |reading − hour close| ms
const H = 3600_000;

/** Record one rolling-1h reading (taken at `now`) as the hour that just ended, if it is within tolMs of an hour close. */
export function recordLiqHour(hr: LiqHour[], now: number, l1h: number, s1h: number, tolMs = 90_000): LiqHour[] {
  const E = Math.round(now / H) * H, d = Math.abs(now - E);
  if (d > tolMs || !(l1h >= 0) || !(s1h >= 0)) return hr;
  const t = E - H, i = hr.findIndex(x => x.t === t);
  if (i >= 0) { if (hr[i].d <= d) return hr; hr[i] = { t, l: l1h, s: s1h, d }; return hr; }
  hr.push({ t, l: l1h, s: s1h, d }); hr.sort((a, b) => a.t - b.t);
  return hr.slice(-24 * 45);
}
/** Seed from the desk's stored 5-minute readings (same real data, coarser tolerance). */
export function backfillLiqHours(hr: LiqHour[], hist: { t: number; l1h: number; s1h: number }[]): LiqHour[] {
  for (const x of hist) hr = recordLiqHour(hr, x.t, x.l1h, x.s1h, 180_000);
  return hr;
}
export type LiqBar = { t: number; l: number; s: number; hours: number; full: boolean };
/** Align hourly liquidation readings to chart candles of size tfMs. A bar is returned only when it has data; `full` = every hour covered. */
export function liqBars(hr: LiqHour[], barTimes: number[], tfMs: number): LiqBar[] {
  const need = Math.max(1, Math.round(tfMs / H)), m = new Map<number, LiqHour>(hr.map(x => [x.t, x])), out: LiqBar[] = [];
  for (const t of barTimes) {
    let l = 0, s = 0, n = 0;
    for (let k = 0; k < need; k++) { const x = m.get(t + k * H); if (x) { l += x.l; s += x.s; n++; } }
    if (n) out.push({ t, l, s, hours: n, full: n === need });
  }
  return out;
}
export const liqCoverage = (hr: LiqHour[]) => ({ hours: hr.length, from: hr[0]?.t ?? null, to: hr.at(-1)?.t ?? null });
