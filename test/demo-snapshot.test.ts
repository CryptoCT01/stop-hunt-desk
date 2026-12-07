// Tests for the static GitHub Pages demo: the fetch shim's routing, the build patches, and the checked-in snapshot's integrity.
// No network. The snapshot checks only run when docs/demo/data exists (it is committed, so CI runs them).
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import { describe, expect, test } from "bun:test";
import { buildIndex, evidenceFor, MAX_RAW, patchApp, scrubText, ukParts } from "../scripts/build-demo";
// the shim is plain browser JS that exports its pure router under CommonJS
const shim = require("../scripts/demo/snapshot-shim.js") as { route: (u: string, m?: string, base?: string) => any };

const ROOT = join(import.meta.dir, ".."), DEMO = join(ROOT, "docs", "demo"), DATA = join(DEMO, "data");

describe("snapshot shim routing", () => {
  const r = (u: string, m = "GET") => shim.route(u, m, "https://cryptoct01.github.io/stop-hunt-desk/demo/");
  test("state, settings and backtest map to their snapshot files (cache-busting query is ignored)", () => {
    expect(r("/api/state?_=1796659570502")).toEqual({ file: "state.json" });
    expect(r("/api/settings")).toEqual({ file: "settings.json" });
    expect(r("/api/backtest")).toEqual({ file: "backtest.json" });
  });
  test("candles map by symbol and timeframe, and bad input is rejected rather than turned into a path", () => {
    expect(r("/api/candles?s=BTC&tf=4h&_=1")).toEqual({ file: "candles/BTC_4h.json" });
    expect(r("/api/candles?s=ETH&tf=1d")).toEqual({ file: "candles/ETH_1d.json" });
    expect(r("/api/candles?s=..%2F..%2Fx&tf=4h")).toEqual({ missing: true });
    expect(r("/api/candles?s=BTC&tf=5m")).toEqual({ missing: true });
  });
  test("evidence maps by numeric id only", () => {
    expect(r("/api/evidence?id=1796559369178")).toEqual({ file: "evidence/1796559369178.json" });
    expect(r("/api/evidence?id=../../state")).toEqual({ missing: true });
  });
  test("any write is refused as read-only, unknown API routes are missing, non-API URLs pass through", () => {
    expect(r("/api/settings", "POST")).toEqual({ readOnly: true });
    expect(r("/api/other")).toEqual({ missing: true }); // only the desk's own read routes are served
    expect(r("https://s2.coinmarketcap.com/static/img/coins/64x64/1.png")).toBeNull();
    expect(r("/vendor/lightweight-charts.standalone.production.js")).toBeNull();
  });
});

describe("demo build helpers", () => {
  test("patchApp applies every anchor against the real public/app.js exactly once, and fails loudly if one is missing", () => {
    const src = readFileSync(join(ROOT, "public", "app.js"), "utf8"), out = patchApp(src);
    expect(out).toContain("window.SHD_SNAPSHOT");
    expect(out).toContain("forming at capture");
    expect(out).toContain("MODAL.raw.note");
    expect(out).toContain("re-sync the chart after any interaction");
    expect(out.startsWith("// GENERATED")).toBe(true);
    expect(() => patchApp("// not the dashboard")).toThrow("patch anchor");
  });
  test("public/app.js itself carries no snapshot code (the live desk is untouched)", () => {
    expect(readFileSync(join(ROOT, "public", "app.js"), "utf8")).not.toContain("SHD_SNAPSHOT");
  });
  test("banner states UTC and UK capture time and the live-desk note; assets become relative", () => {
    const html = buildIndex(readFileSync(join(ROOT, "public", "index.html"), "utf8"), Date.UTC(2026, 11, 7, 16, 6, 10));
    expect(html).toContain("Read-only snapshot of real CMC data captured <b>7 Dec 2026 16:06 UTC</b> (16:06 UK)");
    expect(html).toContain("The live desk runs locally with a CMC key");
    expect(html).toContain('href="style.css"'); expect(html).toContain('src="app.js"'); expect(html).not.toContain('src="/app.js"');
    expect(html.indexOf("snapshot-shim.js")).toBeLessThan(html.indexOf('src="app.js"')); // shim must load first
  });
  test("UK time follows daylight saving (BST in summer, GMT in winter)", () => {
    expect(ukParts(Date.UTC(2026, 11, 7, 16, 6)).uk).toBe("16:06 UK");
    expect(ukParts(Date.UTC(2026, 6, 7, 16, 6)).uk).toBe("17:06 UK");
  });
  test("scrubText removes local home-directory paths", () => {
    expect(scrubText("archived to /Users/someone/stop-hunt-desk/data/archive/x")).toBe("archived to ~/stop-hunt-desk/data/archive/x");
  });
  test("evidenceFor keeps small bodies complete and trims huge ones with a note", () => {
    const small = evidenceFor({ endpoint: "/v1/x", full: true, json: '{"a":1}' }); expect(small.full).toBe(true); expect(small.json).toBe('{"a":1}');
    const big = evidenceFor({ endpoint: "/v1/x", full: true, json: JSON.stringify({ data: Array.from({ length: MAX_RAW }, (_, i) => i) }) });
    expect(big.full).toBe(false); expect(big.note).toContain("Trimmed copy"); expect(big.json.length).toBeLessThan(3000);
  });
});

const have = existsSync(join(DATA, "state.json"));
describe.skipIf(!have)("checked-in snapshot (docs/demo/data)", () => {
  const read = (p: string) => JSON.parse(readFileSync(join(DATA, p), "utf8"));
  test("every tracked coin has candles for 1h, 4h and 1d, and the captured prices are real numbers", () => {
    const st = read("state.json");
    expect(st.coins.length).toBeGreaterThanOrEqual(6);
    for (const c of st.coins) {
      expect(Number.isFinite(c.quote.price)).toBe(true);
      for (const tf of ["1h", "4h", "1d"]) { const f = read(`candles/${c.symbol}_${tf}.json`); expect(f.symbol).toBe(c.symbol); expect(f.bars.length).toBeGreaterThan(20); }
    }
  });
  test("every evidence row marked raw has its response file, and the dashboard's own evidence is the CMC log", () => {
    const st = read("state.json"), ids = new Set(readdirSync(join(DATA, "evidence")).map(f => f.replace(".json", "")));
    const rows = st.cmc.evidence as { id: number; raw: boolean; endpoint: string; status: number }[];
    expect(rows.length).toBeGreaterThan(10);
    for (const e of rows) { expect(e.endpoint.startsWith("/v")).toBe(true); if (e.raw) expect(ids.has(String(e.id))).toBe(true); }
  });
  test("meta records the capture time and it matches the state", () => {
    const m = read("meta.json"), st = read("state.json");
    expect(m.capturedAt).toBe(st.now); expect(m.utc).toContain("UTC"); expect(m.uk).toContain("UK");
  });
  test("no secrets, local paths or non-desk routes anywhere in the published demo", () => {
    const bad = [/\/Users\//, /\/home\/[a-z]/, /sk-or-[\w-]{8,}/, /(?:CMC_API_KEY|OPENROUTER_API_KEY)\s*[=:]\s*["']?[A-Za-z0-9]{8,}/, /\/api\/levels/];
    const walk = (d: string, out: string[] = []) => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); f.isDirectory() ? (f.name !== "vendor" && walk(p, out)) : out.push(p); } return out; };
    for (const f of walk(DEMO).filter(f => /\.(json|js|html|css)$/.test(f))) { const t = readFileSync(f, "utf8"); for (const re of bad) { if (re.test(t) && !(re.source === "\\/api\\/levels" && f.endsWith("snapshot-shim.js"))) throw new Error(`${f} matches ${re}`); } }
  });
});
