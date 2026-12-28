#!/usr/bin/env node
// XTAL MCP server (stdio). Lets an MCP client such as Claude read the market and trade as one player.
// stdout carries the protocol, so anything for humans goes to stderr.
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { fromEnv, type Xtal } from './xtal.ts';

let client: Xtal | undefined;
const xtal = () => (client ??= fromEnv());

async function answer(work: () => Promise<unknown>) {
  try {
    return { content: [{ type: 'text' as const, text: JSON.stringify(await work(), null, 2) }] };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: 'text' as const, text: typeof code === 'string' ? `${code}: ${message}` : message }], isError: true };
  }
}

const symbol = z.string().describe('Coin symbol or name, as listed by get_market');
const side = z.enum(['buy', 'sell']);
const amount = z
  .union([z.string(), z.number()])
  .describe('For buy: XT to spend, fee included (e.g. "25.50"). For sell: number of coins, or "all".');
const readOnly = { readOnlyHint: true, openWorldHint: true };

function createServer() {
  const server = new McpServer({ name: 'xtal', version: '0.1.0' });

  server.registerTool(
    'get_market',
    { description: 'Current XTAL prices, your cash, holdings and rank, trading rules, and upcoming big moves. XT is game money.', annotations: readOnly },
    () => answer(() => xtal().market()),
  );
  server.registerTool(
    'get_price_history',
    { description: 'Price history of one coin.', inputSchema: z.object({ symbol, range: z.enum(['10m', '30m', '1h', '1d', '7d']).default('1h') }), annotations: readOnly },
    (input) => answer(() => xtal().history(input.symbol, input.range)),
  );
  server.registerTool('get_leaderboard', { description: 'This season\'s standings.', annotations: readOnly }, () => answer(() => xtal().leaderboard()));
  server.registerTool('get_my_trades', { description: 'Your latest 50 trades, newest first.', annotations: readOnly }, () => answer(() => xtal().myTrades()));
  server.registerTool(
    'get_quote',
    { description: 'What a buy or sell would get right now. Does not trade.', inputSchema: z.object({ side, symbol, amount }), annotations: readOnly },
    (input) => answer(() => xtal().quote(input.side, input.symbol, input.amount)),
  );
  server.registerTool(
    'place_trade',
    {
      description: 'Buy or sell for real on your XTAL account. Trade only when the user (or your bot strategy) asked for it. One trade every 2 seconds.',
      inputSchema: z.object({
        side,
        symbol,
        amount,
        max_slippage_percent: z.number().min(0).max(50).default(1).describe('Refuse the trade if the price is worse than the quote by more than this'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    (input) => answer(() => xtal().trade(input.side, input.symbol, input.amount, input.max_slippage_percent)),
  );
  return server;
}

serveStdio(createServer);
console.error('XTAL MCP server ready');
