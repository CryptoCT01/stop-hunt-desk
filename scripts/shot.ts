// Headless-Chrome screenshot of the running desk (read-only). Usage: bun scripts/shot.ts [out.png] [width] [height] [js-to-run-before-capture]
const out = process.argv[2] || "shots/desk.png", W = +(process.argv[3] || 1720), H = +(process.argv[4] || 1000), port = 9333;
const C = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ch = Bun.spawn([C, "--headless=new", `--remote-debugging-port=${port}`, "--user-data-dir=/tmp/shd-shot-" + Date.now(), `--window-size=${W},${H}`, "about:blank"], { stderr: "ignore", stdout: "ignore" });
let tabs: any = null;
for (let k = 0; k < 40 && !tabs; k++) { await Bun.sleep(500); try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch {} }
if (!tabs) { ch.kill(); throw new Error("headless Chrome did not start"); }
const ws = new WebSocket(tabs.find((t: any) => t.type === "page").webSocketDebuggerUrl); await new Promise(r => (ws.onopen = r));
let id = 0; const pend: any = {}, logs: string[] = [];
ws.onmessage = m => { const d = JSON.parse(m.data as string); if (d.id && pend[d.id]) { pend[d.id](d.result ?? d.error); delete pend[d.id]; } if (d.method === "Runtime.exceptionThrown") logs.push(JSON.stringify(d.params.exceptionDetails).slice(0, 300)); };
const send = (method: string, params: any = {}) => new Promise<any>(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: `http://127.0.0.1:${process.env.PORT || 3860}/` }); await Bun.sleep(6000);
if (process.argv[5]) { const r = await send("Runtime.evaluate", { expression: process.argv[5], awaitPromise: true, returnByValue: true }); if (r?.exceptionDetails) logs.push("eval: " + JSON.stringify(r.exceptionDetails).slice(0, 300)); else console.log("eval", JSON.stringify(r?.result?.value)); await Bun.sleep(800); }
const s = await send("Page.captureScreenshot", { format: "png" });
const { mkdirSync } = await import("fs"); mkdirSync(out.split("/").slice(0, -1).join("/") || ".", { recursive: true });
await Bun.write(out, Buffer.from(s.data, "base64"));
const fit = await send("Runtime.evaluate", { expression: "JSON.stringify({sw:document.documentElement.scrollWidth,sh:document.documentElement.scrollHeight,small:[...document.querySelectorAll('body *')].filter(e=>e.childNodes.length&&[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim())&&parseFloat(getComputedStyle(e).fontSize)<11).length})", returnByValue: true });
console.log("shot", out, fit?.result?.value, logs.length ? "errors: " + logs.join(" | ") : "no page errors");
ws.close(); ch.kill(); process.exit(0);
