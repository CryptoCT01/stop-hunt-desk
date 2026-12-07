// Extra unit tests for stop-hunt zone maths and the liquidation-hour strip
// (CMC publishes rolling 1h/4h/24h totals, not a history or liquidation prices).
import { describe, expect, test } from "bun:test";
import { liqBars, liqCoverage, recordLiqHour, type LiqHour } from "../src/liqstrip";
import { scoreZones, zoneBand } from "../src/zones";
import type { Level } from "../src/types";

const H = 3600_000;
const lvl = (price: number, kind: Level["kind"], extra: Partial<Level> = {}): Level => ({
  price, kind, touches: 2, tf: "4h", strength: 2, lastT: 0,
  wickLo: price - 1, wickHi: price + 1, body: kind === "support" ? price + 0.6 : price - 0.6, ...extra,
});

describe("zone band maths", () => {
  test("support band runs from the lowest wick to the body edge, then caps at 1.5 ATR", () => {
    const wide = zoneBand(lvl(100, "support", { wickLo: 90, body: 101 }), 2);
    expect(wide.hi - wide.lo).toBeCloseTo(3); // maxW = a4 * 1.5
    expect(wide.hi).toBe(101);
    const tight = zoneBand(lvl(100, "support", { wickLo: 99.9, body: 100.05 }), 2);
    expect(tight.hi - tight.lo).toBeCloseTo(0.3); // minW = a4 * 0.15
  });

  test("resistance band is the mirror: body edge up to the highest wick, same ATR cap", () => {
    const wide = zoneBand(lvl(200, "resistance", { wickHi: 220, body: 199 }), 2);
    expect(wide.hi - wide.lo).toBeCloseTo(3);
    expect(wide.lo).toBe(199);
  });
});

describe("zone score and overlap", () => {
  const ctx = { funding: 0.0001, oiUsd: 1e9, oiChg4h: 2, liq: { l1h: 0, s1h: 0, l4h: 80, s4h: 20, l24h: 0, s24h: 0, updated: "" }, hoursIn: () => 8 };

  test("overlapping same-side bands keep only the higher-scoring zone", () => {
    const levels = [
      lvl(95, "support", { strength: 4, touches: 4, wickLo: 94, body: 95.5 }),
      lvl(95.2, "support", { strength: 1, touches: 1, wickLo: 94.2, body: 95.6 }),
    ];
    const zs = scoreZones("BTC", 100, 2, levels, ctx).filter(z => z.side === "long");
    expect(zs).toHaveLength(1);
    expect(zs[0].level.strength).toBe(4);
  });

  test("a support above price and a resistance below price are not emitted", () => {
    const zs = scoreZones("BTC", 100, 2, [lvl(105, "support"), lvl(95, "resistance")], ctx);
    expect(zs).toEqual([]);
  });

  test("parts always sum to the integer score and stay inside their weights", () => {
    const z = scoreZones("BTC", 100, 2, [lvl(95, "support"), lvl(105, "resistance")], ctx)[0];
    const sum = Object.values(z.parts).reduce((s, x) => s + x, 0);
    expect(z.score).toBe(Math.round(sum));
    expect(z.parts.structure).toBeLessThanOrEqual(25);
    expect(z.parts.activity).toBeLessThanOrEqual(15);
    expect(z.parts.reach).toBeLessThanOrEqual(20);
    expect(z.parts.crowding).toBeLessThanOrEqual(15);
    expect(z.parts.flush).toBeLessThanOrEqual(15);
    expect(z.parts.oiBuild).toBeLessThanOrEqual(10);
  });
});

describe("liquidation hour strip", () => {
  const t0 = Date.UTC(2026, 11, 4, 6); // 06:00 UTC, an hour start

  test("rejects mid-hour readings and negative totals; closer-to-close reading wins", () => {
    let hr: LiqHour[] = [];
    hr = recordLiqHour(hr, t0 + H - 30_000, 100, 50);
    expect(hr).toHaveLength(1);
    expect(hr[0]).toMatchObject({ t: t0, l: 100, s: 50 });
    hr = recordLiqHour(hr, t0 + H / 2, 9, 9);
    expect(hr).toHaveLength(1);
    hr = recordLiqHour(hr, t0 + H + 10_000, 120, 60);
    expect(hr[0]).toEqual({ t: t0, l: 120, s: 60, d: 10_000 });
    hr = recordLiqHour(hr, t0 + H - 5_000, -1, 10);
    expect(hr[0].l).toBe(120);
  });

  test("liqBars sums hours into 4h bins and marks a bar full only when every hour is present", () => {
    let hr: LiqHour[] = [];
    hr = recordLiqHour(hr, t0 + H, 10, 1);
    hr = recordLiqHour(hr, t0 + 2 * H, 20, 2);
    hr = recordLiqHour(hr, t0 + 3 * H, 30, 3);
    hr = recordLiqHour(hr, t0 + 4 * H, 40, 4);
    const full = liqBars(hr, [t0], 4 * H);
    expect(full).toEqual([{ t: t0, l: 100, s: 10, hours: 4, full: true }]);
    const partial = liqBars(hr.slice(0, 2), [t0], 4 * H);
    expect(partial[0]).toMatchObject({ l: 30, s: 3, hours: 2, full: false });
    expect(liqBars(hr, [t0 + 8 * H], 4 * H)).toEqual([]);
  });

  test("coverage reports the first and last stored hour; missing hours stay blank", () => {
    let hr: LiqHour[] = [];
    hr = recordLiqHour(hr, t0 + H, 10, 1);
    hr = recordLiqHour(hr, t0 + 3 * H, 30, 3);
    const cov = liqCoverage(hr);
    expect(cov).toEqual({ hours: 2, from: t0, to: t0 + 2 * H });
    const bars = liqBars(hr, [t0, t0 + H, t0 + 2 * H], H);
    expect(bars.map(b => b.t)).toEqual([t0, t0 + 2 * H]);
  });
});
