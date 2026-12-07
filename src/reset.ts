// Archive the paper record (and a copy of liquidation-strip hours) then flag a fresh $1,000 start.
// Does not touch the backtest cache or the live CMC OHLCV / liquidation caches.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { ROOT } from "./env";

export const DATA = join(ROOT, "data");
export const RESET_FLAG = join(DATA, "reset-to-zero.json");

export function archiveStamp(now = Date.now()) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).formatToParts(new Date(now));
  const g = (t: string) => p.find(x => x.type === t)!.value;
  return `${g("year")}${g("month")}${g("day")}-${g("hour")}${g("minute")}${g("second")}-UK`;
}

export function archivePaper(now = Date.now()) {
  const dir = join(DATA, "archive", archiveStamp(now));
  mkdirSync(dir, { recursive: true });
  for (const name of ["state.json", "journal.jsonl", "zone-log.json", "settings.json"]) {
    const src = join(DATA, name);
    if (existsSync(src)) copyFileSync(src, join(dir, name));
  }
  const liq: Record<string, { liqHr: unknown; liqHist: unknown }> = {};
  const cacheDir = join(DATA, "cache");
  if (existsSync(cacheDir)) {
    for (const f of readdirSync(cacheDir)) {
      if (!f.endsWith(".json")) continue;
      try { const j = JSON.parse(readFileSync(join(cacheDir, f), "utf8")); liq[f.replace(/\.json$/, "")] = { liqHr: j.liqHr ?? [], liqHist: j.liqHist ?? [] }; } catch {}
    }
  }
  writeFileSync(join(dir, "liq-hours.json"), JSON.stringify(liq));
  let state: any = {}; try { state = JSON.parse(readFileSync(join(DATA, "state.json"), "utf8")); } catch {}
  let zones: any[] = []; try { zones = JSON.parse(readFileSync(join(DATA, "zone-log.json"), "utf8")); } catch {}
  const trades = state.trades ?? [];
  const manifest = {
    archivedAt: now,
    archivedAtUK: new Date(now).toLocaleString("en-GB", { timeZone: "Europe/London" }) + " UK",
    dir,
    trades: trades.length,
    open: trades.filter((t: any) => t.status === "open").length,
    pending: trades.filter((t: any) => t.status === "pending").length,
    closed: trades.filter((t: any) => t.status === "closed").length,
    launchedAt: state.launchedAt, startEquity: state.startEquity,
    zoneLog: Array.isArray(zones) ? zones.length : 0,
    plans: (state.plans ?? []).length,
    note: "Paper trades, journal, plans, scorecard zone log, and a copy of liquidation-strip hours. The backtest cache and live CMC OHLCV / liquidation caches were left in place so the strip keeps its collected hours.",
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return { dir, manifest };
}

export function writeResetFlag(archiveDir: string, now = Date.now()) {
  mkdirSync(DATA, { recursive: true });
  const flag = { launchedAt: now, archive: archiveDir, accountUsd: 1000 };
  writeFileSync(RESET_FLAG, JSON.stringify(flag, null, 2));
  return flag;
}
