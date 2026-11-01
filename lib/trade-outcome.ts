import type { WireExecution } from "./wire";

export type OptimisticBooks = {
  cash: string;
  holdingCoins: string;
  tickerId: string;
  receiptIds: readonly string[];
};

/** Apply a receipt's post-trade balances once. The same receipt, including a replay, does not apply again. */
export function applyOptimisticTrade(books: OptimisticBooks, execution: WireExecution, _replayed: boolean): OptimisticBooks {
  if (books.receiptIds.includes(execution.receipt_id)) return books;
  return {
    cash: execution.wallet_cash,
    holdingCoins: execution.holding_coins,
    tickerId: execution.ticker_id,
    receiptIds: [...books.receiptIds, execution.receipt_id],
  };
}

/** Show the optimistic absolute balance until the snapshot already includes that receipt. */
export function shownAmount(server: string | null, lastReceiptId: string | null, books: OptimisticBooks | null, optimistic?: string): string | null {
  const latest = books?.receiptIds.at(-1);
  if (!books || !latest || lastReceiptId === latest) return server;
  return optimistic ?? books.cash;
}
