// CoinMarketCap Pro API client. Every request is recorded as "evidence" (endpoint, time, HTTP status,
// credits, elapsed, trimmed body). The API key is sent in the header only and scrubbed from anything stored.
import { scrub } from "./env";
import type { Candle, Coin, Deriv, Liq, Quote } from "./types";

export const BASE = "https://pro-api.coinmarketcap.com";
export type Evidence = { id?: number; t: string; endpoint: string; status: number; credits: number; elapsedMs: number; cmcTimestamp?: string; error?: string; bytes: number; sample: string };
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export class CMC {
  evidence: Evidence[] = [];
  /** full (scrubbed) response text of the most recent calls, so 'view raw' shows the complete JSON, not the trimmed sample */
  raw = new Map<number, string>(); seq = Date.now();
  creditsByDay: Record<string, number> = {};
  callsByDay: Record<string, number> = {};
  endpointsUsed: Record<string, { ok: number; fail: number; credits: number; last: string }> = {};
  byDay: Record<string, Record<string, { calls: number; credits: number }>> = {};
  constructor(private key: string, private fetcher: Fetcher = fetch, public onEvidence?: (e: Evidence) => void) {}
  day() { return new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" }); }
  async get(path: string, q: Record<string, string | number> = {}): Promise<any> {
    const qs = new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)])).toString();
    const ep = path + (qs ? "?" + qs : ""), t0 = Date.now();
    let status = 0, text = "", j: any = null, err: string | undefined;
    try {
      const r = await this.fetcher(BASE + ep, { headers: { "X-CMC_PRO_API_KEY": this.key, Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
      status = r.status; text = await r.text();
      try { j = JSON.parse(text); } catch { err = "non-JSON response"; }
      if (!r.ok) err = j?.status?.error_message || `HTTP ${status}`;
    } catch (e: any) { err = String(e?.message || e); }
    const credits = +(j?.status?.credit_count ?? 0) || 0, d = this.day();
    this.creditsByDay[d] = (this.creditsByDay[d] ?? 0) + credits; this.callsByDay[d] = (this.callsByDay[d] ?? 0) + 1;
    const u = (this.endpointsUsed[path] ??= { ok: 0, fail: 0, credits: 0, last: "" });
    err ? u.fail++ : u.ok++; u.credits += credits; u.last = new Date().toISOString();
    const bd = ((this.byDay[d] ??= {})[path] ??= { calls: 0, credits: 0 }); bd.calls++; bd.credits += credits;
    for (const k of Object.keys(this.byDay).sort().slice(0, -3)) delete this.byDay[k];
    const ev: Evidence = { id: ++this.seq, t: new Date().toISOString(), endpoint: ep, status, credits, elapsedMs: Date.now() - t0, cmcTimestamp: j?.status?.timestamp, error: err ? scrub(err) : undefined, bytes: text.length, sample: scrub(trim(j ?? text)) };
    this.evidence.unshift(ev); this.evidence = this.evidence.slice(0, 40); this.onEvidence?.(ev);
    this.raw.set(ev.id!, scrub(text)); for (const k of [...this.raw.keys()].slice(0, Math.max(0, this.raw.size - 40))) this.raw.delete(k);
    if (err) throw new Error(`CMC ${path}: ${ev.error}`);
    return j;
  }

  async quotes(coins: Coin[]): Promise<Record<string, Quote>> {
    const j = await this.get("/v2/cryptocurrency/quotes/latest", { id: coins.map(c => c.id).join(",") });
    return parseQuotes(j, coins);
  }
  async ohlcv(id: number, period: "hourly" | "daily", count: number): Promise<Candle[]> {
    const j = await this.get("/v2/cryptocurrency/ohlcv/historical", { id, time_period: period, interval: period, count });
    return parseOhlcv(j);
  }
  async derivatives(symbol: string): Promise<Deriv> {
    const j = await this.get("/v5/cryptocurrency/derivatives/market-pairs/list/latest", { crypto_symbol: symbol, category: "perpetual", limit: 100 });
    return parseDeriv(j);
  }
  async liquidationsByCoin(ids?: number[]): Promise<Record<string, Liq>> {
    const j = await this.get("/v5/derivatives/liquidations/cryptocurrency/list/latest", ids?.length ? { crypto_id: ids.join(",") } : { limit: 100 });
    return parseLiqList(j);
  }
  /** batched hourly/daily OHLCV for several ids (credits = 1 per 100 data points) */
  async ohlcvMulti(ids: number[], period: "hourly" | "daily", count: number): Promise<Record<string, Candle[]>> {
    const j = await this.get("/v2/cryptocurrency/ohlcv/historical", { id: ids.join(","), time_period: period, interval: period, count });
    if (ids.length === 1) return { [String(ids[0])]: parseOhlcv(j) };
    const out: Record<string, Candle[]> = {};
    for (const id of ids) { const d = j?.data?.[String(id)]; if (d) out[String(id)] = parseOhlcv({ data: d }); }
    return out;
  }
  async liquidationsByExchange() {
    const j = await this.get("/v5/derivatives/liquidations/exchange/list/latest", { limit: 12 });
    return (j?.data?.exchanges ?? []).map((e: any) => ({ name: e.name, ...liqOf(e.quotes?.[0] ?? {}) }));
  }
  async derivExchanges() {
    const j = await this.get("/v5/exchange/derivatives/list", { limit: 12 });
    return (j?.data?.exchanges ?? []).map((e: any) => ({ name: e.exchange_name, slug: e.exchange_slug, oi: +e.quotes?.[0]?.open_interest_usd || 0, vol: +e.quotes?.[0]?.derivative_volume_usd || 0, maker: e.quotes?.[0]?.maker_fees, taker: e.quotes?.[0]?.taker_fees, pairs: e.num_market_pairs }));
  }
  /** Binance perpetual pairs: real OI per base coin, used to rank the universe */
  async exchangePerpOI(slug = "binance"): Promise<Record<string, number>> {
    const j = await this.get("/v5/exchange/derivatives/market-pairs/list/latest", { exchange_slug: slug, category: "perpetual", limit: 500 });
    const out: Record<string, number> = {};
    for (const p of j?.data?.market_pairs ?? []) { const id = p.market_pair_base?.crypto_id, oi = +(p.quotes?.[0]?.open_interest ?? 0); if (id != null && oi > 0) out[String(id)] = (out[String(id)] ?? 0) + oi; }
    return out;
  }
  async global() {
    const d = (await this.get("/v1/global-metrics/quotes/latest"))?.data, u = d?.quote?.USD ?? {};
    return { btcDom: d?.btc_dominance, btcDomCh: d?.btc_dominance_24h_percentage_change, ethDom: d?.eth_dominance, mcap: u.total_market_cap, mcapCh: u.total_market_cap_yesterday_percentage_change, vol24h: u.total_volume_24h,
      derivVol: u.derivatives_volume_24h, derivCh: u.derivatives_24h_percentage_change, stableMcap: u.stablecoin_market_cap, altMcap: u.altcoin_market_cap, updated: u.last_updated };
  }
  async globalHist(days = 30) {
    const j = await this.get("/v1/global-metrics/quotes/historical", { count: days, interval: "1d" });
    return (j?.data?.quotes ?? []).map((q: any) => ({ t: Date.parse(q.timestamp), mcap: q.quote?.USD?.total_market_cap }));
  }
  async fearGreed() { const d = (await this.get("/v3/fear-and-greed/latest"))?.data; return d ? { value: d.value, label: d.value_classification, updated: d.update_time } : null; }
  async fearGreedHist(limit = 30) { const j = await this.get("/v3/fear-and-greed/historical", { limit }); return (j?.data ?? []).map((x: any) => ({ t: +x.timestamp * 1000, value: x.value, label: x.value_classification })).sort((a: any, b: any) => a.t - b.t); }
  async altSeason() { const d = (await this.get("/v1/altcoin-season-index/latest"))?.data; return d ? { value: d.altcoin_index, yearHigh: d.yearly_high, yearLow: d.yearly_low, updated: d.snapshot_time } : null; }
  async index(which: "cmc100" | "cmc20") { const d = (await this.get(`/v3/index/${which}-latest`))?.data; return d ? { value: d.value, ch24h: d.value_24h_percentage_change, updated: d.last_update, top: (d.constituents ?? []).slice(0, 5).map((c: any) => ({ symbol: c.symbol, weight: c.weight })) } : null; }
  async liquidationsTotal(): Promise<Liq | null> {
    const j = await this.get("/v5/derivatives/liquidations/quotes/latest");
    const q = j?.data?.quotes?.[0]; return q ? liqOf(q) : null;
  }
  // ── Market context (1-credit endpoints, polled slowly; see SCHEDULE in desk.ts)
  /** CMC trending coins (most searched / most active on CMC right now) */
  async trending(limit = 10) {
    const j = await this.get("/v1/cryptocurrency/trending/latest", { limit });
    return (j?.data ?? []).map((x: any) => ({ id: x.id, symbol: x.symbol, name: x.name, rank: x.cmc_rank, price: x.quote?.USD?.price, ch24h: x.quote?.USD?.percent_change_24h, ch7d: x.quote?.USD?.percent_change_7d }));
  }
  /** biggest 24h movers; CMC's list includes micro-caps and tokenised stocks, so only coins ranked ≤ maxRank are kept */
  async gainersLosers(dir: "desc" | "asc", limit = 200, maxRank = 200) {
    const j = await this.get("/v1/cryptocurrency/trending/gainers-losers", { limit, time_period: "24h", sort_dir: dir });
    return (j?.data ?? []).filter((x: any) => x.cmc_rank && x.cmc_rank <= maxRank).slice(0, 8).map((x: any) => ({ id: x.id, symbol: x.symbol, name: x.name, rank: x.cmc_rank, price: x.quote?.USD?.price, ch24h: x.quote?.USD?.percent_change_24h }));
  }
  /** % change over 24h/7d/30d/90d/365d for the tracked coins (one call for all ids) */
  async perfStats(ids: number[]) {
    const j = await this.get("/v2/cryptocurrency/price-performance-stats/latest", { id: ids.join(","), time_period: "24h,7d,30d,90d,365d" });
    const out: Record<string, Record<string, number | null>> = {};
    for (const [id, d] of Object.entries<any>(j?.data ?? {})) { const r: Record<string, number | null> = {};
      for (const [k, v] of Object.entries<any>(d?.periods ?? {})) { const q = v?.quote?.USD; r[k] = typeof q?.percent_change === "number" ? q.percent_change : (q?.open && q?.close ? (q.close / q.open - 1) * 100 : null); }
      out[id] = r; }
    return out;
  }
  /** CMC100 / CMC20 daily history (the endpoint allows at most 10 rows per call) */
  async indexHist(which: "cmc100" | "cmc20", count = 10) {
    const j = await this.get(`/v3/index/${which}-historical`, { count: Math.min(10, count), interval: "daily" });
    return (j?.data ?? []).map((x: any) => ({ t: Date.parse(x.update_time), v: +x.value })).filter((x: any) => Number.isFinite(x.t)).sort((a: any, b: any) => a.t - b.t);
  }
  async keyInfo(): Promise<any> { return (await this.get("/v1/key/info"))?.data; }
}

/** keep evidence small: first items of arrays, long strings cut */
export function trim(x: any, depth = 0): string {
  const cut = (v: any, d: number): any => {
    if (Array.isArray(v)) return v.length > 2 ? [...v.slice(0, 2).map(e => cut(e, d + 1)), `…+${v.length - 2} more`] : v.map(e => cut(e, d + 1));
    if (v && typeof v === "object") { if (d > 4) return "{…}"; const o: any = {}; for (const [k, e] of Object.entries(v)) { if (k === "tags" || k === "platform") continue; o[k] = cut(e, d + 1); } return o; }
    if (typeof v === "string" && v.length > 120) return v.slice(0, 120) + "…";
    return v;
  };
  const s = typeof x === "string" ? x.slice(0, 1500) : JSON.stringify(cut(x, depth), null, 1);
  return s.length > 2600 ? s.slice(0, 2600) + "\n…(trimmed)" : s;
}
export function parseQuotes(j: any, coins: Coin[]): Record<string, Quote> {
  const out: Record<string, Quote> = {};
  for (const c of coins) {
    const d = j?.data?.[String(c.id)]; const u = d?.quote?.USD; if (!u) continue;
    out[c.symbol] = { price: u.price, ch1h: u.percent_change_1h, ch24h: u.percent_change_24h, ch7d: u.percent_change_7d, vol24h: u.volume_24h, mcap: u.market_cap, updated: u.last_updated };
  }
  return out;
}
export function parseOhlcv(j: any): Candle[] {
  const d = j?.data?.quotes ? j.data : Array.isArray(j?.data) ? j.data[0] : Object.values(j?.data ?? {})[0];
  return ((d as any)?.quotes ?? []).map((q: any) => ({ t: Date.parse(q.time_open), o: q.quote.USD.open, h: q.quote.USD.high, l: q.quote.USD.low, c: q.quote.USD.close, v: q.quote.USD.volume }))
    .filter((c: Candle) => Number.isFinite(c.t) && Number.isFinite(c.c));
}
export function parseDeriv(j: any): Deriv {
  const pairs = (j?.data?.market_pairs ?? []).filter((p: any) => !p.outlier_detected && p.category === "perpetual");
  let oi = 0, fw = 0, fwW = 0; const venues: Deriv["venues"] = [];
  for (const p of pairs) {
    const q = p.quotes?.[0], er = p.exchange_reported_quotes?.[0], o = +(q?.open_interest ?? er?.open_interest ?? 0);
    if (!(o > 0)) continue;
    oi += o; const f = er?.funding_rate; if (typeof f === "number" && Math.abs(f) < 0.05) { fw += f * o; fwW += o; }
    venues.push({ ex: p.exchange?.exchange_name ?? "?", oi: o, funding: typeof f === "number" ? f : null });
  }
  venues.sort((a, b) => b.oi - a.oi);
  return { oiUsd: oi, fundingW: fwW ? fw / fwW : 0, pairs: pairs.length, venues: venues.slice(0, 8), updated: j?.status?.timestamp ?? new Date().toISOString() };
}
const liqOf = (q: any): Liq => ({ l1h: +q.long_liquidations_1h || 0, s1h: +q.short_liquidations_1h || 0, l4h: +q.long_liquidations_4h || 0, s4h: +q.short_liquidations_4h || 0, l24h: +q.long_liquidations_24h || 0, s24h: +q.short_liquidations_24h || 0, updated: q.last_updated ?? "" });
export function parseLiqList(j: any): Record<string, Liq> {
  const out: Record<string, Liq> = {};
  // keyed by CMC crypto_id (symbols are not unique on CMC)
  for (const c of j?.data?.cryptocurrencies ?? []) { const q = c.quotes?.[0]; if (q && c.crypto_id != null && !(String(c.crypto_id) in out)) out[String(c.crypto_id)] = liqOf(q); }
  return out;
}
