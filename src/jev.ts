// Jev (typesafe/jev-1.13 via the OpenRouter Decisions API) writes the trade plan for a stop-hunt zone.
// Jev answers typed questions, so every price it "picks" comes from concrete options computed from CMC data.
import { scrub } from "./env";
import type { Level, Zone } from "./types";

export const DECISIONS_URL = "https://openrouter.ai/api/alpha/decisions";
export const JEV_MODEL = () => process.env.JEV_MODEL || "typesafe/jev-1.13";
export const STOP_BUF = [0.25, 0.5, 0.75, 1.0];
export type JevRaw = { answers: any; cost: number | null; latencyMs: number; model?: string };
export type JevCaller = (state: unknown, questions: unknown) => Promise<JevRaw>;
export type ZoneCtx = { market?: any; liqTrend?: any; zone: Zone; price: number; a4: number; trend4h: string; trendD: string; longTrend?: { ok: boolean; label: string; detail: string }; funding: number; oiUsd: number; oiChg4hPct: number | null; venues: any[]; liq: any; targets: Level[]; ch24h: number; sizing?: any };

export function entryOptions(z: Zone) {
  const near = z.side === "long" ? z.hi : z.lo, far = z.side === "long" ? z.lo : z.hi;
  return { NEAR: near, MID: (z.lo + z.hi) / 2, FAR: far };
}
export function targetOptions(z: Zone, levels: Level[], a4: number, price: number): Level[] {
  const e = z.side === "long" ? z.hi : z.lo;
  const c = levels.filter(l => z.side === "long" ? l.price > e + a4 : l.price < e - a4)
    .sort((a, b) => z.side === "long" ? a.price - b.price : b.price - a.price);
  // always offer "back to current price" as the nearest reclaim target when no level lies between
  const out = c.slice(0, 4);
  if (!out.length) out.push({ price, kind: z.side === "long" ? "resistance" : "support", touches: 0, tf: "4h", strength: 0, lastT: Date.now() });
  return out;
}
const fmt = (x: number) => x >= 100 ? x.toFixed(1) : x >= 1 ? x.toFixed(3) : x.toFixed(5);

export function buildRequest(c: ZoneCtx) {
  const z = c.zone, eo = entryOptions(z), tg = c.targets;
  const state = {
    desk: "Stop-Hunt Desk (paper trading only)", coin: z.symbol, price: c.price, atr4h: +c.a4.toPrecision(5), change24hPct: +c.ch24h.toFixed(2),
    trend: { "4h": c.trend4h, "1d": c.trendD },
    guards: { longTrend: c.longTrend ? { hard: true, allowed: c.longTrend.ok, rule: c.longTrend.label, detail: c.longTrend.detail, note: "HARD GUARD: a long is rejected when this is not met, before and after this decision. Shorts are not filtered." } : undefined },
    zone: { side: z.side, from: z.lo, to: z.hi, distanceAtr: z.distAtr, score: z.score, scoreParts: z.parts,
      level: { price: z.level.price, kind: z.level.kind, timeframe: z.level.tf, touches: z.level.touches },
      band: "wick range of the real swing pivots that formed this level (where earlier stops were swept)", hourlyCandlesTradedInBandLast10d: z.hoursIn },
    derivatives: { source: "CMC v5 derivative market pairs (perpetuals)", openInterestUsd: Math.round(c.oiUsd), openInterestChange4hPct: c.oiChg4hPct, fundingRateOIWeighted: c.funding, topVenues: c.venues.slice(0, 5) },
    liquidations: { source: "CMC v5 liquidations by cryptocurrency (real totals, USD)", ...c.liq, ...(c.liqTrend ? { trend: c.liqTrend } : {}) },
    ...(c.market ? { market: c.market } : {}),
    ...(c.sizing ? { sizing: c.sizing } : {}),
    idea: z.side === "long" ? "Price may sweep the stops under this support (a stop hunt) and then reclaim it. Buy limit in the band, stop below the band." : "Price may squeeze the stops above this resistance and then reject. Sell limit in the band, stop above the band.",
  };
  const questions: any = {
    action: { type: "choice", instructions: `Decide whether to place this ${z.side.toUpperCase()} limit order at the stop-hunt zone. TAKE only if a sweep of the stops beyond this level is plausible and the reversal has room; SKIP if the zone is likely to break with trend, too far, or the crowding does not support a hunt. Paper trading; risk is fixed by the desk.${z.side === "long" && c.longTrend ? " HARD GUARD: longs are only allowed when " + c.longTrend.label + " — currently " + (c.longTrend.ok ? "MET" : "NOT MET") + ". If it is not met you must SKIP." : ""}`,
      criteria: { TAKE: `Place a ${z.side} limit in the zone`, SKIP: "No trade at this zone" } },
    entry: { type: "choice", instructions: "Where inside the zone should the limit order sit? NEAR fills more often but sweeps go deeper; FAR waits for the full sweep to the old wick extreme.",
      criteria: { NEAR: `Zone edge nearest price at ${fmt(eo.NEAR)}`, MID: `Middle of the band at ${fmt(eo.MID)}`, FAR: `Old wick extreme at ${fmt(eo.FAR)}` } },
    stop_buffer: { type: "score", instructions: "How far beyond the far edge of the zone should the stop sit, in 4h ATR (stop hunts overshoot; too wide kills reward:risk)?", criteria: STOP_BUF.map(a => `${a} ATR beyond the zone`) },
    target: { type: "choice", instructions: "Which level is the take-profit? Nearer = more likely, farther = bigger R. The desk needs at least 1.5R after costs.",
      criteria: Object.fromEntries(tg.map((l, i) => [`T${i + 1}`, `${l.touches ? `${l.tf} ${l.kind} (${l.touches} touches)` : "current price (reclaim)"} at ${fmt(l.price)}`])) },
  };
  return { state, questions, eo, tg };
}

export function openRouterCaller(timeoutMs = 20000): JevCaller {
  return async (state, questions) => {
    const key = process.env.OPENROUTER_API_KEY; if (!key) throw new Error("OPENROUTER_API_KEY not set");
    const t0 = Date.now();
    const r = await fetch(DECISIONS_URL, { method: "POST", signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "X-OpenRouter-Title": "stop-hunt-desk" },
      body: JSON.stringify({ model: JEV_MODEL(), state, questions }) });
    const text = await r.text();
    if (!r.ok) throw new Error(scrub(`Jev HTTP ${r.status}: ${text.slice(0, 160)}`));
    const j: any = JSON.parse(text); if (!j?.answers?.action) throw new Error("unexpected Jev answer shape");
    return { answers: j.answers, cost: typeof j?.usage?.cost === "number" ? j.usage.cost : null, latencyMs: Date.now() - t0, model: j.model };
  };
}
const pct = (pr: any) => pr ? Object.entries(pr).map(([k, v]) => `${k} ${Math.round(+(v as number) * 100)}%`).join(" · ") : "";
const pickScore = (a: any, arr: number[], d: number) => typeof a?.score === "number" ? arr[Math.max(0, Math.min(arr.length - 1, Math.round(a.score)))] : d;

export type Draft = { take: boolean; entry: number; entryChoice: string; stopBufAtr: number; target: number; targetChoice: string; targetIdx: number; confidence: number; probs: string; reason: string };
export function parseAnswer(req: ReturnType<typeof buildRequest>, ans: any, z: Zone): Draft {
  const choice = String(ans?.action?.choice || "SKIP").toUpperCase();
  const ec = String(ans?.entry?.choice || "MID").toUpperCase() as "NEAR" | "MID" | "FAR";
  const tc = String(ans?.target?.choice || "T1").toUpperCase(); const ti = Math.max(0, Math.min(req.tg.length - 1, (+tc.slice(1) || 1) - 1));
  const buf = pickScore(ans?.stop_buffer, STOP_BUF, 0.5);
  const probs = pct(ans?.action?.probabilities);
  const reason = `${z.why}. Jev ${choice} (${probs}); entry ${ec}, stop ${buf} ATR beyond zone, target ${tc} (${pct(ans?.target?.probabilities)}).`;
  return { take: choice === "TAKE", entry: req.eo[ec] ?? req.eo.MID, entryChoice: ec, stopBufAtr: buf, target: req.tg[ti].price, targetChoice: tc, targetIdx: ti, confidence: +(ans?.action?.confidence ?? 0), probs, reason };
}
