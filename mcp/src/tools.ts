// The XTAL tools, shared by the MCP server (server.ts) and the local viewer (agent.ts).
import { z } from 'zod';
import type { Xtal } from './xtal.ts';

const symbol = z.string().describe('Coin symbol or name, as listed by get_market');
const side = z.enum(['buy', 'sell']);
const amount = z
  .union([z.string(), z.number()])
  .describe('For buy: XT to spend, fee included (e.g. "25.50"). For sell: number of coins, or "all".');

export type Tool = {
  name: string;
  description: string;
  schema: z.ZodObject;
  /** True for the one tool that moves money. */
  trades: boolean;
  run: (xtal: Xtal, input: any) => Promise<unknown>;
};

export const TOOLS: Tool[] = [
  {
    name: 'get_market',
    description: 'Current XTAL prices, your cash, holdings and rank, trading rules, and upcoming big moves. XT is game money.',
    schema: z.object({}),
    trades: false,
    run: (xtal) => xtal.market(),
  },
  {
    name: 'get_price_history',
    description: 'Price history of one coin.',
    schema: z.object({ symbol, range: z.enum(['10m', '30m', '1h', '1d', '7d']).default('1h') }),
    trades: false,
    run: (xtal, input) => xtal.history(input.symbol, input.range),
  },
  { name: 'get_leaderboard', description: "This season's standings.", schema: z.object({}), trades: false, run: (xtal) => xtal.leaderboard() },
  { name: 'get_my_trades', description: 'Your latest 50 trades, newest first.', schema: z.object({}), trades: false, run: (xtal) => xtal.myTrades() },
  {
    name: 'get_quote',
    description: 'What a buy or sell would get right now. Does not trade.',
    schema: z.object({ side, symbol, amount }),
    trades: false,
    run: (xtal, input) => xtal.quote(input.side, input.symbol, input.amount),
  },
  {
    name: 'place_trade',
    description: 'Buy or sell for real on your XTAL account. Trade only when the user (or your bot strategy) asked for it. One trade every 2 seconds.',
    schema: z.object({
      side,
      symbol,
      amount,
      max_slippage_percent: z.number().min(0).max(50).default(1).describe('Refuse the trade if the price is worse than the quote by more than this'),
    }),
    trades: true,
    run: (xtal, input) => xtal.trade(input.side, input.symbol, input.amount, input.max_slippage_percent),
  },
];

/** Errors from the game carry a code; keep it in the text so Claude can act on it. */
export function describeError(error: unknown): string {
  const code = (error as { code?: unknown }).code;
  const message = error instanceof Error ? error.message : String(error);
  return typeof code === 'string' ? `${code}: ${message}` : message;
}
