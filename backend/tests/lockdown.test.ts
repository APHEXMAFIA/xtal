// Game-breaking lockdown: money cannot be minted, one wallet cannot be spent twice, players cannot
// write balances, and the five beta slots cannot be exceeded. LOCAL disposable database only.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { addCode, addPlayer, asUser, closeAll, connect, freshSeason, invariants, sessionOf, setLaunchClock, trade, tradeError } from './helpers.ts';

let c: pg.Client;
const extra: pg.Client[] = [];
before(async () => { c = await connect(); });
after(async () => {
  await Promise.all(extra.splice(0).map((k) => k.end().catch(() => {})));
  await closeAll();
});

async function more(): Promise<pg.Client> {
  const k = await connect();
  extra.push(k);
  return k;
}

async function once(k: pg.Client, user: string, id: string, ticker: string, side: string, amount: string) {
  return asUser(k, user, async () =>
    (await k.query('select public.execute_trade_once($1, $2, $3, $4, null) r', [id, ticker, side, amount])).rows[0].r);
}

async function attempt(k: pg.Client, user: string, id: string, ticker: string, side: string, amount: string) {
  try { return { ok: true as const, r: await once(k, user, id, ticker, side, amount) }; }
  catch (e: unknown) { return { ok: false as const, code: e instanceof Error ? e.message : String(e) }; }
}

const cashOf = async (user: string) =>
  BigInt((await c.query('select cash from public.wallets where user_id = $1', [user])).rows[0].cash);
const tradesOf = async (user: string) =>
  Number((await c.query(`select count(*) n from public.ledger where user_id = $1 and type in ('buy','sell')`, [user])).rows[0].n);

test('rounding favors the house, and the closed economy holds after every trade', async () => {
  const { tickers } = await freshSeason(c);
  const alice = await addPlayer(c, 'lock_alice');
  // c=101: fee=ceil(1.01)=2, net=99, coins=floor(1e6*99/100099)=989. Rounding the coins up would pay 990.
  const buy = await trade(c, alice, tickers[0], 'buy', '101');
  assert.equal(buy.fee, '2');
  assert.equal(buy.net_cash, '99');
  assert.equal(buy.coins, '989');
  assert.equal(BigInt(buy.gross_cash), BigInt(buy.net_cash) + BigInt(buy.fee));
  assert.deepEqual(await invariants(c), []);
  const opened = { cash: BigInt(buy.pool_cash), coins: BigInt(buy.pool_coins) };
  const big = await trade(c, alice, tickers[0], 'buy', '5000');
  assert.deepEqual(await invariants(c), []);
  await trade(c, alice, tickers[0], 'sell', String(BigInt(big.coins) / 2n));
  assert.deepEqual(await invariants(c), []);
  for (let i = 0; i < 8; i++) {
    await trade(c, alice, tickers[i % 5], 'buy', String(100 + i * 17));
    assert.deepEqual(await invariants(c), [], `after trade ${i}`);
  }
  const pool = (await c.query('select cash, coins from public.pools where ticker_id = $1', [tickers[0]])).rows[0];
  assert.ok(BigInt(pool.cash) * BigInt(pool.coins) >= opened.cash * opened.coins);
});

test('rejects zero, negative, overflow, oversell, and an unaffordable buy without moving money', async () => {
  const { tickers } = await freshSeason(c);
  const alice = await addPlayer(c, 'lock_edges');
  const before = await tradesOf(alice);
  const wallet = await cashOf(alice);
  for (const amount of ['0', '-1', '-100']) {
    assert.equal(await tradeError(c, alice, tickers[0], 'buy', amount), 'INVALID_AMOUNT', amount);
  }
  assert.match(await tradeError(c, alice, tickers[0], 'buy', '9223372036854775808'), /out of range/);
  assert.equal(await tradeError(c, alice, tickers[0], 'sell', '1'), 'INSUFFICIENT_HOLDINGS');
  await trade(c, alice, tickers[0], 'buy', '10000');
  assert.equal(await tradeError(c, alice, tickers[1], 'buy', '100'), 'INSUFFICIENT_CASH');
  const held = BigInt((await c.query('select coins from public.holdings where user_id = $1', [alice])).rows[0].coins);
  assert.equal(await tradeError(c, alice, tickers[0], 'sell', String(held + 1n)), 'INSUFFICIENT_HOLDINGS');
  // Pool cash must stay below 1e12. A fill that would cross that cap rolls back inside the trade.
  const bob = await addPlayer(c, 'lock_overflow');
  await c.query('begin');
  try {
    await c.query('update public.wallets set cash = 5000000 where user_id = $1', [bob]);
    await c.query('update public.pools set cash = 999999999950 where ticker_id = $1', [tickers[2]]);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: bob, role: 'authenticated', session_id: sessionOf(bob) })]);
    await c.query('set local role authenticated');
    await assert.rejects(
      c.query('select public.execute_trade($1, $2, $3)', [tickers[2], 'buy', '2000000']),
      /pools_cash_cap/);
  } finally {
    await c.query('rollback');
  }
  assert.equal(await cashOf(bob), 10000n);
  assert.equal(await cashOf(alice), 0n);
  assert.equal(await tradesOf(alice), before + 1);
  assert.equal(wallet, 10000n);
  assert.deepEqual(await invariants(c), []);
});

test('one request id executes once under concurrency; a second id cannot overspend the same wallet', async () => {
  const { tickers } = await freshSeason(c);
  const alice = await addPlayer(c, 'lock_once');
  const id = randomUUID();
  const pool = await Promise.all(Array.from({ length: 12 }, more));
  const same = await Promise.all(pool.map((k) => attempt(k, alice, id, tickers[0], 'buy', '500')));
  assert.equal(same.filter((r) => r.ok).length, 12);
  assert.equal(same.filter((r) => r.ok && r.r.replayed === true).length, 11);
  assert.equal(same.filter((r) => r.ok && r.r.replayed === false).length, 1);
  assert.equal(await tradesOf(alice), 1);
  assert.equal(await cashOf(alice), 9500n);

  const bob = await addPlayer(c, 'lock_spend');
  const spenders = await Promise.all(Array.from({ length: 12 }, more));
  const many = await Promise.all(spenders.map((k, i) => attempt(k, bob, randomUUID(), tickers[i % 5], 'buy', '2500')));
  assert.equal(many.filter((r) => r.ok).length, 4);
  assert.deepEqual([...new Set(many.filter((r) => !r.ok).map((r) => !r.ok && r.code))], ['INSUFFICIENT_CASH']);
  assert.equal(await cashOf(bob), 0n);
  assert.deepEqual(await invariants(c), []);
});

test('another player cannot abandon or replay someone else\'s request id', async () => {
  const { tickers } = await freshSeason(c);
  const alice = await addPlayer(c, 'lock_owner');
  const bob = await addPlayer(c, 'lock_other');
  const id = randomUUID();
  const done = await once(c, alice, id, tickers[0], 'buy', '200');
  const bobView = await once(await more(), bob, id, tickers[0], 'buy', '200');
  assert.equal(bobView.replayed, false, 'same uuid for a different player is a different order');
  assert.equal((await once(c, alice, id, tickers[0], 'buy', '200')).replayed, true);
  assert.equal((await once(c, alice, id, tickers[0], 'buy', '200')).execution.receipt_id, done.execution.receipt_id);
  assert.equal(await tradesOf(alice), 1);
  assert.equal(await tradesOf(bob), 1);
  assert.deepEqual(await invariants(c), []);
});

test('trades racing the engine do not deadlock or break the closed economy', async () => {
  const { tickers } = await freshSeason(c, 4);
  await c.query(`update xtal_private.engine_config set engine_enabled = true`);
  await c.query(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / step_seconds)::bigint - 3
                   from xtal_private.engine_config`);
  const players = [];
  for (let i = 0; i < 8; i++) players.push(await addPlayer(c, `lock_eng_${i}`));
  const pool = await Promise.all(players.map(() => more()));
  const errors: string[] = [];
  await Promise.all(players.map(async (p, i) => {
    for (let j = 0; j < 6; j++) {
      const r = await attempt(pool[i], p, randomUUID(), tickers[(i + j) % 4], j % 4 === 3 ? 'sell' : 'buy', String(100 + ((i * 13 + j * 17) % 400)));
      if (!r.ok) errors.push(r.code);
    }
  }));
  assert.deepEqual(errors.filter((e) => /deadlock/i.test(e)), []);
  const unexpected = errors.filter((e) => !['INSUFFICIENT_HOLDINGS', 'BELOW_MINIMUM', 'INSUFFICIENT_CASH', 'ZERO_OUTPUT'].includes(e));
  assert.deepEqual(unexpected, []);
  assert.deepEqual(await invariants(c), []);
});

test('pruning cannot reopen an executed request id', async () => {
  const { tickers } = await freshSeason(c);
  const alice = await addPlayer(c, 'lock_prune');
  const id = randomUUID();
  await once(c, alice, id, tickers[0], 'buy', '300');
  await c.query(`update xtal_private.trade_requests set created_at = now() - interval '30 days' where user_id = $1`, [alice]);
  await c.query(`insert into xtal_private.trade_requests (user_id, request_id, status, created_at)
                 values ($1, $2, 'abandoned', now() - interval '30 days')`, [alice, randomUUID()]);
  assert.equal(Number((await c.query('select xtal_private.prune_trade_requests() n')).rows[0].n), 1);
  const again = await once(c, alice, id, tickers[0], 'buy', '300');
  assert.equal(again.replayed, true);
  assert.equal(await tradesOf(alice), 1);
  assert.equal(await cashOf(alice), 9700n);
  assert.deepEqual(await invariants(c), []);
});

test('players cannot write money tables or call privileged functions', async () => {
  const { tickers } = await freshSeason(c);
  const alice = await addPlayer(c, 'lock_perm');
  const bob = await addPlayer(c, 'lock_perm_b');
  await trade(c, alice, tickers[0], 'buy', '200');
  const before = JSON.stringify(await invariants(c));
  const denied = await asUser(c, alice, async () => {
    const tries = [
      `update public.wallets set cash = cash + 1000 where user_id = '${alice}'`,
      `update public.wallets set cash = 0 where user_id = '${bob}'`,
      `insert into public.ledger (season_id, user_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta)
         select season_id, '${alice}', 'grant', 1, 0, 0, 0, 0 from public.wallets where user_id = '${alice}'`,
      `update public.pools set cash = cash + 1 where ticker_id = ${tickers[0]}`,
      `insert into public.holdings (user_id, ticker_id, coins) values ('${alice}', ${tickers[1]}, 5)`,
      `delete from public.ledger where user_id = '${alice}'`,
      `select public.server_weekly_reset()`,
      `select public.server_beta_set_login_code(5::smallint, 'lock_perm', '${'ab'.repeat(32)}')`,
      `select xtal_private.grant_wallet('${alice}'::uuid, 1)`,
      `select xtal_private.prune_trade_requests()`,
    ];
    const failures: string[] = [];
    for (const sql of tries) {
      // A failed statement aborts the transaction; a savepoint lets the next denial be checked too.
      await c.query('savepoint lockdown_try');
      try {
        await c.query(sql);
        failures.push(`allowed: ${sql.slice(0, 48)}`);
        await c.query('release savepoint lockdown_try');
      } catch {
        await c.query('rollback to savepoint lockdown_try');
      }
    }
    return failures;
  });
  assert.deepEqual(denied, []);
  assert.equal(JSON.stringify(await invariants(c)), before);

  const holes = (await c.query(`
    select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'EXECUTE')
       and pg_get_function_identity_arguments(p.oid) ~* 'user'`)).rows;
  assert.deepEqual(holes, [], 'no player-callable function takes a user id');
  const unpinned = (await c.query(`
    select n.nspname || '.' || p.proname fn
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.prosecdef and n.nspname in ('public', 'xtal_private')
       and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=%'`)).rows;
  assert.deepEqual(unpinned, []);
  const unlocked = (await c.query(`
    select n.nspname || '.' || c.relname t
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'xtal_private') and c.relkind = 'r' and not c.relrowsecurity`)).rows;
  assert.deepEqual(unlocked, []);
});

test('one invite cannot be redeemed twice, and a failed join does not consume it', async () => {
  await freshSeason(c);
  const code = await addCode(c);
  const redeem = async (username: string) => {
    const k = await more();
    const id = randomUUID();
    try {
      await k.query(
        `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at, email_confirmed_at)
         values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now(), now(), now())`,
        [id, `${username}@xtal.local`, JSON.stringify({ username, invite_code: code })]);
      return true;
    } catch { return false; }
  };
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => redeem(`lock_join_${i}`)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal((await c.query('select count(*)::int n from public.profiles')).rows[0].n, 1);
  assert.equal((await c.query('select count(*)::int n from public.invite_codes where used_by is not null')).rows[0].n, 1);
  const spare = await addCode(c);
  // A username the filter rejects must leave its code unused.
  const bad = await more();
  const badId = randomUUID();
  await assert.rejects(bad.query(
    `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at, email_confirmed_at)
     values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now(), now(), now())`,
    [badId, 'xtal_admin@xtal.local', JSON.stringify({ username: 'xtal_admin', invite_code: spare })]));
  assert.equal((await c.query('select used_by from public.invite_codes where code = $1', [spare])).rows[0].used_by, null);
  assert.deepEqual(await invariants(c), []);
});

test('beta capacity stays at five slots under concurrent preparation, and login digests do not clobber', async () => {
  await freshSeason(c);
  await c.query('delete from xtal_private.beta_accounts');
  await c.query('delete from xtal_private.beta_additions');
  await setLaunchClock(c, new Date(Date.now() + 3600e3), new Date(Date.now() + 7200e3));
  const digest = 'ab'.repeat(32);
  await assert.rejects(c.query(`select public.server_prepare_beta_slot(6::smallint, 'beta_six', $1)`, [digest]), /INVALID_BETA_SLOT/);
  await assert.rejects(c.query(`select public.server_prepare_beta_slot(0::smallint, 'beta_zero', $1)`, [digest]), /INVALID_BETA_SLOT/);
  const prep = async (username: string) => {
    const k = await more();
    try {
      await k.query(`select public.server_prepare_beta_slot(5::smallint, $1, $2)`, [username, digest]);
      return true;
    } catch { return false; }
  };
  const made = await Promise.all(['slot_five_a', 'slot_five_b', 'slot_five_c'].map(prep));
  assert.equal(made.filter(Boolean).length, 1);
  assert.equal((await c.query('select count(*)::int n from xtal_private.beta_accounts')).rows[0].n, 1);
  assert.equal((await c.query(`select count(*)::int n from xtal_private.beta_accounts where slot between 1 and 5`)).rows[0].n, 1);

  const user = await addPlayer(c, 'lock_beta5');
  const username = (await c.query('select username from public.profiles where user_id = $1', [user])).rows[0].username as string;
  await c.query('delete from xtal_private.beta_accounts');
  await c.query(`insert into xtal_private.beta_accounts (slot, username, token_digest, user_id) values (5, $1, $2, $3)`,
    [username, digest, user]);
  const digests = ['11'.repeat(32), '22'.repeat(32)];
  const calls = await Promise.all(digests.map(async (d) => {
    const k = await more();
    return (await k.query('select public.server_beta_set_login_code(5::smallint, $1, $2) ok', [username, d])).rows[0].ok as boolean;
  }));
  assert.equal(calls.filter(Boolean).length, 1);
  const stored = (await c.query('select login_code_digest d from xtal_private.beta_accounts where slot = 5')).rows[0].d;
  assert.ok(digests.includes(stored));
  const again = (await c.query('select public.server_beta_set_login_code(5::smallint, $1, $2) ok', [username, stored === digests[0] ? digests[1] : digests[0]])).rows[0].ok;
  assert.equal(again, false);
  assert.equal((await c.query('select login_code_digest d from xtal_private.beta_accounts where slot = 5')).rows[0].d, stored);
});
