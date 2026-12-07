// Zone scorecard: every zone the desk flags is logged, then judged from real CMC hourly candles.
//  • reached  = price traded to the zone's entry (the middle of the band) within 72h of being flagged;
//  • swept    = price traded beyond the zone's far edge (the stops resting there were hit);
//  • hit      = after the touch, price moved +1R (R = distance from entry to the desk's stop) before the stop was hit, within 24h;
//  • broke    = the stop was hit first (price broke through);  • neither = 24h passed with neither.
// Bars are checked in order, stop before target within a bar, and the touch bar itself cannot count as a reversal.
import { RULES } from "./guard";
import type { Candle, Side, Zone } from "./types";

const H = 3600_000;
export const SC = { reachH: 72, resolveH: 24, stopBufAtr: 0.5, maxDistAtr: 8 };
export type ZoneStatus = "watching" | "reached" | "hit" | "broke" | "neither" | "unreached";
export type ZoneRec = { id: string; t: number; symbol: string; side: Side; score: number; lo: number; hi: number; level: number; tf: string; touches: number;
  entry: number; stop: number; r: number; src: "live" | "jev-plan"; status: ZoneStatus; touchT?: number; swept?: boolean; resolvedT?: number };

export function zoneEntryStop(side: Side, lo: number, hi: number, a4: number, bufAtr = SC.stopBufAtr) {
  const entry = (lo + hi) / 2, far = side === "long" ? lo : hi;
  let stop = side === "long" ? far - bufAtr * a4 : far + bufAtr * a4;
  if (Math.abs(entry - stop) < entry * RULES.minStopPct) stop = side === "long" ? entry * (1 - RULES.minStopPct) : entry * (1 + RULES.minStopPct);
  return { entry, stop };
}
export function newRec(z: Zone, a4: number, t: number): ZoneRec {
  const { entry, stop } = zoneEntryStop(z.side, z.lo, z.hi, a4);
  return { id: `${z.id}@${t}`, t, symbol: z.symbol, side: z.side, score: z.score, lo: z.lo, hi: z.hi, level: z.level.price, tf: z.level.tf, touches: z.level.touches, entry, stop, r: Math.abs(entry - stop), src: "live", status: "watching" };
}
const isFinal = (s: ZoneStatus) => s === "hit" || s === "broke" || s === "neither" || s === "unreached";
/** Judge one record against hourly candles. Returns true if it changed. */
export function evalRec(rec: ZoneRec, h1: Candle[], now = Date.now()): boolean {
  if (isFinal(rec.status)) return false;
  const before = JSON.stringify(rec), long = rec.side === "long", start = Math.ceil(rec.t / H) * H;
  const bars = h1.filter(b => b.t >= start).sort((a, b) => a.t - b.t), tgt = long ? rec.entry + rec.r : rec.entry - rec.r;
  let touch = rec.touchT, done = false;
  const sweep = (b: Candle) => { if (long ? b.l < rec.lo : b.h > rec.hi) rec.swept = true; };
  for (const b of bars) {
    if (touch != null && b.t <= touch) { if (b.t === touch) sweep(b); continue; } // already judged up to the touch bar
    if (touch == null) {
      if (b.t > rec.t + SC.reachH * H) { rec.status = "unreached"; rec.resolvedT = rec.t + SC.reachH * H; done = true; break; }
      if (!(long ? b.l <= rec.entry : b.h >= rec.entry)) continue;
      touch = rec.touchT = b.t; rec.status = "reached"; sweep(b);
      if (long ? b.l <= rec.stop : b.h >= rec.stop) { rec.status = "broke"; rec.resolvedT = b.t + H; done = true; break; }
      continue;
    }
    if (b.t >= touch + SC.resolveH * H) { rec.status = "neither"; rec.resolvedT = touch + SC.resolveH * H; done = true; break; }
    sweep(b);
    if (long ? b.l <= rec.stop : b.h >= rec.stop) { rec.status = "broke"; rec.resolvedT = b.t + H; done = true; break; }
    if (long ? b.h >= tgt : b.l <= tgt) { rec.status = "hit"; rec.resolvedT = b.t + H; done = true; break; }
  }
  if (!done && touch != null && now >= touch + SC.resolveH * H && bars.length && bars[bars.length - 1].t + H >= touch + SC.resolveH * H) { rec.status = "neither"; rec.resolvedT = touch + SC.resolveH * H; }
  if (!done && touch == null && now > rec.t + SC.reachH * H && bars.length && bars[bars.length - 1].t + H > rec.t + SC.reachH * H) { rec.status = "unreached"; rec.resolvedT = rec.t + SC.reachH * H; }
  return JSON.stringify(rec) !== before;
}
/** Log zones not already tracked (same coin + side + overlapping band, still open or flagged within the last 72h). */
export function logZones(recs: ZoneRec[], zones: { zone: Zone; a4: number }[], now = Date.now()): number {
  let n = 0;
  for (const { zone: z, a4 } of zones) {
    if (!(a4 > 0) || z.distAtr > SC.maxDistAtr) continue;
    const dup = recs.some(r => r.symbol === z.symbol && r.side === z.side && r.lo <= z.hi && z.lo <= r.hi && (!isFinal(r.status) || now - r.t < SC.reachH * H));
    if (dup) continue;
    recs.push(newRec(z, a4, now)); n++;
  }
  return n;
}
/** Seed from Jev plans the desk already logged: placed plans only, judged on their own real entry and stop. */
export function seedFromPlans(recs: ZoneRec[], plans: any[]): number {
  let n = 0;
  for (const p of plans) {
    if (p.outcome !== "placed" || !p.final || !p.zone) continue;
    const lvl = +String(p.zoneId || "").split("-").pop()!;
    if (recs.some(r => r.symbol === p.symbol && r.side === p.side && Math.abs(r.t - p.t) < 60_000)) continue;
    recs.push({ id: `${p.zoneId}@${p.t}`, t: p.t, symbol: p.symbol, side: p.side, score: p.zone.score, lo: p.zone.lo, hi: p.zone.hi, level: Number.isFinite(lvl) ? lvl : (p.zone.lo + p.zone.hi) / 2, tf: "", touches: 0,
      entry: p.final.entry, stop: p.final.stop, r: Math.abs(p.final.entry - p.final.stop), src: "jev-plan", status: "watching" }); n++;
  }
  return n;
}
export const BUCKETS: [string, number, number][] = [["<50", 0, 50], ["50–70", 50, 70], ["70+", 70, 1000]];
export function summarize(recs: ZoneRec[]) {
  const stat = (rs: ZoneRec[]) => {
    const hit = rs.filter(r => r.status === "hit").length, broke = rs.filter(r => r.status === "broke").length, neither = rs.filter(r => r.status === "neither").length;
    const judged = hit + broke + neither, reached = rs.filter(r => r.touchT != null).length;
    return { logged: rs.length, reached, judged, hit, broke, neither, unreached: rs.filter(r => r.status === "unreached").length, watching: rs.filter(r => r.status === "watching" || r.status === "reached").length,
      hitRate: judged ? hit / judged : null, breakRate: judged ? broke / judged : null, sweptRate: judged ? rs.filter(r => isFinal(r.status) && r.touchT != null && r.swept).length / judged : null };
  };
  return { overall: stat(recs), buckets: BUCKETS.map(([label, lo, hi]) => ({ label, ...stat(recs.filter(r => r.score >= lo && r.score < hi)) })),
    since: recs.length ? Math.min(...recs.map(r => r.t)) : null, recent: [...recs].sort((a, b) => b.t - a.t).slice(0, 120) };
}
