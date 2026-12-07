export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };
export type Side = "long" | "short";
export type Coin = { id: number; symbol: string; name: string };
// Crypto perps the desk may trade (CMC ids). The live universe = the top MAX_COINS of these by real CMC
// open interest on Binance perpetuals (/v5/exchange/derivatives/market-pairs/list/latest), refreshed daily.
// Tokenised stocks/commodities that also list as perps are deliberately not candidates.
export const CANDIDATES: Coin[] = [
  [1, "BTC", "Bitcoin"], [1027, "ETH", "Ethereum"], [5426, "SOL", "Solana"], [52, "XRP", "XRP"], [1839, "BNB", "BNB"], [74, "DOGE", "Dogecoin"],
  [32196, "HYPE", "Hyperliquid"], [1437, "ZEC", "Zcash"], [6535, "NEAR", "NEAR Protocol"], [2010, "ADA", "Cardano"], [1975, "LINK", "Chainlink"],
  [5805, "AVAX", "Avalanche"], [20947, "SUI", "Sui"], [2, "LTC", "Litecoin"], [1958, "TRX", "TRON"], [6636, "DOT", "Polkadot"], [1831, "BCH", "Bitcoin Cash"],
  [11419, "TON", "Toncoin"], [7083, "UNI", "Uniswap"], [7278, "AAVE", "Aave"], [30171, "ENA", "Ethena"], [13502, "WLD", "Worldcoin"], [11841, "ARB", "Arbitrum"],
  [2280, "FIL", "Filecoin"], [1321, "ETC", "Ethereum Classic"], [21794, "APT", "Aptos"], [512, "XLM", "Stellar"], [4642, "HBAR", "Hedera"], [22974, "TAO", "Bittensor"],
].map(([id, symbol, name]) => ({ id: id as number, symbol: symbol as string, name: name as string }));
export const MAX_COINS = 18;
/** live universe (mutated in place by the desk) */
export const COINS: Coin[] = CANDIDATES.slice(0, 6);
export const logoUrl = (id: number) => `https://s2.coinmarketcap.com/static/img/coins/64x64/${id}.png`;
export type Quote = { price: number; ch1h: number; ch24h: number; ch7d: number; vol24h: number; mcap: number; updated: string };
export type Deriv = { oiUsd: number; fundingW: number; pairs: number; venues: { ex: string; oi: number; funding: number | null }[]; updated: string };
export type Tick = { t: number; p: number };
export type Liq = { l1h: number; s1h: number; l4h: number; s4h: number; l24h: number; s24h: number; updated: string };
export type Level = { price: number; kind: "support" | "resistance"; touches: number; tf: "4h" | "1d"; strength: number; lastT: number; wickLo: number; wickHi: number; body: number };
export type Zone = {
  id: string; symbol: string; side: Side; lo: number; hi: number; level: Level; hoursIn: number;
  distAtr: number; score: number; parts: Record<string, number>; why: string;
};
