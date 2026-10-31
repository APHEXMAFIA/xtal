// Trade rejections end to end: real Auth sessions (join route cookies), the real /quote and /trade routes,
// the real database, then the site's own request code reading the real response.
// A sell cooldown or a price-band pause that starts between the quote and the order must come back as that
// definite rejection (409), change nothing, and leave the player free to trade once it ends: never
// OUTCOME_UNKNOWN, which locks the trade box until a receipt check.
// Needs the app running against the local stack:  XTAL_APP_URL=http://127.0.0.1:3200 npm test
// Skipped when XTAL_APP_URL is unset; refuses any non-local address.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addCode, admit, closeAll, connect, freshSeason, invariants } from './helpers.ts';
import { WireError, wireRequest } from '../../lib/wire-api.ts';

const APP = process.env.XTAL_APP_URL ?? '';
const skip = APP ? false : 'set XTAL_APP_URL to the local app to run route tests';
if (APP && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(APP)) throw new Error('XTAL_APP_URL must be a local address');

let c: pg.Client;
let tickers: string[];
before(async () => { if (APP) c = await connect(); });
after(closeAll);
beforeEach(async () => { if (APP) ({ tickers } = await freshSeason(c)); });

const PASSWORD = 'trade-route-pass-9';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const setCfg = (key: string, value: number) => c.query(`update public.config set value = $2 where key = $1`, [key, value]);
const jar = (setCookies: string[]) => setCookies.map((s) => s.split(';')[0]).filter((kv) => !/=$/.test(kv)).join('; ');

async function call(path: string, cookie: string, body?: unknown) {
  const r = await fetch(APP + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie, origin: APP, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: JSON.parse(text), text };
}

// A real account through the join route (Auth sign-up and sign-in, HttpOnly session cookies), then admitted
// from the launch queue the way the admission job leaves it.
async function player(username: string) {
  const r = await fetch(APP + '/api/xtal/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: APP, 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
    body: JSON.stringify({ username, password: PASSWORD, code: await addCode(c) }),
  });
  assert.equal(r.status, 200, await r.clone().text());
  const id = (await c.query('select user_id from public.profiles where username = $1', [username])).rows[0].user_id;
  await admit(c, id);
  return { id, cookie: jar(r.headers.getSetCookie()) };
}

// Everything a trade could change, for one player and one coin.
async function state(userId: string, tickerId: string) {
  return (await c.query(`select
      (select cash::text from public.wallets w join public.seasons s on s.id = w.season_id and s.status = 'open' where w.user_id = $1) cash,
      (select coalesce(sum(coins), 0)::text from public.holdings where user_id = $1 and ticker_id = $2) coins,
      (select count(*)::int from public.ledger where user_id = $1) ledger_rows,
      (select cash::text || '/' || coins::text from public.pools where ticker_id = $2) pool`, [userId, tickerId])).rows[0];
}

// The site's own trade request (lib/wire-api.ts), fed the route's real response.
async function siteReads(res: { status: number; text: string }) {
  try {
    await wireRequest('trade', {}, undefined, true, async () => new Response(res.text, { status: res.status, headers: { 'content-type': 'application/json' } }));
    return 'NO_ERROR';
  } catch (e) {
    assert.ok(e instanceof WireError);
    return e.code;
  }
}

const intent = (tickerId: string, side: 'buy' | 'sell', amount: string, minOut?: string) => ({ tickerId, side, amount, ...(minOut ? { minOut } : {}) });
const quoteOut = (q: any) => (q.side === 'buy' ? q.coins : q.net_cash) as string;

test('a sell cooldown that starts after the quote: 409 SELL_COOLDOWN, nothing changes, selling works once it ends', { skip }, async () => {
  const a = await player('cool_route');
  const coin = tickers[0];
  await setCfg('SELL_COOLDOWN_SECONDS', 2);
  const bought = await call('/api/xtal/trade', a.cookie, intent(coin, 'buy', '2000'));
  assert.equal(bought.status, 200, bought.text);
  await sleep(2100);
  const half = String(BigInt(bought.body.execution.holding_coins) / 2n);
  const q = await call('/api/xtal/quote', a.cookie, intent(coin, 'sell', half));
  assert.equal(q.status, 200, q.text);
  assert.equal(q.body.quote.ok, true, 'cooldown over: the sell quote is fine');
  // A second buy restarts the cooldown before the quoted sell is sent.
  assert.equal((await call('/api/xtal/trade', a.cookie, intent(coin, 'buy', '200'))).status, 200);
  const before = await state(a.id, coin);
  const sell = await call('/api/xtal/trade', a.cookie, intent(coin, 'sell', half, quoteOut(q.body.quote)));
  assert.equal(sell.status, 409);
  assert.deepEqual(sell.body, { v: 1, error: { code: 'SELL_COOLDOWN' } });
  assert.deepEqual(await state(a.id, coin), before, 'no money, coins, ledger or pool change');
  assert.equal(await siteReads(sell), 'SELL_COOLDOWN', 'the trade box shows the cooldown, not an unknown outcome');
  // The snapshot says when selling is allowed, so the trade box can say so too.
  const snap = await call('/api/xtal/snapshot', a.cookie);
  assert.ok(Date.parse(snap.body.snapshot.holdings.find((h: any) => h.ticker_id === coin).sellable_at) > Date.now());
  await sleep(2100);
  const again = await call('/api/xtal/trade', a.cookie, intent(coin, 'sell', half));
  assert.equal(again.status, 200, again.text);
  assert.equal(again.body.execution.side, 'sell');
  assert.deepEqual(await invariants(c), []);
});

test('a price-band pause that starts after the quote: 409 TICKER_PAUSED, nothing changes, trading resumes after it', { skip }, async () => {
  const a = await player('pause_route_a');
  const b = await player('pause_route_b');
  const coin = tickers[0];
  await setCfg('PRICE_BAND_BPS', 1500);
  await setCfg('PRICE_BAND_PAUSE_SECONDS', 2);
  // A price record from before the band window, at the current price.
  await c.query(`insert into xtal_private.price_ticks (version, season_id, ticker_id, cash, coins, source, created_at)
    select -p.ticker_id, p.season_id, p.ticker_id, p.cash, p.coins, 'seed', now() - interval '10 minutes' from public.pools p where p.ticker_id = $1`, [coin]);
  const q = await call('/api/xtal/quote', a.cookie, intent(coin, 'buy', '1000'));
  assert.equal(q.body.quote.ok, true, q.text);
  // 100.00 XT (b's whole balance, within the per-trade cap) into a 1,000 XT pool raises the price about 21%.
  const big = await call('/api/xtal/trade', b.cookie, intent(coin, 'buy', '10000'));
  assert.equal(big.status, 200, big.text);
  const before = await state(a.id, coin);
  const order = await call('/api/xtal/trade', a.cookie, intent(coin, 'buy', '1000', quoteOut(q.body.quote)));
  assert.equal(order.status, 409);
  assert.deepEqual(order.body, { v: 1, error: { code: 'TICKER_PAUSED' } });
  assert.deepEqual(await state(a.id, coin), before, 'no money, coins, ledger or pool change');
  assert.equal(await siteReads(order), 'TICKER_PAUSED');
  const market = await call('/api/xtal/market?since=0', a.cookie);
  assert.ok(Date.parse(market.body.market.pools.find((p: any) => p.ticker_id === coin).paused_until) > Date.now());
  // Other coins keep trading during the pause.
  assert.equal((await call('/api/xtal/trade', a.cookie, intent(tickers[1], 'buy', '1000'))).status, 200);
  await sleep(2100);
  const resumed = await call('/api/xtal/trade', a.cookie, intent(coin, 'buy', '1000'));
  assert.equal(resumed.status, 200, resumed.text);
  assert.deepEqual(await invariants(c), []);
});

test('other definite rejections stay definite through the route; a signed-out order is 401', { skip }, async () => {
  const a = await player('reject_route');
  const coin = tickers[0];
  assert.equal((await call('/api/xtal/trade', a.cookie, intent(tickers[1], 'buy', '6000'))).status, 200);
  const before = await state(a.id, coin);
  for (const [body, code] of [
    [intent(coin, 'buy', '99999999'), 'ABOVE_MAXIMUM'],
    [intent(coin, 'buy', '6000'), 'INSUFFICIENT_CASH'], // 40.00 XT left, within the per-trade cap
    [intent(coin, 'sell', '1000'), 'INSUFFICIENT_HOLDINGS'],
    [intent(coin, 'buy', '50'), 'BELOW_MINIMUM'],
  ] as const) {
    const r = await call('/api/xtal/trade', a.cookie, body);
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.error.code, code);
    assert.equal(await siteReads(r), code);
  }
  assert.deepEqual(await state(a.id, coin), before);
  const signedOut = await call('/api/xtal/trade', '', intent(coin, 'buy', '1000'));
  assert.equal(signedOut.status, 401);
  assert.equal(await siteReads(signedOut), 'SESSION_EXPIRED');
});
