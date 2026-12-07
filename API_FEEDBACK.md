# What the CMC API made possible, and where it got in the way

This is the hackathon note on the CoinMarketCap Pro API, based on what is in the code, comments, and the measured `status.credit_count` values in `src/desk.ts` (`SCHEDULE`). Nothing here is guessed.

The desk uses **21 endpoints** (v1, v2, v3 and v5). All of them returned HTTP 200 on a 450k-credit/month plan (600 calls a minute). Every request is recorded as evidence: endpoint, HTTP status, `credit_count`, latency, and a scrubbed body (`src/cmc.ts`). The key is sent only in the `X-CMC_PRO_API_KEY` header.

## What it made possible

- **One key for spot, derivatives and liquidations.** `/v5/cryptocurrency/derivatives/market-pairs/list/latest` gives perpetual open interest and funding per venue. `/v5/derivatives/liquidations/cryptocurrency/list/latest` gives real long and short liquidation totals per coin (1h / 4h / 24h). Together with `/v2/cryptocurrency/ohlcv/historical` and `/v2/cryptocurrency/quotes/latest`, that is enough to score stop-hunt zones without stitching several exchange APIs.
- **Exact credit accounting.** Every response includes `status.credit_count`. The evidence panel, the ENDPOINTS tab, and the daily budget use that field, not an estimate. `/v1/key/info` (0 credits) shows plan limits and credits left. The scheduler was sized from measured counts: about **11,700 credits a day** (~351k a month, about 78% of the 450k plan), leaving headroom. Quotes and per-coin liquidations are 1 credit for all coins in one call; derivatives market-pairs cost 1 credit *per coin*; hourly OHLCV is about 1 credit per 100 bars, so the desk batches ids.
- **Stable identifiers.** Quotes, OHLCV and performance stats are requested by CMC `id`. That avoids symbol collisions: a `symbol=BTC` query is documented in the project as returning 14 different "BTC" coins. Liquidation lists are still keyed in a way that can repeat a symbol, so the parser matches on `crypto_id`.
- **Market context from first-party indexes.** Fear & Greed, Altcoin Season, global metrics, CMC100 and CMC20, trending coins and gainers/losers sit on the same key. Jev gets these as context with no extra vendor.

## Where it got in the way

- **No liquidation prices or heatmap.** The v5 liquidation endpoints return rolling 1h / 4h / 24h USD totals, not the prices where positions were liquidated, and not a history. The desk therefore **does not** draw liquidation clusters or a heatmap. It uses the totals for the zone "flush" score (which side is being forced out) and stores the rolling-1h reading nearest each hour close so the chart strip can show a real hourly series. Hours the desk was not running stay blank; nothing is interpolated. This is why `src/liqstrip.ts` exists.
- **No open-interest or funding history endpoint.** The 4h OI-change term in the zone score comes from snapshots the desk stores itself (derivatives pairs, every 4 minutes). Until a reading from about 4h ago exists, that term is 0 and the UI says "building".
- **`interval=4h` is not a true 4h candle.** The historical OHLCV endpoint, when asked for 4h, returns sampled hourly bars. The desk aggregates closed hourly bars into UTC 4h candles itself (`src/levels.ts`).
- **Candle `volume` is a rolling 24h volume, not the volume of that bar.** Levels are not weighted by volume. Activity is instead "how many real hourly candles traded through the band in the last 10 days."
- **Hourly history is one month on this plan.** CMC's own message is "Your plan allows 1 months of historical access…". Every hourly backtest is therefore about 20 days of test after a 10-day warm-up. A 60–90 day hourly test is not possible here. Daily OHLCV goes back further (from Sep 2024 on this plan), which is what the regime test uses.
- **Because there is no funding, OI or liquidation history, backtests cannot use those score parts.** The backtest rescales the candle-based 60 points (structure + activity + reach) to 0–100 (score\*) and keeps the same ≥50 gate. That limitation is labelled on the dashboard.
- **`/v3/index/cmc100-historical` (and cmc20) cap `count` at 10.** A longer request errors and still costs credits. The client therefore always sends `count=Math.min(10, count)`. CMC100 history could not be used as a regime input; the regime test uses BTC's daily trend and Fear & Greed instead.
- **Gainers/losers are noisy.** `/v1/cryptocurrency/trending/gainers-losers` is dominated by illiquid micro-caps and tokenised stocks. The CONTEXT tab keeps only coins with CMC rank ≤ 200.
- **Two endpoints were probed and are not used:** `/v1/community/trending/topic` and `/v1/content/latest` return HTTP 403 on this plan. `/v3/altcoin-season-index/latest` returned a CMC "system busy" error, so the desk uses `/v1/altcoin-season-index/latest`.

## How the desk lives with it

Polling intervals in `SCHEDULE` (`src/desk.ts`) are set from measured credits so the book stays under 85% of the 450k plan in the unit tests, and around 78% in the documented 18-coin budget. Batched OHLCV, one quotes call for every coin, and slow polls for 1-credit context endpoints are the main savings. The API EVIDENCE panel is there so a judge can see the real calls, including failures, without taking the project's word for it.
