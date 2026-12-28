// XTAL client for bots. Uses the same HTTP API as the website (docs/backend-contract.md), signed in as one
// player, so every game rule (fees, trade caps, cooldowns, pauses, rate limit) applies exactly as in the browser.
// Money is handled as BigInt "atoms" and shown as decimal strings; it is never converted to a float.
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const DEFAULT_URL = 'https://xtal-market.vercel.app';
const CASH_SCALE = 2; // hundredths of XT
const COIN_SCALE = 6; // millionths of a coin
const PRICE_SCALE = 4; // price_e8 = XT per coin x 10^4
export const RANGES = { '10m': 10, '30m': 30, '1h': 60, '1d': 1440, '7d': 10080 } as const;
export type Range = keyof typeof RANGES;
export type Side = 'buy' | 'sell';

const EXPLAIN: Record<string, string> = {
  INVALID_CREDENTIALS: 'Sign-in failed. Check XTAL_USERNAME and XTAL_PASSWORD.',
  BELOW_MINIMUM: 'The trade is below the minimum size.',
  ABOVE_MAXIMUM: 'The trade is above the maximum size for this coin.',
  INSUFFICIENT_CASH: 'Not enough cash.',
  INSUFFICIENT_HOLDINGS: 'You do not hold that many coins.',
  MARKET_CLOSED: 'The market is closed (school hours).',
  TRADING_HALTED: 'Trading is paused by the game owner or a safety check.',
  SEASON_CLOSED: 'No season is open to this account right now.',
  NOT_A_PLAYER: 'This account has no wallet in the current season.',
  ACCOUNT_SUSPENDED: 'This account is suspended.',
  RATE_LIMITED: 'Too fast: one trade every 2 seconds.',
  SLIPPAGE: 'The price moved past your slippage limit. Nothing was traded.',
  TICKER_PAUSED: 'Trading on this coin is paused after a fast price move.',
  SELL_COOLDOWN: 'This coin was just bought and cannot be sold yet.',
  TICKER_UNAVAILABLE: 'That coin is not available this season.',
};

export class XtalError extends Error {
  code: string;
  status: number;
  constructor(code: string, status = 0, detail?: string) {
    super(detail ?? EXPLAIN[code] ?? `XTAL refused the request (${code}).`);
    this.name = 'XtalError';
    this.code = code;
    this.status = status;
  }
}

/** "12.5" at scale 2 -> 1250n. Rejects anything that is not a plain positive decimal with at most `scale` places. */
export function toAtoms(value: string | number, scale: number): bigint {
  const text = String(value).trim();
  const match = /^(\d{1,15})(?:\.(\d+))?$/.exec(text);
  const fraction = match?.[2] ?? '';
  const atoms = match && fraction.length <= scale ? BigInt(match[1] + fraction.padEnd(scale, '0')) : 0n;
  if (atoms <= 0n) throw new XtalError('INVALID_AMOUNT', 0, `"${text}" is not a positive amount with at most ${scale} decimals.`);
  return atoms;
}

/** 1250n at scale 2 -> "12.50". */
export function fromAtoms(atoms: string | bigint, scale: number): string {
  const n = BigInt(atoms);
  const digits = (n < 0n ? -n : n).toString().padStart(scale + 1, '0');
  return `${n < 0n ? '-' : ''}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

const cash = (v: string | null | undefined) => (v == null ? null : fromAtoms(v, CASH_SCALE));
const coins = (v: string) => fromAtoms(v, COIN_SCALE);
const price = (v: string) => fromAtoms(v, PRICE_SCALE);
const percent = (bps: string | null | undefined) => (bps == null ? null : Number(bps) / 100);

export type Options = {
  username: string;
  password: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Pause between attempts to settle an unknown trade outcome. */
  retryMs?: number;
};

export class Xtal {
  #base: URL;
  #username: string;
  #password: string;
  #fetch: typeof fetch;
  #retryMs: number;
  #cookies = new Map<string, string>();
  #signingIn?: Promise<void>;

  constructor(options: Options) {
    this.#base = new URL(options.baseUrl ?? DEFAULT_URL);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(this.#base.hostname);
    if (this.#base.protocol !== 'https:' && !local) throw new Error('XTAL_URL must use https, or the password would be sent in the clear.');
    this.#username = options.username;
    this.#password = options.password;
    this.#fetch = options.fetch ?? fetch;
    this.#retryMs = options.retryMs ?? 2000;
  }

  // ---- transport

  async #send(path: string, body?: unknown): Promise<any> {
    const headers: Record<string, string> = {};
    if (this.#cookies.size) headers.cookie = [...this.#cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      headers.origin = this.#base.origin; // the API refuses POSTs from other origins
    }
    const response = await this.#fetch(new URL(path, this.#base), {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(';', 1)[0];
      const at = pair.indexOf('=');
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1);
      if (!value || /;\s*max-age=0\b/i.test(line)) this.#cookies.delete(name);
      else this.#cookies.set(name, value);
    }
    const json: any = await response.json().catch(() => null);
    if (!response.ok || !json) throw new XtalError(json?.error?.code ?? 'UNAVAILABLE', response.status);
    return json;
  }

  #signIn(): Promise<void> {
    this.#signingIn ??= this.#send('/api/xtal/sign-in', { username: this.#username, password: this.#password })
      .then(() => {})
      .catch((error) => {
        this.#signingIn = undefined; // try again on the next call, not in a loop
        throw error;
      });
    return this.#signingIn;
  }

  /** Signed-in request. A 401 means nothing ran, so signing in again and resending once is safe. */
  async #call(path: string, body?: unknown): Promise<any> {
    await this.#signIn();
    try {
      return await this.#send(path, body);
    } catch (error) {
      if (!(error instanceof XtalError) || error.status !== 401) throw error;
      this.#signingIn = undefined;
      this.#cookies.clear();
      await this.#signIn();
      return this.#send(path, body);
    }
  }

  async #snapshot(): Promise<any> {
    return this.#call('/api/xtal/snapshot');
  }

  #ticker(snapshot: any, symbol: string): any {
    const wanted = symbol.trim().toLowerCase();
    const tickers: any[] = snapshot.tickers;
    const found = tickers.find((t) => t.symbol.toLowerCase() === wanted || t.name.toLowerCase() === wanted);
    if (!found) throw new XtalError('TICKER_UNAVAILABLE', 0, `No coin "${symbol}". Available: ${tickers.map((t) => t.symbol).join(', ')}.`);
    return found;
  }

  // ---- reading

  /** Prices, your wallet and holdings. Like having the site open, this also lets the market take its next step. */
  async market() {
    const { market } = await this.#call('/api/xtal/market');
    const { snapshot } = await this.#snapshot();
    const player = snapshot.player;
    return {
      time: snapshot.server_time as string,
      season: snapshot.season ? { status: snapshot.season.status as string, endsAt: snapshot.season.ends_at as string } : null,
      regime: (market.regime ?? null) as string | null,
      you: {
        username: player.username as string,
        cash: cash(player.cash),
        netWorth: cash(player.net_worth),
        returnPercent: percent(player.pct_return_bps),
        rank: player.rank as string | null,
      },
      rules: { feePercent: percent(snapshot.rules.fee_bps), minTrade: cash(snapshot.rules.min_trade_cash) },
      coins: (snapshot.tickers as any[]).map((t) => {
        const held = (snapshot.holdings as any[]).find((h) => h.ticker_id === t.id);
        const event = (market.events as any[] | undefined)?.find((e) => e.ticker_id === t.id);
        return {
          symbol: t.symbol as string,
          name: t.name as string,
          price: price(t.price_e8),
          seasonChangePercent: percent(t.change_bps),
          maxTrade: cash(t.max_trade_cash),
          holding: held ? coins(held.coins) : '0',
          holdingValue: held ? cash(held.liquidation_value) : '0.00',
          sellableAt: (held?.sellable_at ?? null) as string | null,
          pausedUntil: (t.paused_until ?? null) as string | null,
          bigMove: event ? { phase: event.phase as string, until: event.until as string } : null,
        };
      }),
    };
  }

  async history(symbol: string, range: Range = '1h') {
    const { snapshot } = await this.#snapshot();
    const ticker = this.#ticker(snapshot, symbol);
    const { chart } = await this.#call(`/api/xtal/chart?ticker=${ticker.id}&minutes=${RANGES[range]}`);
    return {
      symbol: ticker.symbol as string,
      range,
      points: (chart.points as any[]).map((p) => ({ time: p.t as string, price: price(p.price_e8) })),
    };
  }

  async leaderboard() {
    const { leaderboard } = await this.#snapshot();
    return (leaderboard as any[]).map((r) => ({ rank: r.rank as string, username: r.username as string, returnPercent: percent(r.pct_return_bps), isYou: r.is_you as boolean }));
  }

  /** Your latest 50 trades, newest first. */
  async myTrades() {
    const { snapshot } = await this.#snapshot();
    const { trades } = await this.#call('/api/xtal/trades');
    return (trades as any[]).map((t) => ({
      time: t.executed_at as string,
      symbol: (snapshot.tickers as any[]).find((x) => x.id === t.ticker_id)?.symbol ?? `#${t.ticker_id}`,
      side: t.side as Side,
      coins: coins(t.coins),
      cash: cash(t.net_cash),
      fee: cash(t.fee),
    }));
  }

  // ---- trading. buy amounts are XT to spend; sell amounts are coins, or "all".

  async #prepare(side: Side, symbol: string, amount: string | number) {
    const { snapshot } = await this.#snapshot();
    const ticker = this.#ticker(snapshot, symbol);
    let atoms: bigint;
    if (side === 'sell' && String(amount).trim().toLowerCase() === 'all') {
      const held = (snapshot.holdings as any[]).find((h) => h.ticker_id === ticker.id);
      if (!held || BigInt(held.coins) <= 0n) throw new XtalError('INSUFFICIENT_HOLDINGS', 0, `You hold no ${ticker.symbol}.`);
      atoms = BigInt(held.coins);
    } else atoms = toAtoms(amount, side === 'buy' ? CASH_SCALE : COIN_SCALE);
    const intent = { tickerId: ticker.id as string, side, amount: atoms.toString() };
    const { quote } = await this.#call('/api/xtal/quote', intent);
    if (!quote.ok) throw new XtalError(quote.code, 409);
    return { symbol: ticker.symbol as string, intent, quote };
  }

  /** What a trade would do right now. Never trades. */
  async quote(side: Side, symbol: string, amount: string | number) {
    const { symbol: found, quote } = await this.#prepare(side, symbol, amount);
    return side === 'buy'
      ? { side, symbol: found, spend: cash(quote.amount), fee: cash(quote.fee), receive: coins(quote.coins) }
      : { side, symbol: found, sell: coins(quote.amount), fee: cash(quote.fee), receive: cash(quote.net_cash) };
  }

  /** Trades for real, refusing a fill more than `maxSlippagePercent` worse than the quote. */
  async trade(side: Side, symbol: string, amount: string | number, maxSlippagePercent = 1) {
    if (!(maxSlippagePercent >= 0 && maxSlippagePercent <= 50)) throw new XtalError('INVALID_AMOUNT', 0, 'Slippage must be between 0 and 50 percent.');
    const { symbol: found, intent, quote } = await this.#prepare(side, symbol, amount);
    const expected = BigInt(side === 'buy' ? quote.coins : quote.net_cash);
    const floor = (expected * BigInt(10_000 - Math.round(maxSlippagePercent * 100))) / 10_000n;
    const order = { ...intent, minOut: (floor > 0n ? floor : 1n).toString(), requestId: randomUUID() };
    let execution: any;
    try {
      ({ execution } = await this.#call('/api/xtal/trade', order));
    } catch (error) {
      // A 4xx is a definite "nothing happened". Anything else may have traded: ask, never resend.
      if (error instanceof XtalError && error.status >= 400 && error.status < 500) throw error;
      execution = await this.#settle(order.requestId);
    }
    return {
      executed: true as const,
      side,
      symbol: found,
      coins: coins(execution.coins),
      cash: cash(execution.net_cash),
      fee: cash(execution.fee),
      cashLeft: cash(execution.wallet_cash),
      nowHolding: coins(execution.holding_coins),
      time: execution.executed_at as string,
    };
  }

  async #settle(requestId: string): Promise<any> {
    for (let attempt = 0; attempt < 3; attempt++) {
      await new Promise((done) => setTimeout(done, this.#retryMs));
      try {
        const { resolution } = await this.#call('/api/xtal/trade/resolve', { requestId });
        if (resolution.status === 'executed') return resolution.execution;
        throw new XtalError('NOT_EXECUTED', 409, 'The trade did not go through. It is safe to try again.');
      } catch (error) {
        if (error instanceof XtalError && error.code === 'NOT_EXECUTED') throw error;
      }
    }
    throw new XtalError('OUTCOME_UNKNOWN', 503, `Could not confirm whether the trade happened (request ${requestId}). Check your trades before trying again.`);
  }
}

/** A client from XTAL_USERNAME, XTAL_PASSWORD and XTAL_URL, read from the environment or mcp/.env. */
export function fromEnv(env: NodeJS.ProcessEnv = process.env): Xtal {
  if (env === process.env) {
    try {
      process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))); // real environment variables win
    } catch {
      // no mcp/.env
    }
  }
  const { XTAL_USERNAME: username, XTAL_PASSWORD: password, XTAL_URL: baseUrl } = env;
  if (!username || !password) throw new Error('Set XTAL_USERNAME and XTAL_PASSWORD (for example in mcp/.env).');
  return new Xtal({ username, password, baseUrl: baseUrl || undefined });
}
