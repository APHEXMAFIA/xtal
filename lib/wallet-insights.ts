import type { WireHolding, WireSnapshot, WireTicker, WireTrade } from "./wire";

export type AllocationSlice = {
  id: string;
  label: string;
  cash: string;
  pctBps: number;
  isCash: boolean;
  tickerId?: string;
};

export type WalletAllocation = {
  netWorth: string;
  availableCash: string;
  investedCash: string;
  cashPctBps: number;
  investedPctBps: number;
  slices: AllocationSlice[];
  topCoin: AllocationSlice | null;
  heavyBagWarning: boolean;
};

export type PositionInsight = {
  tickerId: string;
  symbol: string;
  coins: string;
  liquidationValue: string;
  costBasisCash: string;
  avgEntryE8: string;
  unrealizedPnlCash: string;
  unrealizedPnlBps: number | null;
  realizedPnlCash: string;
  allocationBps: number;
  tradeCount: number;
};

export type TradeOutcome = {
  receiptId: string;
  tickerId: string;
  symbol: string;
  pnlCash: string;
  pctBps: number | null;
  executedAt: string;
};

export type WalletTradeInsights = {
  totalVolumeCash: string;
  totalFeesCash: string;
  realizedPnlCash: string;
  unrealizedPnlCash: string;
  buyCount: number;
  sellCount: number;
  winCount: number;
  lossCount: number;
  winRateBps: number | null;
  bestTrade: TradeOutcome | null;
  worstTrade: TradeOutcome | null;
  mostTraded: { tickerId: string; symbol: string; count: number } | null;
  avgHoldMinutes: number | null;
  handsLabel: "Paper hands" | "Swing trader" | "Diamond hands" | null;
  positions: PositionInsight[];
};

const toBps = (part: bigint, whole: bigint): number => {
  if (whole <= 0n) return 0;
  return Number((part * 10000n) / whole);
};

export function computeAllocation(snapshot: WireSnapshot): WalletAllocation {
  const available = BigInt(snapshot.player.cash ?? "0");
  const heldSlices: AllocationSlice[] = [];
  let invested = 0n;

  for (const h of snapshot.holdings) {
    const val = BigInt(h.liquidation_value);
    if (val <= 0n && BigInt(h.coins) <= 0n) continue;
    invested += val;
    const symbol = snapshot.tickers.find((t) => t.id === h.ticker_id)?.symbol ?? `#${h.ticker_id}`;
    heldSlices.push({
      id: `ticker:${h.ticker_id}`,
      label: symbol,
      cash: val.toString(),
      pctBps: 0,
      isCash: false,
      tickerId: h.ticker_id,
    });
  }

  const total = available + invested;
  const cashPctBps = toBps(available, total);
  const investedPctBps = toBps(invested, total);

  for (const s of heldSlices) {
    s.pctBps = toBps(BigInt(s.cash), total);
  }
  heldSlices.sort((a, b) => {
    const d = BigInt(b.cash) - BigInt(a.cash);
    return d > 0n ? 1 : d < 0n ? -1 : 0;
  });

  const slices: AllocationSlice[] = [];
  if (available > 0n || !heldSlices.length) {
    slices.push({
      id: "cash",
      label: "Cash",
      cash: available.toString(),
      pctBps: cashPctBps,
      isCash: true,
    });
  }
  slices.push(...heldSlices);

  const topCoin = heldSlices[0] ?? null;
  return {
    netWorth: total.toString(),
    availableCash: available.toString(),
    investedCash: invested.toString(),
    cashPctBps,
    investedPctBps,
    slices,
    topCoin,
    heavyBagWarning: topCoin !== null && topCoin.pctBps >= 5000,
  };
}

type LotState = {
  coins: bigint;
  costBasis: bigint;
  realizedPnl: bigint;
  tradeCount: number;
  lastBuyMs: number | null;
};

/**
 * Pure BigInt weighted-average cost-basis tracker from the player's own trade receipts.
 * Buy cost basis uses gross cash (fee included); sell proceeds use net cash (after fee).
 */
export function computeTradeInsights(
  trades: WireTrade[],
  holdings: WireHolding[],
  tickers: WireTicker[],
  netWorthCash: string,
): WalletTradeInsights {
  const symbolOf = (id: string) => tickers.find((t) => t.id === id)?.symbol ?? `#${id}`;
  const ordered = [...trades].sort((a, b) => {
    const d = BigInt(a.receipt_id) - BigInt(b.receipt_id);
    return d < 0n ? -1 : d > 0n ? 1 : 0;
  });

  const lots = new Map<string, LotState>();
  let totalVolume = 0n;
  let totalFees = 0n;
  let totalRealized = 0n;
  let buyCount = 0;
  let sellCount = 0;
  let winCount = 0;
  let lossCount = 0;
  let bestTrade: TradeOutcome | null = null;
  let worstTrade: TradeOutcome | null = null;
  const holdDurationsMin: number[] = [];

  for (const t of ordered) {
    const gross = BigInt(t.gross_cash);
    const fee = BigInt(t.fee);
    const net = BigInt(t.net_cash);
    const qty = BigInt(t.coins);
    const atMs = Date.parse(t.executed_at);

    totalVolume += gross;
    totalFees += fee;

    let lot = lots.get(t.ticker_id);
    if (!lot) {
      lot = { coins: 0n, costBasis: 0n, realizedPnl: 0n, tradeCount: 0, lastBuyMs: null };
      lots.set(t.ticker_id, lot);
    }
    lot.tradeCount += 1;

    if (t.side === "buy") {
      buyCount += 1;
      lot.coins += qty;
      lot.costBasis += gross;
      if (Number.isFinite(atMs)) lot.lastBuyMs = atMs;
    } else {
      sellCount += 1;
      if (lot.lastBuyMs !== null && Number.isFinite(atMs) && atMs >= lot.lastBuyMs) {
        holdDurationsMin.push((atMs - lot.lastBuyMs) / 60000);
      }
      if (lot.coins > 0n && qty > 0n) {
        const soldQty = qty > lot.coins ? lot.coins : qty;
        const allocatedCost = (lot.costBasis * soldQty) / lot.coins;
        const pnl = net - allocatedCost;
        lot.coins -= soldQty;
        lot.costBasis -= allocatedCost;
        lot.realizedPnl += pnl;
        totalRealized += pnl;

        if (pnl > 0n) winCount += 1;
        else if (pnl < 0n) lossCount += 1;

        const pctBps = allocatedCost > 0n ? toBps(pnl, allocatedCost) : null;
        const outcome: TradeOutcome = {
          receiptId: t.receipt_id,
          tickerId: t.ticker_id,
          symbol: symbolOf(t.ticker_id),
          pnlCash: pnl.toString(),
          pctBps,
          executedAt: t.executed_at,
        };
        if (!bestTrade || pnl > BigInt(bestTrade.pnlCash)) bestTrade = outcome;
        if (!worstTrade || pnl < BigInt(worstTrade.pnlCash)) worstTrade = outcome;
      }
    }
  }

  let mostTraded: WalletTradeInsights["mostTraded"] = null;
  for (const [tickerId, lot] of lots.entries()) {
    if (!mostTraded || lot.tradeCount > mostTraded.count) {
      mostTraded = { tickerId, symbol: symbolOf(tickerId), count: lot.tradeCount };
    }
  }

  const nw = BigInt(netWorthCash || "0");
  let totalUnrealized = 0n;
  const positions: PositionInsight[] = [];

  for (const h of holdings) {
    const qty = BigInt(h.coins);
    const liq = BigInt(h.liquidation_value);
    if (qty <= 0n && liq <= 0n) continue;
    const lot = lots.get(h.ticker_id);
    const costBasis = lot && lot.coins > 0n ? lot.costBasis : 0n;
    const avgEntryE8 = lot && lot.coins > 0n ? (lot.costBasis * 1_000_000n * 100n) / lot.coins : 0n;
    const unrealized = costBasis > 0n ? liq - costBasis : 0n;
    if (costBasis > 0n) totalUnrealized += unrealized;

    positions.push({
      tickerId: h.ticker_id,
      symbol: symbolOf(h.ticker_id),
      coins: qty.toString(),
      liquidationValue: liq.toString(),
      costBasisCash: costBasis.toString(),
      avgEntryE8: avgEntryE8.toString(),
      unrealizedPnlCash: unrealized.toString(),
      unrealizedPnlBps: costBasis > 0n ? toBps(unrealized, costBasis) : null,
      realizedPnlCash: (lot?.realizedPnl ?? 0n).toString(),
      allocationBps: toBps(liq, nw),
      tradeCount: lot?.tradeCount ?? 0,
    });
  }

  positions.sort((a, b) => {
    const d = BigInt(b.liquidationValue) - BigInt(a.liquidationValue);
    return d > 0n ? 1 : d < 0n ? -1 : 0;
  });

  const scoredSells = winCount + lossCount;
  const avgHoldMinutes = holdDurationsMin.length
    ? Math.round(holdDurationsMin.reduce((a, b) => a + b, 0) / holdDurationsMin.length)
    : null;
  const handsLabel: WalletTradeInsights["handsLabel"] =
    avgHoldMinutes === null
      ? null
      : avgHoldMinutes < 10
        ? "Paper hands"
        : avgHoldMinutes < 120
          ? "Swing trader"
          : "Diamond hands";

  return {
    totalVolumeCash: totalVolume.toString(),
    totalFeesCash: totalFees.toString(),
    realizedPnlCash: totalRealized.toString(),
    unrealizedPnlCash: totalUnrealized.toString(),
    buyCount,
    sellCount,
    winCount,
    lossCount,
    winRateBps: scoredSells > 0 ? Math.round((winCount * 10000) / scoredSells) : null,
    bestTrade,
    worstTrade,
    mostTraded,
    avgHoldMinutes,
    handsLabel,
    positions,
  };
}

export function formatBpsPercent(bps: number | null): string {
  if (bps === null) return "—";
  const sign = bps > 0 ? "+" : bps < 0 ? "−" : "";
  const abs = Math.abs(bps);
  return `${sign}${(abs / 100).toFixed(2)}%`;
}

export function formatSignedCash(atoms: string, format: (v: string) => string): string {
  const n = BigInt(atoms);
  if (n > 0n) return `+${format(n.toString())} XT`;
  if (n < 0n) return `−${format((-n).toString())} XT`;
  return `0.00 XT`;
}
