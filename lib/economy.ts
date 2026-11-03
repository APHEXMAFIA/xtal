// Exact BigInt copy of the database trade math (supabase/migrations/*_economy.sql,
// *_snapshot_season_change.sql). For browser previews and display only: the database
// recomputes everything on submit, and min_out rejects a fill worse than the preview.
// backend/tests/parity.test.ts checks this file against the SQL on random inputs.
//
// Units: cash in hundredths of XT, coins in millionths of a coin.
// Display price in XT per coin = priceE8 / 10^4.

export type Side = "buy" | "sell";
export type Rules = {
  feeBps: bigint;
  minTrade: bigint;
  maxTradePctBps: bigint;
  /** Cash any player may always trade at once (the starting balance); 0 when unknown. */
  maxTradeFloor?: bigint;
};
export type Evaluation = {
  code: string;
  gross: bigint;
  fee: bigint;
  net: bigint;
  coins: bigint;
  maxCash: bigint;
};

// floor(a / b) for b > 0; BigInt division truncates toward zero.
export function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
}
export const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export function calcBuy(
  poolCash: bigint,
  poolCoins: bigint,
  cash: bigint,
  feeBps: bigint,
) {
  const fee = ceilDiv(cash * feeBps, 10000n);
  const net = cash - fee;
  return { fee, net, coinsOut: (poolCoins * net) / (poolCash + net) };
}

export function calcSell(
  poolCash: bigint,
  poolCoins: bigint,
  coins: bigint,
  feeBps: bigint,
) {
  const gross = (poolCash * coins) / (poolCoins + coins);
  const fee = ceilDiv(gross * feeBps, 10000n);
  return { gross, fee, cashOut: gross - fee };
}

export const maxTradeCash = (poolCash: bigint, maxTradePctBps: bigint, floor = 0n) => {
  const share = (poolCash * maxTradePctBps) / 10000n;
  return share > floor ? share : floor;
};

// Same checks, same order, same codes as xtal_private.evaluate_trade.
export function evaluateTrade(
  side: Side,
  amount: bigint,
  poolCash: bigint,
  poolCoins: bigint,
  walletCash: bigint | null,
  heldCoins: bigint | null,
  rules: Rules,
): Evaluation {
  const maxCash = maxTradeCash(poolCash, rules.maxTradePctBps, rules.maxTradeFloor);
  const empty = { gross: 0n, fee: 0n, net: 0n, coins: 0n, maxCash };
  if (amount <= 0n) return { ...empty, code: "INVALID_AMOUNT" };
  if (side === "buy") {
    const b = calcBuy(poolCash, poolCoins, amount, rules.feeBps);
    const result = {
      gross: amount,
      fee: b.fee,
      net: b.net,
      coins: b.coinsOut,
      maxCash,
    };
    const code =
      amount < rules.minTrade
        ? "BELOW_MINIMUM"
        : amount > maxCash
          ? "ABOVE_MAXIMUM"
          : b.coinsOut <= 0n
            ? "ZERO_OUTPUT"
            : walletCash !== null && walletCash < amount
              ? "INSUFFICIENT_CASH"
              : "OK";
    return { ...result, code };
  }
  const s = calcSell(poolCash, poolCoins, amount, rules.feeBps);
  const result = {
    gross: s.gross,
    fee: s.fee,
    net: s.cashOut,
    coins: amount,
    maxCash,
  };
  const entireHolding = heldCoins !== null && amount === heldCoins;
  const code =
    heldCoins !== null && heldCoins < amount
      ? "INSUFFICIENT_HOLDINGS"
      : !entireHolding && s.gross < rules.minTrade
        ? "BELOW_MINIMUM"
        : s.gross > maxCash
          ? "ABOVE_MAXIMUM"
          : s.cashOut <= 0n
            ? "ZERO_OUTPUT"
            : "OK";
  return { ...result, code };
}

// Full-position sell value after fees (ignores minimum and cap), as used for scoring.
export const liquidationValue = (
  poolCash: bigint,
  poolCoins: bigint,
  coins: bigint,
  feeBps: bigint,
) => (coins <= 0n ? 0n : calcSell(poolCash, poolCoins, coins, feeBps).cashOut);

export const priceE8 = (cash: bigint, coins: bigint) =>
  (cash * 100000000n) / coins;

// Change since season start in basis points, floored: (price / seed price - 1) x 10^4.
export const changeBps = (
  cash: bigint,
  coins: bigint,
  seedCash: bigint,
  seedCoins: bigint,
) => floorDiv((cash * seedCoins - coins * seedCash) * 10000n, coins * seedCash);
