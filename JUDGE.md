# Judge's 60-second guide

Stop-Hunt Desk is a **Markets and Trading Tools** entry for Build with CMC, Round 2 (`coinmarketcap-api-202611`). It asks one question from **real CoinMarketCap data only**: where are the stops resting, and is anyone being forced out right now?

It ranks **stop-hunt zones** on the top 18 crypto perps (by real Binance perp open interest), has **Jev** write a paper trade plan for the best zones, and runs two paper books — Limit (Jev plans) and Sweep & Reclaim — against live CMC prices. There is **no exchange order code**.

**Demo video / launch post:** [https://x.com/CryptoCT01/status/2129838786687168575](https://x.com/CryptoCT01/status/2129838786687168575)

**Live demo (snapshot, no key needed):** [https://cryptoct01.github.io/stop-hunt-desk/demo/](https://cryptoct01.github.io/stop-hunt-desk/demo/). The real dashboard, running on one captured snapshot of real CMC data (the banner shows the capture time). Every panel, coin, timeframe, expand window and raw-response view works; futures sizing is shown disabled because it needs the local desk.

If you only have a minute: run the tests, start the desk, then click the panels below. Every number on the dashboard comes from a CMC response or is computed from real CMC candles.

## Run it

Needs [Bun](https://bun.sh) ≥ 1.1 and a CoinMarketCap Pro API key ([pro.coinmarketcap.com](https://pro.coinmarketcap.com)). Jev plans are optional.

```bash
cp .env.example .env     # paste CMC_API_KEY; OPENROUTER_API_KEY is optional (zones still work without it)
bun test ./test/         # unit tests, no network, no secrets
bun src/server.ts        # http://127.0.0.1:3860
```

The key is sent only in the `X-CMC_PRO_API_KEY` header and is scrubbed from everything stored or shown. CI (GitHub Actions) runs the same `bun install` + `bun test ./test/` with no secrets.

Give the first quotes and liquidation calls ~15–30 seconds after start, then open the dashboard. The **API EVIDENCE** panel should show HTTP 200s and a real `credit_count`.

## What to look at

> Quickest path: open the [snapshot demo](https://cryptoct01.github.io/stop-hunt-desk/demo/). Click a coin in the strip, switch 1H / 4H / 1D, open **API EVIDENCE → raw**, and use ⤢ to expand any panel. Nothing there is simulated: it is the desk's own output at the capture time.

| Panel | What to notice |
|---|---|
| **Chart (1H / 4H / 1D)** | Real CMC candles, a forming bar that moves with quotes every 60s, S/R lines, shaded wick-range stop-hunt zones, paper entry/stop/target, and a liquidation volume strip under the chart (hours with no stored reading stay blank). |
| **STOP-HUNT ZONES / SCORECARD** | Zones scored 0–100 from structure, activity, reach, crowding (OI-weighted funding), flush (real 4h long vs short liquidations), and OI build. ⓘ explains the weights. |
| **MARKET PULSE / CONTEXT** | Fear & Greed, Altcoin Season, global cap / BTC dominance / derivatives volume, CMC100 / CMC20, market-wide and per-exchange liquidations, trending coins, gainers/losers (rank ≤ 200), and 24h–365d performance. |
| **PENDING / OPEN, CLOSED, JOURNAL, S&R LOG, BACKTEST** | Two paper books with their own $1,000 accounts. Backtest and regime results are labelled as such; they are not the live record. |
| **API EVIDENCE / ENDPOINTS** | The last real CMC call (endpoint, status, `credit_count`, latency, trimmed body) and today's calls/credits per endpoint. Click **raw** for the full JSON. |

More detail, including the honest backtest numbers, is in the [README](README.md). What the API enabled and where it got in the way is in [API_FEEDBACK.md](API_FEEDBACK.md).

## Feature → CMC endpoints

Taken from `src/cmc.ts` and the scheduler in `src/desk.ts`.

| Feature | CMC endpoints |
|---|---|
| Live prices, forming candle, paper fills | `GET /v2/cryptocurrency/quotes/latest` |
| 1h / 4h / 1d chart, S/R levels, ATR, wick bands, hourly fills | `GET /v2/cryptocurrency/ohlcv/historical` (`time_period=hourly` and `daily`) |
| Perp open interest, OI-weighted funding, venue list, 4h OI change (from stored snapshots) | `GET /v5/cryptocurrency/derivatives/market-pairs/list/latest` |
| Zone "flush" score, per-coin liquidation totals, liquidation strip | `GET /v5/derivatives/liquidations/cryptocurrency/list/latest` |
| Market-wide liquidation totals | `GET /v5/derivatives/liquidations/quotes/latest` |
| Liquidations by exchange | `GET /v5/derivatives/liquidations/exchange/list/latest` |
| Open interest / volume / fees by derivatives exchange | `GET /v5/exchange/derivatives/list` |
| Daily universe rank (top 18 crypto perps by Binance perp OI) | `GET /v5/exchange/derivatives/market-pairs/list/latest` |
| Market Pulse: cap, BTC dominance, derivatives volume | `GET /v1/global-metrics/quotes/latest` and `/historical` |
| Fear & Greed | `GET /v3/fear-and-greed/latest` and `/historical` |
| Altcoin Season Index | `GET /v1/altcoin-season-index/latest` |
| CMC100 / CMC20 value and 10-day history | `GET /v3/index/cmc100-latest`, `/cmc20-latest`, `/cmc100-historical`, `/cmc20-historical` |
| CONTEXT: trending, gainers/losers, 24h–365d performance | `GET /v1/cryptocurrency/trending/latest`, `/v1/cryptocurrency/trending/gainers-losers`, `/v2/cryptocurrency/price-performance-stats/latest` |
| Plan limits and credits left (header / ENDPOINTS tab) | `GET /v1/key/info` |

Jev plans reuse data already fetched; they do not add CMC calls. Coin logos are from CMC's static CDN, not the Pro API.

All 21 endpoints above returned HTTP 200 on the 450k-credit/month plan the desk was built on. The credit budget is about **11,700 credits/day** (~78% of that plan). See the README endpoint table for refresh intervals and credits per run.
