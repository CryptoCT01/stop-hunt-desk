// Headless-Chrome layout audit. Usage: bun scripts/clipcheck.ts [width] [height] [out.png]
// Measures every panel: bounding box vs the viewport, scrollHeight vs clientHeight,
// and flags overflow:hidden clipping that is not a designated scroller.
const W = +(process.env.W || process.argv[2] || 1512), H = +(process.env.H || process.argv[3] || 798);
const out = process.argv[4] || "";
const port = 9334;
const C = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ch = Bun.spawn([C, "--headless=new", `--remote-debugging-port=${port}`, "--user-data-dir=/tmp/shd-clip-" + Date.now(), `--window-size=${W},${H}`, "about:blank"], { stderr: "ignore", stdout: "ignore" });
let tabs: any = null;
for (let k = 0; k < 40 && !tabs; k++) { await Bun.sleep(400); try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch {} }
if (!tabs) { ch.kill(); throw new Error("headless Chrome did not start"); }
const ws = new WebSocket(tabs.find((t: any) => t.type === "page").webSocketDebuggerUrl); await new Promise(r => (ws.onopen = r));
let id = 0; const pend: any = {};
ws.onmessage = m => { const d = JSON.parse(m.data as string); if (d.id && pend[d.id]) { pend[d.id](d.result ?? d.error); delete pend[d.id]; } };
const send = (method: string, params: any = {}) => new Promise<any>(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: `http://127.0.0.1:${process.env.PORT || 3860}/` }); await Bun.sleep(7000);
const expr = `(() => {
  const iw = innerWidth, ih = innerHeight, slop = 2;
  const scrollerRe = /(^| )(list|tbl|evlog|evl|mbody|xtw)( |$)/;
  const isScroller = el => {
    const cs = getComputedStyle(el);
    const oy = cs.overflowY, ox = cs.overflowX, o = cs.overflow;
    const canY = oy === "auto" || oy === "scroll" || o === "auto" || o === "scroll";
    const canX = ox === "auto" || ox === "scroll" || o === "auto" || o === "scroll";
    return canY || canX || scrollerRe.test(el.className) || ["mkt","ctx","ev","side","zones","scorecard","liq","rail","railTrack"].includes(el.id);
  };
  const box = el => {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    const id = el.id ? "#"+el.id : (el.className && String(el.className).trim().split(/\\s+/)[0]) ? "."+String(el.className).trim().split(/\\s+/)[0] : el.tagName.toLowerCase();
    const outV = r.top < -slop || r.left < -slop || r.bottom > ih+slop || r.right > iw+slop;
    const hidY = (cs.overflowY === "hidden" || cs.overflow === "hidden") && el.scrollHeight > el.clientHeight + slop;
    const hidX = (cs.overflowX === "hidden" || cs.overflow === "hidden") && el.scrollWidth > el.clientWidth + slop;
    return { id, x: +r.left.toFixed(1), y: +r.top.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1),
      bottom: +r.bottom.toFixed(1), right: +r.right.toFixed(1),
      sh: el.scrollHeight, ch: el.clientHeight, sw: el.scrollWidth, cw: el.clientWidth,
      outOfView: outV, hiddenClipY: hidY, hiddenClipX: hidX, scroller: isScroller(el),
      font: parseFloat(cs.fontSize) };
  };
  const panels = [...document.querySelectorAll(".pn, #hero, #strip, #top, #rail")].map(box);
  const issues = [];
  const doc = { sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, iw, ih };
  if (doc.sw > iw + slop) issues.push({ kind: "page-overflow-x", extra: doc.sw - iw });
  if (doc.sh > ih + slop) issues.push({ kind: "page-overflow-y", extra: doc.sh - ih });
  for (const p of panels) {
    if (p.outOfView) issues.push({ kind: "panel-outside-viewport", id: p.id, y: p.y, bottom: p.bottom, h: p.h, iw, ih });
    if (p.hiddenClipY && !p.scroller) {
      // a panel with overflow:hidden is OK if a descendant is the scroller and covers the extra
      const el = p.id.startsWith("#") ? document.querySelector(p.id) : null;
      const childScrolls = el && [...el.querySelectorAll("*")].some(c => isScroller(c) && c.scrollHeight >= el.scrollHeight - 4);
      if (!childScrolls) issues.push({ kind: "hidden-clip-y", id: p.id, sh: p.sh, ch: p.ch });
    }
    if (p.hiddenClipX && !p.scroller) issues.push({ kind: "hidden-clip-x", id: p.id, sw: p.sw, cw: p.cw });
    if (p.font && p.font < 11 && p.id) issues.push({ kind: "font-lt-11", id: p.id, font: p.font });
  }
  const plans = document.querySelector("#plansPn");
  const plansBox = plans && box(plans);
  const firstPlan = document.querySelector("#plans .it, #plans .empty");
  const fp = firstPlan && firstPlan.getBoundingClientRect();
  const jev = {
    panel: plansBox,
    headingVisible: !!(document.querySelector("#plansPn > h3") && box(document.querySelector("#plansPn > h3")).y >= 0 && box(document.querySelector("#plansPn > h3")).bottom <= ih + slop),
    firstItemVisible: !!(fp && fp.top >= 0 && fp.top < ih && fp.height > 8),
    height: plansBox && plansBox.h
  };
  if (!jev.headingVisible) issues.push({ kind: "jev-heading-clipped" });
  if (plansBox && plansBox.h < 80) issues.push({ kind: "jev-too-short", h: plansBox.h });
  if (fp && (fp.top > ih || fp.bottom < 0)) issues.push({ kind: "jev-item-outside" });
  const books = document.querySelector("#scorePn") && box(document.querySelector("#scorePn"));
  const small = [...document.querySelectorAll("body *")].filter(e => e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).slice(0, 8).map(e => ({ tag: e.tagName, id: e.id, font: parseFloat(getComputedStyle(e).fontSize), text: e.textContent.trim().slice(0, 40) }));
  return { iw, ih, doc, books, jev, panels, issues, smallFonts: small.length, smallSamples: small };
})()`;
const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: false });
if (r?.exceptionDetails) { console.error("eval error", JSON.stringify(r.exceptionDetails).slice(0, 500)); ch.kill(); process.exit(2); }
const report = r?.result?.value;
console.log(JSON.stringify({ size: W + "x" + H, ...report, panels: report.panels }, null, 2));
if (out) {
  const s = await send("Page.captureScreenshot", { format: "png" });
  const { mkdirSync } = await import("fs");
  mkdirSync(out.split("/").slice(0, -1).join("/") || ".", { recursive: true });
  await Bun.write(out, Buffer.from(s.data, "base64"));
  console.error("shot", out);
}
ws.close(); ch.kill();
process.exit(report.issues?.length ? 1 : 0);
