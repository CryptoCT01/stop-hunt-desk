// Stop-Hunt Desk dashboard. Renders /api/state only (real CMC data + the desk's own paper record).
let S = null, SEL = localStorage.shdSel || "BTC", TAB = "active", EVT = "last", ZT = "zones";
const UP = "#2ebd85", DN = "#f6465d", GOLD = "#d4a64a", MUTE = "#f4f5f7", G = UP, R = DN, CY = MUTE;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fp = x => x == null || !isFinite(x) ? "–" : x >= 1000 ? x.toLocaleString("en-GB", { maximumFractionDigits: 1 }) : x >= 100 ? x.toFixed(2) : x >= 1 ? x.toFixed(3) : x.toFixed(5);
const fu = x => x == null || !isFinite(x) ? "–" : Math.abs(x) >= 1e9 ? "$" + (x / 1e9).toFixed(2) + "B" : Math.abs(x) >= 1e6 ? "$" + (x / 1e6).toFixed(1) + "M" : Math.abs(x) >= 1e3 ? "$" + (x / 1e3).toFixed(1) + "K" : "$" + x.toFixed(2);
const pc = x => x == null || !isFinite(x) ? "–" : (x >= 0 ? "+" : "") + x.toFixed(2) + "%";
const cls = x => x > 0 ? "up" : x < 0 ? "dn" : "mut";
const uk = (t, sec) => new Date(t).toLocaleString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", ...(sec ? { second: "2-digit" } : {}), day: "2-digit", month: "short" });
const ago = t => { const s = (Date.now() - t) / 1000; return s < 90 ? Math.round(s) + "s ago" : s < 5400 ? Math.round(s / 60) + "m ago" : Math.round(s / 3600) + "h ago"; };
const logo = sym => S.coins.find(c => c.symbol === sym)?.logo;
// <img> for a coin logo, or nothing when the coin has left the tracked universe (e.g. old Jev plans for ENA): never src="undefined" or src="".
const logoImg = (sym, url = logo(sym), cls = "") => url ? `<img src="${url}"${cls ? ` class="${cls}"` : ""} alt="">` : "";

// Resilient polling: timeouts, no overlapping requests, back-off on errors, recovery when the tab becomes visible again,
// and a self-reload when the server's asset build changes (an old tab never keeps running stale JS).
const BUILD = document.querySelector('meta[name="build"]')?.content;
async function getJSON(url) { const ac = new AbortController(), to = setTimeout(() => ac.abort(), 12000);
  try { const r = await fetch(url, { cache: "no-store", signal: ac.signal }); if (!r.ok) throw new Error("HTTP " + r.status); return await r.json(); } finally { clearTimeout(to); } }
let polling = false, pollTimer = 0, fails = 0;
async function load() {
  if (polling) return; polling = true; clearTimeout(pollTimer);
  try {
    S = await getJSON("/api/state?_=" + Date.now());
    if (BUILD && S.build && BUILD !== "__BUILD__" && S.build !== BUILD) { location.reload(); return; }
    render();
    await loadCandles();
    CH.lastOk = Date.now(); CH.err = ""; fails = 0;
  } catch (e) { fails++; CH.err = String(e?.message || e); if (!S) $("#chips").innerHTML = `<span class="chip bad">server <b>offline</b> · retrying</span>`; console.warn("poll failed", e); }
  finally { polling = false; liveBadge(); pollTimer = setTimeout(load, fails ? Math.min(30000, 3000 * fails) : 15000); }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - CH.lastOk > 10000) load(); });
addEventListener("focus", () => { if (Date.now() - CH.lastOk > 10000) load(); });
addEventListener("online", () => load());
function render() { if (!S.coins.some(c => c.symbol === SEL)) SEL = S.coins[0]?.symbol;
  for (const f of [chips, rail, hero, strip, chart, side, market, ctx, sizing, zones, score, plans, trades, evidence, fillDyn]) { try { f(); } catch (e) { console.error(f.name, e); } } } // one broken panel never stops the rest

function chips() {
  const ev = S.cmc.evidence[0], d = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const cr = S.cmc.creditsByDay[d] ?? 0, ki = S.cmc.keyInfo, lt = S.market.liqTotal, k = n => n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k" : String(n);
  const T = s => esc(s).replace(/"/g, "&quot;");
  const left = ki ? `${(ki.usage?.current_month?.credits_left ?? 0).toLocaleString("en-GB")} of ${(ki.plan?.credit_limit_monthly ?? 0).toLocaleString("en-GB")} credits left this month` : "";
  $("#chips").innerHTML = [
    `<span class="chip paper" data-tip="PAPER ONLY: no exchange orders exist in this codebase; every trade is simulated on CMC prices.">PAPER</span>`,
    ev ? `<span class="chip ${ev.status === 200 ? "ok" : "bad"}" data-tip="${T(`Last CMC request: HTTP ${ev.status} · ${ev.endpoint} · ${uk(Date.parse(ev.t), 1)} UK`)}">CMC <b>${ev.status || "ERR"}</b> · ${ago(Date.parse(ev.t))}</span>` : "",
    `<span class="chip cyc" data-tip="${S.coins.length} perps tracked (top by real CMC open interest on Binance perpetuals); CMC quotes refresh every 60 s.">${S.coins.length} perps · 60s</span>`,
    `<span class="chip" data-tip="${T(`Credits used today: ${cr} · planned ~${S.cmc.estPerDay.toLocaleString("en-GB")}/day${left ? " · " + left : ""}`)}">credits <b>${cr}</b>/${k(S.cmc.estPerDay)} day${ki ? ` · <b>${k(ki.usage?.current_month?.credits_left ?? 0)}</b> left` : ""}</span>`,
    `<span class="chip ${S.jev.enabled ? "ok" : "bad"}" data-tip="${T(`Jev (${S.jev.model}) ${S.jev.enabled ? "on" : "off"} · ${S.jev.calls} calls · $${(S.jev.costUsd || 0).toFixed(4)} spent`)}">Jev <b>${S.jev.calls}</b> · $${(S.jev.costUsd || 0).toFixed(3)}</span>`,
    lt ? `<span class="chip" data-tip="${T(`All liquidations across CMC-tracked exchanges, last 24h: ${fu(lt.l24h)} longs · ${fu(lt.s24h)} shorts`)}">Liq 24h L <b class="dn">${fu(lt.l24h)}</b> / S <b class="up">${fu(lt.s24h)}</b></span>` : "",
  ].join("");
}
function rail() {
  const items = S.coins.map(c => `<span><span class="s">${c.symbol}</span> <b>${fp(c.quote?.price)}</b> <span class="${cls(c.quote?.ch24h)}">${pc(c.quote?.ch24h)}</span></span>`).join("");
  const m = S.market, extra = [m.fearGreed ? `<span><span class="s">FEAR & GREED</span> <b>${m.fearGreed.value}</b> ${esc(m.fearGreed.label)}</span>` : "", m.global ? `<span><span class="s">BTC DOM</span> <b>${m.global.btcDom?.toFixed(2)}%</b></span>` : "", m.cmc100 ? `<span><span class="s">CMC100</span> <b>${m.cmc100.value}</b> <span class="${cls(m.cmc100.ch24h)}">${pc(m.cmc100.ch24h)}</span></span>` : ""].join("");
  const html = items + extra; const t = $("#railTrack"); if (t.dataset.h !== html) { t.dataset.h = html; t.innerHTML = html + html; }
}
function strip() {
  $("#strip").innerHTML = S.coins.map(c => {
    const q = c.quote || {}, d = c.deriv, l = c.liq, z = c.zones?.[0], tot = l ? l.l24h + l.s24h : 0;
    return `<div class="cc ${c.symbol === SEL ? "sel" : ""}" data-s="${c.symbol}"><img src="${c.logo}" alt=""><span class="s">${c.symbol}</span><span class="p">${fp(q.price)}</span>
      <span class="m"><b class="${cls(q.ch24h)}">${pc(q.ch24h)}</b><span class="${cls(d?.fundingW)}" title="OI-weighted funding">${d ? (d.fundingW * 100).toFixed(3) + "%" : "–"}</span>${z ? `<span class="zs" title="top zone score">Z${z.score}</span>` : ""}</span>
      <div class="lb">${tot ? `<i style="width:${l.l24h / tot * 100}%;background:${R}"></i><i style="width:${l.s24h / tot * 100}%;background:${G}"></i>` : ""}</div></div>`;
  }).join("");
  document.querySelectorAll(".cc").forEach(e => e.onclick = () => { SEL = e.dataset.s; localStorage.shdSel = SEL; render(); loadCandles().catch(x => { CH.err = String(x); }); });
}
// ── Chart: TradingView Lightweight Charts™ (vendored, Apache-2.0). Real CMC candles + live forming bar, updated in place.
const LW = window.LightweightCharts;
let TF = localStorage.shdTf || "4h";
const CH = { chart: null, series: null, bands: null, key: "", bars: new Map(), lines: [], sig: "", lastPoll: 0, lastOk: 0, quoteAt: null, hover: null, err: "" };
const tz = { timeZone: "Europe/London" };
const tLabel = (sec, withTime) => new Date(sec * 1000).toLocaleString("en-GB", { ...tz, day: "2-digit", month: "short", ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}) });
class Bands { // zone bands drawn under the candles, positioned by the series' own price scale (moves with pan/zoom)
  constructor() { this.b = []; this.views = [{ zOrder: () => "bottom", renderer: () => ({ draw() {}, drawBackground: t => this.paint(t) }) }]; }
  attached(p) { this.s = p.series; this.req = p.requestUpdate; } detached() { this.s = null; }
  set(b) { this.b = b; this.req && this.req(); } updateAllViews() {} paneViews() { return this.views; }
  paint(target) { if (!this.s) return; target.useMediaCoordinateSpace(({ context: g, mediaSize: m }) => {
    g.font = "600 11px JetBrains Mono, monospace";
    for (const z of this.b) { const y1 = this.s.priceToCoordinate(z.hi), y2 = this.s.priceToCoordinate(z.lo); if (y1 == null || y2 == null) continue;
      const top = Math.min(y1, y2), h = Math.max(2, Math.abs(y2 - y1)); if (top > m.height || top + h < 0) continue;
      g.fillStyle = z.fill; g.fillRect(0, top, m.width, h); g.fillStyle = z.edge; g.fillRect(0, top, m.width, 1); g.fillRect(0, top + h - 1, m.width, 1);
      g.fillStyle = z.text; g.fillText(z.label, 8, z.long ? top + h - 5 : top + 13); }
  }); }
}
function ensureChart() {
  if (CH.chart || !LW) return !!CH.chart;
  const el = $("#chart");
  CH.chart = LW.createChart(el, { autoSize: true,
    layout: { background: { type: "solid", color: "#070808" }, textColor: "#f4f5f7", fontFamily: "JetBrains Mono, ui-monospace, monospace", fontSize: 11, attributionLogo: true },
    grid: { vertLines: { color: "#141516" }, horzLines: { color: "#141516" } },
    rightPriceScale: { borderColor: "#1f2023", minimumWidth: 78, scaleMargins: { top: 0.08, bottom: 0.06 } },
    timeScale: { borderColor: "#1f2023", timeVisible: true, secondsVisible: false, rightOffset: 6, barSpacing: 8, minBarSpacing: 2,
      tickMarkFormatter: (t, type) => new Date(t * 1000).toLocaleString("en-GB", { ...tz, ...(type <= 1 ? { month: "short", ...(type === 0 ? { year: "numeric" } : {}) } : type === 2 ? { day: "2-digit", month: "short" } : { hour: "2-digit", minute: "2-digit" }) }) },
    crosshair: { mode: LW.CrosshairMode.Normal, vertLine: { color: "rgba(212,166,74,.45)", labelBackgroundColor: "#25262a" }, horzLine: { color: "rgba(212,166,74,.45)", labelBackgroundColor: "#25262a" } },
    localization: { locale: "en-GB", priceFormatter: fp, timeFormatter: t => tLabel(t, TF !== "1d") + (TF !== "1d" ? " UK" : "") },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true } } });
  CH.series = CH.chart.addSeries(LW.CandlestickSeries, { upColor: UP, downColor: DN, borderUpColor: UP, borderDownColor: DN, wickUpColor: UP, wickDownColor: DN,
    priceLineVisible: true, priceLineColor: GOLD, priceLineStyle: LW.LineStyle.Dashed, priceLineWidth: 1, lastValueVisible: true,
    priceFormat: { type: "custom", formatter: fp, minMove: 1e-8 } });
  CH.bands = new Bands(); CH.series.attachPrimitive(CH.bands);
  CH.chart.subscribeCrosshairMove(p => { CH.hover = p && p.time != null ? p.seriesData.get(CH.series) : null; legend(); liqNote(p && p.time != null ? p.time : null); });
  ensureLiq();
  return true;
}

// ── Liquidation strip under the price chart: the desk's stored CMC rolling-1h liquidation readings, one per hour close (real readings only).
// Shorts liquidated (green, up) and longs liquidated (red, down). Hours with no reading stay blank: nothing is interpolated or estimated.
function ensureLiq() {
  if (CH.liq || !LW) return;
  CH.liq = LW.createChart($("#liq"), { autoSize: true,
    layout: { background: { type: "solid", color: "#070808" }, textColor: "#f4f5f7", fontFamily: "JetBrains Mono, ui-monospace, monospace", fontSize: 11, attributionLogo: false },
    grid: { vertLines: { color: "#141516" }, horzLines: { color: "#141516" } },
    rightPriceScale: { borderColor: "#1f2023", minimumWidth: 78, scaleMargins: { top: 0.12, bottom: 0.12 } },
    timeScale: { visible: false, rightOffset: 6, barSpacing: 8, minBarSpacing: 2, borderColor: "#1f2023" },
    crosshair: { mode: LW.CrosshairMode.Normal, vertLine: { visible: false, labelVisible: false }, horzLine: { visible: false, labelVisible: false } },
    localization: { locale: "en-GB", priceFormatter: v => (v < 0 ? "−" : "") + fu(Math.abs(v)) },
    handleScroll: false, handleScale: false });
  const o = c => ({ color: c, priceLineVisible: false, lastValueVisible: false, base: 0, priceFormat: { type: "custom", formatter: v => fu(Math.abs(v)), minMove: 1 } });
  CH.liqS = CH.liq.addSeries(LW.HistogramSeries, o(UP)); CH.liqL = CH.liq.addSeries(LW.HistogramSeries, o(DN));
  CH.chart.timeScale().subscribeVisibleLogicalRangeChange(r => { if (r) try { CH.liq.timeScale().setVisibleLogicalRange(r); } catch {} });
}
function drawLiq() {
  if (!CH.liq) return; const times = [...CH.bars.keys()], lastT = times.at(-1), m = new Map((CH.liqData || []).map(x => [Math.floor(x.t / 1000), x]));
  const sd = [], ld = []; let n = 0;
  for (const t of times) { const x = m.get(t); if (x && (x.full || t === lastT)) { sd.push({ time: t, value: x.s }); ld.push({ time: t, value: -x.l }); n++; } else { sd.push({ time: t }); ld.push({ time: t }); } }
  CH.liqS.setData(sd); CH.liqL.setData(ld);
  const r = CH.chart.timeScale().getVisibleLogicalRange(); if (r) try { CH.liq.timeScale().setVisibleLogicalRange(r); } catch {}
  CH.liqMap = m; liqNote(null);
}
function liqNote(t) {
  const cov = CH.liqCov, el = $("#liqNote"); if (!el) return;
  const base = cov?.hours ? `CMC 1h liquidation readings at each hour close · ${cov.hours} h since ${uk(cov.from)} UK · blank = no reading (nothing interpolated)` : "No CMC liquidation readings stored for this coin yet";
  const x = t != null ? CH.liqMap?.get(t) : null;
  el.innerHTML = x ? `<b>LIQ</b> ${tLabel(t, TF !== "1d")}${TF !== "1d" ? " UK" : ""} · longs <b class="dn">${fu(x.l)}</b> · shorts <b class="up">${fu(x.s)}</b>${x.full ? "" : ` <span class="mut">(partial: ${x.hours}h)</span>`}` : `<span class="mut">${base}</span>`;
  el.title = base;
}
function defaultRange() { const n = CH.bars.size; if (!n) return; const show = TF === "1h" ? 120 : TF === "4h" ? 90 : 120;
  CH.chart.priceScale("right").applyOptions({ autoScale: true }); CH.chart.timeScale().setVisibleLogicalRange({ from: Math.max(-2, n - show), to: n + 5 }); }
function legend() {
  const c = S?.coins.find(x => x.symbol === SEL), arr = [...CH.bars.values()], last = arr.at(-1), b = CH.hover || last;
  if (!b) { $("#cLegend").innerHTML = `<span class="mut">waiting for CMC candles…</span>`; return; }
  const prev = arr[arr.findIndex(x => x.time === b.time) - 1], ch = prev ? (b.close / prev.close - 1) * 100 : null, up = b.close >= b.open;
  $("#cLegend").innerHTML = `<div><b>${SEL}</b> <span class="mut">${TF.toUpperCase()} · ${tLabel(b.time, TF !== "1d")}${TF !== "1d" ? " UK" : ""}${b === last ? " · forming (live)" : ""}</span></div><div>` +
    `<span class="mut">O</span><b class="${up ? "up" : "dn"}">${fp(b.open)}</b> <span class="mut">H</span><b class="${up ? "up" : "dn"}">${fp(b.high)}</b> <span class="mut">L</span><b class="${up ? "up" : "dn"}">${fp(b.low)}</b> <span class="mut">C</span><b class="${up ? "up" : "dn"}">${fp(b.close)}</b>${ch != null ? ` <b class="${cls(ch)}">${pc(ch)}</b>` : ""}</div>`;
}
function liveBadge() {
  const age = CH.lastOk ? (Date.now() - CH.lastOk) / 1000 : 1e9, stale = age > 75;
  const hhmmss = t => t ? new Date(t).toLocaleTimeString("en-GB", { ...tz, hour12: false }) : "–";
  $("#cLive").className = "mono " + (stale ? "stale" : "ok");
  $("#cLive").innerHTML = `<i></i>${stale ? (CH.err ? "reconnecting · " : "stale · ") : "live · "}last update ${hhmmss(CH.lastOk)} UK${CH.quoteAt ? `<span class="cq"> · CMC quote ${hhmmss(CH.quoteAt)}</span>` : ""}`;
}
function overlays() { // zones, S/R levels, paper-trade lines for the selected coin (from /api/state)
  const c = S?.coins.find(x => x.symbol === SEL); if (!c || !CH.series) return;
  const act = [...S.paper.trades, ...(S.sr?.trades || [])].filter(t => t.symbol === c.symbol && (t.status === "pending" || t.status === "open"));
  const sig = JSON.stringify([SEL, TF, CH.bars.size, c.zones.map(z => [z.lo, z.hi, z.score]), c.levels.map(l => [l.price, l.tf, l.touches]), act.map(t => [t.id, t.status, t.entry, t.stop, t.target]), (c.sweeps || []).map(x => x.t)]);
  if (sig === CH.sig) return; CH.sig = sig;
  CH.bands.set(c.zones.slice(0, 6).map(z => { const L = z.side === "long"; return { lo: z.lo, hi: z.hi, long: L, label: `${L ? "LONG" : "SHORT"} ZONE ${z.score}`,
    fill: L ? "rgba(46,189,133,.07)" : "rgba(246,70,93,.07)", edge: L ? "rgba(46,189,133,.35)" : "rgba(246,70,93,.35)", text: L ? "rgba(46,189,133,.85)" : "rgba(246,70,93,.85)" }; }));
  for (const l of CH.lines) CH.series.removePriceLine(l); CH.lines = [];
  const add = o => CH.lines.push(CH.series.createPriceLine({ lineWidth: 1, axisLabelVisible: false, ...o }));
  for (const l of c.levels) add({ price: l.price, color: l.kind === "support" ? "rgba(46,189,133,.55)" : "rgba(246,70,93,.55)", lineStyle: l.tf === "1d" ? LW.LineStyle.Solid : LW.LineStyle.Dashed, title: `${l.tf} ×${l.touches}` });
  for (const t of act) {
    const bk = t.book === "sr" ? "S&R " : "LIMIT ";
    add({ price: t.entry, color: GOLD, lineWidth: t.book === "sr" ? 2 : 1, lineStyle: t.book === "sr" ? LW.LineStyle.Solid : LW.LineStyle.LargeDashed, axisLabelVisible: true, axisLabelColor: "#25262a", axisLabelTextColor: GOLD, title: `${bk}${t.status} ${t.side} entry` });
    add({ price: t.stop, color: DN, lineStyle: LW.LineStyle.LargeDashed, axisLabelVisible: true, title: bk + (t.partial ? "stop (at entry)" : "stop") });
    add({ price: t.target, color: UP, lineStyle: LW.LineStyle.LargeDashed, axisLabelVisible: true, title: bk + "target" });
    if (t.book === "sr" && !t.partial) add({ price: t.entry + (t.side === "long" ? 1 : -1) * Math.abs(t.entry - t.stop0), color: "rgba(46,189,133,.55)", lineStyle: LW.LineStyle.Dotted, axisLabelVisible: false, title: "S&R ½ at 1R" });
  }
  sweepMarkers(c);
}
async function loadCandles() {
  if (!ensureChart()) { $("#cLegend").textContent = "chart library failed to load"; return; }
  const key = SEL + "|" + TF;
  const r = await getJSON(`/api/candles?s=${encodeURIComponent(SEL)}&tf=${TF}&_=${Date.now()}`);
  if (key !== SEL + "|" + TF) return; // selection changed while in flight
  const bars = (r.bars || []).map(b => ({ time: Math.floor(b.t / 1000), open: b.o, high: b.h, low: b.l, close: b.c }));
  CH.quoteAt = r.quote?.updated ? Date.parse(r.quote.updated) : null; CH.liqData = r.liq; CH.liqCov = r.liqCov;
  if (CH.key !== key) { // new coin or timeframe: load its data and reset the view
    CH.bars = new Map(bars.map(b => [b.time, b])); CH.series.setData(bars); CH.key = key; CH.sig = ""; CH.hover = null; defaultRange();
  } else { // same coin/timeframe: apply only new or changed bars via series.update() so the user's zoom/pan is kept
    const lastT = [...CH.bars.keys()].at(-1) ?? 0;
    for (const b of bars) { const o = CH.bars.get(b.time);
      if (o && o.open === b.open && o.high === b.high && o.low === b.low && o.close === b.close) continue;
      if (!o && b.time < lastT) continue; // older than what is on screen and not there before: ignore (window slid)
      CH.series.update(b, b.time < lastT); CH.bars.set(b.time, b); }
    CH.bars = new Map([...CH.bars.entries()].sort((a, z) => a[0] - z[0]));
  }
  drawLiq(); overlays(); legend();
}
function chart() {
  const c = S.coins.find(x => x.symbol === SEL); if (!c) return;
  const lf = c.longTrend; $("#chartTitle").innerHTML = `<img src="${c.logo}" alt="" class="tlogo"> ${c.symbol} <b class="${cls(c.quote?.ch24h)} mono">${fp(c.quote?.price)} ${pc(c.quote?.ch24h)}</b> <span class="mut mono tmeta">4h ${c.trend4h} · 1d ${c.trendD} · ATR ${fp(c.a4)}</span> ${lf ? `<span class="lflt ${lf.ok ? "ok" : "no"}" data-tip="${esc((S.filters?.longTrend?.note || "") + " " + (lf.detail || ""))}">longs ${lf.ok ? "allowed" : "blocked"}</span>` : ""}`;
  document.querySelectorAll("#tfs button").forEach(b => b.classList.toggle("on", b.dataset.tf === TF));
  overlays();
}
document.querySelectorAll("#tfs button").forEach(b => b.onclick = () => { TF = b.dataset.tf; localStorage.shdTf = TF; chart(); loadCandles().catch(e => { CH.err = String(e); }); });
$("#cReset").onclick = () => CH.chart && defaultRange();
function side() {
  const c = S.coins.find(x => x.symbol === SEL); if (!c) return; const l = c.liq, d = c.deriv;
  const lb = (a, b) => { const t = a + b; return t ? `<div class="lsb"><i style="width:${a / t * 100}%;background:var(--red)"></i><i style="width:${b / t * 100}%;background:var(--green)"></i></div>` : `<div class="lsb"></div>`; };
  const maxOi = Math.max(1, ...(d?.venues || []).map(v => v.oi));
  const lf = c.longTrend; $("#side").innerHTML = `<div class="key"><i class="lg sup"></i>support <i class="lg res"></i>resist. <i class="lg zl"></i>long zone <i class="lg zs"></i>short zone <i class="lg live"></i>price / plan</div>
    <div class="lflt ${lf?.ok ? "ok" : "no"}" data-tip="${esc((S.filters?.longTrend?.note || "") + " " + (lf?.detail || ""))}"><b>LONGS</b> ${lf?.ok ? "allowed" : "blocked"} <span class="info">ⓘ</span><div class="mut">${esc(lf?.detail || "waiting for candles")}</div></div>
    <h4>LIQ HISTORY <span class="info" data-tip="Rolling-1h long (red) and short (green) liquidations for this coin, from the desk's own stored CMC readings (every 5 min, up to 24h).">ⓘ</span></h4><canvas class="spark" id="spLiq"></canvas>
    <h4>OI HISTORY <span class="info" data-tip="Aggregate perp open interest from the desk's stored CMC readings (every 4 min).">ⓘ</span></h4><canvas class="spark" id="spOi"></canvas>
    <h4>LIQUIDATIONS <span class="info" data-tip="Real totals from /v5/derivatives/liquidations/cryptocurrency/list/latest: USD value of longs (red) and shorts (green) force-closed across tracked exchanges in rolling windows. CMC gives totals, not prices.">ⓘ</span></h4>` +
    (l ? [["1h", l.l1h, l.s1h], ["4h", l.l4h, l.s4h], ["24h", l.l24h, l.s24h]].map(([k, a, b]) => `<div class="row"><span>${k}</span><span><b class="dn">${fu(a)}</b> / <b class="up">${fu(b)}</b></span></div>${lb(a, b)}`).join("") : `<div class="mut">not in CMC list</div>`) +
    `<h4>OPEN INTEREST <span class="info" data-tip="Real per-venue open interest and funding from /v5/cryptocurrency/derivatives/market-pairs/list/latest (category=perpetual, outlier markets excluded). 4h change is versus this desk's own stored CMC snapshot ~4h earlier.">ⓘ</span></h4>` +
    (d ? `<div class="row"><span>total (${d.pairs} mkts)</span><b>${fu(d.oiUsd)}</b></div><div class="row"><span>4h change</span><b class="${cls(c.oiChg4h)}">${c.oiChg4h == null ? "building" : pc(c.oiChg4h)}</b></div><div class="row"><span>funding (OI-wtd)</span><b class="${cls(d.fundingW)}">${(d.fundingW * 100).toFixed(4)}%</b></div>` +
      d.venues.slice(0, 5).map(v => `<div class="row"><span>${esc(v.ex)}</span><b>${fu(v.oi)} <span class="${cls(v.funding)}">${v.funding == null ? "" : (v.funding * 100).toFixed(4) + "%"}</span></b></div><div class="vb" style="width:${v.oi / maxOi * 100}%"></div>`).join("") : `<div class="mut">loading</div>`);
  sideSparks(c);
}
function spark(id, series, cols, label) {
  const cv = document.getElementById(id); if (!cv) return; const r = cv.getBoundingClientRect(), dpr = devicePixelRatio || 1; cv.width = r.width * dpr; cv.height = r.height * dpr;
  const g = cv.getContext("2d"); g.scale(dpr, dpr); const W = r.width, H = r.height, all = series.flat().filter(v => isFinite(v));
  g.font = "11px JetBrains Mono"; if (!all.length || series[0].length < 2) { g.fillStyle = "#f4f5f7"; g.fillText("building from CMC readings…", 2, 20); return; }
  const lo = Math.min(...all), hi = Math.max(...all), Y = v => 2 + (hi - v) / Math.max(1e-9, hi - lo) * (H - 6);
  series.forEach((sr, k) => { g.strokeStyle = cols[k]; g.shadowColor = cols[k]; g.shadowBlur = 0; g.lineWidth = 1.4; g.beginPath(); sr.forEach((v, i) => { const x = i / (sr.length - 1) * W; i ? g.lineTo(x, Y(v)) : g.moveTo(x, Y(v)); }); g.stroke(); });
  g.shadowBlur = 0; if (label) { g.fillStyle = "#f4f5f7"; g.fillText(label, 2, 11); }
}
function sideSparks(c) {
  const lh = (c.liqHist || []).slice(-288); spark("spLiq", [lh.map(x => x.l1h), lh.map(x => x.s1h)], [R, G], lh.length ? `L ${fu(lh.at(-1).l1h)} · S ${fu(lh.at(-1).s1h)}` : "");
  const oh = (c.oiHist || []).slice(-360); spark("spOi", [oh.map(x => x.oi)], [GOLD], oh.length ? fu(oh.at(-1).oi) + (c.oiChg4h != null ? " · 4h " + pc(c.oiChg4h) : "") : "");
}
function market() {
  const m = S.market, gl = m.global, fg = m.fearGreed, a = m.altSeason, lt = m.liqTotal;
  const fgc = v => v == null ? "" : v < 25 ? "dn" : v < 45 ? "wa" : v < 55 ? "" : "up";
  const t = (l, v, extra = "", c = "", cls2 = "") => `<div class="mt ${cls2}"><small>${l}</small><b class="${c}">${v}</b>${extra}</div>`;
  $("#mktmeta").textContent = gl?.updated ? "CMC " + ago(Date.parse(gl.updated)) : "";
  const ex = (m.liqEx || []).slice(0, 5), exMax = Math.max(1, ...ex.map(e => e.l24h + e.s24h)), de = (m.derivEx || []).slice(0, 5);
  $("#mkt").innerHTML =
    t("FEAR & GREED", fg ? fg.value : "–", fg ? `<i class="${fgc(fg.value)}">${esc(fg.label)}</i><canvas class="spark" id="spFg" style="height:24px"></canvas>` : "", fgc(fg?.value) + " fg") +
    t("ALTCOIN SEASON", a ? a.value : "–", a ? `<i class="mut">yr ${a.yearLow}–${a.yearHigh}</i>` : "", a?.value >= 75 ? "up" : a?.value <= 25 ? "dn" : "cy") +
    t("BTC DOMINANCE", gl ? gl.btcDom.toFixed(2) + "%" : "–", gl ? `<i class="${cls(gl.btcDomCh)}">${pc(gl.btcDomCh)}</i>` : "", "gold") +
    t("TOTAL MCAP", gl ? fu(gl.mcap) : "–", gl ? `<i class="${cls(gl.mcapCh)}">${pc(gl.mcapCh)}</i><canvas class="spark" id="spMc" style="height:24px"></canvas>` : "") +
    t("DERIV VOL 24H", gl ? fu(gl.derivVol) : "–", gl ? `<i class="${cls(gl.derivCh)}">${pc(gl.derivCh)}</i>` : "", "cy") +
    t("CMC100 · CMC20", m.cmc100 ? `${m.cmc100.value}` : "–", `<i class="${cls(m.cmc100?.ch24h)}">${pc(m.cmc100?.ch24h)}</i> <i class="mut">·</i> <i>${m.cmc20?.value ?? "–"}</i> <i class="${cls(m.cmc20?.ch24h)}">${pc(m.cmc20?.ch24h)}</i>`) +
    `<div class="mt wide"><div class="rows"><div><span>ALL LIQS 1H</span><span><b class="dn">${fu(lt?.l1h)}</b> / <b class="up">${fu(lt?.s1h)}</b></span></div><div><span>24H</span><span><b class="dn">${fu(lt?.l24h)}</b> / <b class="up">${fu(lt?.s24h)}</b></span></div></div><canvas class="spark" id="spLt" style="height:26px"></canvas></div>` +
    `<div class="mt wide"><small>BY EXCHANGE · 24H LIQUIDATIONS (L/S) · PERP OPEN INTEREST</small><div class="rows">${ex.map((e, i) => `<div><span>${esc(e.name)}</span><span><b class="dn">${fu(e.l24h)}</b>/<b class="up">${fu(e.s24h)}</b></span></div><div><span>${esc(de[i]?.name ?? "")}</span><b class="gold">${de[i] ? fu(de[i].oi) : ""}</b></div>`).join("")}</div></div>`;
  spark("spFg", [(m.fgHist || []).map(x => x.value)], [GOLD]);
  spark("spMc", [(m.globalHist || []).map(x => x.mcap)], [CY]);
  const th = (m.liqTotalHist || []).slice(-288); spark("spLt", [th.map(x => x.l1h), th.map(x => x.s1h)], [R, G]);
}
function zones() {
  scorecardCompact();
  const all = S.coins.flatMap(c => c.zones.map(z => ({ ...z, logo: c.logo, price: c.quote?.price }))).sort((a, b) => b.score - a.score).slice(0, 24);
  $("#zones").innerHTML = all.length ? `<table><tr><th>COIN</th><th>SIDE</th><th>ZONE</th><th>DIST</th><th>SCORE</th><th>GATES</th></tr>` + all.map(z => `<tr data-s="${z.symbol}" style="cursor:pointer">
    <td><img src="${z.logo}">${z.symbol}</td><td><span class="tag ${z.side}">${z.side.toUpperCase()}</span>${z.side === "long" && S.coins.find(c => c.symbol === z.symbol)?.longTrend && !S.coins.find(c => c.symbol === z.symbol).longTrend.ok ? ` <span class="lflt no" data-tip="${esc(S.filters?.longTrend?.note || "long trend filter")}">blocked</span>` : ""}</td><td class="n">${fp(z.lo)} – ${fp(z.hi)}</td><td class="n">${z.distAtr} ATR</td>
    <td class="n"><span class="bar" style="width:${z.score * 0.5}px"></span>${z.score} <span class="info" data-tip="${esc(Object.entries(z.parts).map(([k, v]) => k + " " + v).join(" · "))}">ⓘ</span></td><td class="gch" data-tip="${esc(z.why)}">${gateChips(z)}</td></tr>`).join("") + `</table>` : `<div class="empty">No zones yet — waiting for CMC candles.</div>`;
  document.querySelectorAll("#zones tr[data-s]").forEach(e => e.onclick = () => { SEL = e.dataset.s; localStorage.shdSel = SEL; render(); });
}
// ── Futures sizing (paper). Numbers come from the server (/api/state → sizing), which uses src/sizing.ts.
let EQM = localStorage.shdEq || "$", szTimer = 0;
const fq = x => x == null || !isFinite(x) ? "–" : x >= 1000 ? Math.round(x).toLocaleString("en-GB") : x >= 100 ? x.toFixed(1) : x >= 1 ? x.toFixed(2) : x.toFixed(4);
const usd = (x, d = 2) => x == null || !isFinite(x) ? "–" : "$" + x.toLocaleString("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d });
const sgn$ = x => (x >= 0 ? "+$" : "−$") + Math.abs(x).toFixed(2), sgnp = x => (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(2) + "%";
function riskLine(r) { if (!r) return "";
  const tip = `Notional ${usd(r.notional)} · qty ${fq(r.qty)} · margin ${usd(r.margin)} at ${r.lev}x isolated · liquidation ≈ ${fp(r.liq)} (${r.liqPct.toFixed(2)}% from entry, MMR ${(r.mmr * 100).toFixed(1)}%) · stop is ${r.stopPct.toFixed(2)}% from entry · stop→liq ${r.stopToLiqPct.toFixed(2)}% of entry · max safe leverage ${r.maxSafe}x (liq ≥ ${S.sizing.safeBuffer}× stop distance beyond the stop)`;
  return `<div class="r lv" data-tip="${esc(tip)}"><span>size <b>${usd(r.notional, 0)}</b></span><span>qty ${fq(r.qty)}</span><span>margin <b>${usd(r.margin)}</b> @${r.lev}x</span><span>liq <b>${fp(r.liq)}</b></span><span>stop→liq ${r.stopToLiqPct.toFixed(2)}%</span>` +
    `<span class="${r.safe ? "safe" : "unsafe"}">${r.safe ? "✓" : "✗"} max safe ${r.maxSafe}x</span></div>`; }
function sizing() {
  const z = S.sizing; if (!z) return; const st = z.settings, pf = z.portfolio;
  const setv = (id, v) => { const e = $(id); if (document.activeElement !== e) e.value = v; };
  setv("#szAcc", st.accountUsd); setv("#szRisk", st.riskPct);
  $("#szLev").innerHTML = z.presets.map(l => `<button data-l="${l}" class="${l === st.leverage ? "on" : ""}">${l}x</button>`).join("");
  setv("#szLevC", z.presets.includes(st.leverage) ? "" : st.leverage);
  $("#szLev").querySelectorAll("button").forEach(b => b.onclick = () => saveSizing({ leverage: +b.dataset.l }));
  $("#szmeta").textContent = `risk ${usd(z.riskUsd)}/trade · paper`;
  $("#szSum").innerHTML = `<span>margin <b class="${pf.overAccount ? "dn" : ""}">${usd(pf.margin)}</b> / ${usd(st.accountUsd, 0)} (${pf.marginPct.toFixed(1)}%)</span><span>eff. lev <b>${pf.effLev.toFixed(2)}x</b></span><span>notional ${usd(pf.notional, 0)}</span>` +
    `<span class="${pf.unsafe ? "unsafe" : "safe"}">${pf.unsafe ? `✗ ${pf.unsafe} of ${pf.count} unsafe @${st.leverage}x` : `✓ all ${pf.count} safe @${st.leverage}x`}</span>` +
    (pf.overAccount ? `<span class="warn">⚠ margin for open + pending exceeds the account</span>` : "") + (z.srPortfolio ? `<span class="gold" data-tip="Sweep & Reclaim book (own account): margin, effective leverage and the safe-leverage check of its open trades at the chosen leverage">S&amp;R margin <b>${usd(z.srPortfolio.margin)}</b> · eff. lev <b>${z.srPortfolio.effLev.toFixed(2)}x</b> · <span class="${z.srPortfolio.unsafe ? "unsafe" : "safe"}">${z.srPortfolio.unsafe ? "✗ " + z.srPortfolio.unsafe + " unsafe" : "✓ " + z.srPortfolio.count + " safe"}</span></span>` : "");
}
async function saveSizing(x) {
  try { const r = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(x), cache: "no-store" });
    const j = await r.json(); if (j.settings) { localStorage.shdSizing = JSON.stringify(j.settings); S.sizing = j.sizing; sizing(); plans(); trades(); } } catch (e) { console.warn("settings", e); }
}
const szInput = () => { clearTimeout(szTimer); szTimer = setTimeout(() => { const lc = +$("#szLevC").value; saveSizing({ accountUsd: +$("#szAcc").value, riskPct: +$("#szRisk").value, ...(lc >= 1 ? { leverage: lc } : {}) }); }, 600); };
["#szAcc", "#szRisk", "#szLevC"].forEach(id => { $(id).addEventListener("input", szInput); $(id).addEventListener("change", szInput); });

function score() {
  const L = S.paper.score, R = S.sr?.score; $("#since").textContent = MODAL.kind === "score" ? `limit since ${uk(L.since)}${R ? " · S&R since " + uk(R.since) : ""}` : "";
  document.querySelectorAll("[data-m]").forEach(b => b.classList.toggle("on", b.dataset.m === EQM));
  $("#score").innerHTML = MODAL.kind === "score" ? cmpTable(L, R) : cmpCompact(L, R);
  const cv = $("#eq"), r = cv.getBoundingClientRect(), dpr = devicePixelRatio || 1; cv.width = r.width * dpr; cv.height = r.height * dpr;
  const g = cv.getContext("2d"); g.scale(dpr, dpr); const W = r.width - 12, H = r.height - 8;
  const ser = [[L, "#f4f5f7"], ...(R ? [[R, GOLD]] : [])].map(([s0, col]) => ({ col, s0, pts: [...s0.curve, { t: Date.now(), eq: s0.equity }].map(p => ({ t: p.t, eq: EQM === "%" ? (p.eq / s0.startEquity - 1) * 100 : p.eq - (EQM === "$" ? s0.startEquity : 0) })) }));
  const all = ser.flatMap(x => x.pts), pad = EQM === "%" ? 0.5 : 5, lo = Math.min(...all.map(p => p.eq), -pad), hi = Math.max(...all.map(p => p.eq), pad), t0 = Math.min(...all.map(p => p.t)), t1 = Math.max(t0 + 1, Date.now());
  const X = t => 6 + (t - t0) / (t1 - t0) * W, Y = v => 4 + (hi - v) / (hi - lo) * H;
  g.strokeStyle = "rgba(255,255,255,.14)"; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(6, Y(0)); g.lineTo(6 + W, Y(0)); g.stroke(); g.setLineDash([]);
  for (const x of ser) { g.strokeStyle = x.col; g.lineWidth = 1.6; g.beginPath(); x.pts.forEach((p, i) => i ? g.lineTo(X(p.t), Y(p.eq)) : g.moveTo(X(p.t), Y(p.eq))); g.stroke(); }
  if (MODAL.kind === "score") {
    g.fillStyle = "#f4f5f7"; g.font = "11px JetBrains Mono"; g.fillText(`P&L ${EQM === "%" ? "% of account" : "$"} · `, 10, 14); const w0 = g.measureText(`P&L ${EQM === "%" ? "% of account" : "$"} · `).width;
    g.fillStyle = "#f4f5f7"; g.fillText("— LIMIT", 10 + w0, 14); g.fillStyle = GOLD; g.fillText("— S&R", 10 + w0 + g.measureText("— LIMIT  ").width, 14);
  }
}
const sgR = x => x == null ? "–" : (x >= 0 ? "+" : "") + x.toFixed(2) + "R";
function srBookLabel(full) {
  const l = S.sr?.longs;
  if (l === "off") return full ? "S&amp;R SHORTS ONLY" : "S&amp;R shorts only";
  if (l === "on") return full ? "S&amp;R BOTH SIDES" : "S&amp;R both sides";
  return full ? "SWEEP &amp; RECLAIM" : "S&amp;R (longs if 4h EMA20)";
}
function cmpCompact(L, R) { // one or two tight lines per book; the full table lives in the ⤢ window
  const line = s => {
    const wr = s.winRate == null ? "–" : Math.round(s.winRate * 100) + "%";
    return `<div class="l1"><b class="${cls(s.pnl)}">${sgn$(s.pnl)}</b><span class="${cls(s.totalR)}">${sgR(s.totalR)}</span></div>
      <div class="l2">${wr} win · DD $${s.maxDD.toFixed(0)} · ${s.trades} closed · ${s.open} open · ${s.pending || 0} pending</div>`;
  };
  const lr = S.limitRules || {}, limTip = `Jev-planned resting limit orders in stop-hunt zones. Near edge within ${lr.maxDistAtr ?? 8} × 4h ATR of price, ${lr.pendingTtlH ?? 24}h expiry${lr.replaceStale ? ", nearer candidates replace the farthest pending order" : ""}. Record since ${uk(L.since)}.`;
  return `<div class="bkcmp"><div class="bkc"><small>LIMIT <span class="info" data-tip="${esc(limTip)}">ⓘ</span></small>${line(L)}</div>
    ${R ? `<div class="bkc gold"><small>${srBookLabel(1)} <span class="info" data-tip="${esc(S.sr?.note || "")}">ⓘ</span></small>${line(R)}</div>` : ""}</div>`;
}
function cmpTable(L, R) { // the two paper books side by side (same metrics, same order)
  const row = (lab, f, c) => `<tr><td>${lab}</td><td class="n ${c ? c(L) : ""}">${f(L)}</td><td class="n ${R && c ? c(R) : ""}">${R ? f(R) : "–"}</td></tr>`;
  const lr = S.limitRules || {}, limTip = `Jev-planned resting limit orders in stop-hunt zones (candidates within ${lr.maxDistAtr ?? 8} × 4h ATR of price, ${lr.pendingTtlH ?? 24}h expiry${lr.replaceStale ? ", nearer candidates replace the farthest pending order" : ""}).`;
  return `<table class="cmp"><tr><th></th><th>LIMIT <span class="info" data-tip="${esc(limTip)}">ⓘ</span></th><th class="gold">${srBookLabel(1)} <span class="info" data-tip="${esc(S.sr?.note || "")}">ⓘ</span></th></tr>` +
    row("NET P&L", s => `${sgn$(s.pnl)} <i class="mut">${sgnp(s.pnlPct ?? 0)}</i>`, s => cls(s.pnl)) + row("TOTAL R · AVG", s => `${sgR(s.totalR)} <i class="mut">${s.avgR == null ? "" : sgR(s.avgR)}</i>`, s => cls(s.totalR)) +
    row("WIN RATE", s => s.winRate == null ? "–" : `${Math.round(s.winRate * 100)}% <i class="mut">${s.wins}/${s.trades}</i>`) + row("MAX DD", s => `$${s.maxDD.toFixed(2)} <i class="mut">${(s.maxDDPct ?? 0).toFixed(2)}%</i>`, s => s.maxDD ? "dn" : "") +
    row("OPEN P&L", s => `${sgn$(s.openPnl)}`, s => cls(s.openPnl)) + row("OPEN · PENDING", s => `${s.open} · ${s.pending}`) + row("EQUITY", s => usd(s.equity), s => cls(s.equity - s.startEquity)) + `</table>`; }
const bookTag = b => b === "sr" ? `<span class="tag bk sr" data-tip="${S.sr?.longs === "off" ? "S&R shorts only" : "Sweep & Reclaim book"}">S&amp;R</span>` : `<span class="tag bk lim" data-tip="Limit book (Jev plans)">LIMIT</span>`;
const journalAll = () => [...S.paper.journal.map(e => ({ ...e, book: "limit" })), ...(S.sr?.journal || [])].sort((a, b) => b.t - a.t).slice(0, 200);
function srLogHtml(full) { const r = S.sr; if (!r) return `<div class="empty">Sweep & Reclaim book not running.</div>`;
  const st = r.stats, head = `<div class="btban"><b>${srBookLabel(1)}</b> · checked after every CMC 1h close · Jev <b>${esc(r.jevMode)}</b> (${r.jevMode === "shadow" ? "logged only, the rule decides, so live = backtested rule" : "a Jev SKIP vetoes"}) <span class="info" data-tip="${esc(r.note)}">ⓘ</span></div>
    <div class="kp"><span>evaluations <b>${st.evals}</b></span><span>sweeps <b>${st.sweeps}</b></span><span>entered <b>${st.entered}</b></span><span>long-filter blocks <b>${st.longBlocked}</b></span><span>cap blocks <b>${st.capBlocked}</b></span><span>Jev calls <b>${st.jevCalls}</b></span><span>next check <b>${uk(r.nextEvalT)}</b> UK</span></div>`;
  const ev = r.evals.length ? r.evals.slice(0, full ? 72 : 24).map(e => `<div class="it"><div class="h"><span class="tag ${e.entered ? "placed" : e.sweeps ? "pending" : "skipped"}">${e.entered ? "ENTERED " + e.entered : e.sweeps ? e.sweeps + " SWEEP" + (e.sweeps > 1 ? "S" : "") : "NO SWEEP"}</span><b class="mono">1h close ${uk(e.t)} UK</b><span class="t">checked ${uk(e.at, 1)} · ${e.checked} coins${e.missing ? ` · ${e.missing} late` : ""} · ${e.open}/6 open</span></div>` +
    (e.rows.filter(x => x.result !== "no sweep").map(x => `<div class="r"><span>${logoImg(x.symbol, logo(x.symbol), "tlogo")} ${x.symbol}</span>${x.side ? side$(x.side) : ""}<span class="${x.result === "ENTERED" ? "up" : "wa"}">${esc(x.result)}</span></div>`).join("") || `<div class="why">no coin's closed bar swept a scored zone and closed back inside</div>`) + `</div>`).join("") : `<div class="empty">First evaluation runs after the next CMC 1h close (${uk(r.nextEvalT)} UK).</div>`;
  return head + ev; }
function gateChips(z) { const g = (S.coins.find(c => c.symbol === z.symbol)?.gates?.[z.id] || []).filter(x => x.k !== "score");
  return g.map(x => `<span class="gc ${x.ok === true ? "ok" : x.ok === false ? "no" : "wt"}" data-tip="${esc(x.tip)}">${x.ok === true ? "✓" : x.ok === false ? "✗" : "…"} ${esc(x.l)}</span>`).join(""); }
function sweepMarkers(c) { if (!LW.createSeriesMarkers) return; const step = TF === "1h" ? 3600 : TF === "4h" ? 14400 : 86400, have = new Set(CH.bars.keys());
  const mk = (c.sweeps || []).map(x => { const t = Math.floor(x.t / 1000 / step) * step; const taken = (S.sr?.trades || []).some(tr => tr.symbol === c.symbol && tr.side === x.side && Math.abs(tr.signalT - (x.t + 3600_000)) < 60_000);
    return have.has(t) ? { time: t, position: x.side === "short" ? "aboveBar" : "belowBar", shape: x.side === "short" ? "arrowDown" : "arrowUp", color: x.blocked ? "#f4f5f7" : x.side === "short" ? DN : UP, text: taken ? "S&R ✓" : x.blocked ? (S.sr?.longs === "off" ? "sweep (shorts only)" : "sweep (long filter)") : "sweep" } : null; }).filter(Boolean).sort((a, b) => a.time - b.time);
  const dedup = []; for (const m of mk) if (!dedup.some(d => d.time === m.time && d.position === m.position)) dedup.push(m);
  if (!CH.marks) CH.marks = LW.createSeriesMarkers(CH.series, dedup); else CH.marks.setMarkers(dedup); }
function hero() {
  const L = S.paper.score, R = S.sr?.score, now = Date.now(), cd = t => { const m = Math.max(0, Math.round((t - now) / 60000)); return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`; };
  const book = (name, s, cl, tip, extra) => `<div class="hc ${cl}" data-tip="${esc(tip)}"><small>${name}</small><div class="hv"><b class="${cls(s.pnl)}">${sgn$(s.pnl)}</b><span class="${cls(s.totalR)}">${sgR(s.totalR)}</span><span>${s.winRate == null ? "–" : Math.round(s.winRate * 100) + "%"} <i>win</i></span><span>DD <b class="${s.maxDD ? "dn" : ""}">$${s.maxDD.toFixed(2)}</b></span></div><div class="hs">${s.trades} closed · ${s.open} open${s.pending ? " · " + s.pending + " pending" : ""}${extra ? " · " + extra : ""}</div></div>`;
  const fg = S.market.fearGreed, btcLT = S.coins.find(c => c.symbol === "BTC")?.longTrend, allowed = S.coins.filter(c => c.longTrend?.ok).length, dec = S.regime?.decision;
  const ev = S.sr?.evals?.[0], live = !CH.err && (!CH.lastOk || now - CH.lastOk < 75000);
  $("#hero").innerHTML = book("LIMIT BOOK · JEV PLANS", L, "", "Resting limit orders in stop-hunt zones, planned by Jev after each 4h close.", "") +
    (R ? book(srBookLabel(1), R, "gold", S.sr.note, `Jev ${S.sr.jevMode}`) : "") +
    `<div class="hc" data-tip="${esc(`Long filter: ${S.filters?.longTrend?.note || ""} Regime test (daily bars, ${S.regime ? "26 months" : "not run"}): ${dec?.label || "–"}`)}"><small>REGIME</small><div class="hv"><b class="${fg?.value < 25 ? "dn" : fg?.value > 55 ? "up" : "wa"}">F&amp;G ${fg?.value ?? "–"}</b><span>${esc(fg?.label || "")}</span><span>longs <b class="${allowed ? "up" : "dn"}">${allowed}/${S.coins.length}</b> allowed</span></div><div class="hs">BTC ${btcLT ? (btcLT.ok ? "above" : "below") : "–"} 4h EMA20 · ${S.sr?.longs === "off" ? "S&amp;R shorts only" : "shorts first"} · ${dec?.use === "h4-ema20" ? "daily regime switch not robust → 4h filter kept" : esc(dec?.label || "")}</div></div>` +
    `<div class="hc" data-tip="S&R checks every coin after each CMC 1h close (CMC publishes the bar ~2 min later); the Limit book's Jev round runs after each 4h UTC close."><small>LIVE · NEXT</small><div class="hv"><span class="lvd ${live ? "ok" : "no"}"><i></i>${live ? "live" : "stale"}</span><span>S&amp;R check <b>${cd(S.sr?.nextEvalT || now)}</b></span><span>Jev round <b>${cd(S.nextPlanT || now)}</b></span></div><div class="hs">${ev ? `last 1h check ${uk(ev.at)} UK: ${ev.checked} coins · ${ev.sweeps} sweep${ev.sweeps === 1 ? "" : "s"} · ${ev.entered} entered` : "waiting for the first 1h check"}</div></div>`;
}
function ctx() { const on = MK === "ctx"; $("#mkt").hidden = on; $("#ctx").hidden = !on; document.querySelectorAll("#mtabs button").forEach(b => b.classList.toggle("on", b.dataset.mk === MK)); if (on) { $("#ctx").innerHTML = ctxHtml(false); ctxSparks(); } }
let MK = localStorage.shdMk || "pulse";
document.querySelectorAll("#mtabs button").forEach(b => b.onclick = () => { MK = b.dataset.mk; localStorage.shdMk = MK; ctx(); if (MK === "pulse") market(); });
function ctxHtml(full) { const m = S.market, pf = S.coins.map(c => ({ s: c.symbol, p: c.perf })).filter(x => x.p), per = ["24h", "7d", "30d", "90d", "365d"];
  const mv = (a, n) => (a || []).slice(0, n).map(x => `<div><span>${esc(x.symbol)} <i class="mut">#${x.rank}</i></span><b class="${cls(x.ch24h)}">${pc(x.ch24h)}</b></div>`).join("") || `<div class="mut">loading</div>`;
  const ix = (h, lab, id) => { const a = h || [], f = a[0]?.v, l = a.at(-1)?.v; return `<div class="mt"><small>${lab} · ${a.length}D</small><b>${l ?? "–"}</b>${f ? `<i class="${cls(l - f)}">${pc((l / f - 1) * 100)}</i>` : ""}<canvas class="spark" id="${id}" style="height:22px"></canvas></div>`; };
  const sfx = full ? "X" : "";
  return `<div class="ctxg"><div class="mt"><small>TRENDING ON CMC</small><div class="rows">${(m.trending || []).slice(0, full ? 10 : 6).map(x => `<div><span>${esc(x.symbol)}</span><b class="${cls(x.ch24h)}">${pc(x.ch24h)}</b></div>`).join("") || `<div class="mut">loading</div>`}</div></div>
    <div class="mt"><small>TOP-200 GAINERS 24H</small><div class="rows one">${mv(m.gainers, full ? 8 : 4)}</div></div><div class="mt"><small>TOP-200 LOSERS 24H</small><div class="rows one">${mv(m.losers, full ? 8 : 4)}</div></div>
    ${ix(m.cmc100Hist, "CMC100", "spC100" + sfx)}${ix(m.cmc20Hist, "CMC20", "spC20" + sfx)}<div class="mt"><small>FEAR &amp; GREED · ${(m.fgHist || []).length}D</small><b class="${m.fearGreed?.value < 25 ? "dn" : ""}">${m.fearGreed?.value ?? "–"}</b><i>${esc(m.fearGreed?.label || "")}</i><canvas class="spark" id="spFg2${sfx}" style="height:22px"></canvas></div>
    <div class="mt wide"><small>PRICE PERFORMANCE · CMC · TRACKED PERPS</small><table class="pf"><tr><th>COIN</th>${per.map(k => `<th>${k.toUpperCase()}</th>`).join("")}</tr>${pf.slice(0, full ? 30 : 8).map(x => `<tr><td>${coinCell(x.s)}</td>${per.map(k => `<td class="n ${cls(x.p[k])}">${x.p[k] == null ? "–" : pc(x.p[k])}</td>`).join("")}</tr>`).join("")}</table></div></div>`; }
function ctxSparks() { const m = S.market; for (const sfx of ["", "X"]) { spark("spC100" + sfx, [(m.cmc100Hist || []).map(x => x.v)], [GOLD]); spark("spC20" + sfx, [(m.cmc20Hist || []).map(x => x.v)], [CY]); spark("spFg2" + sfx, [(m.fgHist || []).map(x => x.value)], [GOLD]); } }
function plans() {
  $("#jevmeta").textContent = `${S.jev.model} · placed ${S.jev.placed} · skipped ${S.jev.skips} · rejected ${S.jev.rejected}${S.jev.lastPlanRun ? " · last " + ago(S.jev.lastPlanRun) : ""}`;
  $("#plans").innerHTML = S.plans.length ? S.plans.map(p => `<div class="it"><div class="h">${logoImg(p.symbol)}<b>${p.symbol}</b><span class="tag ${p.side}">${p.side.toUpperCase()}</span><span class="tag ${p.outcome}">${p.outcome.toUpperCase()}</span><span class="t">${uk(p.t)}</span></div>
    <div class="r">${p.final ? `<span>entry <b>${fp(p.final.entry)}</b></span><span class="dn">stop ${fp(p.final.stop)}</span><span class="up">target ${fp(p.final.target)}</span><span>${p.final.rr}R</span>` : `<span>zone ${fp(p.zone.lo)}–${fp(p.zone.hi)}</span><span>score ${p.zone.score}</span>${p.why ? `<span class="wa">${esc(p.why)}</span>` : ""}`}<span class="mut">Jev ${esc(p.jev.probs)}</span>
    <span class="info" data-tip="${esc(p.reason + (p.final?.notes?.length ? " Guardrails: " + p.final.notes.join("; ") : ""))}">ⓘ</span></div>${p.final ? riskLine(S.sizing?.risk["plan:" + p.t + ":" + p.symbol]) : ""}</div>`).join("") : `<div class="empty">Jev plans the best zones after each 4h close (UTC 00/04/08/12/16/20).</div>`;
}
function trades() {
  const T = S.paper.trades; let h = "";
  if (TAB === "backtest") { $("#trades").innerHTML = btHtml(false); btDraw(); return; }
  if (TAB === "srlog") { $("#trades").innerHTML = srLogHtml(); return; }
  if (TAB === "journal") h = journalAll().length ? journalAll().map(e => `<div class="it"><div class="h">${logoImg(e.symbol)}${bookTag(e.book)}<span class="tag ${e.type === "closed" ? "closed" : e.type === "plan" || e.type === "entered" ? "placed" : e.type === "filled" ? "open" : "skipped"}">${e.type.toUpperCase()}</span><span class="t">${uk(e.t, 1)}</span></div><div class="why" style="color:var(--fg)">${esc(e.msg)}</div></div>`).join("") : `<div class="empty">Journal is empty.</div>`;
  else {
    const all = [...T, ...(S.sr?.trades || [])], rows = TAB === "active" ? all.filter(t => t.status === "pending" || t.status === "open").sort((a, b) => (b.book === "sr") - (a.book === "sr") || b.createdAt - a.createdAt) : all.filter(t => !["pending", "open"].includes(t.status)).sort((a, b) => (b.exitT || 0) - (a.exitT || 0));
    h = rows.length ? rows.map(t => { const px = S.coins.find(c => c.symbol === t.symbol)?.quote?.price, u = t.status === "open" && px ? (t.book === "sr" ? t.pnl + (t.side === "long" ? 1 : -1) * (px - t.entry) * t.qtyOpen : (t.side === "long" ? 1 : -1) * (px - t.entry) * t.qty) : null;
      return `<div class="it"><div class="h">${logoImg(t.symbol)}<b>${t.symbol}</b>${bookTag(t.book)}<span class="tag ${t.side}">${t.side.toUpperCase()}</span><span class="tag ${t.status}">${t.status.toUpperCase()}</span>
      ${(() => { const mark = t.status === "open" && u != null ? u : t.pnl; const r = t.status !== "open" && t.r != null ? t.r : (mark != null && t.riskUsd ? mark / t.riskUsd : null); return mark == null ? "" : `<b class="${cls(mark)} mono">${sgn$(mark)}${r == null ? "" : " · " + sgR(r)} · ${sgnp(mark / (t.accountUsd || 1000) * 100)}</b>`; })()}<span class="t">${uk(t.exitT || t.fillT || t.createdAt)}</span></div>
      <div class="r"><span>entry ${fp(t.entry)}</span><span class="dn">stop ${fp(t.stop)}</span><span class="up">target ${fp(t.target)}</span><span>risk $${(+t.riskUsd).toFixed(2)}${t.riskPct ? ` (${t.riskPct}%)` : ""}</span><span>${t.rrPlan}R plan</span>${t.partial ? `<span class="up">½ off at 1R ${fp(t.partial.px)} → stop at entry</span>` : ""}${t.jev?.choice ? `<span class="mut" data-tip="${esc("Jev " + t.jev.mode + " mode: " + (t.jev.mode === "shadow" ? "logged only, the rule decides" : "a SKIP vetoes the entry"))}">Jev ${esc(t.jev.choice)} ${esc(t.jev.probs || "")}</span>` : ""}${t.exitReason ? `<span>${esc(t.exitReason)} @ ${fp(t.exitPx)}</span>` : ""}<span class="info" data-tip="${esc(t.reason + (t.notes?.length ? " Guardrails: " + t.notes.join("; ") : ""))}">ⓘ</span></div>${TAB === "active" ? riskLine(S.sizing?.risk[t.id]) : ""}</div>`; }).join("")
      : `<div class="empty">${TAB === "active" ? "No pending or open paper orders right now." : "No closed paper trades yet — the record started " + uk(S.paper.score.since) + "."}</div>`;
  }
  $("#trades").innerHTML = h;
}
function epsHtml() {
  const today = S.cmc.today || {}, sch = Object.values(S.cmc.schedule), rows = Object.entries(S.cmc.endpointsUsed).sort((a, b) => (today[b[0]]?.credits ?? 0) - (today[a[0]]?.credits ?? 0));
  const every = p => { const x = sch.find(v => v.what.startsWith(p)); return x ? (x.everyMs >= 3600_000 ? x.everyMs / 3600_000 + "h" : x.everyMs / 60_000 + "m") : ""; };
  const plan = p => sch.filter(v => v.what.startsWith(p)).reduce((s, v) => s + v.perDay, 0), ki = S.cmc.keyInfo;
  return `<div class="tbl"><table><tr><th>ENDPOINT</th><th>EVERY</th><th>CALLS</th><th>CR TODAY</th><th>PLAN/DAY</th><th>OK/FAIL</th></tr>${rows.map(([p, u]) => `<tr><td class="n" style="white-space:normal;word-break:break-all">${esc(p)}</td><td class="n gold">${every(p)}</td><td class="n">${today[p]?.calls ?? 0}</td><td class="n cy">${today[p]?.credits ?? 0}</td><td class="n">${plan(p) || "–"}</td><td class="n"><span class="up">${u.ok}</span>/<span class="${u.fail ? "dn" : "mut"}">${u.fail}</span></td></tr>`).join("")}</table></div>
      <div class="evh"><span>plan</span><b>~${S.cmc.estPerDay.toLocaleString("en-GB")} credits/day ≈ ${Math.round(S.cmc.estPerDay * 30 / 4500)}% of ${ki?.plan?.credit_limit_monthly?.toLocaleString("en-GB") ?? "450,000"}/month</b><span>month</span><b>${ki ? (ki.usage?.current_month?.credits_used ?? 0).toLocaleString("en-GB") + " used · " + (ki.usage?.current_month?.credits_left ?? 0).toLocaleString("en-GB") + " left" : "–"}</b></div>`;
}
function evidence() {
  const ev = S.cmc.evidence, d = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" }), ki = S.cmc.keyInfo;
  $("#credits").textContent = `${S.cmc.callsByDay[d] ?? 0} calls · ${S.cmc.creditsByDay[d] ?? 0} cr today`;
  if (EVT === "eps") { $("#ev").innerHTML = epsHtml(); return; }
  if (!ev.length) { $("#ev").innerHTML = `<div class="empty">No CMC request yet.</div>`; return; }
  const keep = $("#ev .evlog")?.scrollTop || 0;
  $("#ev").innerHTML = `<div class="evsum"><span>today <b>${S.cmc.creditsByDay[d] ?? 0}</b> credits</span><span>month <b>${ki ? (ki.usage?.current_month?.credits_used ?? 0).toLocaleString("en-GB") : "–"}</b> used</span><span class="mut">last ${ev.length} calls: ${ev.reduce((s, x) => s + x.credits, 0)} cr</span></div><div class="evlog">${ev.map(evRow).join("")}</div>`;
  $("#ev .evlog").scrollTop = keep;
}
document.querySelectorAll("#evtabs button").forEach(b => b.onclick = () => { EVT = b.dataset.t; document.querySelectorAll("#evtabs button").forEach(x => x.classList.toggle("on", x === b)); evidence(); });
document.querySelectorAll("#tabs button").forEach(b => b.onclick = () => { TAB = b.dataset.t; if (TAB === "backtest") loadBt(); document.querySelectorAll("#tabs button").forEach(x => x.classList.toggle("on", x === b)); trades(); });
document.querySelectorAll("#ztabs button").forEach(b => b.onclick = () => { ZT = b.dataset.z; document.querySelectorAll("#ztabs button").forEach(x => x.classList.toggle("on", x === b)); $("#zones").hidden = ZT !== "zones"; $("#scorecard").hidden = ZT !== "score"; });
// ── Evidence log (compact), zone scorecard, backtest tab and expand windows ─────────────────────────────────────────────
const evCoin = ep => { const q = (() => { try { return decodeURIComponent(ep.split("?")[1] || ""); } catch { return ep.split("?")[1] || ""; } })(); let m;
  if ((m = q.match(/(?:crypto_)?symbol=([A-Z0-9,]+)/))) return m[1];
  if ((m = q.match(/(?:crypto_id|(?:^|&)id)=([\d,]+)/))) { const ids = m[1].split(","); return ids.length === 1 ? (S.coins.find(c => String(c.id) === ids[0])?.symbol || "id " + ids[0]) : ids.length + " coins"; }
  if ((m = q.match(/exchange_slug=([\w-]+)/))) return m[1]; return "market"; };
const evPath = ep => ep.split("?")[0];
const evRow = x => `<div class="er"><span class="et">${uk(Date.parse(x.t), 1).slice(-8)}</span><span class="ee" title="${esc(x.endpoint)}">${esc(evPath(x.endpoint))}</span><span class="ec">${esc(evCoin(x.endpoint))}</span><span class="ecr">${x.credits}cr</span><span class="es ${x.status === 200 ? "up" : "dn"}">${x.status || "ERR"}</span><span class="em">${x.elapsedMs}ms</span><button class="rawbtn" data-id="${x.id}" title="Open the full JSON of this call in a window">raw</button></div>`;
const SC_INFO = "Every zone the desk flags (top 6 per coin, within 8 ATR of price, not already tracked) is logged with its score, level, a reference entry (middle of the band) and stop (0.5 ATR beyond the far edge, at least 0.4% from entry). It is then judged on real CMC hourly candles. Reached = price traded to the entry within 72h of being flagged. Swept = price traded beyond the zone's far edge. Hit = after the touch, price moved +1R (R = entry to stop) before the stop, within 24h. Broke = the stop was hit first (price broke through). Neither = 24h passed with neither. Bars are checked in order, stop before target inside a bar, and the touch bar itself cannot count as a reversal. Hit rate = hit ÷ (hit + broke + neither); zones never reached are 'unreached' and left out of the rate. Counting starts when this feature was added, plus the placed Jev plans already logged (judged on their own entry and stop). Fees are ignored here.";
const BT_INFO = "BACKTEST: a replay of the desk's rules over real CMC hourly candles, separate from the live paper record. Every 4h close the desk recomputes levels, zone bands and scores from the candles available at that time (no look-ahead), takes the best long and best short zone within 8 × 4h ATR of price, and plans them with the live guardrails: ≥1.5R after 0.05% fees per side, stop beyond the zone and ≥0.4% away, fixed $ risk per trade, 24h order expiry, cancel on a 4h close beyond the stop, 72h time stop, max 6 open / 10 pending, one per coin and side. Inputs used: CMC hourly and daily OHLCV only. Dropped (no CMC history on our plan): funding (crowding), liquidations (flush) and OI build, so the score is the structure + activity + reach parts (60 of 100 points) rescaled to 0–100 (score*) with the same ≥50 gate. Jev is replaced by one fixed rule: entry in the middle of the band, stop 0.5 ATR beyond the far edge, first target that gives ≥1.5R. Longs are only allowed when the last closed 4h close is above the 20-bar 4h EMA (shorts are not filtered). A daily close-versus-20-day-EMA filter was also tested; it blocked every long in this window, so it was not used. Our CMC plan serves only about 30 days of hourly candles, so the test covers roughly the last 3 weeks after a 10-day warm-up. The Sweep & Reclaim book is replayed with the same shared code as the live rule (src/sweep.ts): on each closed 1h bar that wicks through a scored zone and closes back inside, enter at the next bar's open; half off at 1R and stop to entry, rest to target or 72h. The table also shows the Limit book under the tighter 2.5 ATR / 6% / 12h / replace-stale settings (tried and reverted: they filled more and lost more) and two S&R variants, each split into two equal halves. The live S&R book is shorts only. Small sample: read it as a sanity check, not a forecast.";
const outTag = s => `<span class="tag oc-${s}">${({ hit: "HIT", broke: "BROKE", neither: "NEITHER", unreached: "UNREACHED", watching: "WATCHING", reached: "REACHED" })[s] || s}</span>`;
const pctOf = (x, d = 0) => x == null ? "–" : (x * 100).toFixed(d) + "%";
function scKpis(sc) { const o = sc.overall; return `<div class="kp"><span>logged <b>${o.logged}</b></span><span>judged <b>${o.judged}</b></span><span>hit rate <b class="${o.hitRate >= .5 ? "up" : o.hitRate != null ? "dn" : ""}">${pctOf(o.hitRate)}</b></span><span>broke <b>${pctOf(o.breakRate)}</b></span><span>swept <b>${pctOf(o.sweptRate)}</b></span><span>watching <b>${o.watching}</b></span><span>unreached <b>${o.unreached}</b></span></div>`; }
function scBuckets(sc) { return `<table><tr><th>SCORE</th><th>LOGGED</th><th>JUDGED</th><th>HIT</th><th>BROKE</th><th>NEITHER</th><th>HIT RATE</th></tr>${sc.buckets.map(b => `<tr><td class="n">${b.label}</td><td class="n">${b.logged}</td><td class="n">${b.judged}</td><td class="n up">${b.hit}</td><td class="n dn">${b.broke}</td><td class="n">${b.neither}</td><td class="n"><b>${pctOf(b.hitRate)}</b></td></tr>`).join("")}<tr><td class="n gold">ALL</td><td class="n">${sc.overall.logged}</td><td class="n">${sc.overall.judged}</td><td class="n up">${sc.overall.hit}</td><td class="n dn">${sc.overall.broke}</td><td class="n">${sc.overall.neither}</td><td class="n"><b>${pctOf(sc.overall.hitRate)}</b></td></tr></table>`; }
function scorecardCompact() { const sc = S.scorecard; if (!sc) return;
  $("#scorecard").innerHTML = scKpis(sc) + scBuckets(sc) + `<table><tr><th>FLAGGED</th><th>COIN</th><th>SIDE</th><th>SCORE</th><th>LEVEL</th><th>OUTCOME</th></tr>${sc.recent.slice(0, 40).map(r => `<tr><td class="n">${uk(r.t)}</td><td>${logoImg(r.symbol)}${r.symbol}</td><td><span class="tag ${r.side}">${r.side.toUpperCase()}</span></td><td class="n">${r.score}</td><td class="n">${fp(r.level)}${r.tf ? " " + r.tf : ""}</td><td>${outTag(r.status)}${r.swept ? ` <span class="mut" title="price traded beyond the zone's far edge">swept</span>` : ""}</td></tr>`).join("")}</table><div class="foot">Counting since ${sc.since ? uk(sc.since) : "–"} · real CMC hourly candles · <span class="info" data-tip="${esc(SC_INFO)}">ⓘ method</span></div>`; }
// backtest (own tab; never mixed into the live record)
let BT = null, BTat = 0, BTbusy = false;
async function loadBt(force) { if (BTbusy || (BT && !force && Date.now() - BTat < 600000)) return; BTbusy = true; try { BT = await getJSON("/api/backtest"); } catch { BT = { error: true }; } BTat = Date.now(); BTbusy = false; if (TAB === "backtest") trades(); if (MODAL.kind === "trades") fillDyn(); }
function drawEq(cv, pts, base, label, money = true) { if (!cv || !pts?.length) return; const r = cv.getBoundingClientRect(), dpr = devicePixelRatio || 1; cv.width = r.width * dpr; cv.height = r.height * dpr;
  const g = cv.getContext("2d"); g.scale(dpr, dpr); const W = r.width - 12, Hh = r.height - 8, lo = Math.min(...pts.map(p => p.eq), base * .99), hi = Math.max(...pts.map(p => p.eq), base * 1.01), t0 = pts[0].t, t1 = Math.max(t0 + 1, pts.at(-1).t);
  const X = t => 6 + (t - t0) / (t1 - t0) * W, Y = v => 4 + (hi - v) / (hi - lo) * Hh;
  g.strokeStyle = "rgba(255,255,255,.18)"; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(6, Y(base)); g.lineTo(6 + W, Y(base)); g.stroke(); g.setLineDash([]);
  g.strokeStyle = pts.at(-1).eq >= base ? G : R; g.lineWidth = 1.6; g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(X(p.t), Y(p.eq)) : g.moveTo(X(p.t), Y(p.eq))); g.stroke();
  g.fillStyle = "#f4f5f7"; g.font = "11px JetBrains Mono"; g.fillText(label, 10, 14); g.textAlign = "right"; g.fillText((money ? "$" : "") + pts.at(-1).eq.toFixed(2), r.width - 8, 14); }
function btHtml(full) {
  if (!BT) { loadBt(); return `<div class="empty">Loading backtest…</div>`; }
  if (BT.error) return `<div class="empty">No backtest has been run yet. Run <span class="mono">bun scripts/backtest.ts</span> in the project folder.</div>`;
  const s = BT.summary, k = (l, v, c = "") => `<div class="k"><small>${l}</small><b class="${c}">${v}</b></div>`, st = BT.stats;
  const head = `<div class="btban"><b>BACKTEST</b> · replay of the desk rules on real CMC hourly history · <u>not</u> the live paper record <span class="info" data-tip="${esc(BT_INFO)}">ⓘ</span></div><div class="mut btwin">Test window ${uk(BT.testFrom)} → ${uk(BT.to)} UK (${((BT.to - BT.testFrom) / 86400000).toFixed(1)} days, after a 10-day warm-up) · ${BT.coins.length} coins · $${BT.account} account, $${BT.riskUsd} risk/trade</div>`;
  const books = btBooksHtml(full) + regimeHtml(full);
  const kp = `<h4 class="bth">LIMIT BOOK · rule replay detail</h4><div class="btk">${k("TRADES", s.trades)}${k("WIN RATE", pctOf(s.winRate, 1))}${k("AVG R", (s.avgR >= 0 ? "+" : "") + s.avgR.toFixed(2) + "R", cls(s.avgR))}${k("TOTAL R", (s.totalR >= 0 ? "+" : "") + s.totalR.toFixed(1) + "R", cls(s.totalR))}${k("NET P&L", sgn$(s.pnl) + ` <i class="mut">${sgnp(s.returnPct)}</i>`, cls(s.pnl))}${k("MAX DD", "$" + s.maxDD.toFixed(2) + ` <i class="mut">${s.maxDDPct.toFixed(1)}%</i>`, "dn")}${k("PROFIT FACTOR", s.profitFactor ?? "–")}${k("LONG / SHORT R", `<span class="${cls(s.longs.totalR)}">${s.longs.totalR >= 0 ? "+" : ""}${s.longs.totalR.toFixed(1)}</span> / <span class="${cls(s.shorts.totalR)}">${s.shorts.totalR >= 0 ? "+" : ""}${s.shorts.totalR.toFixed(1)}</span>`)}</div>`;
  const pc2 = `<table><tr><th>COIN</th><th>TRADES</th><th>WINS</th><th>WIN %</th><th>AVG R</th><th>TOTAL R</th><th>P&L</th></tr>${BT.perCoin.map(p => `<tr><td>${logoImg(p.symbol)}${p.symbol}</td><td class="n">${p.trades}</td><td class="n">${p.wins}</td><td class="n">${pctOf(p.winRate)}</td><td class="n ${cls(p.avgR)}">${p.avgR.toFixed(2)}</td><td class="n ${cls(p.totalR)}">${p.totalR.toFixed(2)}</td><td class="n ${cls(p.pnl)}">${sgn$(p.pnl)}</td></tr>`).join("")}</table>`;
  if (!full) return head + books + kp + `<canvas class="bteq"></canvas>` + pc2 + `<div class="foot">${st.placed} orders placed over ${st.rounds} 4h rounds · ${s.filled} filled · ${s.expired} expired · ${s.stillOpen + s.stillPending} unresolved at the end · ${s.cancelled} cancelled</div>`;
  const inp = `<h4>Inputs</h4><div class="two"><div><b class="up">Used (real CMC data)</b><ul>${BT.inputs.used.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div><div><b class="dn">Dropped / replaced (stated, never invented)</b><ul>${BT.inputs.dropped.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div></div>`;
  const rej = Object.entries(st.rejected).map(([k2, v]) => `<li>${esc(k2)}: ${v}</li>`).join("");
  const byScore = `<h4>By score*</h4><table><tr><th>SCORE*</th><th>TRADES</th><th>WIN %</th><th>AVG R</th><th>TOTAL R</th></tr>${BT.byScore.map(b => `<tr><td class="n">${b.label}</td><td class="n">${b.trades}</td><td class="n">${pctOf(b.winRate)}</td><td class="n ${cls(b.avgR)}">${b.avgR == null ? "–" : b.avgR.toFixed(2)}</td><td class="n ${cls(b.totalR)}">${b.totalR.toFixed(2)}</td></tr>`).join("")}</table>`;
  return head + books + kp + `<canvas class="bteq big"></canvas><div class="two"><div><h4>Per coin</h4>${pc2}</div><div>${byScore}<h4>Funnel</h4><ul><li>${st.rounds} 4h rounds · ${st.zonesSeen.toLocaleString("en-GB")} zones scored · ${st.candidates} candidates passed the score* gate</li><li>${st.placed} orders placed · ${s.filled} filled · ${s.trades} closed · ${s.expired} expired · ${s.cancelled} cancelled · ${s.stillOpen + s.stillPending} unresolved at the end</li>${rej}</ul></div></div>` + inp +
    `<h4>Credits</h4><p>History fetch: ${BT.credits.historyFetch} credits once (cached in data/backtest-h1.json); ${BT.hourlyBars.BTC} hourly bars per coin.</p>` +
    `<h4>Closed trades (last ${BT.trades.length})</h4>` + sortTbl("btt", [{ k: "t", l: "EXIT", v: t => t.exitT, f: t => uk(t.exitT), c: () => "n" }, { k: "s", l: "COIN", v: t => t.symbol }, { k: "d", l: "SIDE", v: t => t.side, f: t => `<span class="tag ${t.side}">${t.side.toUpperCase()}</span>` }, { k: "sc", l: "SCORE*", v: t => t.score, c: () => "n" }, { k: "e", l: "ENTRY", v: t => t.entry, f: t => fp(t.entry), c: () => "n" }, { k: "x", l: "EXIT PX", v: t => t.exitPx, f: t => fp(t.exitPx), c: () => "n" }, { k: "r", l: "R", v: t => t.r, f: t => (t.r >= 0 ? "+" : "") + t.r.toFixed(2), c: t => "n " + cls(t.r) }, { k: "p", l: "P&L", v: t => t.pnl, f: t => sgn$(t.pnl), c: t => "n " + cls(t.pnl) }, { k: "w", l: "WHY", v: t => t.exitReason }], BT.trades, "t", -1);
}

// ── backtest: the books compared on the same cached CMC hourly window, then the daily regime test
const fR = x => x == null ? "–" : `${x.trades} · ${(x.totalR >= 0 ? "+" : "") + (+x.totalR).toFixed(1)}R · ${sgn$(x.pnl)}`;
function btBooksHtml(full) { if (!BT?.sr) return "";
  const L1 = BT.limitBefore, rows = [
    { n: "Limit book, live rules (8 ATR, 24h expiry, no replacement)", s: L1.summary || L1, h: L1.halves || L1.summary || L1 },
    { n: "Limit book, tight gates (≤2.5 ATR & ≤6%, 12h, replace stale) — tried and reverted", s: BT.summary, h: BT.halves },
    { n: "S&R, 4h EMA20 longs (previous live rule)", s: BT.sr.summary, h: BT.sr.summary },
    ...(BT.srVariants || []).map(v => ({ n: v.longs === "off" ? "S&R shorts only (live rule)" : "S&R variant: longs unfiltered", s: v.summary, h: v.summary, gold: v.longs === "off", v: v.longs !== "off" })) ];
  return `<h4 class="bth">BOOKS COMPARED · same ${((BT.to - BT.testFrom) / 86400000).toFixed(1)}-day CMC hourly window · split ${uk(BT.mid || BT.sr.mid)} UK <span class="info" data-tip="${esc("Both books replayed on the same cached real CMC hourly candles (no look-ahead), $" + BT.account + " account, $" + BT.riskUsd + " risk per trade, 0.05% fees per side. The S&R rows run src/sweep.ts, the same functions as the live S&R book. Halves split the test window at its midpoint by entry time. " + (BT.sr.rule || ""))}">ⓘ</span></h4>
  <div class="tbl"><table class="bcmp"><tr><th>RULE</th><th>TRADES</th><th>WIN %</th><th>TOTAL R</th><th>NET $</th><th>MAX DD</th><th>1ST HALF</th><th>2ND HALF</th></tr>${rows.map(r => `<tr class="${r.gold ? "gr" : r.v ? "vr" : ""}"><td class="wrap">${esc(r.n)}</td><td class="n">${r.s.trades}</td><td class="n">${pctOf(r.s.winRate, 1)}</td><td class="n ${cls(r.s.totalR)}">${(r.s.totalR >= 0 ? "+" : "") + (+r.s.totalR).toFixed(1)}R</td><td class="n ${cls(r.s.pnl)}">${sgn$(r.s.pnl)}</td><td class="n dn">$${r.s.maxDD.toFixed(0)}</td><td class="n ${cls(r.h.half1?.pnl)}">${fR(r.h.half1)}</td><td class="n ${cls(r.h.half2?.pnl)}">${fR(r.h.half2)}</td></tr>`).join("")}</table></div>
  ${full ? `<canvas class="bteq sreq big"></canvas>` : `<canvas class="bteq sreq"></canvas>`}`; }
function regimeHtml(full) { const g = S.regime; if (!g?.rows) return `<h4 class="bth">REGIME (DAILY, 26 MO)</h4><div class="mut">Not run yet: <span class="mono">bun scripts/regime.ts</span></div>`;
  const b = g.rows[0];
  return `<h4 class="bth">REGIME (DAILY BARS, ${new Date(b.from).toLocaleDateString("en-GB", { month: "short", year: "numeric" })} → ${new Date(b.to).toLocaleDateString("en-GB", { month: "short", year: "numeric" })}) · split ${new Date(b.mid).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })} <span class="info" data-tip="${esc("Daily-bar version of the S&R rule over real CMC daily OHLCV for the 18 coins, with and without a long/short regime switch read at the signal day's close. Fear & Greed history starts Jul 2025 (500 days), so that gate trades only from then. Robust = positive in both halves and better than no switch in both halves.")}">ⓘ</span></h4>
  <div class="btban ${g.decision?.use === "h4-ema20" ? "bad" : ""}"><b>Decision:</b> ${esc(g.decision?.label || "")}</div>
  <div class="tbl"><table class="bcmp"><tr><th>REGIME SWITCH</th><th>TRADES</th><th>WIN %</th><th>TOTAL R</th><th>NET $</th><th>MAX DD</th><th>1ST HALF</th><th>2ND HALF</th><th>LONGS</th><th>SHORTS</th></tr>${g.rows.map(r => `<tr><td class="wrap">${esc(r.label)}</td><td class="n">${r.trades}</td><td class="n">${pctOf(r.winRate, 1)}</td><td class="n ${cls(r.totalR)}">${(r.totalR >= 0 ? "+" : "") + r.totalR.toFixed(1)}R</td><td class="n ${cls(r.pnl)}">${sgn$(r.pnl)}</td><td class="n dn">$${r.maxDD.toFixed(0)}</td><td class="n ${cls(r.half1.pnl)}">${fR(r.half1)}</td><td class="n ${cls(r.half2.pnl)}">${fR(r.half2)}</td><td class="n ${cls(r.longs.pnl)}">${sgn$(r.longs.pnl)}</td><td class="n ${cls(r.shorts.pnl)}">${sgn$(r.shorts.pnl)}</td></tr>`).join("")}</table></div>`; }
function btDraw() { if (BT?.curve) document.querySelectorAll("canvas.bteq:not(.sreq)").forEach(cv => drawEq(cv, BT.curve, BT.account, "LIMIT backtest equity $ · start $" + BT.account)); if (BT?.sr?.curve) document.querySelectorAll("canvas.sreq").forEach(cv => drawEq(cv, BT.sr.curve, BT.account, "SWEEP & RECLAIM backtest equity $ · start $" + BT.account)); }

// ── expand windows
const MODAL = { kind: null, sort: {}, moved: [], prev: null, raw: null };
function sortTbl(id, cols, rows, defK, defD = -1) {
  const st = (MODAL.sort[id] ??= { k: defK, d: defD }), col = cols.find(c => c.k === st.k) || cols[0];
  const sorted = [...rows].sort((a, b) => { const x = col.v(a), y = col.v(b); return st.d * (typeof x === "string" || typeof y === "string" ? String(x ?? "").localeCompare(String(y ?? "")) : (x ?? -Infinity) - (y ?? -Infinity)); });
  return `<div class="xtw"><table class="xt" data-id="${id}"><thead><tr>${cols.map(c => `<th data-k="${c.k}" class="${c.k === st.k ? "srt" : ""}">${c.l}${c.k === st.k ? (st.d > 0 ? " ▲" : " ▼") : ""}</th>`).join("")}</tr></thead><tbody>${sorted.map(r => `<tr>${cols.map(c => `<td class="${c.c ? c.c(r) : ""}">${c.f ? c.f(r) : esc(c.v(r) ?? "")}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${cols.length}" class="empty">Nothing yet.</td></tr>`}</tbody></table></div>`;
}
const infoOf = sel => document.querySelector(sel + " .info[data-tip]")?.dataset.tip || "";
const coinCell = s => `${logoImg(s)}${s}`;
const zoneRows = () => S.coins.flatMap(c => c.zones.map(z => ({ ...z, logo: c.logo, price: c.quote?.price })));
const side$ = s => `<span class="tag ${s}">${s.toUpperCase()}</span>`;
const riskOf = t => S.sizing?.risk[t.id];
const tradeCols = (extra = []) => [{ k: "t", l: "TIME", v: t => t.exitT || t.fillT || t.createdAt, f: t => uk(t.exitT || t.fillT || t.createdAt), c: () => "n" }, { k: "bk", l: "BOOK", v: t => t.book || "limit", f: t => bookTag(t.book) }, { k: "s", l: "COIN", v: t => t.symbol, f: t => coinCell(t.symbol) }, { k: "d", l: "SIDE", v: t => t.side, f: t => side$(t.side) }, { k: "st", l: "STATUS", v: t => t.status, f: t => `<span class="tag ${t.status}">${t.status.toUpperCase()}</span>` },
  { k: "e", l: "ENTRY", v: t => t.entry, f: t => fp(t.entry), c: () => "n" }, { k: "sp", l: "STOP", v: t => t.stop, f: t => fp(t.stop), c: () => "n dn" }, { k: "tg", l: "TARGET", v: t => t.target, f: t => fp(t.target), c: () => "n up" }, ...extra];
const pnlCols = [{ k: "pn", l: "P&L", v: t => t.pnl, f: t => t.pnl == null ? "–" : sgn$(t.pnl), c: t => "n " + cls(t.pnl) }, { k: "r", l: "R", v: t => t.r, f: t => t.r == null ? "–" : (t.r >= 0 ? "+" : "") + t.r, c: t => "n " + cls(t.r) }, { k: "ac", l: "% ACCT", v: t => t.pnl == null ? null : t.pnl / (t.accountUsd || 1000), f: t => t.pnl == null ? "–" : sgnp(t.pnl / (t.accountUsd || 1000) * 100), c: t => "n " + cls(t.pnl) }, { k: "xr", l: "EXIT", v: t => t.exitReason, f: t => esc((t.exitReason || "") + (t.exitPx ? " @ " + fp(t.exitPx) : "")) }];
const riskCols = [{ k: "no", l: "SIZE", v: t => riskOf(t)?.notional, f: t => usd(riskOf(t)?.notional, 0), c: () => "n" }, { k: "q", l: "QTY", v: t => t.qty, f: t => fq(t.qty), c: () => "n" }, { k: "mg", l: "MARGIN", v: t => riskOf(t)?.margin, f: t => usd(riskOf(t)?.margin), c: () => "n" }, { k: "lq", l: "LIQ", v: t => riskOf(t)?.liq, f: t => fp(riskOf(t)?.liq), c: () => "n" }, { k: "sl", l: "STOP→LIQ", v: t => riskOf(t)?.stopToLiqPct, f: t => (riskOf(t)?.stopToLiqPct ?? 0).toFixed(2) + "%", c: () => "n" }, { k: "ms", l: "MAX SAFE", v: t => riskOf(t)?.maxSafe, f: t => { const r = riskOf(t); return r ? `<span class="${r.safe ? "safe" : "unsafe"}">${r.safe ? "✓" : "✗"} ${r.maxSafe}x</span>` : "–"; }, c: () => "n" }];
const XDEF = {
  chart: () => ({ title: `${SEL} chart`, expl: infoOf("#chartPn"), cls: "mchart", adopt: ["#chartPn .cbody", ["#chartPn .ctools", ".mact"]], on: () => lwFont(13), off: () => lwFont(11) }),
  zones: () => ZT === "score" ? ({ title: "Zone scorecard", expl: SC_INFO, cls: "mxl", html: () => { const sc = S.scorecard; return scKpis(sc) + `<h4>By score bucket</h4>` + scBuckets(sc) + `<h4>Recent flagged zones</h4>` + sortTbl("sc", [{ k: "t", l: "FLAGGED", v: r => r.t, f: r => uk(r.t), c: () => "n" }, { k: "s", l: "COIN", v: r => r.symbol, f: r => coinCell(r.symbol) }, { k: "d", l: "SIDE", v: r => r.side, f: r => side$(r.side) }, { k: "sc", l: "SCORE", v: r => r.score, c: () => "n" }, { k: "l", l: "LEVEL", v: r => r.level, f: r => fp(r.level) + (r.tf ? " " + r.tf : ""), c: () => "n" }, { k: "z", l: "BAND", v: r => r.lo, f: r => fp(r.lo) + " – " + fp(r.hi), c: () => "n" }, { k: "e", l: "ENTRY", v: r => r.entry, f: r => fp(r.entry), c: () => "n" }, { k: "sp", l: "STOP", v: r => r.stop, f: r => fp(r.stop), c: () => "n dn" }, { k: "o", l: "OUTCOME", v: r => r.status, f: r => outTag(r.status) }, { k: "sw", l: "SWEPT", v: r => r.swept ? 1 : 0, f: r => r.touchT == null ? "–" : r.swept ? "yes" : "no" }, { k: "rs", l: "RESOLVED", v: r => r.resolvedT ?? 0, f: r => r.resolvedT ? uk(r.resolvedT) : "–", c: () => "n" }, { k: "src", l: "SOURCE", v: r => r.src, f: r => r.src === "jev-plan" ? "Jev plan log" : "live" }], sc.recent, "t", -1); } })
    : ({ title: "Stop-hunt zones · all coins", expl: infoOf("#zonesPn"), cls: "mxl", html: () => sortTbl("zn", [{ k: "s", l: "COIN", v: z => z.symbol, f: z => coinCell(z.symbol) }, { k: "d", l: "SIDE", v: z => z.side, f: z => side$(z.side) }, { k: "z", l: "ZONE", v: z => z.lo, f: z => fp(z.lo) + " – " + fp(z.hi), c: () => "n" }, { k: "lv", l: "LEVEL", v: z => z.level.price, f: z => `${fp(z.level.price)} ${z.level.tf} ×${z.level.touches}`, c: () => "n" }, { k: "di", l: "DIST ATR", v: z => z.distAtr, c: () => "n" }, { k: "sc", l: "SCORE", v: z => z.score, f: z => `<span class="bar" style="width:${z.score * 0.6}px"></span>${z.score}`, c: () => "n" },
        ...["structure", "activity", "reach", "crowding", "flush", "oiBuild"].map(p => ({ k: p, l: p.toUpperCase().replace("OIBUILD", "OI BUILD"), v: z => z.parts[p], c: () => "n" })), { k: "h", l: "HRS IN BAND", v: z => z.hoursIn, c: () => "n" }, { k: "g", l: "GATES", v: z => (S.coins.find(c => c.symbol === z.symbol)?.gates?.[z.id] || []).filter(x => x.ok === false).length, f: z => gateChips(z), c: () => "gch" }, { k: "w", l: "WHY", v: z => z.why, c: () => "wrap" }], zoneRows(), "sc", -1) }),
  market: () => ({ title: "Market pulse · CMC", expl: infoOf("#mktPn"), adopt: ["#mkt"], html: () => { const m = S.market; return (m.fgHist?.length ? `<h4>Fear & Greed, last ${m.fgHist.length} days</h4>` + sortTbl("fg", [{ k: "t", l: "DATE", v: x => x.t, f: x => new Date(x.t).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" }), c: () => "n" }, { k: "v", l: "VALUE", v: x => x.value, c: () => "n" }, { k: "l", l: "CLASS", v: x => x.label }], m.fgHist, "t", -1) : "") + (m.globalHist?.length ? `<h4>Total market cap, last ${m.globalHist.length} days</h4>` + sortTbl("gh", [{ k: "t", l: "DATE", v: x => x.t, f: x => new Date(x.t).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" }), c: () => "n" }, { k: "m", l: "TOTAL MCAP", v: x => x.mcap, f: x => fu(x.mcap), c: () => "n" }], m.globalHist, "t", -1) : "") + (m.liqEx?.length ? `<h4>Liquidations and open interest by exchange (24h)</h4>` + sortTbl("lx", [{ k: "n", l: "EXCHANGE", v: e => e.name }, { k: "l", l: "LONGS LIQ", v: e => e.l24h, f: e => fu(e.l24h), c: () => "n dn" }, { k: "s", l: "SHORTS LIQ", v: e => e.s24h, f: e => fu(e.s24h), c: () => "n up" }], m.liqEx, "l", -1) : ""); } }),
  sizing: () => ({ title: "Sizing · futures (paper)", expl: infoOf("#szPn"), adopt: ["#sz", "#szSum"], html: () => `<h4>Pending and open trades at the chosen leverage</h4>` + sortTbl("szt", tradeCols(riskCols), S.paper.trades.filter(t => t.status === "pending" || t.status === "open"), "ms", 1) }),
  score: () => ({ title: "Books · paper", expl: infoOf("#scorePn"), adopt: ["#score", "#eq"], actions: `<span class="tabs"><button data-m="$">$</button><button data-m="%">%</button></span>`, html: () => `<h4>Closed paper trades</h4>` + sortTbl("ct", tradeCols([...pnlCols, { k: "rk", l: "RISK", v: t => t.riskUsd, f: t => "$" + (+t.riskUsd).toFixed(2), c: () => "n" }]), [...S.paper.trades, ...(S.sr?.trades || [])].filter(t => t.status === "closed"), "t", -1) }),
  plans: () => ({ title: "Jev plans", expl: infoOf("#plansPn"), html: () => sortTbl("pl", [{ k: "t", l: "TIME", v: p => p.t, f: p => uk(p.t), c: () => "n" }, { k: "s", l: "COIN", v: p => p.symbol, f: p => coinCell(p.symbol) }, { k: "d", l: "SIDE", v: p => p.side, f: p => side$(p.side) }, { k: "o", l: "OUTCOME", v: p => p.outcome, f: p => `<span class="tag ${p.outcome}">${p.outcome.toUpperCase()}</span>` }, { k: "z", l: "ZONE", v: p => p.zone.lo, f: p => fp(p.zone.lo) + " – " + fp(p.zone.hi), c: () => "n" }, { k: "sc", l: "SCORE", v: p => p.zone.score, c: () => "n" }, { k: "e", l: "ENTRY", v: p => p.final?.entry, f: p => p.final ? fp(p.final.entry) : "–", c: () => "n" }, { k: "sp", l: "STOP", v: p => p.final?.stop, f: p => p.final ? fp(p.final.stop) : "–", c: () => "n dn" }, { k: "tg", l: "TARGET", v: p => p.final?.target, f: p => p.final ? fp(p.final.target) : "–", c: () => "n up" }, { k: "rr", l: "R", v: p => p.final?.rr, f: p => p.final ? p.final.rr + "R" : "–", c: () => "n" },
      { k: "ms", l: "MAX SAFE", v: p => S.sizing?.risk["plan:" + p.t + ":" + p.symbol]?.maxSafe, f: p => { const r = S.sizing?.risk["plan:" + p.t + ":" + p.symbol]; return r ? `<span class="${r.safe ? "safe" : "unsafe"}">${r.safe ? "✓" : "✗"} ${r.maxSafe}x</span>` : "–"; }, c: () => "n" }, { k: "j", l: "JEV", v: p => p.jev.probs }, { k: "w", l: "WHY", v: p => (p.why || "") + " " + p.reason + (p.final?.notes?.length ? " Guardrails: " + p.final.notes.join("; ") : ""), c: () => "wrap" }], S.plans, "t", -1) }),
  trades: () => TAB === "backtest" ? ({ title: "Backtest · replay of the desk rules on real CMC history", expl: BT_INFO, cls: "mwide", html: () => btHtml(true), after: btDraw })
    : TAB === "journal" ? ({ title: "Journal", expl: "Every plan, skip, rejection, fill, close and setting change the paper desk records (data/journal.jsonl).", html: () => sortTbl("jn", [{ k: "t", l: "TIME", v: e => e.t, f: e => uk(e.t, 1), c: () => "n" }, { k: "bk", l: "BOOK", v: e => e.book || "limit", f: e => bookTag(e.book) }, { k: "ty", l: "TYPE", v: e => e.type, f: e => `<span class="tag ${e.type === "closed" ? "closed" : e.type === "plan" ? "placed" : e.type === "filled" ? "open" : "skipped"}">${e.type.toUpperCase()}</span>` }, { k: "s", l: "COIN", v: e => e.symbol || "", f: e => e.symbol ? coinCell(e.symbol) : "" }, { k: "m", l: "EVENT", v: e => e.msg, c: () => "wrap" } ], journalAll(), "t", -1) })
    : ({ title: TAB === "closed" ? "Closed paper trades" : "Pending and open paper trades", expl: "Paper trades only: no exchange orders exist in this codebase. Size, margin, liquidation and max safe leverage use the leverage chosen in the sizing panel.", html: () => TAB === "closed" ? sortTbl("tc", tradeCols(pnlCols), [...S.paper.trades, ...(S.sr?.trades || [])].filter(t => !["pending", "open"].includes(t.status)), "t", -1) : sortTbl("ta", tradeCols([...riskCols, { k: "rr", l: "PLAN R", v: t => t.rrPlan, c: () => "n" }, { k: "w", l: "WHY", v: t => t.reason, c: () => "wrap" }]), [...S.paper.trades, ...(S.sr?.trades || [])].filter(t => t.status === "pending" || t.status === "open"), "t", -1) }),
  evidence: () => ({ title: "API evidence · CoinMarketAPI calls", expl: infoOf("#evPn"), cls: "mwide", html: () => { const ev = S.cmc.evidence, d = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
      return `<p class="mkp">Today: <b>${S.cmc.callsByDay[d] ?? 0}</b> calls · <b>${S.cmc.creditsByDay[d] ?? 0}</b> credits · last ${ev.length} calls used <b>${ev.reduce((s, x) => s + x.credits, 0)}</b> credits. “raw” opens the complete JSON of a call (kept for the most recent 40 calls since the last restart).</p>` +
        sortTbl("ev", [{ k: "t", l: "TIME", v: x => Date.parse(x.t), f: x => uk(Date.parse(x.t), 1), c: () => "n" }, { k: "e", l: "ENDPOINT", v: x => x.endpoint, f: x => esc((() => { try { return decodeURIComponent(x.endpoint); } catch { return x.endpoint; } })()), c: () => "n wrap brk" }, { k: "c", l: "COIN", v: x => evCoin(x.endpoint) }, { k: "cr", l: "CREDITS", v: x => x.credits, c: () => "n" }, { k: "s", l: "STATUS", v: x => x.status, f: x => `<span class="${x.status === 200 ? "up" : "dn"}">${x.status || "ERR"}</span>`, c: () => "n" }, { k: "m", l: "LATENCY", v: x => x.elapsedMs, f: x => x.elapsedMs + " ms", c: () => "n" }, { k: "b", l: "SIZE", v: x => x.bytes, f: x => (x.bytes / 1024).toFixed(1) + " KB", c: () => "n" }, { k: "r", l: "", v: x => x.id, f: x => `<button class="rawbtn" data-id="${x.id}">raw</button>` }], ev, "t", -1) + `<h4>Endpoints</h4>` + epsHtml(); } }),
  raw: () => ({ title: "Raw CMC response", expl: MODAL.raw ? `${MODAL.raw.full ? "Complete response body as returned by CMC" : "Trimmed copy only: the full body is kept for the most recent 40 calls since the last restart"} · GET ${MODAL.raw.endpoint} · ${uk(Date.parse(MODAL.raw.t), 1)} UK · HTTP ${MODAL.raw.status} · ${MODAL.raw.credits} credit(s) · ${MODAL.raw.elapsedMs} ms · ${(MODAL.raw.bytes / 1024).toFixed(1)} KB` : "", cls: "mwide", actions: MODAL.prev ? `<button class="tbtn" data-back="1">← back</button>` : "", html: () => MODAL.raw ? `<pre class="rawpre">${esc(MODAL.raw.json)}</pre>` : `<div class="empty">Loading…</div>` }),
};
function lwFont(n) { try { CH.chart?.applyOptions({ layout: { fontSize: n } }); CH.liq?.applyOptions({ layout: { fontSize: n } }); } catch {} }
function adopt(node, host) { if (!node) return; MODAL.moved.push({ node, parent: node.parentNode, next: node.nextSibling }); host.appendChild(node); }
function closeX() {
  if (!MODAL.kind) return; const d = XDEF[MODAL.kind]?.(); d?.off?.();
  for (const m of MODAL.moved.reverse()) m.parent.insertBefore(m.node, m.next); MODAL.moved = [];
  $("#modal").classList.remove("on"); $("#mwin").innerHTML = ""; MODAL.kind = null; MODAL.prev = null; document.body.classList.remove("modal-open");
  S && render();
}
function openX(kind) {
  if (MODAL.kind) { const old = MODAL.kind; const d0 = XDEF[old]?.(); d0?.off?.(); for (const m of MODAL.moved.reverse()) m.parent.insertBefore(m.node, m.next); MODAL.moved = []; }
  MODAL.kind = kind; const d = XDEF[kind](); $("#mwin").className = "mwin " + (d.cls || "");
  $("#mwin").innerHTML = `<div class="mhead"><b>${esc(d.title)}</b><span class="mact">${d.actions || ""}</span><button class="mclose" aria-label="Close" title="Close (Esc)">✕</button></div>${d.expl ? `<div class="mexp"><span class="mi">ⓘ</span> ${esc(d.expl)}</div>` : ""}<div class="mbody"><div class="madopt"></div><div class="mdyn"></div></div>`;
  for (const e of d.adopt || []) { const [sel, host] = Array.isArray(e) ? e : [e, ".madopt"]; adopt($(sel), $("#mwin " + host)); }
  $("#modal").classList.add("on"); document.body.classList.add("modal-open"); d.on?.();
  if (kind === "trades" && TAB === "backtest") loadBt(); fillDyn(); S && render();
}
function fillDyn() { if (!MODAL.kind || !S) return; const d = XDEF[MODAL.kind](), dyn = $("#mwin .mdyn"), b = $("#mwin .mbody"), sc = b?.scrollTop || 0; if (!dyn) return; dyn.innerHTML = d.html ? d.html() : ""; d.after?.(); if (b) b.scrollTop = sc; }
async function openRaw(id) { MODAL.prev = MODAL.kind && MODAL.kind !== "raw" ? MODAL.kind : MODAL.prev; MODAL.raw = null; openX("raw");
  try { MODAL.raw = await getJSON("/api/evidence?id=" + id); } catch { MODAL.raw = { endpoint: "(not available)", t: new Date().toISOString(), status: 0, credits: 0, elapsedMs: 0, bytes: 0, full: false, json: "This call is no longer in the server's memory." }; }
  openXKeep("raw"); }
function openXKeep(kind) { if (MODAL.kind !== kind) return; const d = XDEF[kind](); $("#mwin .mhead b").textContent = d.title; const ex = $("#mwin .mexp"); if (ex) ex.innerHTML = `<span class="mi">ⓘ</span> ${esc(d.expl)}`; else $("#mwin .mhead").insertAdjacentHTML("afterend", `<div class="mexp"><span class="mi">ⓘ</span> ${esc(d.expl)}</div>`); $("#mwin .mact").innerHTML = d.actions || ""; fillDyn(); }
XDEF.trades0 = XDEF.trades; XDEF.trades = () => TAB === "srlog" ? ({ title: "Sweep & Reclaim · 1h evaluation log", expl: S.sr?.note || "", cls: "mwide", html: () => srLogHtml(true) }) : XDEF.trades0();
XDEF.market0 = XDEF.market; XDEF.market = () => { const d = XDEF.market0(); return { ...d, html: () => `<h4>Market context · CMC</h4>${ctxHtml(true)}` + d.html(), after: () => ctxSparks() }; };
const XMAP = { chartPn: "chart", zonesPn: "zones", mktPn: "market", szPn: "sizing", scorePn: "score", plansPn: "plans", tradesPn: "trades", evPn: "evidence" };
document.querySelectorAll(".pn[id] > h3").forEach(h => { const k = XMAP[h.parentElement.id]; if (k) h.insertAdjacentHTML("beforeend", `<button class="xbtn" data-x="${k}" title="Expand into a window" aria-label="Expand">⤢</button>`); });
document.addEventListener("click", e => {
  const t = e.target;
  if (t.closest?.(".xbtn")) return openX(t.closest(".xbtn").dataset.x);
  if (t.closest?.(".mclose") || t.id === "modal") return closeX();
  if (t.closest?.(".rawbtn")) return openRaw(t.closest(".rawbtn").dataset.id);
  if (t.closest?.("[data-back]")) { const p = MODAL.prev; MODAL.prev = null; return p && openX(p); }
  const th = t.closest?.("#mwin th[data-k]"); if (th) { const id = th.closest("table").dataset.id, st = MODAL.sort[id]; if (st) { st.d = st.k === th.dataset.k ? -st.d : (th.dataset.k.match(/^(s|d|st|n|c|ty|o|xr|w|j|src)$/) ? 1 : -1); st.k = th.dataset.k; fillDyn(); } return; }
  const mb = t.closest?.("[data-m]"); if (mb) { EQM = mb.dataset.m; localStorage.shdEq = EQM; score(); }
});
document.addEventListener("keydown", e => { if (e.key === "Escape" && MODAL.kind) closeX(); });
const tip = $("#tip");
document.addEventListener("mouseover", e => { const t = e.target.closest?.("[data-tip]"); if (!t) { tip.style.display = "none"; return; } tip.textContent = t.dataset.tip; tip.style.display = "block"; });
document.addEventListener("mousemove", e => { if (tip.style.display === "block") { tip.style.left = Math.min(innerWidth - 400, e.clientX + 12) + "px"; tip.style.top = Math.min(innerHeight - tip.offsetHeight - 8, e.clientY + 14) + "px"; } });
setInterval(() => { $("#clock").textContent = new Date().toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" }) + " UK"; }, 1000);
let rz = 0; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => S && render(), 150); });
setInterval(liveBadge, 1000);
load();
