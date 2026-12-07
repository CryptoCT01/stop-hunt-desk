// Stop-Hunt Desk server (Bun). Paper trading only — this codebase contains no exchange order code.
import { join } from "path";
import { readdirSync, statSync } from "fs";
import { CMC } from "./cmc";
import { Desk } from "./desk";
import { loadEnv, ROOT } from "./env";
import { openRouterCaller } from "./jev";

loadEnv();
const PORT = +(process.env.PORT || 3860);
if (!process.env.CMC_API_KEY) { console.error("CMC_API_KEY missing: add it to .env (see .env.example)"); process.exit(1); }
const cmc = new CMC(process.env.CMC_API_KEY);
const desk = new Desk(cmc, process.env.OPENROUTER_API_KEY && process.env.JEV !== "off" ? openRouterCaller() : null);

let busy = false, lastSave = 0;
async function cycle() {
  if (busy) return; busy = true;
  try {
    await desk.tick();
    // Jev plans after each new 4h candle (UTC 00/04/08/12/16/20)
    const k4 = Math.floor(Date.now() / (4 * 3600_000));
    if (Math.floor(desk.lastPlanRun / (4 * 3600_000)) !== k4) await desk.planRound();
    if (Date.now() - lastSave > 60_000) { desk.save(); lastSave = Date.now(); }
  } catch (e: any) { desk.err(String(e?.message || e)); } finally { busy = false; }
}
await cycle();
setInterval(cycle, 15_000);

const PUB = join(ROOT, "public");
// Asset version = server start + newest mtime under public/. index.html links assets as ?v=<build>, and /api/state
// carries the same build so an already-open tab reloads itself when the code changes (old tabs never ran stale JS forever).
const START = Date.now().toString(36);
function build(): string {
  let m = 0; const walk = (d: string) => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); f.isDirectory() ? walk(p) : (m = Math.max(m, statSync(p).mtimeMs)); } };
  try { walk(PUB); } catch {}
  return START + "-" + Math.floor(m).toString(36);
}
const NOSTORE = { "cache-control": "no-store, no-cache, must-revalidate, max-age=0", pragma: "no-cache", expires: "0" };
const J = (x: unknown, s = 200) => new Response(JSON.stringify(x), { status: s, headers: { "content-type": "application/json", ...NOSTORE } });
const TYPES: Record<string, string> = { js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", html: "text/html; charset=utf-8", txt: "text/plain; charset=utf-8", png: "image/png" };
Bun.serve({
  port: PORT, hostname: "127.0.0.1",
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === "/api/state") return J({ ...desk.view(), build: build() });
    if (u.pathname === "/api/settings") {
      if (req.method === "POST") { // local-only (127.0.0.1) paper sizing settings; clamped server-side
        const o = req.headers.get("origin"); // block cross-site writes: same-origin JSON only
        if ((o && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o)) || !(req.headers.get("content-type") || "").includes("application/json")) return J({ error: "forbidden" }, 403);
        let body: any = null; try { body = await req.json(); } catch { return J({ error: "bad json" }, 400); }
        return J({ settings: desk.setSettings(body ?? {}), sizing: desk.sizingView() });
      }
      return J({ settings: desk.settings, sizing: desk.sizingView() });
    }
    if (u.pathname === "/api/evidence") { // full (scrubbed) JSON of a recent CMC call
      const id = +(u.searchParams.get("id") || 0), e = cmc.evidence.find(x => x.id === id), raw = cmc.raw.get(id);
      if (!e) return J({ error: "not found" }, 404);
      let json = raw ?? e.sample, full = raw != null; try { if (raw) json = JSON.stringify(JSON.parse(raw), null, 1); } catch {}
      return J({ id, t: e.t, endpoint: e.endpoint, status: e.status, credits: e.credits, elapsedMs: e.elapsedMs, bytes: e.bytes, cmcTimestamp: e.cmcTimestamp, full, json });
    }
    if (u.pathname === "/api/backtest") {
      const bf = Bun.file(join(ROOT, "data", "backtest.json"));
      return (await bf.exists()) ? new Response(bf, { headers: { "content-type": "application/json", ...NOSTORE } }) : J({ error: "no backtest yet" }, 404);
    }
    if (u.pathname === "/api/candles") { const tf = (["1h", "4h", "1d"].includes(u.searchParams.get("tf") || "") ? u.searchParams.get("tf") : "4h") as "1h" | "4h" | "1d";
      const r = desk.candles(u.searchParams.get("s") || "", tf); return r ? J(r) : J({ error: "unknown symbol" }, 404); }
    if (u.pathname === "/" || u.pathname === "/index.html") {
      const v = build(), html = (await Bun.file(join(PUB, "index.html")).text()).replace(/(src|href)="(\/[^"?]+\.(?:js|css))"/g, `$1="$2?v=${v}"`).replace("__BUILD__", v);
      return new Response(html, { headers: { "content-type": TYPES.html, ...NOSTORE } });
    }
    if (u.pathname === "/api/health") return J({ ok: true, now: Date.now(), coins: Object.fromEntries(Object.entries(desk.coins).map(([k, v]) => [k, { h1: v.h1.length, zones: v.zones.length, price: v.quote?.price }])) });
    if (u.pathname === "/api/journal") return new Response(Bun.file(join(ROOT, "data", "journal.jsonl")), { headers: { "content-type": "text/plain; charset=utf-8", ...NOSTORE } });
    const f = Bun.file(join(PUB, u.pathname.replace(/\.\./g, "")));
    // assets: versioned URLs from index.html; still revalidated every load so an unversioned request can't go stale
    return (await f.exists()) ? new Response(f, { headers: { "content-type": TYPES[u.pathname.split(".").pop() || ""] || f.type, "cache-control": "no-cache, must-revalidate" } }) : new Response("not found", { status: 404 });
  },
});
console.log(`Stop-Hunt Desk on http://127.0.0.1:${PORT} (paper only)`);
