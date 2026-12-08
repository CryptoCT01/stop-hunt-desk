// Coin logos for coins that have left the tracked universe (e.g. old Jev plans for ENA) must not render
// <img src="undefined"> or <img src="">, which the browser requests and which shows as a broken image.
import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, test } from "bun:test";

const ROOT = join(import.meta.dir, "..");
const src = readFileSync(join(ROOT, "public", "app.js"), "utf8");
const line = (re: RegExp) => src.split("\n").find(l => re.test(l))!;
const logoSrc = line(/^const logo = /), imgSrc = line(/^const logoImg = /);
const S = { coins: [{ symbol: "BTC", logo: "https://s2.coinmarketcap.com/static/img/coins/64x64/1.png" }] };
const { logoImg } = new Function("S", `${logoSrc}\n${imgSrc}\nreturn { logoImg };`)(S) as { logoImg: (sym: string, url?: string, cls?: string) => string };

describe("coin logo fallback", () => {
  test("a tracked coin keeps its real CMC logo", () => {
    expect(logoImg("BTC")).toBe('<img src="https://s2.coinmarketcap.com/static/img/coins/64x64/1.png" alt="">');
    expect(logoImg("BTC", S.coins[0].logo, "tlogo")).toBe('<img src="https://s2.coinmarketcap.com/static/img/coins/64x64/1.png" class="tlogo" alt="">');
  });
  test("a coin that left the universe renders no image at all", () => {
    expect(logoImg("ENA")).toBe("");
    expect(logoImg("ENA", undefined, "tlogo")).toBe("");
    expect(logoImg(undefined as any)).toBe("");
  });
  test("no template in app.js builds an <img> straight from logo(...), and the demo copy matches", () => {
    expect(src).not.toMatch(/<img src="\$\{logo\(/);
    const demo = readFileSync(join(ROOT, "docs", "demo", "app.js"), "utf8");
    expect(demo).toContain(imgSrc);
    expect(demo).not.toMatch(/<img src="\$\{logo\(/);
  });
});
