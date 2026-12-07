// CMC parsing tests against checked-in fixture JSON (real response shapes, no keys).
// The fake fetcher never calls the network.
import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, test } from "bun:test";
import { CMC, parseDeriv, parseLiqList, parseOhlcv, parseQuotes } from "../src/cmc";

const DIR = join(import.meta.dir, "fixtures");
const load = (name: string) => JSON.parse(readFileSync(join(DIR, name), "utf8"));
const fake = (name: string) =>
  (async (url: string) => {
    if (!String(url).startsWith("https://pro-api.coinmarketcap.com/")) throw new Error(`unexpected host: ${url}`);
    return new Response(JSON.stringify(load(name)), { status: 200 });
  }) as ConstructorParameters<typeof CMC>[1];

const COINS = [
  { id: 1, symbol: "BTC", name: "Bitcoin" },
  { id: 1027, symbol: "ETH", name: "Ethereum" },
];

describe("CMC fixtures: quotes and OHLCV", () => {
  test("parseQuotes reads the v2 id-keyed shape", () => {
    const q = parseQuotes(load("quotes-latest.json"), COINS);
    expect(q.BTC.price).toBe(49327.4);
    expect(q.BTC.ch1h).toBe(-0.5);
    expect(q.BTC.ch24h).toBe(-6.1);
    expect(q.BTC.ch7d).toBe(-15);
    expect(q.BTC.vol24h).toBe(9e10);
    expect(q.ETH.price).toBe(3120.55);
    expect(q.ETH.updated).toBe("2026-12-04T19:30:00.000Z");
  });

  test("parseOhlcv accepts the single-id historical shape", () => {
    const bars = parseOhlcv(load("ohlcv-historical-single.json"));
    expect(bars).toHaveLength(2);
    expect(bars[0]).toEqual({
      t: Date.parse("2026-12-04T17:00:00.000Z"),
      o: 49800, h: 50120, l: 49650, c: 49910, v: 912345678,
    });
    expect(bars[1].c).toBe(49327.4);
  });

  test("ohlcvMulti splits a multi-id historical response by id", async () => {
    const c = new CMC("test-key", fake("ohlcv-historical-multi.json"));
    const r = await c.ohlcvMulti([1, 1027], "hourly", 30);
    expect(r["1"]).toHaveLength(1);
    expect(r["1027"]).toHaveLength(2);
    expect(r["1027"][1].c).toBe(3120.55);
    expect(c.evidence[0].credits).toBe(1);
    expect(c.evidence[0].status).toBe(200);
  });
});

describe("CMC fixtures: derivatives and liquidations", () => {
  test("parseDeriv sums perp OI, OI-weights funding, and drops outliers and dated futures", () => {
    const d = parseDeriv(load("derivatives-market-pairs.json"));
    const binance = 6092520667.36, okx = 2030840222.45;
    expect(d.pairs).toBe(2);
    expect(d.oiUsd).toBe(binance + okx);
    expect(d.fundingW).toBeCloseTo((binance * 0.00009932 + okx * -0.00005) / (binance + okx));
    expect(d.venues.map(v => v.ex)).toEqual(["Binance", "OKX"]);
    expect(d.venues[0].oi).toBe(binance);
    expect(d.updated).toBe("2026-12-04T19:31:16.787Z");
  });

  test("parseLiqList uses the README sample totals and keys by crypto_id, not symbol", () => {
    const m = parseLiqList(load("liquidations-cryptocurrency-list.json"));
    expect(m["1"].l1h).toBe(183962962.51);
    expect(m["1"].s1h).toBe(3316888.61);
    expect(m["1"].l4h).toBe(291590663.23);
    expect(m["1"].s24h).toBe(148606085.22);
    expect(m["999"].l24h).toBe(0);
    expect(m["999"].s24h).toBe(50);
    expect(Object.keys(m).sort()).toEqual(["1", "999"]);
  });

  test("liquidationsTotal reads the market-wide quotes shape", async () => {
    const c = new CMC("test-key", fake("liquidations-quotes-latest.json"));
    const q = await c.liquidationsTotal();
    expect(q).toEqual({
      l1h: 210000000, s1h: 45000000, l4h: 410000000, s4h: 90000000,
      l24h: 980000000, s24h: 320000000, updated: "2026-12-04T19:30:00.000Z",
    });
  });

  test("exchangePerpOI sums Binance perp OI by crypto_id and ignores zero OI", async () => {
    const c = new CMC("test-key", fake("exchange-derivatives-market-pairs.json"));
    const oi = await c.exchangePerpOI("binance");
    expect(oi["1"]).toBe(4000000000 + 2092520667.36);
    expect(oi["1027"]).toBe(1800000000);
    expect(oi["5426"]).toBeUndefined();
    expect(c.evidence[0].credits).toBe(2);
  });
});

describe("CMC fixtures: market context endpoints", () => {
  test("global metrics map dominance, cap, volume and derivatives fields", async () => {
    const c = new CMC("test-key", fake("global-metrics-latest.json"));
    const g = await c.global();
    expect(g.btcDom).toBe(58.4);
    expect(g.btcDomCh).toBe(0.7);
    expect(g.ethDom).toBe(11.2);
    expect(g.mcap).toBe(3.1e12);
    expect(g.mcapCh).toBe(-3.2);
    expect(g.derivVol).toBe(9.2e10);
    expect(g.derivCh).toBe(-8.1);
    expect(g.stableMcap).toBe(2.8e11);
    expect(g.altMcap).toBe(9.4e11);
  });

  test("perfStats uses percent_change when present and otherwise open/close, else null", async () => {
    const c = new CMC("test-key", fake("price-performance-stats.json"));
    const r = await c.perfStats([1]);
    expect(r["1"]["24h"]).toBe(-6.1);
    expect(r["1"]["7d"]).toBe(-15);
    expect(r["1"]["30d"]).toBeCloseTo((49327.4 / 58000 - 1) * 100);
    expect(r["1"]["90d"]).toBeNull();
    expect(r["1"]["365d"]).toBe(42.5);
  });

  test("gainersLosers drops micro-caps and unranked rows (CMC rank must be ≤ 200)", async () => {
    const c = new CMC("test-key", fake("gainers-losers.json"));
    const rows = await c.gainersLosers("desc", 200, 200);
    expect(rows.map(x => x.symbol).sort()).toEqual(["BTC", "SOL"]);
    expect(rows.find(x => x.symbol === "MICRO")).toBeUndefined();
    expect(rows.find(x => x.symbol === "STOCKX")).toBeUndefined();
  });

  test("indexHist asks for at most 10 rows even if the caller wants more, and sorts by time", async () => {
    let seen = "";
    const c = new CMC("test-key", async (url) => {
      seen = String(url);
      return new Response(JSON.stringify(load("cmc100-historical.json")), { status: 200 });
    });
    const rows = await c.indexHist("cmc100", 30);
    expect(seen).toContain("/v3/index/cmc100-historical?");
    expect(seen).toContain("count=10");
    expect(seen).not.toContain("count=30");
    expect(rows).toHaveLength(10);
    expect(rows[0].v).toBe(198.1);
    expect(rows.at(-1)!.v).toBe(188.7);
    for (let i = 1; i < rows.length; i++) expect(rows[i].t).toBeGreaterThan(rows[i - 1].t);
  });

  test("fearGreedHist treats CMC unix-second timestamps as milliseconds and sorts them", async () => {
    const c = new CMC("test-key", fake("fear-and-greed-historical.json"));
    const rows = await c.fearGreedHist(30);
    expect(rows).toHaveLength(3);
    expect(rows[0].t).toBe(1765065600 * 1000);
    expect(rows[0].value).toBe(22);
    expect(rows[0].label).toBe("Extreme Fear");
    expect(rows[2].t).toBe(1765238400 * 1000);
    for (let i = 1; i < rows.length; i++) expect(rows[i].t).toBeGreaterThan(rows[i - 1].t);
  });
});

describe("CMC fixtures: no network, no keys stored", () => {
  test("fixture-backed client records credit_count and stores no key material", async () => {
    const KEY = "fixture-test-key-not-a-real-secret";
    process.env.CMC_API_KEY = KEY;
    const c = new CMC(KEY, fake("quotes-latest.json"));
    await c.quotes(COINS);
    expect(c.evidence[0].credits).toBe(1);
    expect(c.evidence[0].cmcTimestamp).toBe("2026-12-04T19:31:16.787Z");
    expect(JSON.stringify(c.evidence)).not.toContain(KEY);
    expect(c.raw.get(c.evidence[0].id!)!).not.toContain(KEY);
    expect(JSON.stringify(c.evidence).toLowerCase()).not.toContain("x-cmc_pro_api_key");
  });
});
