// Static snapshot mode for the Stop-Hunt Desk dashboard (GitHub Pages demo). Loaded BEFORE app.js, only by docs/demo/index.html.
// The live desk never loads this file. It does three things:
//   1. serves the dashboard's /api/* reads from the checked-in snapshot JSON (data/…) instead of a server;
//   2. freezes the page clock at the capture time, so "x min ago", credits-today, paper-trade ages etc. are all consistent
//      with the snapshot rather than with whenever the page is opened;
//   3. turns the one control that needs the live server (futures sizing, which POSTs /api/settings) into a clearly
//      disabled, explained control. Nothing is simulated and no data is invented.
(function (root) {
  "use strict";
  const ROUTES = {
    state: () => "state.json", settings: () => "settings.json", backtest: () => "backtest.json",
    candles: q => { const s = q.get("s") || "", tf = q.get("tf") || "4h"; return /^[A-Za-z0-9]{1,12}$/.test(s) && /^(1h|4h|1d)$/.test(tf) ? `candles/${s}_${tf}.json` : null; },
    evidence: q => { const id = q.get("id") || ""; return /^\d{6,20}$/.test(id) ? `evidence/${id}.json` : null; },
  };
  /** Map a dashboard API URL to the snapshot file that answers it. Returns { file } | { readOnly: true } | { missing: true } | null (not an API URL). */
  function route(url, method, base) {
    let u; try { u = new URL(url, base || "http://localhost/"); } catch { return null; }
    const m = u.pathname.match(/\/api\/([a-z]+)$/); if (!m) return null;
    const name = m[1];
    if (String(method || "GET").toUpperCase() !== "GET") return { readOnly: true };
    const f = ROUTES[name]; if (!f) return { missing: true };
    const file = f(u.searchParams); return file ? { file } : { missing: true };
  }
  const api = { route, ROUTES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window === "undefined") return;

  const META = window.SHD_SNAPSHOT_META || {}, FROZEN = +META.capturedAt || Date.now();
  window.SHD_SNAPSHOT = true; root.SHD_SNAPSHOT_API = api;

  // 2. frozen clock (new Date() and Date.now() only; explicit dates behave normally)
  const RealDate = Date;
  class FrozenDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(FROZEN); } static now() { return FROZEN; } }
  window.Date = FrozenDate;

  // 1. fetch shim
  const realFetch = window.fetch.bind(window), DATA = new URL("data/", location.href).href;
  const J = (o, status) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input && input.url, method = (init && init.method) || (input && input.method) || "GET";
    const r = route(url, method, location.href); if (!r) return realFetch(input, init);
    if (r.readOnly) return Promise.resolve(J({ error: "read-only snapshot: this action needs the live desk" }, 405));
    if (r.missing) return Promise.resolve(J({ error: "not in the snapshot" }, 404));
    return realFetch(DATA + r.file, { cache: "default" });
  };

  // 3. the sizing controls would POST /api/settings to the live server: show them as disabled, with an explanation
  const WHY = "Disabled in the read-only snapshot. Sizing settings are computed by the local desk (src/sizing.ts) and apply to its future paper plans; the numbers shown here are the ones the desk had when the snapshot was captured. Run the desk locally to change them.";
  document.addEventListener("click", e => { if (e.target.closest && e.target.closest("#szLev button")) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  for (const ev of ["input", "change"]) document.addEventListener(ev, e => { if (e.target && e.target.closest && e.target.closest("#sz")) e.stopImmediatePropagation(); }, true);
  document.addEventListener("DOMContentLoaded", () => {
    const sz = document.getElementById("sz"); if (!sz) return;
    sz.classList.add("snap-off"); sz.setAttribute("data-tip", WHY); sz.setAttribute("aria-disabled", "true");
    sz.querySelectorAll("input").forEach(i => { i.readOnly = true; i.setAttribute("aria-disabled", "true"); i.tabIndex = -1; });
  });
})(typeof window !== "undefined" ? window : globalThis);
