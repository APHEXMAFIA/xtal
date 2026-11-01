import { evaluateTrade } from "./economy";
import { quotedIntent } from "./live-display";
import { stillAhead } from "./pump-guard";
import type { Intent, WireQuote, WireSnapshot, TradeReceipt } from "./wire";
export function localQuote(snapshot: WireSnapshot, intent: Intent): WireQuote {
    const t = snapshot.tickers.find(t => t.id === intent.tickerId);
    if (!t || !snapshot.season)
        return { ok: false, code: "TICKER_UNAVAILABLE" };
    if (snapshot.season.status !== "open")
        return { ok: false, code: snapshot.season.status === "halted" ? "TRADING_HALTED" : "SEASON_CLOSED" };
    if (!snapshot.player.in_season || snapshot.player.cash === null)
        return { ok: false, code: "NOT_A_PLAYER" };
    if (stillAhead(t.paused_until, snapshot.server_time))
        return { ok: false, code: "TICKER_PAUSED", paused_until: t.paused_until! };
    const held = snapshot.holdings.find(h => h.ticker_id === t.id);
    if (intent.side === "sell" && stillAhead(held?.sellable_at, snapshot.server_time))
        return { ok: false, code: "SELL_COOLDOWN", sellable_at: held!.sellable_at! };
    const rules = snapshot.rules;
    const value = evaluateTrade(intent.side, BigInt(intent.amount), BigInt(t.pool_cash), BigInt(t.pool_coins), BigInt(snapshot.player.cash), BigInt(snapshot.holdings.find(h => h.ticker_id === t.id)?.coins ?? "0"), { feeBps: BigInt(rules.fee_bps), minTrade: BigInt(rules.min_trade_cash), maxTradePctBps: BigInt(rules.max_trade_pct_bps), maxTradeFloor: BigInt(rules.max_trade_floor_cash ?? "0") });
    return { ok: value.code === "OK", code: value.code, season_id: snapshot.season.id, ticker_id: t.id, side: intent.side, amount: intent.amount, gross_cash: value.gross.toString(), fee: value.fee.toString(), net_cash: value.net.toString(), coins: value.coins.toString(), min_cash: rules.min_trade_cash, max_cash: value.maxCash.toString(), pool_cash: t.pool_cash, pool_coins: t.pool_coins, quoted_at: snapshot.server_time };
}
/** One explicit trade, then at most one read-only re-quote. Never automatically re-execute. */
export async function submitPreviewTrade(api: {
    trade: (i: Intent) => Promise<TradeReceipt>;
    quote: (i: Intent) => Promise<WireQuote>;
}, intent: Intent, quote: WireQuote, season: string) {
    try {
        const receipt = await api.trade(quotedIntent(intent, quote, season));
        return { kind: "executed" as const, execution: receipt.execution, replayed: receipt.replayed };
    }
    catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "SLIPPAGE"))
            throw error;
        const next = await api.quote(intent);
        if (next.ok && (next.ticker_id !== intent.tickerId || next.side !== intent.side || next.amount !== intent.amount || next.season_id !== season))
            throw new Error("New quote does not match this order.");
        return { kind: "moved" as const, quote: next };
    }
}
