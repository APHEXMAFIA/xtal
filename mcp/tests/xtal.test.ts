import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Xtal, fromAtoms, toAtoms } from '../src/xtal.ts';

test('amounts convert exactly, without floats', () => {
  assert.equal(toAtoms('12.5', 2), 1250n);
  assert.equal(toAtoms(0.000001, 6), 1n);
  assert.equal(toAtoms('900719925474099.93', 2), 90071992547409993n);
  assert.equal(fromAtoms('5', 2), '0.05');
  assert.equal(fromAtoms('-1250', 2), '-12.50');
  for (const bad of ['0', '-1', '1.234', '1e3', '', 'all']) assert.throws(() => toAtoms(bad, 2), bad);
});

test('the password is only sent over https or to this computer', () => {
  assert.throws(() => new Xtal({ username: 'a', password: 'b', baseUrl: 'http://example.com' }), /https/);
  new Xtal({ username: 'a', password: 'b', baseUrl: 'http://127.0.0.1:3000' });
});

type Reply = { status?: number; body: object } | 'drop';
/** A stand-in for the game: replies per path, in order (the last one repeats). */
function game(replies: Record<string, Reply[]>) {
  const calls: { path: string; body: any }[] = [];
  const all: Record<string, Reply[]> = {
    '/api/xtal/sign-in': [{ body: { signedIn: true } }],
    '/api/xtal/snapshot': [{ body: { snapshot: { tickers: [{ id: '7', symbol: 'MOON', name: 'Moon' }], holdings: [] } } }],
    '/api/xtal/quote': [{ body: { quote: { ok: true, code: 'OK', coins: '1000000', net_cash: '990' } } }],
    ...replies,
  };
  const fetch = async (url: URL | string | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });
    const queue = all[path];
    const reply = queue.length > 1 ? queue.shift()! : queue[0];
    if (reply === 'drop') throw new TypeError('connection lost');
    return Response.json({ v: 1, ...reply.body }, { status: reply.status ?? 200 });
  };
  const xtal = new Xtal({ username: 'bot', password: 'secret', baseUrl: 'http://127.0.0.1:1', fetch, retryMs: 0 });
  return { xtal, calls, count: (path: string) => calls.filter((c) => c.path === path).length };
}
const done = { coins: '1000000', net_cash: '990', fee: '10', wallet_cash: '4000', holding_coins: '1000000', executed_at: 'now' };
const refused = (status: number, code: string): Reply => ({ status, body: { error: { code } } });

test('a lost reply is settled by asking, and the order is never sent twice', async () => {
  const g = game({ '/api/xtal/trade': ['drop'], '/api/xtal/trade/resolve': [{ body: { resolution: { status: 'executed', execution: done } } }] });
  const result = await g.xtal.trade('buy', 'moon', '10');
  assert.equal(result.coins, '1.000000');
  assert.equal(g.count('/api/xtal/trade'), 1);
  const [sent, asked] = ['/api/xtal/trade', '/api/xtal/trade/resolve'].map((p) => g.calls.find((c) => c.path === p)!.body);
  assert.equal(asked.requestId, sent.requestId);
  assert.equal(sent.amount, '1000');
  assert.equal(sent.minOut, '990000'); // 1% below the quoted coins
});

test('a trade that did not happen says so', async () => {
  const g = game({ '/api/xtal/trade': [refused(503, 'OUTCOME_UNKNOWN')], '/api/xtal/trade/resolve': [{ body: { resolution: { status: 'not_executed' } } }] });
  await assert.rejects(g.xtal.trade('buy', 'MOON', '10'), { code: 'NOT_EXECUTED' });
});

test('an outcome that cannot be confirmed stays unknown', async () => {
  const g = game({ '/api/xtal/trade': ['drop'], '/api/xtal/trade/resolve': ['drop'] });
  await assert.rejects(g.xtal.trade('buy', 'MOON', '10'), { code: 'OUTCOME_UNKNOWN' });
  assert.equal(g.count('/api/xtal/trade'), 1);
  assert.equal(g.count('/api/xtal/trade/resolve'), 3);
});

test('a definite refusal is passed on without a retry', async () => {
  const g = game({ '/api/xtal/trade': [refused(409, 'SLIPPAGE')] });
  await assert.rejects(g.xtal.trade('buy', 'MOON', '10'), { code: 'SLIPPAGE' });
  assert.equal(g.count('/api/xtal/trade'), 1);
});

test('an expired session signs in again once', async () => {
  const g = game({ '/api/xtal/trade': [refused(401, 'SESSION_EXPIRED'), { body: { execution: done } }] });
  await g.xtal.trade('buy', 'MOON', '10');
  assert.equal(g.count('/api/xtal/sign-in'), 2);
  assert.equal(g.count('/api/xtal/trade'), 2);
});
