// Live-update + interaction check in a fresh headless Chrome profile (no cache tricks, read-only).
// Loads the desk, zooms (mouse wheel) and pans (drag) the chart, captures a zoom shot, waits, then verifies the forming
// candle / price moved, the "last update" badge advanced and the user's zoom/pan range was kept.
// Usage: [SYM=DOGE] bun scripts/livecheck.ts [waitSeconds=200] [zoomShot=shots/zoom.png] [W=1720] [H=1000]
const wait = +(process.argv[2] || 200), zshot = process.argv[3] || "shots/zoom.png", W = +(process.argv[4] || 1720), H = +(process.argv[5] || 1000), port = 9334;
const C = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ch = Bun.spawn([C, "--headless=new", `--remote-debugging-port=${port}`, "--user-data-dir=/tmp/shd-live-" + Date.now(), `--window-size=${W},${H}`, "about:blank"], { stderr: "ignore", stdout: "ignore" });
let tabs: any = null;
for (let k = 0; k < 40 && !tabs; k++) { await Bun.sleep(500); try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch {} }
if (!tabs) { ch.kill(); throw new Error("headless Chrome did not start"); }
const ws = new WebSocket(tabs.find((t: any) => t.type === "page").webSocketDebuggerUrl); await new Promise(r => (ws.onopen = r));
let id = 0; const pend: any = {}, errs: string[] = [];
ws.onmessage = m => { const d = JSON.parse(m.data as string); if (d.id && pend[d.id]) { pend[d.id](d.result ?? d.error); delete pend[d.id]; } if (d.method === "Runtime.exceptionThrown") errs.push(JSON.stringify(d.params.exceptionDetails).slice(0, 300)); };
const send = (method: string, params: any = {}) => new Promise<any>(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x: string) => (await send("Runtime.evaluate", { expression: x, returnByValue: true, awaitPromise: true }))?.result?.value;
const shot = async (p: string) => { const s = await send("Page.captureScreenshot", { format: "png" }); await Bun.write(p, Buffer.from(s.data, "base64")); };
const probe = `JSON.stringify((()=>{const a=[...CH.bars.values()],l=a.at(-1),r=CH.chart.timeScale().getVisibleLogicalRange();return {sel:SEL,tf:TF,bars:a.length,last:l&&{t:new Date(l.time*1000).toISOString(),o:l.open,h:l.high,l:l.low,c:l.close},live:document.querySelector('#cLive').textContent,range:r&&{from:+r.from.toFixed(2),to:+r.to.toFixed(2)}}})())`;
await send("Runtime.enable"); await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: false });
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: `http://127.0.0.1:${process.env.PORT || 3860}/` }); await Bun.sleep(7000);
if (process.env.SYM) { await ev(`SEL=${JSON.stringify(process.env.SYM)};localStorage.shdSel=SEL;render();loadCandles()`); await Bun.sleep(2500); }
const A = JSON.parse(await ev(probe)); console.log("T0   ", new Date().toISOString(), JSON.stringify(A));
const box = JSON.parse(await ev(`JSON.stringify(document.querySelector('#chart').getBoundingClientRect())`));
const cx = box.x + box.width * 0.55, cy = box.y + box.height * 0.5;
for (let i = 0; i < 6; i++) { await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: cx, y: cy, deltaX: 0, deltaY: -240 }); await Bun.sleep(120); }
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cx, y: cy });
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "left", clickCount: 1 });
for (let k = 1; k <= 10; k++) { await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cx + k * 22, y: cy, button: "left", buttons: 1 }); await Bun.sleep(30); }
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx + 220, y: cy, button: "left", clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + box.width * 0.4, y: box.y + box.height * 0.45 }); // crosshair + OHLC readout
await Bun.sleep(700);
const Z = JSON.parse(await ev(probe)); console.log("ZOOM ", JSON.stringify(Z.range), Z.live);
await shot(zshot);
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
await Bun.sleep(wait * 1000);
const B = JSON.parse(await ev(probe)); console.log("T+" + wait + "s", new Date().toISOString(), JSON.stringify(B));
const moved = A.last && B.last && (A.last.t !== B.last.t || A.last.c !== B.last.c);
const kept = Z.range && B.range && Math.abs(Z.range.from - B.range.from) < 1.01 && Math.abs(Z.range.to - B.range.to) < 1.01;
console.log(JSON.stringify({ candleMoved: moved, liveBadgeAdvanced: A.live !== B.live, zoomPanKept: kept, zoomedIn: Z.range && A.range && (Z.range.to - Z.range.from) < (A.range.to - A.range.from), pageErrors: errs }));
ws.close(); ch.kill(); process.exit(0);
