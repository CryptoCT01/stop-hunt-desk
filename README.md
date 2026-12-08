<p align="center">
  <img src="docs/logo.png" alt="Stop-Hunt Desk logo" width="180">
</p>

# Stop-Hunt Desk

[![CI](https://github.com/CryptoCT01/stop-hunt-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/CryptoCT01/stop-hunt-desk/actions/workflows/ci.yml)

**Where are the stops resting, and is anyone being forced out right now?** Stop-Hunt Desk turns real
CoinMarketCap derivatives data (perpetual open interest, funding and liquidations) plus CMC OHLCV into ranked
**stop-hunt zones** on the top perps. **Jev** writes a trade plan for each top zone, rule guardrails check it, and a
**paper-trading engine** fills, stops and scores every call on live CMC prices, with a timestamped record from launch.

It runs **two paper books side by side**, each with its own $1,000 account, trades, equity curve and stats:

- **Limit book (Jev plans):** resting limit orders at the zones, planned by Jev after every 4h close.
- **Sweep & Reclaim book (S&R):** waits for price to actually wick through a zone and close back inside on a
  closed 1h bar, then enters on the next bar. The backtest replays this rule with the *same code* as the live book.

- **Hackathon:** Build with CMC: API Hackathon, Round 2 (DoraHacks `coinmarketcap-api-202611`) · **#BuildwithCMC**
- **Track:** Markets and Trading Tools
- **Coins:** the top 18 crypto perps by real CMC open interest on Binance perpetuals, re-ranked daily (BTC, ETH, SOL, HYPE, ZEC, BNB, XRP, NEAR, DOGE, …)
- **Paper only.** The codebase has no exchange order code at all.

![Stop-Hunt Desk](docs/hero.png)

![Books · paper window](docs/books.png)

*The **Books · paper** ⤢ window on the live desk, captured 8 Dec 2026 18:33 UK. **Limit book:** net P&L +$0.00, open P&L +$0.86, 2 open · 10 pending, equity $1,000.00. **S&R shorts only:** net P&L +$46.65 (+4.67%), +4.67R (avg +1.56R), win rate 100% (3/3), max drawdown $0.00, open P&L +$9.86, 1 open · 0 pending, equity $1,046.65. The window is laid out to fit without scrolling at 1280×720, 1440×900 and 1512×982; the equity curve takes the space left between the comparison table and the closed paper trades. Open P&L moves with the live CMC price.*

**Demo video:** [Watch the 77-second walkthrough on X](https://x.com/CryptoCT01/status/2129838786687168575) · **Launch post:** [@CryptoCT01 on X](https://x.com/CryptoCT01/status/2129838786687168575)

**Live demo (snapshot):** [https://cryptoct01.github.io/stop-hunt-desk/demo/](https://cryptoct01.github.io/stop-hunt-desk/demo/) · a read-only copy of the real dashboard running on one captured snapshot of real CMC data, no key needed.

**For judges:** [60-second guide](JUDGE.md) · [What the API made possible / where it got in the way](API_FEEDBACK.md)

## Real data only

Every number on the dashboard comes straight from a CMC response, or is computed from real CMC candles
(support/resistance, ATR, trend). Nothing is simulated, estimated or modelled. For example, the desk draws
**no liquidation heatmap**: CMC publishes real liquidation *totals* per coin, not the *prices* where positions get
liquidated, so the desk doesn't invent them. See [What the API made possible / where it got in the way](#what-the-api-made-possible--where-it-got-in-the-way).

## How it works

1. **Levels (real candles).** CMC hourly OHLCV (300 bars, about 12 days) is aggregated into UTC 4h candles, and
   daily OHLCV covers 365 days. The desk takes swing pivots on 4h (±3 bars) and 1d (±2 bars) and clusters them within
   0.5 × ATR(4h) into support/resistance levels, counting touches and timeframe.
2. **Zone band (real wicks).** Each level's band is the real wick range of the pivots that formed it, from the
   extreme wick to the median candle-body edge, capped at 1.5 ATR. That is where earlier stops beyond the level were
   actually swept.
3. **Score 0–100 (real inputs only):**
   | part | weight | source |
   |---|---|---|
   | structure | 25 | level timeframe and touches (CMC OHLCV) |
   | activity | 15 | how many real CMC hourly candles traded through the band in the last 10 days |
   | reach | 20 | distance from price in ATR (0.3–4 ATR is best) |
   | crowding | 15 | open-interest-weighted **funding** across CMC perp markets (funding > 0 means longs are crowded, so supports are where their stops get hunted) |
   | flush | 15 | share of the coin's **real last-4h CMC liquidations** that hit that side |
   | OI build | 10 | real 4h change in aggregate perp open interest, from the desk's stored CMC readings (0 until a reading from 4h ago exists) |
4. **Jev plans.** After every 4h close (UTC 00/04/08/12/16/20), the best long zone and the best short zone per coin
   scoring 50 or more are sent to Jev (`typesafe/jev-1.13`, OpenRouter Decisions API) with the real OI, funding,
   top venues, OI change, liquidation totals and history, plus market context (Fear & Greed, Altcoin Season, BTC dominance, derivatives volume, CMC100, market-wide liquidations). Jev answers typed questions: TAKE/SKIP, entry (near edge, middle,
   or the old wick extreme), stop buffer beyond the zone (0.25–1 ATR), and which level is the target.
5. **Guardrails.** Stop is always beyond the zone's far edge and at least 0.4% from entry. At least 1.5R after costs
   (the target steps out to the next level if needed, otherwise the plan is rejected). Fixed **$10 risk** per trade
   (`RISK_USD`). Max 6 open and 10 pending, one per coin and side, $5k max notional. A zone is only planned if its near
   edge is within **8 × 4h ATR** of price. Orders expire after **24h** and are cancelled if a 4h candle
   closes beyond the stop before the fill. A tighter gate (2.5 ATR and 6%, 12h expiry, and replacing the farthest
   pending order with a nearer candidate) was tested and **reverted**: it filled about three times as many orders
   and lost more. It can be turned back on with the `LIMIT_*` env switches. 72h time stop. Fees are 0.05% per side.
6. **Live chart.** Closed CMC hourly bars are combined with a forming bar built from real CMC quotes every 60 s,
   so the current candle and the price line move with each refresh. The chart is TradingView Lightweight Charts
   (vendored in `public/vendor/`, no CDN): drag to pan, scroll or pinch to zoom, crosshair with an OHLC readout,
   reset button, and 1H / 4H / 1D (1D = CMC daily OHLCV plus the forming UTC day from the same live hourly bars).
   Zones are drawn as shaded wick bands, S/R as lines (solid 1d, dashed 4h), and pending/open paper trades as
   entry/stop/target lines. New or changed bars are applied with `series.update()`, so your zoom and pan position
   is kept. The page polls `/api/state` and `/api/candles` every 15 s, with time-outs and back-off after errors, and
   it refreshes straight away when the tab is shown again. The chart shows a "last update hh:mm:ss UK" badge,
   which turns red if updates stop. HTML and API responses are sent `no-store`, and asset URLs carry a build
   version. If the code changes, an open tab reloads itself.
7. **Paper engine.** Limit fills, stops and targets are checked against CMC quotes every 60 seconds and against CMC
   hourly highs and lows, so wicks between quotes count. If a stop and a target are hit in the same bar, the stop
   counts first. Every plan, skip, rejection, fill and close goes to the journal (`data/journal.jsonl`). The
   scoreboard (trades, win rate, average R, P&L, equity curve, max drawdown) counts from launch only.
8. **API evidence panel.** Shows the last real CMC request: endpoint, UK time and CMC timestamp, HTTP status,
   `credit_count`, latency, bytes and a trimmed copy of the response. It also lists the previous requests. Every
   request is logged to `data/cmc-requests.jsonl`.

## Sweep & Reclaim book (S&R)

The shared rule lives in `src/sweep.ts` and is used by both the live book (`src/desk.ts`) and the backtest.

- **Zones:** built only from candles closed by the last 4h close before the bar, so there is no look-ahead. Score\* =
  structure + activity + reach (the candle-based 60 points) rescaled to 0–100, gate ≥ 50.
- **Signal (each closed 1h bar):** **short** when the bar's high wicked above a resistance zone's far edge and the
  bar closed back below it; **long** when the low wicked below a support zone and closed back above it. Shorts are
  checked first. The live book is shorts only (`SR_LONGS=off`). Longs are taken only when `SR_LONGS=filter` (4h close above the 4h EMA20) or `SR_LONGS=on`.
- **Entry:** at market on the next bar (live: the first CMC quote after the close; backtest: the next bar's open).
- **Stop:** 0.25 × 4h ATR beyond the sweep wick, at least 0.4% from entry. **Target:** the first S/R level that gives
  ≥ 1.5R after 0.05% fees per side, else 2R.
- **Exits:** half off at +1R and the stop moves to entry; the rest runs to target or a 72h time stop. Stop is checked
  first inside a bar.
- **Sizing:** the same fixed $ risk, fees and safe-leverage checks as the Limit book. Max 6 open, one per coin and side.
- **Live default is shorts only** (`SR_LONGS=off`). That is the variant that stayed flat (not negative) in the second
  half of the hourly window and had the smallest drawdown. `SR_LONGS=filter` also takes longs when the 4h EMA20 allows;
  `SR_LONGS=on` takes longs unfiltered.
- **Jev:** asked about every S&R entry but runs in **shadow mode** by default (its TAKE/SKIP is logged, it doesn't
  change the trade). `SR_JEV_VETO=on` lets a SKIP veto the entry.
- **Live loop:** after each hour closes the desk waits (up to 12 min) for every coin's new CMC hourly bar, then
  evaluates and logs a line such as `S&R 1h close 18:00 UK: 18 coins checked · 0 sweeps · 0 entered · 0/6 open`
  (S&R LOG tab, `data/sr-journal.jsonl`). If the check is more than 20 min late it is skipped and logged, never
  back-filled.
- **Dashboard:** the top row compares both books (P&L, R, win rate, drawdown), each zone row carries gate chips
  (distance, trend, pending cap, S&R state) explaining why it is or isn't tradable, and the chart marks real
  sweep-and-reclaim bars and draws entry/stop/target and the ½-at-1R line for open S&R trades.

**Switches (env):**

| variable | default | effect |
|---|---|---|
| `SR_LONGS` | `off` | `off` = shorts only (the live default) · `filter` = longs only above the 4h EMA20 · `on` = longs unfiltered |
| `SR_JEV_VETO` | off | `on` lets a Jev SKIP block an S&R entry |
| `LIMIT_MAX_DIST_ATR` | `8` | Limit book: max near-edge distance in 4h ATR |
| `LIMIT_MAX_DIST_PCT` | `99` | Limit book: max near-edge distance as a fraction of price (`99` = no practical % cap) |
| `LIMIT_TTL_H` | `24` | Limit book: pending order expiry in hours |
| `LIMIT_REPLACE_STALE` | `off` | `on` = cancel the farthest pending limit when a nearer candidate passes the guard and the cap is full |

## CMC endpoints used

All 21 endpoints below returned HTTP 200 on the key the desk runs on (a 450k-credit/month plan, 600 calls a minute).

| Endpoint | Used for | Refresh | Credits/run |
|---|---|---|---|
| `GET /v2/cryptocurrency/quotes/latest?id=…` (all coins, one call) | live prices; moves the forming candle and price line; paper fills | **60 s** | 1 |
| `GET /v5/derivatives/liquidations/cryptocurrency/list/latest?crypto_id=…` | real long/short liquidation totals per coin (1h/4h/24h); stored every 5 min as liquidation history | **60 s** | 1 |
| `GET /v5/cryptocurrency/derivatives/market-pairs/list/latest?crypto_symbol=…&category=perpetual&limit=100` | open interest and funding per venue (outlier markets excluded), OI-weighted funding; stored as OI history for the 4h OI change | 4 min per coin | 1 |
| `GET /v2/cryptocurrency/ohlcv/historical?id=…&time_period=hourly&interval=hourly` | 1h candles (batched ids, 300 bars at first, then 30) → 4h S/R, ATR, wick bands, fills | 2 min after each hour closes | ~1 per 100 bars |
| `GET /v2/cryptocurrency/ohlcv/historical?id=…&time_period=daily&count=365` | daily S/R and trend (2 coins per call) | 6 h | ~8 |
| `GET /v5/derivatives/liquidations/quotes/latest` | market-wide liquidation totals and their 1h-window history | 5 min | 1 |
| `GET /v5/derivatives/liquidations/exchange/list/latest` | 24h liquidations by exchange | 5 min | 1 |
| `GET /v5/exchange/derivatives/list` | open interest, derivative volume and fees per derivatives exchange | 15 min | 1 |
| `GET /v5/exchange/derivatives/market-pairs/list/latest?exchange_slug=binance&category=perpetual&limit=500` | ranks the coin universe by real perp OI | daily | 2 |
| `GET /v1/global-metrics/quotes/latest` | total market cap, BTC dominance, derivatives volume (to Jev as market context) | 5 min | 1 |
| `GET /v1/global-metrics/quotes/historical?interval=1d&count=30` | 30-day market-cap sparkline | 6 h | 1 |
| `GET /v3/fear-and-greed/latest` | Fear & Greed (to Jev as market context) | 15 min | 1 |
| `GET /v3/fear-and-greed/historical?limit=30` | 30-day Fear & Greed sparkline | 6 h | 1 |
| `GET /v1/altcoin-season-index/latest` | Altcoin Season Index | 15 min | 1 |
| `GET /v3/index/cmc100-latest` | CMC100 index value and 24h change | 5 min | 1 |
| `GET /v3/index/cmc20-latest` | CMC20 index value and 24h change | 5 min | 1 |
| `GET /v1/cryptocurrency/trending/latest?limit=10` | CONTEXT tab: what's trending on CMC | 30 min | 1 |
| `GET /v1/cryptocurrency/trending/gainers-losers?time_period=24h&limit=200` (asc + desc) | CONTEXT tab: 24h gainers and losers, filtered to CMC rank ≤ 200 | 30 min | 2 |
| `GET /v2/cryptocurrency/price-performance-stats/latest?id=…&time_period=24h,7d,30d,90d,365d` | CONTEXT tab: 24h–365d performance of the 18 coins | 1 h | 1 |
| `GET /v3/index/cmc100-historical` and `/v3/index/cmc20-historical` (`count=10`, daily) | CONTEXT tab: 10-day CMC100 / CMC20 moves | 6 h | 2 |
| `GET /v1/key/info` | plan limits and credits left (header and endpoint table) | 15 min | 0 |

**Probed and not used:** `/v1/community/trending/topic` and `/v1/content/latest` return 403 on this plan.
`/v3/altcoin-season-index/latest` returned a CMC "system busy" error, so the desk uses v1.
`/v1/cryptocurrency/trending/gainers-losers` is dominated by illiquid micro-caps and tokenised stocks, so the
CONTEXT tab filters it to CMC rank ≤ 200.

Coin logos come from CMC's static image CDN (`s2.coinmarketcap.com/static/img/coins/64x64/{id}.png`).

**Credit budget:** about **11,700 credits a day** (~351k a month), which is about **78% of the 450k plan** and
leaves about 20% headroom. The CONTEXT panels add about 180 credits a day. One-off research fetches: the hourly
backtest history (~130 credits, cached) and the daily regime history (~150 credits, cached in
`data/regime-cache.json`). The plan per endpoint and the live calls and credits used today are on the dashboard
(**ENDPOINTS** tab).

![API evidence panel](docs/api-evidence.png)

### Sample request / response (real, trimmed)

```bash
curl -H "X-CMC_PRO_API_KEY: $CMC_API_KEY" \
  "https://pro-api.coinmarketcap.com/v5/derivatives/liquidations/cryptocurrency/list/latest?limit=100"
```
```json
{ "data": { "cryptocurrencies": [ { "name": "Bitcoin", "symbol": "BTC", "crypto_id": 1, "cmc_rank": 1,
  "quotes": [ { "symbol": "USD",
    "long_liquidations_1h": 183962962.51, "short_liquidations_1h": 3316888.61,
    "long_liquidations_4h": 291590663.23, "short_liquidations_4h": 10491674.95,
    "long_liquidations_24h": 620102660.85, "short_liquidations_24h": 148606085.22,
    "last_updated": "2026-12-04T19:30:00.000Z" } ] } ], "total_size": 1030, "has_more": true },
  "status": { "timestamp": "2026-12-04T19:31:16.787Z", "error_code": "0", "elapsed": 10, "credit_count": 1 } }
```
```bash
curl -H "X-CMC_PRO_API_KEY: $CMC_API_KEY" \
  "https://pro-api.coinmarketcap.com/v5/cryptocurrency/derivatives/market-pairs/list/latest?crypto_symbol=BTC&category=perpetual&limit=100"
```
```json
{ "data": { "crypto_id": 1, "symbol": "BTC", "num_market_pairs": 182, "market_pairs": [ {
  "exchange": { "exchange_id": 270, "exchange_name": "Binance" }, "market_pair_symbol": "BTC/USDT", "category": "perpetual",
  "exchange_reported_quotes": [ { "price": 49387.1, "open_interest": 6092520667.36, "index_price": 49334.44,
    "index_basis": 0.00047, "funding_rate": 0.00009932, "last_updated": "2026-12-04T19:27:17.000Z" } ] } ] } }
```

## What the API made possible / where it got in the way

**Made possible**
- The v5 derivatives endpoints put open interest and funding for every perp venue, plus long/short liquidation
  totals per coin, behind one key. Usually that means stitching together several exchange APIs.
- `status.credit_count` on every response makes the evidence panel and the credit budget exact, not guessed.
- OHLCV history by `id` avoids symbol collisions. A `symbol=BTC` query returns 14 different "BTC" coins.

**Got in the way (and how the desk handles it)**
- **No liquidation prices or heatmap.** Liquidations come only as rolling 1h/4h/24h totals. So the desk does
  **not** draw liquidation clusters. It uses the totals to show which side is being flushed (the "flush" score).
- **No open-interest or funding history endpoint.** The desk stores its own CMC snapshots every 15 min to show a
  4h OI change. It reads "building" until 4h of snapshots exist.
- **`interval=4h` returns sampled hourly bars, not true 4h candles.** The desk aggregates hourly bars into UTC 4h
  candles itself.
- **The candle `volume` field is a rolling 24h volume, not the volume of that hour.** So the desk does not weight
  levels by candle volume. It counts how many hourly candles traded through each band instead.
- Liquidation lists are keyed by symbol and some symbols are shared, so the desk matches on `crypto_id`.
- **Hourly OHLCV and quote history only go back one month on this plan.** Every hourly backtest is ~20 days of
  test after a 10-day warm-up. Daily OHLCV goes back further (Sep 2024), which is what the regime test uses.
- **No funding, OI or liquidation history.** Backtests can only use the candle-based score parts (score\*).
- **`/v3/index/cmc100-historical` caps `count` at 10.** A longer request errors and still costs credits, so CMC100
  history could not be used as a regime input; the regime test uses BTC's daily trend and Fear & Greed instead.

A longer write-up of the same points, with how the desk lives with them, is in [API_FEEDBACK.md](API_FEEDBACK.md).

## Setup

```bash
bun --version            # Bun ≥ 1.1
cp .env.example .env     # add CMC_API_KEY (and OPENROUTER_API_KEY for Jev plans)
bun test ./test/         # unit tests
bun src/server.ts        # http://127.0.0.1:3860
bun scripts/backtest.ts  # hourly replay of both books (cached history, free after first run)
bun scripts/regime.ts    # daily regime test (cached history)
bun scripts/shot.ts docs/dashboard.png   # optional: headless-Chrome screenshot
```

The key is sent only in the `X-CMC_PRO_API_KEY` header. It is scrubbed from every stored or displayed response
and is never logged. Without `OPENROUTER_API_KEY` the desk still computes zones but places no plans.

GitHub Actions ([CI workflow](.github/workflows/ci.yml)) runs `bun install` and `bun test ./test/` on every push, with no secrets. A short path for judges is in [JUDGE.md](JUDGE.md).

### Read-only snapshot demo (GitHub Pages)

`docs/demo/` is a static copy of the same dashboard (`public/app.js` and `style.css`, with a few asserted string patches) that reads one captured snapshot instead of a server. The snapshot is what the running desk's own read-only routes returned at one moment (`/api/state`, `/api/candles` for every coin and timeframe, `/api/evidence`, `/api/backtest`, `/api/settings`): real CMC data, no extra CMC calls, local paths scrubbed. A banner states the capture time. The clock is frozen at that moment, so "x min ago" and credits-today match the capture. The only control that needs the live server, futures sizing, is shown disabled with a tooltip. Rebuild from a new capture with `bun scripts/build-demo.ts <capture-dir>`; the live desk (`public/`, `src/`) is not touched by the demo.

On macOS it can run as a LaunchAgent (`com.cryptot.stop-hunt-desk.plist`) so it keeps building its record.

## Zone scorecard: do the zones actually work?

Every zone the desk flags (top 6 per coin, within 8 ATR of price, not already tracked) is logged in `data/zone-log.json` with its score, level, a reference entry (middle of the band) and a stop (0.5 ATR beyond the far edge, at least 0.4% from entry), then judged on real CMC hourly candles:

- **Reached**: price traded to the entry within 72 h of being flagged. Never reached = *unreached* (left out of the rate).
- **Swept**: price traded beyond the zone's far edge.
- **Hit**: after the touch, price moved +1R (R = entry to stop) before the stop, within 24 h. The touch bar cannot count as a reversal; inside one bar the stop is checked before the target.
- **Broke**: the stop was hit first. **Neither**: 24 h passed with neither.
- Hit rate = hit ÷ (hit + broke + neither), shown overall and by score bucket (<50, 50–70, 70+). Fees are ignored here. The log also holds the placed Jev plans from before this feature (judged on their own entry and stop). Small samples: counts are shown next to every rate.

## Long trend filter

Long plans (live and in the backtest) are only allowed when the last **closed 4h close is above the 20-bar 4h EMA**. 4h bars are aggregated from real CMC hourly OHLCV; the forming 4h bar is not used. Shorts are not filtered. This is a hard guard: a long that fails it is rejected before Jev is asked, and the same check sits in the plan guardrails. The EMA length is fixed at 20 and was not swept.

On the same ~20-day cached window, a daily close-versus-20-day-EMA rule (and the stricter daily close > SMA20 > SMA50 rule) blocked every long. A daily close-versus-20-day-SMA rule left only three longs, all losers. Those were not used, because a filter that simply cuts longs to near zero is not a useful test of the idea. The 4h EMA rule kept a meaningful number of longs and improved overall P&L and drawdown in that window; the longs that remained were not clearly higher quality (similar win rate and average R). The sample is one short, mostly falling period.

## Backtest (BACKTEST tab, `scripts/backtest.ts`)

A replay of the desk's rules over real CMC hourly candles. It is separate from the live paper record and labelled as a backtest everywhere.

- **Window.** The CMC plan serves about one month of hourly history (`Your plan allows 1 months of historical access…`), so the test has about 30 days of hourly bars per coin: a 10-day warm-up, then about 20 days of simulated 4h rounds. A 60–90 day test is not possible on this plan.
- **Inputs used (all real CMC):** hourly OHLCV, daily OHLCV (365 bars) for the 1d levels. Zone score parts that come from candles: structure (25), activity (15), reach (20).
- **Inputs dropped (CMC has no history on this plan):** funding (crowding, 15), liquidations (flush, 15), open interest build (10). The score is the other 60 points rescaled to 0–100 (score\*), with the same ≥50 gate.
- **Jev replaced** by one fixed rule: entry in the middle of the band, stop 0.5 ATR beyond the far edge, first target that gives ≥1.5R after fees.
- **Same guardrails as live:** 0.05% fees per side, ≥1.5R, stop beyond the zone and ≥0.4% away, fixed $ risk, near edge within 8 ATR, 24 h order expiry, cancel on a 4h close beyond the stop, 72 h time stop, max 6 open / 10 pending, one per coin and side, and the 4h-EMA long trend filter (Limit book). A test checks there is no look-ahead. The tighter 2.5 ATR / 6% / 12 h / replace-stale Limit settings are also replayed in the table; they are not the live default.
- **Cost:** the history fetch is one batch of ~130 credits, cached in `data/backtest-h1.json`; re-running `bun scripts/backtest.ts` is free (`--refetch` to refresh).

### Results: both books on the same window (real CMC hourly candles)

Test window **14 Nov 22:00 → 5 Dec 07:00 UK** (20.4 days after a 10-day warm-up), 18 coins, $1,000 account, $10 risk
per trade. Split into two equal halves at 25 Nov 02:30 UK. Fees included.

| rule | trades | win % | total R | net $ | max DD | 1st half | 2nd half |
|---|---|---|---|---|---|---|---|
| **Limit book, live rules (8 ATR, 24h expiry, no replacement)** | 35 | 25.7% | −7.4R | −$73.50 | $139 | 10 · −$69.20 | 25 · −$4.30 |
| Limit book, tight gates (≤2.5 ATR & ≤6%, 12h, replace stale) — tried and reverted | 102 | 22.5% | −28.3R | −$283.10 | $435 | 37 · −$94.56 | 65 · −$188.54 |
| S&R, 4h EMA20 longs (previous live rule) | 118 | 53.4% | +5.7R | +$56.76 | $153 | 43 · +$129.53 | 75 · −$72.78 |
| **S&R shorts only (`SR_LONGS=off`, the live rule)** | 90 | 58.9% | +16.7R | **+$166.60** | $91 | 33 · +$166.19 | 57 · +$0.41 |
| S&R variant: longs unfiltered (`SR_LONGS=on`) | 141 | 56.7% | +17.3R | +$172.74 | $176 | 52 · +$157.38 | 89 · +$15.36 |

Read honestly:

- **The tighter Limit gates made the book trade more, not better**, so they were reverted. Nearer orders fill about
  three times as often, but resting limit fades at the zone lose in this window either way. The tight settings remain
  available via the `LIMIT_*` switches.
- **The live S&R book is shorts only.** That variant had the smallest drawdown and stayed flat (not negative) in the
  second half. The previous live rule (longs when the 4h EMA20 allows) made +$56.76 overall, but the filtered longs
  lost −$108.32 and the second half was −$72.78. Almost all of the S&R profit in every variant came in the first half.
- The window is about three weeks of a mostly falling market. Treat these numbers as a sanity check, not a forecast.

## Regime test (BACKTEST tab, "Regime (daily)", `scripts/regime.ts`)

Could a simple market-regime switch decide when S&R longs are allowed? The hourly window is too short to answer
that, so the same sweep-and-reclaim idea was run on **daily** CMC bars for the 18 coins, **1 Nov 2024 → 5 Dec 2026**
(signals; daily history from Sep 2024 for warm-up), with 500 days of CMC Fear & Greed. Daily zones and score\*,
entry at the next day's open, stop 0.25 × daily ATR beyond the wick, half at 1R, 10-day time stop, same fees and risk.
Few parameters, none swept. Halves split at 18 Nov 2025. Robust = positive in both halves **and** better than the
no-switch baseline in both halves.

| regime switch | trades | win % | total R | net $ | max DD | 1st half | 2nd half |
|---|---|---|---|---|---|---|---|
| none (longs + shorts) | 635 | 44.1% | −69.6R | −$696.47 | $716 | −$285.71 | −$410.77 |
| shorts only | 384 | 47.4% | −25.6R | −$256.82 | $366 | −$96.25 | −$160.56 |
| longs only | 304 | 40.5% | −44.0R | −$439.54 | $514 | −$186.98 | −$252.56 |
| BTC daily close vs EMA50: above → longs, below → shorts | 364 | 45.9% | −18.5R | −$185.02 | $272 | −$82.17 | −$102.85 |
| BTC vs EMA50: above → both, below → shorts | 534 | 44.6% | −53.8R | −$538.71 | $574 | −$198.44 | −$340.27 |
| Fear & Greed: <40 → shorts, >60 → longs, else both | 275 | 44.4% | −33.6R | −$336.41 | $367 | −$148.70 | −$187.70 |

**Decision: no switch was robust** (every variant lost money in both halves), so the S&R book keeps the 4h EMA20
long filter. The BTC/EMA50 switch cut the loss the most, but "loses less" is not an edge. The daily test also says
the sweep-and-reclaim idea does **not** work on daily bars with these settings; the hourly result above is the only
evidence for it, and it is short.

## Liquidation strip

Under the price chart, a second Lightweight Charts pane (time-synced) shows liquidations per bar. CMC publishes rolling totals only (1h/4h/24h, long and short), with no history, prices or heatmap. The desk stores the rolling-1h reading nearest each hour close as the hour that just ended and keeps 45 days. Shorts liquidated are green (up), longs red (down). Hours with no reading stay blank, nothing is interpolated, and the strip states how many hours of readings exist. For 4h and 1d bars only fully covered bars are drawn, plus the forming bar.

## Expand windows and the API log

Every panel has a ⤢ button that opens it in a window (Esc, ✕ or a click outside closes it). Windows show the explanation in full text, bigger type and sortable tables (click a column header). The API evidence panel is a compact log: time, endpoint path, coin, credits, status, latency; **raw** opens the complete JSON of that call in a window (the last 40 calls since the last restart are kept in memory, `/api/evidence?id=`; older calls fall back to the trimmed sample in `data/cmc-requests.jsonl`).

## Position sizing & leverage

The **SIZING · FUTURES (PAPER)** panel sets the account size (default $1,000), risk per trade (default 1%) and
leverage (1x / 3x / 5x / 10x / 20x / 50x or a custom value up to 125x). Isolated margin is assumed. Settings are kept
in the browser (`localStorage`) and on the server (`data/settings.json`, via `POST /api/settings`, which only takes
same-origin JSON from 127.0.0.1). The paper engine reads them from there. Everything is still paper only.

- **Size.** Risk per trade = account × risk %. Quantity = risk ÷ (|entry − stop| + fees on both sides), so a
  stop-out loses exactly that amount. Notional = quantity × entry. The desk-wide notional cap per trade is
  5× the account. Changing the account or risk affects **future** plans only; past trades keep their size.
  The scoreboard's starting equity follows the account size.
- **Leverage** does not change the size, because the stop sets it. Leverage sets the margin (notional ÷ leverage),
  the liquidation estimate and the safe-leverage check.
- **Liquidation price.** This uses the standard isolated USDT-M approximation, not any one exchange's exact tiered
  formula: long ≈ entry × (1 − 1/lev + MMR), short ≈ entry × (1 + 1/lev − MMR). The maintenance margin rate (MMR)
  is 0.4% for BTC and ETH and 0.5% for every other coin. Those are the first-tier rates on the major venues. A real
  exchange's liquidation also moves with the position-size tier, fees and funding, so treat it as an estimate.
- **Max safe leverage** is the highest whole leverage whose liquidation stays at least 0.5× the stop distance beyond
  the stop. If the stop is d (as a fraction of entry) from entry, it needs 1/lev − MMR ≥ 1.5·d, so
  lev ≤ 1 / (1.5·d + MMR). Each plan and each pending/open trade shows the notional, quantity, margin at the chosen
  leverage, liquidation price, stop→liquidation distance and "✓ / ✗ max safe Nx".
- **Portfolio.** The panel shows total margin for open + pending trades against the account, effective leverage
  (total notional ÷ account) and how many trades are unsafe at the chosen leverage. It warns if the margin would
  exceed the account.
- **P&L.** Every trade's R multiple and % of account are shown next to the $ P&L. The equity curve switches
  between $ and %.
- **Jev** receives the sizing numbers in the existing plan request, with no extra calls: account, risk, chosen
  leverage, MMR and the max safe leverage for each entry option × stop buffer it can choose. Each placed plan's
  guardrail note records "max safe Nx · at Lx liq … ✓/✗".

## Layout

`src/cmc.ts` CMC client and evidence · `src/levels.ts` 4h aggregation, ATR, pivots, S/R · `src/zones.ts` zone bands
and score · `src/jev.ts` Jev request and answer · `src/guard.ts` guardrails · `src/sweep.ts` Sweep & Reclaim rule and its backtest (shared by live and replay) · `src/sizing.ts` position sizing, liquidation and safe leverage · `src/paper.ts` paper engine and
scoreboard · `src/desk.ts` scheduler and state · `src/server.ts` HTTP · `public/` dashboard (`public/vendor/` Lightweight Charts) · `scripts/backtest.ts` hourly replay of both books · `scripts/regime.ts` daily regime test · `scripts/build-demo.ts` + `scripts/demo/` and `docs/demo/` static snapshot demo · `test/` bun tests (including checked-in CMC fixtures) · `JUDGE.md` 60-second guide · `API_FEEDBACK.md` API note.

## Licence

MIT (this project).

Third-party: **TradingView Lightweight Charts™** v5.3.0, Apache License 2.0. Copyright (c) 2025 TradingView, Inc.,
<https://www.tradingview.com/>. The file is vendored unmodified at `public/vendor/lightweight-charts.standalone.production.js`;
its licence and notice are in `public/vendor/LIGHTWEIGHT-CHARTS-LICENSE.txt` and `LIGHTWEIGHT-CHARTS-NOTICE.txt`.
The chart keeps the library's TradingView attribution link (`attributionLogo`).
