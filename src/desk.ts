// Orchestrator: schedules CMC pulls (cached on disk), computes real S/R levels → stop-hunt zones scored on real
// OI/funding/liquidations/candle activity, asks Jev for plans, applies guardrails and feeds the paper engine.
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { CMC, type Evidence } from "./cmc";
import { ROOT } from "./env";
import { guard, limitDistOk, nearDistPct, RULES, staleToReplace } from "./guard";
import { lastClose4h, sizeSr, SR, SR_LONGS, SR_NOTE, srScore, srStep, sweepEvents, sweepPlan, sweepSignal, zonesAsOf, type SrTrade } from "./sweep";
import { buildRequest, entryOptions, JEV_MODEL, parseAnswer, STOP_BUF, targetOptions, type JevCaller } from "./jev";
import { atr, chartBars, hoursIn, levelsFrom, liveHourly, to4h } from "./levels";
import { Paper, type Trade } from "./paper";
import { CANDIDATES, COINS, logoUrl, MAX_COINS, type Candle, type Coin, type Deriv, type Level, type Liq, type Quote, type Tick, type Zone } from "./types";
import { scoreZones } from "./zones";
import { backfillLiqHours, liqBars, liqCoverage, recordLiqHour, type LiqHour } from "./liqstrip";
import { evalRec, logZones, seedFromPlans, summarize, type ZoneRec } from "./scorecard";
import { LONG_TREND_NOTE, LONG_TREND_RULE, longBlockedWhy, longTrend, type TrendFilter } from "./trend";
import { clampSettings, DEFAULT_SETTINGS, LEV_PRESETS, maxNotionalOf, maxSafeLeverage, MMR_TIERS, mmrFor, portfolio, riskUsdOf, SAFE_BUFFER, tradeRisk, type Settings } from "./sizing";

export const DATA = join(ROOT, "data");
const H = 3600_000, M = 60_000, D = 24 * H;
/** refresh plan: [task, every ms, credits per run (from CMC status.credit_count, measured)] */
export const SCHEDULE: Record<string, { everyMs: number; credits: (n: number) => number; what: string }> = {
  quotes:      { everyMs: 1 * M,  credits: () => 1, what: "/v2/cryptocurrency/quotes/latest (all coins in one call)" },
  liqCoins:    { everyMs: 1 * M,  credits: () => 1, what: "/v5/derivatives/liquidations/cryptocurrency/list/latest?crypto_id=…" },
  deriv:       { everyMs: 4 * M,  credits: n => n, what: "/v5/cryptocurrency/derivatives/market-pairs/list/latest (1 per coin)" },
  liqTotal:    { everyMs: 5 * M,  credits: () => 1, what: "/v5/derivatives/liquidations/quotes/latest" },
  liqEx:       { everyMs: 5 * M,  credits: () => 1, what: "/v5/derivatives/liquidations/exchange/list/latest" },
  global:      { everyMs: 5 * M,  credits: () => 1, what: "/v1/global-metrics/quotes/latest" },
  cmc100:      { everyMs: 5 * M,  credits: () => 1, what: "/v3/index/cmc100-latest" },
  cmc20:       { everyMs: 5 * M,  credits: () => 1, what: "/v3/index/cmc20-latest" },
  derivEx:     { everyMs: 15 * M, credits: () => 1, what: "/v5/exchange/derivatives/list" },
  fearGreed:   { everyMs: 15 * M, credits: () => 1, what: "/v3/fear-and-greed/latest" },
  altSeason:   { everyMs: 15 * M, credits: () => 1, what: "/v1/altcoin-season-index/latest" },
  keyInfo:     { everyMs: 15 * M, credits: () => 0, what: "/v1/key/info" },
  h1:          { everyMs: 1 * H,  credits: n => Math.ceil(n / 10) * 3, what: "/v2/cryptocurrency/ohlcv/historical hourly (batched, ~1 credit per 100 bars), right after each hour closes" },
  d1:          { everyMs: 6 * H,  credits: n => n * 4, what: "/v2/cryptocurrency/ohlcv/historical daily count=365" },
  fgHist:      { everyMs: 6 * H,  credits: () => 1, what: "/v3/fear-and-greed/historical?limit=30" },
  globalHist:  { everyMs: 6 * H,  credits: () => 1, what: "/v1/global-metrics/quotes/historical?interval=1d&count=30" },
  universe:    { everyMs: D,      credits: () => 2, what: "/v5/exchange/derivatives/market-pairs/list/latest?exchange_slug=binance (rank coins by real OI)" },
  // market context (1-credit endpoints, ~180 credits/day in total)
  trending:    { everyMs: 30 * M, credits: () => 1, what: "/v1/cryptocurrency/trending/latest" },
  movers:      { everyMs: 30 * M, credits: () => 2, what: "/v1/cryptocurrency/trending/gainers-losers (gainers + losers)" },
  perf:        { everyMs: 1 * H,  credits: () => 1, what: "/v2/cryptocurrency/price-performance-stats/latest (all coins, 24h–365d)" },
  idxHist:     { everyMs: 6 * H,  credits: () => 2, what: "/v3/index/cmc100-historical + cmc20-historical (10 days)" },
};
export const estCreditsPerDay = (n = COINS.length) => Math.round(Object.values(SCHEDULE).reduce((s, x) => s + (D / x.everyMs) * x.credits(n), 0));

type CoinState = { h1: Candle[]; d1: Candle[]; quote?: Quote; deriv?: Deriv; liq?: Liq; levels: Level[]; zones: Zone[]; a4: number; ticks: Tick[];
  oiHist: { t: number; oi: number; f: number }[]; liqHist: { t: number; l1h: number; s1h: number }[]; liqHr: LiqHour[]; trend4h: string; trendD: string; longTrend: TrendFilter; at: Record<string, number> };
const trend = (cs: Candle[]) => { if (cs.length < 50) return "unknown"; const sma = (n: number) => cs.slice(-n).reduce((s, c) => s + c.c, 0) / n; const z = cs.at(-1)!.c; return z > sma(20) && sma(20) > sma(50) ? "up" : z < sma(20) && sma(20) < sma(50) ? "down" : "mixed"; };
const blank = (): CoinState => ({ h1: [], d1: [], levels: [], zones: [], a4: 0, ticks: [], oiHist: [], liqHist: [], liqHr: [], trend4h: "unknown", trendD: "unknown", longTrend: { ok: false, id: LONG_TREND_RULE, label: "not yet judged", detail: "waiting for candles" }, at: {} });
const fmt = (x: number) => x >= 100 ? x.toFixed(1) : x >= 1 ? x.toFixed(3) : x.toFixed(5);

export class Desk {
  coins: Record<string, CoinState> = {};
  paper: Paper;
  market: any = { liqTotal: null, liqTotalHist: [], liqEx: [], derivEx: [], global: null, globalHist: [], fearGreed: null, fgHist: [], altSeason: null, cmc100: null, cmc20: null, universeOI: {}, trending: [], gainers: [], losers: [], perf: {}, cmc100Hist: [], cmc20Hist: [] };
  /** Sweep & Reclaim book: its own paper account, trades, journal and 1h evaluation log (data/sr-state.json) */
  sr = { trades: [] as SrTrade[], journal: [] as any[], evals: [] as any[], launchedAt: Date.now(), startEquity: 1000, lastEvalT: 0, jevMode: process.env.SR_JEV_VETO === "on" ? "veto" : "shadow", stats: { evals: 0, sweeps: 0, entered: 0, longBlocked: 0, capBlocked: 0, vetoed: 0, jevCalls: 0 } };
  regime: any = null;
  keyInfo: any = null;
  lastRun: Record<string, number> = {};
  jevStats = { calls: 0, ok: 0, errors: 0, skips: 0, rejected: 0, placed: 0, costUsd: 0, lastError: null as string | null, lastAt: 0 };
  plans: any[] = [];
  errors: { t: number; msg: string }[] = [];
  lastPlanRun = 0;
  zoneLog: ZoneRec[] = [];
  settings: Settings = { ...DEFAULT_SETTINGS };
  constructor(public cmc: CMC, public jev: JevCaller | null) {
    mkdirSync(join(DATA, "cache"), { recursive: true });
    this.paper = new Paper(e => appendFileSync(join(DATA, "journal.jsonl"), JSON.stringify(e) + "\n"));
    cmc.onEvidence = (e: Evidence) => appendFileSync(join(DATA, "cmc-requests.jsonl"), JSON.stringify({ t: e.t, endpoint: e.endpoint, status: e.status, credits: e.credits, elapsedMs: e.elapsedMs, error: e.error }) + "\n");
    this.load();
  }
  st(sym: string) { return (this.coins[sym] ??= blank()); }
  err(msg: string) { this.errors.unshift({ t: Date.now(), msg }); this.errors = this.errors.slice(0, 30); console.error(new Date().toISOString(), msg); }

  load() {
    try { this.zoneLog = JSON.parse(readFileSync(join(DATA, "zone-log.json"), "utf8")); } catch { this.zoneLog = []; }
    try { this.settings = clampSettings(JSON.parse(readFileSync(join(DATA, "settings.json"), "utf8"))); } catch {}
    try {
      const s = JSON.parse(readFileSync(join(DATA, "state.json"), "utf8"));
      Object.assign(this.paper, { trades: s.trades ?? [], journal: s.journal ?? [], launchedAt: s.launchedAt ?? Date.now(), startEquity: s.startEquity ?? 1000 });
      this.paper.startEquity = this.settings.accountUsd;
      Object.assign(this.jevStats, s.jevStats ?? {});
      if (!this.zoneLog.length && Array.isArray(s.plans)) seedFromPlans(this.zoneLog, s.plans);
      this.plans = s.plans ?? []; this.lastPlanRun = s.lastPlanRun ?? 0; this.lastRun = s.lastRun ?? {};
      if (s.market) Object.assign(this.market, s.market);
      if (Array.isArray(s.universe) && s.universe.length) COINS.splice(0, COINS.length, ...s.universe);
      Object.assign(this.cmc, { creditsByDay: s.creditsByDay ?? {}, callsByDay: s.callsByDay ?? {}, endpointsUsed: s.endpointsUsed ?? {}, evidence: s.evidence ?? [], byDay: s.byDay ?? {} });
    } catch { this.paper.launchedAt = Date.now(); this.paper.log({ type: "launch", msg: "Stop-Hunt Desk launched: paper record starts now" }); }
    for (const c of CANDIDATES) {
      try { const x = JSON.parse(readFileSync(join(DATA, "cache", `${c.symbol}.json`), "utf8")); Object.assign(this.st(c.symbol), { h1: x.h1 ?? [], d1: x.d1 ?? [], deriv: x.deriv, oiHist: x.oiHist ?? [], liqHist: x.liqHist ?? [], liqHr: backfillLiqHours(x.liqHr ?? [], x.liqHist ?? []), ticks: x.ticks ?? [], at: x.at ?? {} }); } catch {}
    }
    for (const c of COINS) this.st(c.symbol);
    try { const r = JSON.parse(readFileSync(join(DATA, "sr-state.json"), "utf8")); Object.assign(this.sr, { trades: r.trades ?? [], journal: r.journal ?? [], evals: r.evals ?? [], launchedAt: r.launchedAt ?? Date.now(), startEquity: r.startEquity ?? 1000, lastEvalT: r.lastEvalT ?? 0 }); Object.assign(this.sr.stats, r.stats ?? {}); }
    catch { this.sr.launchedAt = Date.now(); this.sr.startEquity = this.settings.accountUsd; this.srLog({ type: "launch", msg: `Sweep & Reclaim book launched: own $${this.sr.startEquity} paper account, first evaluation at the next CMC 1h close` }); }
    this.loadRegime();
    this.applyResetFlag();
  }
  /** If scripts/reset-paper.ts left a flag, clear the paper record and scorecard after archiving any last write from the previous process. */
  applyResetFlag() {
    const flag = join(DATA, "reset-to-zero.json"); if (!existsSync(flag)) return;
    const req = JSON.parse(readFileSync(flag, "utf8"));
    if (this.paper.trades.length || this.zoneLog.length || this.plans.length) {
      try { writeFileSync(join(req.archive || DATA, "post-restart-state.json"), JSON.stringify({ trades: this.paper.trades, journal: this.paper.journal, plans: this.plans, zoneLog: this.zoneLog, launchedAt: this.paper.launchedAt })); } catch {}
    }
    this.paper.trades = []; this.paper.journal = []; this.paper.startEquity = req.accountUsd ?? 1000; this.paper.launchedAt = req.launchedAt ?? Date.now();
    this.plans = []; this.zoneLog = []; this.lastPlanRun = this.paper.launchedAt;
    writeFileSync(join(DATA, "zone-log.json"), "[]");
    writeFileSync(join(DATA, "journal.jsonl"), "");
    this.paper.log({ t: this.paper.launchedAt, type: "reset", msg: `Paper record reset to $${this.paper.startEquity} and an empty scorecard (archived to ${req.archive}). Next Jev plan round runs at the next 4h close.` });
    unlinkSync(flag);
    this.save();
  }
  loadRegime() { try { const r = JSON.parse(readFileSync(join(DATA, "regime.json"), "utf8")); this.regime = { generatedAt: r.generatedAt, decision: r.decision, rows: r.rows.map((x: any) => ({ ...x, curve: undefined })) }; } catch { this.regime = null; } }
  srLog(e: any) { const ev = { t: e.t ?? Date.now(), book: "sr", ...e }; this.sr.journal.unshift(ev); this.sr.journal = this.sr.journal.slice(0, 400); try { appendFileSync(join(DATA, "sr-journal.jsonl"), JSON.stringify(ev) + "\n"); } catch {} }
  saveSr() { const r = this.sr; writeFileSync(join(DATA, "sr-state.json"), JSON.stringify({ trades: r.trades, journal: r.journal.slice(0, 300), evals: r.evals.slice(0, 72), launchedAt: r.launchedAt, startEquity: r.startEquity, lastEvalT: r.lastEvalT, stats: r.stats })); }
  save() {
    this.saveSr();
    const p = this.paper;
    try { writeFileSync(join(DATA, "zone-log.json"), JSON.stringify(this.zoneLog)); } catch {}
    writeFileSync(join(DATA, "state.json"), JSON.stringify({ trades: p.trades, journal: p.journal.slice(0, 300), launchedAt: p.launchedAt, startEquity: p.startEquity, jevStats: this.jevStats, plans: this.plans.slice(0, 80), lastPlanRun: this.lastPlanRun, lastRun: this.lastRun,
      market: this.market, universe: COINS, creditsByDay: this.cmc.creditsByDay, callsByDay: this.cmc.callsByDay, endpointsUsed: this.cmc.endpointsUsed, evidence: this.cmc.evidence.slice(0, 20), byDay: this.cmc.byDay }));
    for (const c of COINS) { const s = this.st(c.symbol); writeFileSync(join(DATA, "cache", `${c.symbol}.json`), JSON.stringify({ h1: s.h1, d1: s.d1, deriv: s.deriv, oiHist: s.oiHist, liqHist: s.liqHist, liqHr: s.liqHr, ticks: s.ticks, at: s.at })); }
  }
  due(task: string) { return Date.now() - (this.lastRun[task] ?? 0) >= SCHEDULE[task].everyMs; }
  async run(task: string, fn: () => Promise<void>, force = false) {
    if (!force && !this.due(task)) return;
    this.lastRun[task] = Date.now();
    try { await fn(); } catch (e: any) { this.err(e.message); }
  }

  /** one scheduler pass (called every ~15 s); each task only runs when due */
  async tick() {
    await this.run("universe", () => this.refreshUniverse());
    await this.run("keyInfo", async () => { this.keyInfo = await this.cmc.keyInfo(); }, !this.keyInfo);
    await this.run("quotes", () => this.refreshQuotes());
    await this.run("liqCoins", () => this.refreshLiqCoins());
    await this.run("deriv", () => this.refreshDeriv());
    await this.refreshHourlyIfClosed();
    await this.run("d1", () => this.refreshDaily());
    const m = this.market, c = this.cmc;
    await this.run("liqTotal", async () => { m.liqTotal = await c.liquidationsTotal(); if (m.liqTotal) { m.liqTotalHist.push({ t: Date.now(), l1h: m.liqTotal.l1h, s1h: m.liqTotal.s1h }); m.liqTotalHist = m.liqTotalHist.filter((x: any) => x.t > Date.now() - 2 * D); } });
    await this.run("liqEx", async () => { m.liqEx = await c.liquidationsByExchange(); });
    await this.run("global", async () => { m.global = await c.global(); });
    await this.run("cmc100", async () => { m.cmc100 = await c.index("cmc100"); });
    await this.run("cmc20", async () => { m.cmc20 = await c.index("cmc20"); });
    await this.run("derivEx", async () => { m.derivEx = await c.derivExchanges(); });
    await this.run("fearGreed", async () => { m.fearGreed = await c.fearGreed(); });
    await this.run("altSeason", async () => { m.altSeason = await c.altSeason(); });
    await this.run("fgHist", async () => { m.fgHist = await c.fearGreedHist(30); });
    await this.run("globalHist", async () => { m.globalHist = await c.globalHist(30); });
    await this.run("trending", async () => { m.trending = await c.trending(10); });
    await this.run("movers", async () => { m.gainers = await c.gainersLosers("desc"); m.losers = await c.gainersLosers("asc"); });
    await this.run("perf", async () => { const r = await c.perfStats(COINS.map(x => x.id)); m.perf = Object.fromEntries(COINS.map(x => [x.symbol, r[String(x.id)] ?? null])); });
    await this.run("idxHist", async () => { m.cmc100Hist = await c.indexHist("cmc100"); m.cmc20Hist = await c.indexHist("cmc20"); });
    await this.srEvaluate();
    for (const x of COINS) this.analyse(x.symbol);
    this.scorecardStep();
  }

  /** Zone scorecard: log newly flagged zones, then judge every open record on real CMC hourly candles. */
  scorecardStep() {
    const flagged = COINS.flatMap(c => { const s = this.st(c.symbol); return s.quote && s.a4 > 0 ? s.zones.slice(0, 6).map(zone => ({ zone, a4: s.a4 })) : []; });
    let ch = logZones(this.zoneLog, flagged) > 0;
    for (const r of this.zoneLog) { const h = this.coins[r.symbol]?.h1; if (h?.length && evalRec(r, h)) ch = true; }
    if (this.zoneLog.length > 3000) this.zoneLog = this.zoneLog.slice(-3000);
    if (ch) writeFileSync(join(DATA, "zone-log.json"), JSON.stringify(this.zoneLog));
  }

  async refreshUniverse() {
    const oi = await this.cmc.exchangePerpOI("binance"); this.market.universeOI = oi;
    const ranked = CANDIDATES.filter(c => oi[String(c.id)] > 0).sort((a, b) => oi[String(b.id)] - oi[String(a.id)]);
    const keep = new Set(this.paper.active().map(t => t.symbol)); // never drop a coin with a live paper order
    const next: Coin[] = ranked.slice(0, MAX_COINS);
    for (const s of keep) if (!next.some(c => c.symbol === s)) { const c = CANDIDATES.find(x => x.symbol === s); if (c) next.push(c); }
    if (next.length) { COINS.splice(0, COINS.length, ...next); for (const c of COINS) this.st(c.symbol); this.paper.log({ type: "universe", msg: `Universe: ${COINS.map(c => c.symbol).join(", ")} (top by CMC Binance perp OI)` }); }
  }
  async refreshQuotes() {
    const q = await this.cmc.quotes(COINS), now = Date.now();
    for (const [sym, v] of Object.entries(q)) {
      const s = this.st(sym), qt = Math.min(now, Date.parse(v.updated) || now); s.quote = v; // tick time = CMC's last_updated
      if (!s.ticks.length || qt > s.ticks[s.ticks.length - 1].t) s.ticks.push({ t: qt, p: v.price }); s.ticks = s.ticks.filter(k => k.t > now - 8 * H);
      this.paper.tick(sym, v.price);
      this.srTick(sym, v.price, qt);
    }
  }
  async refreshLiqCoins() {
    const m = await this.cmc.liquidationsByCoin(COINS.map(c => c.id)), now = Date.now();
    for (const c of COINS) { const l = m[String(c.id)]; if (!l) continue; const s = this.st(c.symbol); s.liq = l; s.liqHr = recordLiqHour(s.liqHr, now, l.l1h, l.s1h);
      const last = s.liqHist.at(-1); if (!last || now - last.t >= 5 * M - 5000) { s.liqHist.push({ t: now, l1h: l.l1h, s1h: l.s1h }); s.liqHist = s.liqHist.filter(x => x.t > now - 2 * D); } }
  }
  async refreshDeriv() {
    for (const c of COINS) {
      try { const s = this.st(c.symbol); s.deriv = await this.cmc.derivatives(c.symbol); s.at.deriv = Date.now();
        s.oiHist.push({ t: Date.now(), oi: s.deriv.oiUsd, f: s.deriv.fundingW }); s.oiHist = s.oiHist.filter(x => x.t > Date.now() - 7 * D);
      } catch (e: any) { this.err(e.message); }
    }
  }
  /** fetch hourly bars right after each hour closes (CMC publishes closed bars only); coins lacking history get 300 bars */
  async refreshHourlyIfClosed() {
    const lastClosed = Math.floor(Date.now() / H) * H - H;
    if (Date.now() - lastClosed - H < 2 * M) return;                        // give CMC 2 min after the close
    const need = COINS.filter(c => (this.st(c.symbol).h1.at(-1)?.t ?? 0) < lastClosed);
    if (!need.length || Date.now() - (this.lastRun.h1 ?? 0) < 2 * M) return; // retry at most every 2 min
    this.lastRun.h1 = Date.now();
    const deep = need.filter(c => this.st(c.symbol).h1.length < 200), shallow = need.filter(c => this.st(c.symbol).h1.length >= 200);
    const batches: [Coin[], number][] = [];
    for (let i = 0; i < shallow.length; i += 10) batches.push([shallow.slice(i, i + 10), 30]);
    for (let i = 0; i < deep.length; i += 3) batches.push([deep.slice(i, i + 3), 300]);
    for (const [cs, count] of batches) {
      try {
        const res = await this.cmc.ohlcvMulti(cs.map(c => c.id), "hourly", count);
        for (const c of cs) { const fresh = res[String(c.id)] ?? [], s = this.st(c.symbol), m = new Map(s.h1.map(b => [b.t, b]));
          for (const b of fresh) m.set(b.t, b); s.h1 = [...m.values()].sort((a, b) => a.t - b.t).slice(-400); s.at.h1 = Date.now(); this.paper.bars(c.symbol, s.h1.slice(-6)); this.srBars(c.symbol, s.h1.slice(-6)); }
      } catch (e: any) { this.err(e.message); }
    }
  }
  async refreshDaily() {
    for (let i = 0; i < COINS.length; i += 2) {
      const cs = COINS.slice(i, i + 2);
      try { const res = await this.cmc.ohlcvMulti(cs.map(c => c.id), "daily", 365); for (const c of cs) if (res[String(c.id)]?.length) { this.st(c.symbol).d1 = res[String(c.id)]; this.st(c.symbol).at.d1 = Date.now(); } }
      catch (e: any) { this.err(e.message); }
    }
  }
  /** % change of real CMC aggregate perp OI vs the desk's own stored reading from ~hours ago (null until one exists) */
  oiChange(sym: string, hours = 4): number | null {
    const h = this.st(sym).oiHist, now = h.at(-1); if (!now) return null;
    const old = h.find(x => x.t >= now.t - hours * H - 20 * M && x.t <= now.t - hours * H + 20 * M);
    return old && old.oi > 0 ? +((now.oi / old.oi - 1) * 100).toFixed(2) : null;
  }
  liqTrend(sym: string) {
    const h = this.st(sym).liqHist, now = h.at(-1); if (!now) return null;
    const ago = h.find(x => Math.abs(x.t - (now.t - H)) < 10 * M);
    return { long1hNow: now.l1h, short1hNow: now.s1h, ...(ago ? { long1hHourAgo: ago.l1h, short1hHourAgo: ago.s1h } : {}) };
  }
  marketCtx() {
    const m = this.market;
    return { fearGreed: m.fearGreed?.value, fearGreedLabel: m.fearGreed?.label, altcoinSeasonIndex: m.altSeason?.value, btcDominance: m.global?.btcDom, totalMcapChange24hPct: m.global?.mcapCh,
      derivativesVolume24hUsd: m.global?.derivVol, derivativesVolumeChange24hPct: m.global?.derivCh, cmc100Change24hPct: m.cmc100?.ch24h, allLiquidations24h: m.liqTotal ? { long: m.liqTotal.l24h, short: m.liqTotal.s24h } : null, source: "CMC global metrics, Fear & Greed, Altcoin Season, CMC100, liquidations" };
  }
  analyse(sym: string) {
    const s = this.st(sym), price = s.quote?.price ?? s.h1.at(-1)?.c; if (!price || s.h1.length < 30) return;
    const c4 = to4h(s.h1), closed4 = c4.filter(b => b.t + 4 * H <= Date.now());
    s.a4 = atr(closed4.length ? closed4 : c4); s.trend4h = trend(closed4); s.trendD = trend(s.d1);
    s.longTrend = longTrend(s.d1, closed4, Date.now());
    s.levels = levelsFrom(closed4.slice(-75), s.d1.slice(-365), price, s.a4);
    const recent = s.h1.slice(-240);
    try { s.zones = scoreZones(sym, price, s.a4, s.levels, { funding: s.deriv?.fundingW ?? 0, liq: s.liq, oiUsd: s.deriv?.oiUsd ?? 0, oiChg4h: this.oiChange(sym), hoursIn: (lo, hi) => hoursIn(recent, lo, hi) }); } catch { s.zones = []; }
    this.paper.invalidate(sym, closed4);
  }

  /** Jev plans for the best zones; at most one long + one short per coin, only zones scoring >= minScore */
  /** Paper sizing settings (account, risk %, leverage). Affects future plans only; past trades keep their size. */
  setSettings(x: Partial<Settings>) {
    const prev = this.settings, next = clampSettings({ ...prev, ...x });
    this.settings = next; this.paper.startEquity = next.accountUsd;
    writeFileSync(join(DATA, "settings.json"), JSON.stringify(next, null, 2));
    if (JSON.stringify(prev) !== JSON.stringify(next)) this.paper.log({ type: "settings", msg: `sizing: account $${next.accountUsd.toLocaleString("en-GB")} · risk ${next.riskPct}% ($${riskUsdOf(next).toFixed(2)}/trade) · ${next.leverage}x isolated (future plans only)` });
    this.save(); return next;
  }
  /** Max safe leverage for each entry option × stop buffer Jev can choose (given to Jev as context; no extra calls). */
  safeGrid(z: Zone, a4: number) {
    const eo = entryOptions(z), far = z.side === "long" ? z.lo : z.hi, mmr = mmrFor(z.symbol), out: Record<string, Record<string, number>> = {};
    for (const [k, e] of Object.entries(eo)) { out[k] = {};
      for (const b of STOP_BUF) { let stop = z.side === "long" ? far - b * a4 : far + b * a4;
        if (Math.abs(e - stop) < e * RULES.minStopPct) stop = z.side === "long" ? e * (1 - RULES.minStopPct) : e * (1 + RULES.minStopPct);
        out[k][`stop ${b} ATR`] = maxSafeLeverage(e, stop, mmr); } }
    return out;
  }

  async planRound(minScore = 50, maxCalls = 16) {
    if (!this.jev) return;
    this.lastPlanRun = Date.now();
    const cands = COINS.flatMap(c => { const s = this.st(c.symbol); return ["long", "short"].map(side => s.zones.filter(z => z.side === side && s.quote && limitDistOk(z, s.quote.price))[0]).filter(Boolean) as Zone[]; })
      .filter(z => z.score >= minScore).sort((a, b) => b.score - a.score).slice(0, maxCalls);
    const market = this.marketCtx();
    for (const z of cands) {
      const s = this.st(z.symbol), price = s.quote?.price; if (!price) continue;
      if (z.side === "long" && !s.longTrend.ok) {
        const why = longBlockedWhy(s.longTrend);
        this.jevStats.rejected++;
        const plan: any = { t: Date.now(), zoneId: z.id, symbol: z.symbol, side: z.side, zone: { lo: z.lo, hi: z.hi, score: z.score }, price, draft: null, jev: { probs: "", confidence: 0 }, reason: why, outcome: "rejected", why };
        this.paper.log({ type: "rejected", symbol: z.symbol, msg: `${z.symbol} long zone ${fmt(z.lo)}–${fmt(z.hi)} (score ${z.score}): ${why}` });
        this.plans.unshift(plan); this.plans = this.plans.slice(0, 80);
        continue;
      }
      if (this.paper.active().some(t => t.symbol === z.symbol && t.side === z.side)) continue;
      const targets = targetOptions(z, s.levels, s.a4, price);
      const st = this.settings, riskUsd = riskUsdOf(st);
      const sizing = { margin: "isolated USDT-M (paper only)", accountUsd: st.accountUsd, riskPct: st.riskPct, riskUsdPerTrade: riskUsd, chosenLeverage: st.leverage,
        maintenanceMarginRate: mmrFor(z.symbol), safeRule: `liquidation at least ${SAFE_BUFFER}× the stop distance beyond the stop`, maxSafeLeverageByEntryAndStop: this.safeGrid(z, s.a4) };
      const req = buildRequest({ sizing, zone: z, price, a4: s.a4, trend4h: s.trend4h, trendD: s.trendD, longTrend: s.longTrend, funding: s.deriv?.fundingW ?? 0, oiUsd: s.deriv?.oiUsd ?? 0, oiChg4hPct: this.oiChange(z.symbol), venues: s.deriv?.venues ?? [], liq: s.liq ?? null, liqTrend: this.liqTrend(z.symbol), market, targets, ch24h: s.quote?.ch24h ?? 0 });
      this.jevStats.calls++; this.jevStats.lastAt = Date.now();
      let raw;
      try { raw = await this.jev(req.state, req.questions); this.jevStats.ok++; this.jevStats.costUsd += raw.cost ?? 0; }
      catch (e: any) { this.jevStats.errors++; this.jevStats.lastError = e.message; this.err(e.message); continue; }
      const d = parseAnswer(req, raw.answers, z);
      const act = this.paper.active(), stale = RULES.replaceStale ? staleToReplace(act, sym => this.st(sym).quote?.price, d.entry, price) : null;
      const g = guard(d, z, s.a4, targets, stale ? act.filter(x => x !== stale) : act, { riskUsd, maxNotionalUsd: maxNotionalOf(st), longTrend: s.longTrend });
      if (g.ok && stale) { stale.status = "cancelled"; stale.exitT = Date.now(); stale.exitReason = "replaced by a nearer candidate";
        this.paper.log({ type: "cancelled", tradeId: stale.id, symbol: stale.symbol, msg: `${stale.symbol} ${stale.side} limit ${fmt(stale.entry)} cancelled: ${(Math.abs(stale.entry / (this.st(stale.symbol).quote?.price || stale.entry) - 1) * 100).toFixed(1)}% from price, replaced by nearer ${z.symbol} ${z.side} (${(nearDistPct(z, price) * 100).toFixed(1)}% away)` }); }
      if (g.ok) { const r = tradeRisk({ symbol: z.symbol, side: z.side, entry: g.plan.entry, stop: g.plan.stop, qty: g.plan.qty }, st.leverage);
        g.plan.notes.push(`max safe ${r.maxSafe}x · at ${st.leverage}x liq ${fmt(r.liq)} ${r.safe ? "✓ beyond stop" : "✗ too close to/inside stop"}`); }
      const plan: any = { t: Date.now(), zoneId: z.id, symbol: z.symbol, side: z.side, zone: { lo: z.lo, hi: z.hi, score: z.score }, price, draft: { entry: d.entry, entryChoice: d.entryChoice, stopBufAtr: d.stopBufAtr, target: d.target, targetChoice: d.targetChoice }, jev: { probs: d.probs, confidence: d.confidence, cost: raw.cost, latencyMs: raw.latencyMs, model: raw.model ?? JEV_MODEL() }, reason: d.reason };
      if (!g.ok) {
        plan.outcome = d.take ? "rejected" : "skipped"; plan.why = g.why; d.take ? this.jevStats.rejected++ : this.jevStats.skips++;
        this.paper.log({ type: d.take ? "rejected" : "jev_skip", symbol: z.symbol, msg: `${z.symbol} ${z.side} zone ${fmt(z.lo)}–${fmt(z.hi)} (score ${z.score}): ${d.take ? "guardrail rejected — " + g.why : "Jev SKIP (" + d.probs + ")"}` });
      } else {
        const p = g.plan, t: Trade = { id: `${z.symbol}-${z.side}-${Date.now()}`, zoneId: z.id, symbol: z.symbol, side: z.side, status: "pending", entry: p.entry, stop: p.stop, target: p.target, qty: p.qty, notional: p.notional, rrPlan: p.rr, riskUsd, accountUsd: st.accountUsd, riskPct: st.riskPct,
          createdAt: Date.now(), expiresAt: Date.now() + RULES.pendingTtlH * H, reason: d.reason, jev: { probs: d.probs, confidence: d.confidence, entry: d.entryChoice, target: d.targetChoice, stopBufAtr: d.stopBufAtr, cost: raw.cost, model: raw.model }, notes: p.notes, zoneScore: z.score };
        this.paper.trades.push(t); this.jevStats.placed++;
        plan.outcome = "placed"; plan.final = { entry: p.entry, stop: p.stop, target: p.target, rr: p.rr, qty: p.qty, notional: p.notional, notes: p.notes }; plan.tradeId = t.id;
        this.paper.log({ type: "plan", tradeId: t.id, symbol: z.symbol, msg: `${z.symbol} ${z.side.toUpperCase()} limit ${fmt(p.entry)} · stop ${fmt(p.stop)} · target ${fmt(p.target)} · ${p.rr}R planned · risk $${riskUsd.toFixed(2)} (${st.riskPct}% of $${st.accountUsd})` });
        this.paper.tick(z.symbol, price);
      }
      this.plans.unshift(plan); this.plans = this.plans.slice(0, 80);
    }
    this.save();
  }

  // ── Sweep & Reclaim book (src/sweep.ts holds the rule; the backtest runs the same functions) ──────────────────────────
  private srEvents(t: SrTrade, ev: string[], at: number) {
    for (const e of ev) this.srLog({ t: at, type: e === "1R partial" ? "partial" : "closed", tradeId: t.id, symbol: t.symbol,
      msg: e === "1R partial" ? `S&R ${t.symbol} ${t.side} half closed at +1R (${fmt(t.partial!.px)}, ${t.partial!.pnl >= 0 ? "+" : ""}$${t.partial!.pnl.toFixed(2)}); stop moved to entry ${fmt(t.entry)}`
        : `S&R ${t.symbol} ${t.side} closed (${t.exitReason}) at ${fmt(t.exitPx!)} → ${t.pnl >= 0 ? "+" : ""}$${t.pnl.toFixed(2)} (${t.r}R)` });
    if (ev.length) this.saveSr();
  }
  /** a CMC quote: stop / 1R partial / target / time stop on the live price */
  srTick(sym: string, px: number, at = Date.now()) { for (const t of this.sr.trades) if (t.symbol === sym && t.status === "open" && at >= t.fillT) this.srEvents(t, srStep(t, px, px, px, at), at); }
  /** closed CMC hourly bars that started after the fill (wicks between quotes); each bar is used once */
  srBars(sym: string, bars: Candle[]) {
    for (const t of this.sr.trades) { if (t.symbol !== sym || t.status !== "open") continue; const from = (t as any).lastBarT ?? Math.floor(t.fillT / H) * H;
      for (const b of bars) { if (b.t <= from || t.status !== "open") continue; (t as any).lastBarT = b.t; this.srEvents(t, srStep(t, b.l, b.h, b.c, b.t + H), b.t + H); } }
  }
  /** After each CMC 1h close: check every coin's just-closed bar for a sweep-and-reclaim of its zones (as of the last 4h close before the bar opened). */
  async srEvaluate() {
    const lastClosed = Math.floor(Date.now() / H) * H - H; if (this.sr.lastEvalT >= lastClosed) return;
    const ready = COINS.filter(c => this.st(c.symbol).h1.at(-1)?.t === lastClosed);
    if (ready.length < COINS.length && Date.now() - (lastClosed + H) < 12 * M) return;   // wait (≤12 min) until CMC has published the bar for every coin
    if (!ready.length) return;
    if (Date.now() - (lastClosed + H) > 20 * M) { this.sr.lastEvalT = lastClosed; this.srLog({ type: "eval", msg: `S&R 1h close ${new Date(lastClosed + H).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" })} UK skipped: the desk was not running within 20 min of the close (a late market entry would not match the rule)` }); this.saveSr(); return; }
    this.sr.lastEvalT = lastClosed; this.sr.stats.evals++;
    const st = this.settings, riskUsd = riskUsdOf(st), rows: any[] = [];
    for (const c of ready) {
      const s = this.st(c.symbol), b = s.h1.at(-1)!, snap = zonesAsOf(c.symbol, s.h1, s.d1, lastClose4h(b.t)), price = s.quote?.price;
      if (!snap) { rows.push({ symbol: c.symbol, result: "no zones (not enough closed 4h bars)" }); continue; }
      const longOk = SR_LONGS === "on" ? true : SR_LONGS === "off" ? false : snap.longOk.ok, any = sweepSignal(b, snap.zones, true), sg = sweepSignal(b, snap.zones, longOk);
      if (!any) { const nz = snap.zones.filter(z => z.star >= SR.minScore); rows.push({ symbol: c.symbol, result: "no sweep", zones: nz.length }); continue; }
      this.sr.stats.sweeps++;
      if (!sg) { this.sr.stats.longBlocked++; rows.push({ symbol: c.symbol, side: any.side, result: SR_LONGS === "off" ? "long sweep: book runs shorts only (SR_LONGS=off)" : `long sweep blocked by the long filter (${snap.longOk.detail})`, zone: [any.zone.lo, any.zone.hi] }); continue; }
      const open = this.sr.trades.filter(t => t.status === "open");
      if (open.length >= SR.maxOpen) { this.sr.stats.capBlocked++; rows.push({ symbol: c.symbol, side: sg.side, result: `cap: ${SR.maxOpen} open` }); continue; }
      if (open.some(t => t.symbol === c.symbol && t.side === sg.side)) { rows.push({ symbol: c.symbol, side: sg.side, result: `already open ${sg.side}` }); continue; }
      if (!price) { rows.push({ symbol: c.symbol, side: sg.side, result: "no CMC quote yet" }); continue; }
      const plan = sweepPlan(sg.side, price, b, snap.a4, snap.levels);
      if (!plan) { rows.push({ symbol: c.symbol, side: sg.side, result: "no valid plan (price already beyond the stop or < 1.5R)" }); continue; }
      const z = sg.zone, qty = sizeSr(price, plan.stop, riskUsd, maxNotionalOf(st));
      const t: SrTrade = { id: `SR-${c.symbol}-${sg.side}-${Date.now()}`, book: "sr", symbol: c.symbol, side: sg.side, status: "open", entry: price, stop: plan.stop, stop0: plan.stop, target: plan.target, qty, qtyOpen: qty, notional: qty * price, riskUsd, rrPlan: plan.rr,
        accountUsd: this.sr.startEquity, riskPct: st.riskPct, signalT: b.t + H, createdAt: Date.now(), fillT: Date.now(), pnl: 0, fees: 0,
        zone: { id: z.id, lo: z.lo, hi: z.hi, star: z.star, score: z.score, level: z.level.price, tf: z.level.tf }, sweep: { h: b.h, l: b.l, c: b.c },
        reason: `1h bar ${new Date(b.t).toISOString().slice(11, 16)} UTC ${sg.side === "short" ? `wicked to ${fmt(b.h)} above` : `wicked to ${fmt(b.l)} below`} the ${z.level.tf} ${z.level.kind} zone ${fmt(z.lo)}–${fmt(z.hi)} (score* ${z.star}) and closed back inside at ${fmt(b.c)}`, notes: plan.notes };
      const r = tradeRisk({ symbol: t.symbol, side: t.side, entry: t.entry, stop: t.stop, qty: t.qty }, st.leverage);
      t.notes.push(`max safe ${r.maxSafe}x · at ${st.leverage}x liq ${fmt(r.liq)} ${r.safe ? "✓ beyond stop" : "✗ too close to/inside stop"}`);
      if (this.jev) { // Jev is asked; default shadow mode = logged only, the rule decides
        try { const req = buildRequest({ zone: z, price, a4: snap.a4, trend4h: s.trend4h, trendD: s.trendD, longTrend: snap.longOk, funding: s.deriv?.fundingW ?? 0, oiUsd: s.deriv?.oiUsd ?? 0, oiChg4hPct: this.oiChange(c.symbol), venues: s.deriv?.venues ?? [], liq: s.liq ?? null, liqTrend: this.liqTrend(c.symbol), market: this.marketCtx(), targets: [{ ...z.level, price: plan.target }], ch24h: s.quote?.ch24h ?? 0 });
          (req.state as any).sweepAndReclaim = { book: "Sweep & Reclaim (market entry now, not a resting limit)", sweepBar: { high: b.h, low: b.l, close: b.c }, entry: price, stop: plan.stop, target: plan.target, rr: plan.rr };
          (req.questions as any).action = { type: "choice", instructions: `The ${c.symbol} 1h candle swept the ${sg.side === "short" ? "resistance" : "support"} zone and closed back inside. Take a ${sg.side} at market now (stop ${fmt(plan.stop)}, target ${fmt(plan.target)}, ${plan.rr}R)?`, criteria: { TAKE: `Enter ${sg.side} now`, SKIP: "Skip this sweep" } };
          this.sr.stats.jevCalls++; this.jevStats.calls++; this.jevStats.lastAt = Date.now();
          const raw = await this.jev(req.state, req.questions); this.jevStats.ok++; this.jevStats.costUsd += raw.cost ?? 0;
          const choice = String(raw.answers?.action?.choice || "SKIP").toUpperCase(), probs = Object.entries(raw.answers?.action?.probabilities ?? {}).map(([k, v]) => `${k} ${Math.round(+(v as number) * 100)}%`).join(" · ");
          t.jev = { mode: this.sr.jevMode, choice, probs, confidence: +(raw.answers?.action?.confidence ?? 0), cost: raw.cost, veto: this.sr.jevMode === "veto" && choice === "SKIP" };
        } catch (e: any) { this.jevStats.errors++; t.jev = { mode: this.sr.jevMode, choice: "ERROR", probs: "", confidence: 0, cost: null, error: String(e.message).slice(0, 120) }; }
      }
      if (t.jev?.veto) { this.sr.stats.vetoed++; rows.push({ symbol: c.symbol, side: sg.side, result: `Jev veto (${t.jev.probs})` }); this.srLog({ type: "vetoed", symbol: c.symbol, msg: `S&R ${c.symbol} ${sg.side} sweep vetoed by Jev (${t.jev.probs})` }); continue; }
      this.sr.trades.push(t); this.sr.stats.entered++;
      rows.push({ symbol: c.symbol, side: sg.side, result: "ENTERED", tradeId: t.id });
      this.srLog({ type: "entered", tradeId: t.id, symbol: c.symbol, msg: `S&R ${c.symbol} ${sg.side.toUpperCase()} market ${fmt(price)} · stop ${fmt(plan.stop)} · target ${fmt(plan.target)} · ${plan.rr}R · risk $${riskUsd.toFixed(2)} · ${t.reason}${t.jev ? ` · Jev ${t.jev.mode}: ${t.jev.choice}${t.jev.probs ? " (" + t.jev.probs + ")" : ""}` : ""}` });
    }
    const sweeps = rows.filter(r => r.result !== "no sweep" && !String(r.result).startsWith("no zones")), entered = rows.filter(r => r.result === "ENTERED").length;
    const ev = { t: lastClosed + H, at: Date.now(), checked: ready.length, missing: COINS.length - ready.length, sweeps: sweeps.length, entered, open: this.sr.trades.filter(t => t.status === "open").length, rows };
    this.sr.evals.unshift(ev); this.sr.evals = this.sr.evals.slice(0, 72);
    this.srLog({ t: Date.now(), type: "eval", msg: `S&R 1h close ${new Date(lastClosed + H).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" })} UK: ${ready.length} coins checked${ev.missing ? ` (${ev.missing} without a CMC bar yet)` : ""} · ${sweeps.length} sweep${sweeps.length === 1 ? "" : "s"}${sweeps.length ? " (" + sweeps.map(r => `${r.symbol} ${r.side}: ${r.result}`).join("; ") + ")" : ""} · ${entered} entered · ${ev.open}/${SR.maxOpen} open` });
    this.saveSr();
  }
  /** gate chips per zone: why it is (not) a candidate in each book */
  gates(z: Zone, sym: string) {
    const s = this.st(sym), price = s.quote?.price ?? 0, pct = price ? nearDistPct(z, price) : 1, act = this.paper.active(), pend = act.filter(a => a.status === "pending").length;
    const out: { k: string; ok: boolean | null; l: string; tip: string }[] = [];
    out.push({ k: "score", ok: z.score >= 50, l: `SC ${z.score}`, tip: "Limit book: zone score ≥ 50 (real CMC funding, liquidations and OI included)" });
    out.push({ k: "dist", ok: z.distAtr <= RULES.maxDistAtr && pct <= RULES.maxDistPct, l: `DIST ${(pct * 100).toFixed(1)}%`, tip: `${z.distAtr} ATR · ${(pct * 100).toFixed(1)}% from price. Limit book: near edge within ${RULES.maxDistAtr} × 4h ATR and ${RULES.maxDistPct * 100}% of price, so a resting order can fill inside the ${RULES.pendingTtlH}h expiry` });
    if (z.side === "long") out.push({ k: "trend", ok: s.longTrend.ok, l: "TREND", tip: `${s.longTrend.label}: ${s.longTrend.detail}` });
    const has = act.find(a => a.symbol === sym && a.side === z.side);
    out.push(has ? { k: "cap", ok: null, l: has.status === "open" ? "OPEN" : "PENDING", tip: "one order per coin and side" } : { k: "cap", ok: pend < RULES.maxPending, l: `CAP ${pend}/${RULES.maxPending}`, tip: "Limit book caps: 6 open, 10 pending; a nearer candidate replaces the farthest pending order" });
    const sr = this.sr.trades.find(t => t.status === "open" && t.symbol === sym && t.side === z.side);
    out.push(sr ? { k: "sr", ok: true, l: "S&R OPEN", tip: "Sweep & Reclaim trade open on this coin and side" } : { k: "sr", ok: null, l: "S&R WAIT", tip: "Sweep & Reclaim enters only after a closed 1h bar wicks through this zone's far edge and closes back inside (score* ≥ 50)" });
    return out;
  }
  srView(prices: Record<string, number>) {
    const r = this.sr, nextEval = (Math.floor(Date.now() / H) + 1) * H;
    return { note: SR_NOTE, longs: SR_LONGS, jevMode: r.jevMode, rules: SR, trades: r.trades.slice(-200), journal: r.journal.slice(0, 120), evals: r.evals.slice(0, 24), stats: r.stats, lastEvalT: r.lastEvalT, nextEvalT: nextEval,
      score: srScore(r.trades, r.startEquity, r.launchedAt, prices) };
  }
  /** Chart candles for one coin/timeframe: real CMC OHLCV + the forming bar built from real CMC quote ticks. */
  candles(sym: string, tf: "1h" | "4h" | "1d") {
    const s = this.coins[sym]; if (!s) return null;
    const tfMs = tf === "1h" ? H : tf === "4h" ? 4 * H : D, bars = chartBars(s.h1, s.d1, s.ticks, tf).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c }));
    return { symbol: sym, tf, now: Date.now(), lastClosedH1: s.h1.at(-1)?.t ?? null, quote: s.quote ? { price: s.quote.price, updated: s.quote.updated } : null,
      bars, liq: liqBars(s.liqHr, bars.map(b => b.t), tfMs).map(x => ({ t: x.t, l: x.l, s: x.s, hours: x.hours, full: x.full })), liqCov: liqCoverage(s.liqHr) };
  }

  private swc = new Map<string, { k: string; v: any[] }>();
  /** sweep-and-reclaim events on the last 10 days of closed CMC 1h bars (chart markers); recomputed only when a new bar arrives */
  sweepsOf(sym: string) { const s = this.st(sym), k = `${s.h1.at(-1)?.t}|${s.d1.at(-1)?.t}`, c = this.swc.get(sym); if (c?.k === k) return c.v;
    let v: any[] = []; try { v = sweepEvents(sym, s.h1, s.d1, 240); } catch {} this.swc.set(sym, { k, v }); return v; }
  sizingView() {
    const st = this.settings, act = this.paper.active(), risk: Record<string, any> = {};
    for (const t of this.paper.trades.slice(-200)) risk[t.id] = tradeRisk(t, st.leverage);
    for (const t of this.sr.trades.slice(-200)) risk[t.id] = tradeRisk({ symbol: t.symbol, side: t.side, entry: t.entry, stop: t.stop, qty: t.status === "open" ? t.qtyOpen : t.qty }, st.leverage);
    for (const p of this.plans.slice(0, 40)) if (p.final) risk["plan:" + p.t + ":" + p.symbol] = tradeRisk({ symbol: p.symbol, side: p.side, entry: p.final.entry, stop: p.final.stop, qty: p.final.qty }, st.leverage);
    return { settings: st, riskUsd: riskUsdOf(st), presets: LEV_PRESETS, mmrTiers: MMR_TIERS, safeBuffer: SAFE_BUFFER, portfolio: portfolio(act, st), srPortfolio: portfolio(this.sr.trades.filter(t => t.status === "open").map(t => ({ ...t, qty: t.qtyOpen })) as any, st), risk };
  }

  view() {
    const prices = Object.fromEntries(COINS.map(c => [c.symbol, this.st(c.symbol).quote?.price ?? 0]));
    const d = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
    return {
      now: Date.now(), coins: COINS.map(c => { const s = this.st(c.symbol);
        return { ...c, logo: logoUrl(c.id), quote: s.quote, deriv: s.deriv, liq: s.liq, a4: s.a4, trend4h: s.trend4h, trendD: s.trendD, longTrend: s.longTrend, levels: s.levels, zones: s.zones.slice(0, 6),
          gates: Object.fromEntries(s.zones.slice(0, 6).map(z => [z.id, this.gates(z, c.symbol)])), sweeps: this.sweepsOf(c.symbol), perf: this.market.perf?.[c.symbol] ?? null,
          lastClosedH1: s.h1.at(-1)?.t ?? null, oiChg4h: this.oiChange(c.symbol), oiHist: s.oiHist.slice(-288), liqHist: s.liqHist.slice(-288), updated: s.at }; }),
      market: this.market, paper: { trades: this.paper.trades.slice(-200), journal: this.paper.journal.slice(0, 120), score: this.paper.score(prices) },
      plans: this.plans.slice(0, 40), jev: { ...this.jevStats, model: JEV_MODEL(), enabled: !!this.jev, lastPlanRun: this.lastPlanRun },
      cmc: { evidence: this.cmc.evidence.slice(0, 40).map(e => ({ id: e.id, t: e.t, endpoint: e.endpoint, status: e.status, credits: e.credits, elapsedMs: e.elapsedMs, bytes: e.bytes, error: e.error, cmcTimestamp: e.cmcTimestamp, raw: e.id != null && this.cmc.raw.has(e.id) })), creditsByDay: this.cmc.creditsByDay, callsByDay: this.cmc.callsByDay, endpointsUsed: this.cmc.endpointsUsed, today: this.cmc.byDay[d] ?? {}, keyInfo: this.keyInfo,
        schedule: Object.fromEntries(Object.entries(SCHEDULE).map(([k, v]) => [k, { everyMs: v.everyMs, what: v.what, perDay: Math.round((D / v.everyMs) * v.credits(COINS.length)) }])), estPerDay: estCreditsPerDay() },
      rules: { ...RULES, riskUsd: riskUsdOf(this.settings), maxNotionalUsd: maxNotionalOf(this.settings) }, errors: this.errors.slice(0, 8),
      sizing: this.sizingView(), scorecard: summarize(this.zoneLog),
      filters: { longTrend: { rule: LONG_TREND_RULE, note: LONG_TREND_NOTE } },
      sr: this.srView(prices), regime: this.regime, limitRules: { maxDistAtr: RULES.maxDistAtr, maxDistPct: RULES.maxDistPct, pendingTtlH: RULES.pendingTtlH, replaceStale: RULES.replaceStale }, nextPlanT: (Math.floor(Date.now() / (4 * H)) + 1) * 4 * H,
    };
  }
}
