// Swing support/resistance from CMC OHLCV. Hourly bars are aggregated into UTC 4h candles here
// (CMC's interval=4h returns sampled hourly bars, not true 4h candles).
import type { Candle, Level } from "./types";

const H4 = 4 * 3600_000;
export function to4h(h1: Candle[]): Candle[] {
  const out: Candle[] = []; let cur: Candle | null = null;
  for (const b of [...h1].sort((a, z) => a.t - z.t)) {
    const k = Math.floor(b.t / H4) * H4;
    if (!cur || cur.t !== k) { if (cur) out.push(cur); cur = { t: k, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }; }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += b.v; }
  }
  if (cur) out.push(cur);
  return out;
}
export function atr(cs: Candle[], n = 14): number {
  if (cs.length < 2) return cs.length ? cs[0].h - cs[0].l : 0;
  const tr: number[] = [];
  for (let i = 1; i < cs.length; i++) { const p = cs[i - 1].c, b = cs[i]; tr.push(Math.max(b.h - b.l, Math.abs(b.h - p), Math.abs(b.l - p))); }
  const s = tr.slice(-n); return s.reduce((a, b) => a + b, 0) / s.length;
}
export function pivots(cs: Candle[], k = 3) {
  // body = the candle body edge on the wick side, so the wick (body→extreme) is the real "sweep band" of that pivot
  const hi: { t: number; p: number; body: number }[] = [], lo: { t: number; p: number; body: number }[] = [];
  for (let i = k; i < cs.length - k; i++) {
    let isH = true, isL = true;
    for (let j = i - k; j <= i + k; j++) { if (j === i) continue; if (cs[j].h >= cs[i].h) isH = false; if (cs[j].l <= cs[i].l) isL = false; }
    if (isH) hi.push({ t: cs[i].t, p: cs[i].h, body: Math.max(cs[i].o, cs[i].c) }); if (isL) lo.push({ t: cs[i].t, p: cs[i].l, body: Math.min(cs[i].o, cs[i].c) });
  }
  return { hi, lo };
}
/** Cluster pivot prices within `tol` into levels; classify vs current price. */
export function levelsFrom(c4: Candle[], d1: Candle[], price: number, a4: number): Level[] {
  const pts: { p: number; t: number; tf: "4h" | "1d"; w: number; body: number }[] = [];
  const p4 = pivots(c4, 3), pd = pivots(d1, 2);
  for (const x of [...p4.hi, ...p4.lo]) pts.push({ ...x, tf: "4h", w: 1 });
  for (const x of [...pd.hi, ...pd.lo]) pts.push({ ...x, tf: "1d", w: 2 });
  // range extremes of the visible 4h window count too (fresh lows in a sell-off have no right-side bars yet)
  if (c4.length) { const lo = c4.reduce((m, b) => (b.l < m.l ? b : m)), hi = c4.reduce((m, b) => (b.h > m.h ? b : m)); pts.push({ p: lo.l, t: lo.t, tf: "4h", w: 1, body: Math.min(lo.o, lo.c) }, { p: hi.h, t: hi.t, tf: "4h", w: 1, body: Math.max(hi.o, hi.c) }); }
  pts.sort((a, b) => a.p - b.p);
  const tol = Math.max(a4 * 0.5, price * 0.002), out: Level[] = [];
  let grp: typeof pts = [];
  const flush = () => {
    if (!grp.length) return;
    const wsum = grp.reduce((s, x) => s + x.w, 0), p = grp.reduce((s, x) => s + x.p * x.w, 0) / wsum;
    const tf = grp.some(x => x.tf === "1d") ? "1d" : "4h";
    const bodies = grp.map(x => x.body).sort((a, b) => a - b), medBody = bodies[Math.floor(bodies.length / 2)];
    out.push({ price: p, kind: p < price ? "support" : "resistance", touches: grp.length, tf, strength: wsum, lastT: Math.max(...grp.map(x => x.t)),
      wickLo: Math.min(...grp.map(x => x.p)), wickHi: Math.max(...grp.map(x => x.p)), body: medBody });
    grp = [];
  };
  for (const x of pts) { if (grp.length && x.p - grp[grp.length - 1].p > tol) flush(); grp.push(x); }
  flush();
  return out.filter(l => Math.abs(l.price / price - 1) < 0.3);
}

/** Number of real CMC hourly candles whose high–low range traded through [lo, hi] (how often price actually worked this band).
 *  Note: CMC's per-candle "volume" field is a rolling 24h volume, not the volume of that hour, so it is not used to weight levels. */
export function hoursIn(h1: Candle[], lo: number, hi: number): number {
  let n = 0; for (const b of h1) if (b.h >= lo && b.l <= hi) n++; return n;
}

/** Closed CMC hourly bars + a forming hourly bar per hour built from real CMC quote ticks after the last closed bar. */
export function liveHourly(h1: Candle[], ticks: { t: number; p: number }[]): Candle[] {
  const out = [...h1].sort((a, b) => a.t - b.t), end = out.length ? out[out.length - 1].t + 3600_000 : 0;
  let cur: Candle | null = null;
  for (const k of [...ticks].sort((a, b) => a.t - b.t)) {
    if (k.t < end || !(k.p > 0)) continue;
    const hb = Math.floor(k.t / 3600_000) * 3600_000;
    if (!cur || cur.t !== hb) { if (cur) out.push(cur); const o = cur ? cur.c : out.length ? out[out.length - 1].c : k.p; cur = { t: hb, o, h: Math.max(o, k.p), l: Math.min(o, k.p), c: k.p, v: 0 }; }
    else { cur.h = Math.max(cur.h, k.p); cur.l = Math.min(cur.l, k.p); cur.c = k.p; }
  }
  if (cur) out.push(cur);
  return out;
}

const D1 = 86_400_000;
/** CMC daily candles + forming UTC day(s) built from the (live) hourly bars after the last CMC daily bar. */
export function toDaily(d1: Candle[], h1live: Candle[]): Candle[] {
  const out: Candle[] = [...d1].sort((a, b) => a.t - b.t).map(b => ({ ...b, t: Math.floor(b.t / D1) * D1 }));
  const end = out.length ? out[out.length - 1].t + D1 : 0;
  let cur: Candle | null = null;
  for (const b of [...h1live].sort((a, z) => a.t - z.t)) {
    if (b.t < end) continue;
    const k = Math.floor(b.t / D1) * D1;
    if (!cur || cur.t !== k) { if (cur) out.push(cur); cur = { t: k, o: b.o, h: b.h, l: b.l, c: b.c, v: 0 }; }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; }
  }
  if (cur) out.push(cur);
  return out;
}
/** Chart candles for one timeframe from real CMC bars (+ the live-built forming bar). Drops a leading partial 4h bar. */
export function chartBars(h1: Candle[], d1: Candle[], ticks: { t: number; p: number }[], tf: "1h" | "4h" | "1d"): Candle[] {
  const h = liveHourly(h1, ticks);
  if (tf === "1h") return h.slice(-400);
  if (tf === "1d") return toDaily(d1, h).slice(-365);
  const c4 = to4h(h); if (c4.length && h.length && c4[0].t !== h[0].t) c4.shift();
  return c4.slice(-100);
}
