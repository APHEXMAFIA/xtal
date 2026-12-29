import type { SupabaseClient } from '@supabase/supabase-js';

export type ChatActionCard =
  | {
      kind: 'trade';
      side: 'buy' | 'sell';
      symbol: string;
      coins: string;
      grossCash: string;
      netCash: string;
      fee: string;
      receiptId: string;
    }
  | {
      kind: 'quote';
      side: 'buy' | 'sell';
      symbol: string;
      fee: string;
      estimatedOut: string;
      ok: boolean;
      code?: string;
    }
  | {
      kind: 'wallet';
      netWorth: string;
      cash: string;
      rank: string | null;
      returnBps: string | null;
      holdings: { symbol: string; coins: string; valueCash: string }[];
    }
  | {
      kind: 'market';
      tickers: { id: string; symbol: string; priceXt: string; changeBps: string }[];
    };

export type AgentChatReply = {
  reply: string;
  mode: 'llm' | 'builtin';
  cards: ChatActionCard[];
};

type SnapshotTicker = {
  id: string;
  symbol: string;
  name: string;
  pool_cash: string;
  pool_coins: string;
  price_e8: string;
  max_trade_cash: string;
  change_bps: string;
};

type SnapshotHolding = {
  ticker_id: string;
  coins: string;
  liquidation_value: string;
};

type SnapshotPayload = {
  snapshot?: {
    player: {
      username: string;
      in_season: boolean;
      cash: string | null;
      net_worth: string | null;
      pct_return_bps: string | null;
      rank: string | null;
    };
    rules: {
      min_trade_cash: string;
      fee_bps: string;
    };
    tickers: SnapshotTicker[];
    holdings: SnapshotHolding[];
  };
};

const fmtCash = (atoms: string | null | undefined): string => {
  if (!atoms) return '0.00';
  const neg = atoms.startsWith('-');
  const raw = neg ? atoms.slice(1) : atoms;
  const padded = raw.padStart(3, '0');
  const whole = padded.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '−' : ''}${whole}.${padded.slice(-2)}`;
};

const fmtPriceE8 = (e8: string): string => {
  // price_e8 is cash atoms per whole coin * 10000 -> divide by 10000 for XT with 2 decimals
  const v = BigInt(e8);
  const cents = v / 10000n;
  return fmtCash(cents.toString());
};

const fmtCoins = (atoms: string): string => {
  const padded = atoms.padStart(7, '0');
  const whole = padded.slice(0, -6).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = padded.slice(-6, -4);
  return `${whole}.${frac}`;
};

const fmtBps = (bps: string | null | undefined): string => {
  if (!bps) return '0.00%';
  const n = Number(bps);
  if (!Number.isFinite(n)) return '—';
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return `${sign}${(Math.abs(n) / 100).toFixed(2)}%`;
};

const parseDecimalToAtoms = (raw: string, scale: number): bigint | null => {
  const cleaned = raw.replace(/,/g, '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const [w, f = ''] = cleaned.split('.');
  if (f.length > scale) return BigInt(w + f.slice(0, scale));
  return BigInt(w + f.padEnd(scale, '0'));
};

async function getSnapshot(db: SupabaseClient) {
  const { data, error } = await db.rpc('get_snapshot');
  if (error || !data) throw new Error(error?.message ?? 'SNAPSHOT_UNAVAILABLE');
  const payload = data as SnapshotPayload;
  if (!payload.snapshot) return data as NonNullable<SnapshotPayload['snapshot']>;
  return payload.snapshot;
}

function findTicker(tickers: SnapshotTicker[], text: string): SnapshotTicker | null {
  const upper = text.toUpperCase();
  const sorted = [...tickers].sort((a, b) => b.symbol.length - a.symbol.length);
  for (const t of sorted) {
    const re = new RegExp(`\\b\\$?${t.symbol}\\b`);
    if (re.test(upper)) return t;
  }
  for (const t of sorted) {
    if (t.name && upper.includes(t.name.toUpperCase())) return t;
  }
  return null;
}

async function runToolQuote(db: SupabaseClient, ticker: SnapshotTicker, side: 'buy' | 'sell', amount: bigint) {
  const { data, error } = await db.rpc('quote_trade', {
    p_ticker_id: ticker.id,
    p_side: side,
    p_amount: amount.toString(),
  });
  if (error) return { ok: false, code: error.message };
  return data as {
    ok: boolean;
    code?: string;
    fee?: string;
    coins?: string;
    net_cash?: string;
    gross_cash?: string;
    max_cash?: string;
  };
}

async function runToolTrade(db: SupabaseClient, ticker: SnapshotTicker, side: 'buy' | 'sell', amount: bigint) {
  const quote = await runToolQuote(db, ticker, side, amount);
  if (!quote.ok) {
    return {
      ok: false,
      code: quote.code ?? 'TRADE_REJECTED',
      maxCash: quote.max_cash,
    };
  }
  const est = BigInt(side === 'buy' ? (quote.coins ?? '0') : (quote.net_cash ?? '0'));
  // 5% slippage protection matching the web UI.
  const minOut = (est * 95n) / 100n;
  const { data, error } = await db.rpc('execute_trade', {
    p_ticker_id: ticker.id,
    p_side: side,
    p_amount: amount.toString(),
    p_min_out: minOut.toString(),
  });
  if (error) return { ok: false, code: error.message };
  return { ok: true, execution: data as { receipt_id: string; coins: string; gross_cash: string; net_cash: string; fee: string } };
}

function walletCard(snap: NonNullable<SnapshotPayload['snapshot']>): Extract<ChatActionCard, { kind: 'wallet' }> {
  const holdings = snap.holdings
    .filter((h) => BigInt(h.coins) > 0n)
    .map((h) => ({
      symbol: snap.tickers.find((t) => t.id === h.ticker_id)?.symbol ?? `#${h.ticker_id}`,
      coins: fmtCoins(h.coins),
      valueCash: fmtCash(h.liquidation_value),
    }));
  return {
    kind: 'wallet',
    netWorth: fmtCash(snap.player.net_worth),
    cash: fmtCash(snap.player.cash),
    rank: snap.player.rank,
    returnBps: snap.player.pct_return_bps,
    holdings,
  };
}

function marketCard(snap: NonNullable<SnapshotPayload['snapshot']>, sort: 'movers' | 'all' = 'movers'): Extract<ChatActionCard, { kind: 'market' }> {
  const list = [...snap.tickers];
  if (sort === 'movers') {
    list.sort((a, b) => Math.abs(Number(b.change_bps)) - Math.abs(Number(a.change_bps)));
  }
  return {
    kind: 'market',
    tickers: list.slice(0, 8).map((t) => ({
      id: t.id,
      symbol: t.symbol,
      priceXt: fmtPriceE8(t.price_e8),
      changeBps: t.change_bps,
    })),
  };
}

async function runBuiltinAgent(db: SupabaseClient, message: string): Promise<AgentChatReply> {
  const snap = await getSnapshot(db);
  const lower = message.toLowerCase().trim();
  const cards: ChatActionCard[] = [];

  if (!snap.player.in_season) {
    return {
      reply: 'Your account is not in the current season yet, so there is no wallet to trade with.',
      mode: 'builtin',
      cards,
    };
  }

  // Intent 1: Quote
  const isQuote = /\b(quote|estimate|how much|preview)\b/.test(lower);
  const isBuy = /\b(buy|ape|long|pick up|grab|invest)\b/.test(lower);
  const isSell = /\b(sell|dump|exit|close|cash out)\b/.test(lower);
  const ticker = findTicker(snap.tickers, message);

  if ((isBuy || isSell) && ticker) {
    const side: 'buy' | 'sell' = isSell && !isBuy ? 'sell' : 'buy';
    let amount: bigint | null = null;
    const held = BigInt(snap.holdings.find((h) => h.ticker_id === ticker.id)?.coins ?? '0');
    const availableCash = BigInt(snap.player.cash ?? '0');
    const maxTrade = BigInt(ticker.max_trade_cash);

    const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(lower);
    const numMatch = /(\d+(?:,\d{3})*(?:\.\d+)?)/.exec(lower.replace(/\d+(?:\.\d+)?\s*%/, ''));

    if (/\b(all|max|everything|full)\b/.test(lower)) {
      amount = side === 'buy' ? (availableCash < maxTrade ? availableCash : maxTrade) : held;
    } else if (pctMatch) {
      const pct = Math.min(100, Math.max(1, Math.round(Number(pctMatch[1]))));
      if (side === 'buy') {
        const share = (availableCash * BigInt(pct)) / 100n;
        amount = share > maxTrade ? maxTrade : share;
      } else {
        amount = (held * BigInt(pct)) / 100n;
      }
    } else if (numMatch) {
      amount = parseDecimalToAtoms(numMatch[1], side === 'buy' ? 2 : 6);
    }

    if (amount === null || amount <= 0n) {
      return {
        reply:
          side === 'buy'
            ? `Tell me how much XT to buy of ${ticker.symbol} (e.g. "buy 10 XT of ${ticker.symbol}" or "buy 50% of ${ticker.symbol}").`
            : `You hold ${fmtCoins(held.toString())} ${ticker.symbol}. Tell me how much to sell (e.g. "sell all ${ticker.symbol}" or "sell 50% of ${ticker.symbol}").`,
        mode: 'builtin',
        cards,
      };
    }

    if (isQuote) {
      const q = await runToolQuote(db, ticker, side, amount);
      cards.push({
        kind: 'quote',
        side,
        symbol: ticker.symbol,
        fee: q.fee ? `${fmtCash(q.fee)} XT` : '—',
        estimatedOut: q.ok
          ? side === 'buy'
            ? `${fmtCoins(q.coins ?? '0')} ${ticker.symbol}`
            : `${fmtCash(q.net_cash ?? '0')} XT`
          : '—',
        ok: q.ok,
        code: q.code,
      });
      return {
        reply: q.ok
          ? `Quote for ${side === 'buy' ? `buying ${fmtCash(amount.toString())} XT of` : `selling ${fmtCoins(amount.toString())}`} ${ticker.symbol}: estimated ${side === 'buy' ? `${fmtCoins(q.coins ?? '0')} ${ticker.symbol}` : `${fmtCash(q.net_cash ?? '0')} XT`} (fee ${fmtCash(q.fee ?? '0')} XT). Say "${side} ${side === 'buy' ? `${fmtCash(amount.toString())} XT of` : 'all'} ${ticker.symbol}" to execute.`
          : `That trade cannot go through right now (${q.code}).`,
        mode: 'builtin',
        cards,
      };
    }

    const res = await runToolTrade(db, ticker, side, amount);
    if (!res.ok) {
      const hint =
        res.code === 'ABOVE_MAXIMUM' && res.maxCash
          ? ` The max trade limit for ${ticker.symbol} is ${fmtCash(res.maxCash)} XT.`
          : '';
      return {
        reply: `Couldn't execute that ${side} on ${ticker.symbol}: ${res.code}.${hint}`,
        mode: 'builtin',
        cards: [walletCard(snap)],
      };
    }
    const ex = res.execution!;
    cards.push({
      kind: 'trade',
      side,
      symbol: ticker.symbol,
      coins: fmtCoins(ex.coins),
      grossCash: fmtCash(ex.gross_cash),
      netCash: fmtCash(ex.net_cash),
      fee: fmtCash(ex.fee),
      receiptId: ex.receipt_id,
    });
    const fresh = await getSnapshot(db);
    cards.push(walletCard(fresh));
    return {
      reply:
        side === 'buy'
          ? `Done! Bought ${fmtCoins(ex.coins)} ${ticker.symbol} for ${fmtCash(ex.gross_cash)} XT (fee ${fmtCash(ex.fee)} XT, receipt #${ex.receipt_id}).`
          : `Done! Sold ${fmtCoins(ex.coins)} ${ticker.symbol} for ${fmtCash(ex.net_cash)} XT after ${fmtCash(ex.fee)} XT fee (receipt #${ex.receipt_id}).`,
      mode: 'builtin',
      cards,
    };
  }

  // Intent 2: Wallet / balance / holdings / rank
  if (/\b(wallet|balance|cash|portfolio|holdings|bags?|rank|net worth|p&l|pnl|how am i doing)\b/.test(lower)) {
    const wc = walletCard(snap);
    return {
      reply: `Your wallet is worth ${wc.netWorth} XT (${wc.cash} XT cash), return ${fmtBps(wc.returnBps)}${wc.rank ? `, ranked #${wc.rank}` : ''}. You hold ${wc.holdings.length} ${wc.holdings.length === 1 ? 'coin' : 'coins'}.`,
      mode: 'builtin',
      cards: [wc],
    };
  }

  // Intent 3: Market / movers / prices
  if (/\b(market|price|prices|mover|movers|top|pump|dump|coins?|tickers?|hot|best|worst)\b/.test(lower) || ticker) {
    const mc = marketCard(snap, 'movers');
    const top = mc.tickers[0];
    return {
      reply: top
        ? `Here are the biggest movers right now across ${snap.tickers.length} live coins. Top mover: ${top.symbol} at ${top.priceXt} XT (${fmtBps(top.changeBps)}).`
        : 'Market data is loaded.',
      mode: 'builtin',
      cards: [mc],
    };
  }

  // Default help message with live context.
  return {
    reply: `I'm your XTAL trading agent. You have ${fmtCash(snap.player.cash)} XT cash and ${snap.tickers.length} live coins. Try:\n• "Show my wallet"\n• "Top movers"\n• "Buy 10 XT of LOSI"\n• "Quote 50% of VORT"\n• "Sell all ROGUE"`,
    mode: 'builtin',
    cards: [],
  };
}

/**
 * Optional LLM tool-calling mode when OPENAI_API_KEY (or AI_GATEWAY_API_KEY) is configured in Vercel.
 * Falls back cleanly to the built-in instant trading agent when no external LLM key is set.
 */
async function runLlmAgent(
  db: SupabaseClient,
  messages: { role: 'user' | 'assistant'; content: string }[],
): Promise<AgentChatReply | null> {
  const apiKey = process.env.OPENAI_API_KEY || process.env.AI_GATEWAY_API_KEY;
  if (!apiKey) return null;
  const baseUrl = process.env.AI_GATEWAY_API_KEY
    ? 'https://ai-gateway.vercel.sh/v1/chat/completions'
    : 'https://api.openai.com/v1/chat/completions';
  const model = process.env.XTAL_AI_MODEL || (process.env.AI_GATEWAY_API_KEY ? 'openai/gpt-4o-mini' : 'gpt-4o-mini');

  const tools = [
    {
      type: 'function',
      function: {
        name: 'get_wallet',
        description: 'Read the player wallet: cash, net worth, rank, return, holdings, and all live tickers.',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'quote_trade',
        description: 'Get a live quote before buying or selling a ticker.',
        parameters: {
          type: 'object',
          properties: {
            symbol: { type: 'string', description: 'Ticker symbol e.g. LOSI' },
            side: { type: 'string', enum: ['buy', 'sell'] },
            amount: { type: 'string', description: 'Buy in XT (e.g. "10"), sell in coins (e.g. "0.5") or "all".' },
          },
          required: ['symbol', 'side', 'amount'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'execute_trade',
        description: 'Execute a buy or sell trade on the player account when the user asks to trade.',
        parameters: {
          type: 'object',
          properties: {
            symbol: { type: 'string', description: 'Ticker symbol e.g. LOSI' },
            side: { type: 'string', enum: ['buy', 'sell'] },
            amount: { type: 'string', description: 'Buy in XT (e.g. "10"), sell in coins (e.g. "0.5") or "all".' },
          },
          required: ['symbol', 'side', 'amount'],
        },
      },
    },
  ];

  const cards: ChatActionCard[] = [];
  const convo: Record<string, unknown>[] = [
    {
      role: 'system',
      content:
        'You are the XTAL AI Trader — a sharp, concise fake-money meme-ticker trading agent inside XTAL. Always use tools to check live prices/wallets and execute trades requested by the user. Never invent prices or receipts.',
    },
    ...messages.slice(-10).map((m) => ({ role: m.role, content: m.content })),
  ];

  for (let step = 0; step < 4; step++) {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: convo, tools, tool_choice: 'auto' }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      choices?: { message?: { role: string; content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
    };
    const msg = json.choices?.[0]?.message;
    if (!msg) return null;
    convo.push(msg as Record<string, unknown>);

    if (!msg.tool_calls?.length) {
      return { reply: msg.content ?? 'Done.', mode: 'llm', cards };
    }

    const snap = await getSnapshot(db);
    for (const tc of msg.tool_calls) {
      let args: { symbol?: string; side?: 'buy' | 'sell'; amount?: string } = {};
      try {
        args = JSON.parse(tc.function.arguments || '{}');
      } catch {
        // empty
      }
      let out: unknown = {};
      if (tc.function.name === 'get_wallet') {
        cards.push(walletCard(snap));
        cards.push(marketCard(snap, 'movers'));
        out = {
          cash_xt: fmtCash(snap.player.cash),
          net_worth_xt: fmtCash(snap.player.net_worth),
          rank: snap.player.rank,
          return: fmtBps(snap.player.pct_return_bps),
          holdings: snap.holdings.map((h) => ({
            symbol: snap.tickers.find((t) => t.id === h.ticker_id)?.symbol,
            coins: fmtCoins(h.coins),
            sell_value_xt: fmtCash(h.liquidation_value),
          })),
          tickers: snap.tickers.map((t) => ({
            symbol: t.symbol,
            price_xt: fmtPriceE8(t.price_e8),
            change: fmtBps(t.change_bps),
            max_trade_xt: fmtCash(t.max_trade_cash),
          })),
        };
      } else if (tc.function.name === 'quote_trade' || tc.function.name === 'execute_trade') {
        const t = findTicker(snap.tickers, args.symbol ?? '');
        const side = args.side === 'sell' ? 'sell' : 'buy';
        if (!t) {
          out = { ok: false, code: 'TICKER_NOT_FOUND' };
        } else {
          const held = BigInt(snap.holdings.find((h) => h.ticker_id === t.id)?.coins ?? '0');
          const avail = BigInt(snap.player.cash ?? '0');
          const maxCap = BigInt(t.max_trade_cash);
          const rawAmt = String(args.amount ?? '').toLowerCase().trim();
          const amt =
            rawAmt === 'all' || rawAmt === 'max'
              ? side === 'buy'
                ? avail < maxCap
                  ? avail
                  : maxCap
                : held
              : parseDecimalToAtoms(rawAmt, side === 'buy' ? 2 : 6);
          if (!amt || amt <= 0n) {
            out = { ok: false, code: 'INVALID_AMOUNT' };
          } else if (tc.function.name === 'quote_trade') {
            const q = await runToolQuote(db, t, side, amt);
            cards.push({
              kind: 'quote',
              side,
              symbol: t.symbol,
              fee: q.fee ? `${fmtCash(q.fee)} XT` : '—',
              estimatedOut: q.ok ? (side === 'buy' ? `${fmtCoins(q.coins ?? '0')} ${t.symbol}` : `${fmtCash(q.net_cash ?? '0')} XT`) : '—',
              ok: q.ok,
              code: q.code,
            });
            out = q;
          } else {
            const ex = await runToolTrade(db, t, side, amt);
            if (ex.ok && ex.execution) {
              cards.push({
                kind: 'trade',
                side,
                symbol: t.symbol,
                coins: fmtCoins(ex.execution.coins),
                grossCash: fmtCash(ex.execution.gross_cash),
                netCash: fmtCash(ex.execution.net_cash),
                fee: fmtCash(ex.execution.fee),
                receiptId: ex.execution.receipt_id,
              });
            }
            out = ex;
          }
        }
      }
      convo.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out) });
    }
  }
  return { reply: 'Done.', mode: 'llm', cards };
}

export async function handleAgentChat(
  db: SupabaseClient,
  messages: { role: 'user' | 'assistant'; content: string }[],
): Promise<AgentChatReply> {
  const latest = messages[messages.length - 1]?.content ?? '';
  const llm = await runLlmAgent(db, messages).catch(() => null);
  if (llm) return llm;
  return runBuiltinAgent(db, latest);
}
