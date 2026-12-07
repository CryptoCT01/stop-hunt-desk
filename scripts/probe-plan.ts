// Read-only probe of which CMC endpoints work on this key, their credit cost and history depth.
// Small limits only. Never prints the key. Writes data/plan-probe.json.
import { writeFileSync } from "fs";
import { join } from "path";
import { CMC } from "../src/cmc";
import { loadEnv, ROOT } from "../src/env";
loadEnv();
const cmc = new CMC(process.env.CMC_API_KEY!);
const day = 86400_000, iso = (ms: number) => new Date(Date.now() - ms).toISOString();
const P: [string, Record<string, any>, string][] = [
  ["/v1/key/info", {}, "plan"],
  ["/v1/cryptocurrency/map", { limit: 5 }, "ids"],
  ["/v1/cryptocurrency/listings/latest", { limit: 5 }, "listings"],
  ["/v1/cryptocurrency/listings/historical", { date: iso(30 * day).slice(0, 10), limit: 5 }, "listings history 30d"],
  ["/v1/cryptocurrency/trending/latest", { limit: 5 }, "trending"],
  ["/v1/cryptocurrency/trending/gainers-losers", { limit: 5 }, "gainers/losers"],
  ["/v1/cryptocurrency/trending/most-visited", { limit: 5 }, "most visited"],
  ["/v1/cryptocurrency/categories", { limit: 5 }, "categories"],
  ["/v1/cryptocurrency/category", { id: "605e2ce9d41eae1066535f7c", limit: 5 }, "one category"],
  ["/v1/cryptocurrency/airdrops", { limit: 5 }, "airdrops"],
  ["/v1/cryptocurrency/info", { id: 1 }, "metadata"],
  ["/v2/cryptocurrency/market-pairs/latest", { id: 1, category: "spot", limit: 5 }, "spot market pairs"],
  ["/v2/cryptocurrency/market-pairs/latest", { id: 1, category: "perpetual", limit: 5 }, "perp market pairs v2"],
  ["/v2/cryptocurrency/ohlcv/latest", { id: 1 }, "ohlcv latest"],
  ["/v2/cryptocurrency/price-performance-stats/latest", { id: 1 }, "price performance"],
  ["/v2/cryptocurrency/quotes/historical", { id: 1, interval: "5m", count: 10, time_start: iso(3 * day) }, "quotes hist 5m 3d ago"],
  ["/v2/cryptocurrency/quotes/historical", { id: 1, interval: "1h", count: 5, time_start: iso(60 * day) }, "quotes hist 60d ago"],
  ["/v3/cryptocurrency/quotes/historical", { id: 1, interval: "5m", count: 10, time_start: iso(3 * day) }, "quotes hist v3"],
  ["/v2/cryptocurrency/ohlcv/historical", { id: 1, time_period: "hourly", interval: "hourly", count: 5, time_start: iso(45 * day) }, "hourly 45d ago"],
  ["/v2/cryptocurrency/ohlcv/historical", { id: 1, time_period: "daily", interval: "daily", count: 5, time_start: iso(800 * day) }, "daily 800d ago"],
  ["/v2/cryptocurrency/ohlcv/historical", { id: 1, time_period: "hourly", interval: "5m", count: 5 }, "5m ohlcv"],
  ["/v1/exchange/map", { limit: 5 }, "exchange ids"],
  ["/v1/exchange/listings/latest", { limit: 5 }, "exchange listings"],
  ["/v1/exchange/quotes/latest", { slug: "binance" }, "exchange quotes"],
  ["/v1/exchange/market-pairs/latest", { slug: "binance", category: "spot", limit: 5 }, "exchange spot pairs"],
  ["/v1/exchange/assets", { id: 270 }, "exchange reserves"],
  ["/v1/global-metrics/quotes/historical", { interval: "1h", count: 5, time_start: iso(60 * day) }, "global hourly 60d ago"],
  ["/v3/fear-and-greed/historical", { limit: 500 }, "F&G depth"],
  ["/v3/index/cmc100-historical", { count: 5, interval: "daily" }, "CMC100 history"],
  ["/v3/index/cmc20-historical", { count: 5, interval: "daily" }, "CMC20 history"],
  ["/v1/blockchain/statistics/latest", { symbol: "BTC" }, "chain stats"],
  ["/v1/fiat/map", { limit: 5 }, "fiat"],
  ["/v1/tools/price-conversion", { amount: 1, id: 1, convert: "EUR" }, "conversion"],
  ["/v1/content/latest", { limit: 5 }, "news"],
  ["/v1/content/posts/top", { limit: 5 }, "community posts"],
  ["/v1/community/trending/topic", { limit: 5 }, "community topics"],
  ["/v4/dex/networks/list", { limit: 5 }, "dex networks"],
  ["/v4/dex/listings/quotes", { limit: 5 }, "dex listings"],
  ["/v4/dex/spot-pairs/latest", { network_slug: "ethereum", limit: 5 }, "dex pairs"],
  ["/v5/derivatives/liquidations/quotes/latest", {}, "liq totals (in use)"],
  ["/v5/derivatives/funding-rate/historical", { crypto_id: 1 }, "funding history (guess)"],
  ["/v5/derivatives/open-interest/historical", { crypto_id: 1 }, "OI history (guess)"],
  ["/v5/derivatives/liquidations/cryptocurrency/historical", { crypto_id: 1 }, "liq history (guess)"],
  ["/v5/cryptocurrency/derivatives/market-pairs/list/historical", { crypto_symbol: "BTC" }, "deriv pairs history (guess)"],
];
const out: any[] = [];
for (const [ep, q, what] of P) {
  const before = Object.values(cmc.creditsByDay).reduce((a, b) => a + b, 0);
  let ok = false, note = "", depth = "";
  try {
    const j = await cmc.get(ep, q); ok = true;
    const d = j?.data; const arr = Array.isArray(d) ? d : d?.quotes ?? d?.data ?? null;
    depth = Array.isArray(arr) && arr.length ? `${arr.length} rows${arr[0]?.timestamp || arr[0]?.time_open ? ` from ${arr.at(-1)?.timestamp ?? arr.at(-1)?.time_open}` : ""}` : d ? "ok" : "empty";
    if (ep.includes("quotes/historical") || ep.includes("ohlcv/historical")) { const qs = d?.quotes ?? d?.[Object.keys(d ?? {})[0]]?.quotes ?? (Array.isArray(d) ? d[0]?.quotes : null); if (Array.isArray(qs)) depth = `${qs.length} bars, first ${qs[0]?.timestamp ?? qs[0]?.time_open}`; }
  } catch (e: any) { note = String(e.message).slice(0, 140); }
  const cr = Object.values(cmc.creditsByDay).reduce((a, b) => a + b, 0) - before;
  out.push({ ep, what, ok, credits: cr, depth, note });
  console.log((ok ? "OK  " : "NO  ") + ep.padEnd(60) + String(cr).padStart(3) + "cr  " + (ok ? depth : note));
  await Bun.sleep(150);
}
writeFileSync(join(ROOT, "data", "plan-probe.json"), JSON.stringify(out, null, 1));
console.log("total credits", out.reduce((s, x) => s + x.credits, 0));
