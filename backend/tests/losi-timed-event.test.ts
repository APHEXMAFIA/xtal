// Synthetic disposable XTAL only. No production accounts, prices, or credentials.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { createClient } from "@supabase/supabase-js";
import {
  connect,
  closeAll,
  wipe,
  afterOpening,
  stageTickers,
  addPlayer,
  asUser,
  trade,
  invariants,
  local,
  addCode,
} from "./helpers.ts";
let c: pg.Client;
before(async () => {
  c = await connect();
});
after(closeAll);
const secret = "ab".repeat(32);
const one = async (sql: string, args: unknown[] = []) =>
  (await c.query(sql, args)).rows[0];
async function world() {
  await wipe(c);
  await afterOpening(c);
  const ids = await stageTickers(c, 4, 10000);
  await c.query(`update public.tickers set symbol='LOSI' where id=$1`, [
    ids[0],
  ]);
  const season = String(
    (
      await one(
        `select xtal_private.admin_start_first_season(now()+interval '2 hours') id`,
      )
    ).id,
  );
  await c.query(
    `update xtal_private.engine_config set engine_enabled=true,tempo_enabled=false,events_enabled=false,p_jump_bps=0,ah_p_jump_bps=0`,
  );
  await c.query(
    `update xtal_private.engine_secret set secret=decode($1,'hex')`,
    [secret],
  );
  return { ids, season };
}
async function start() {
  return (await one(`select xtal_private.admin_start_losi_timed_event() e`)).e;
}
const price = async (id: string) =>
  Number(
    (
      await one(
        `select cash::numeric*10000/coins p from public.pools where ticker_id=$1`,
        [id],
      )
    ).p,
  );
async function step(
  w: Awaited<ReturnType<typeof world>>,
  s: number,
  afterHours = false,
) {
  return (
    await one(
      `select xtal_private.engine_step($1,$2,$3,decode($4,'hex'),$5::bigint[]) n`,
      [w.season, s, afterHours, secret, w.ids],
    )
  ).n;
}

test("installation is inert; no client role can start, cancel or read the event table", async () => {
  const w = await world(),
    u = await addPlayer(c, "event_qa");
  assert.equal(
    (await one(`select count(*)::int n from xtal_private.losi_timed_event`)).n,
    0,
  );
  for (const fn of [
    "admin_start_losi_timed_event",
    "admin_cancel_losi_timed_event",
  ]) {
    for (const who of [null, u])
      await assert.rejects(
        asUser(c, who, () => c.query(`select xtal_private.${fn}()`)),
        /permission denied/,
      );
    await c.query("begin");
    await c.query("set local role service_role");
    await assert.rejects(
      c.query(`select xtal_private.${fn}()`),
      /permission denied/,
    );
    await c.query("rollback");
  }
  await assert.rejects(
    asUser(c, u, () => c.query(`select * from xtal_private.losi_timed_event`)),
    /permission denied/,
  );
  assert.equal(
    (
      await asUser(
        c,
        u,
        async () =>
          (await c.query(`select public.player_notices() r`)).rows[0].r,
      )
    ).marketEvent,
    null,
  );
  assert.deepEqual(await invariants(c), []);
});

test("one 15-minute descent reaches 50 with capped steps, exact conservation, real ticks and no repeat", async () => {
  const w = await world();
  const e = await start(),
    duplicate = await start();
  assert.equal(e.start_step, duplicate.start_step);
  assert.equal(e.end_step - e.start_step, 60);
  const initial = Number(
      (await one(`select sum(cash)::text n from public.pools`)).n,
    ),
    other0 = Number(
      (
        await one(
          `select sum(cash)::text n from public.pools where ticker_id<>$1`,
          [w.ids[0]],
        )
      ).n,
    );
  let prev = await price(w.ids[0]);
  assert.equal(prev, 100);
  let changes = 0;
  for (let i = 1; i <= 60; i++) {
    await step(w, e.start_step + i);
    const next = await price(w.ids[0]);
    assert.ok(next <= prev + 0.001);
    assert.ok(next >= prev * 0.96 - 0.001);
    if (next < prev) changes++;
    assert.equal(
      Number((await one(`select sum(cash)::text n from public.pools`)).n),
      initial,
    );
    assert.deepEqual(await invariants(c), []);
    prev = next;
  }
  assert.ok(Math.abs(prev - 50) < 0.01, `final ${prev}`);
  assert.equal(changes, 60);
  assert.equal(
    (await one(`select status from xtal_private.losi_timed_event`)).status,
    "completed",
  );
  assert.equal(
    (
      await one(
        `select count(*)::int n from public.ledger where jump_idx=32760 and ticker_id=$1`,
        [w.ids[0]],
      )
    ).n,
    60,
  );
  assert.ok(
    Number(
      (
        await one(
          `select sum(cash)::text n from public.pools where ticker_id<>$1`,
          [w.ids[0]],
        )
      ).n,
    ) > other0,
  );
  const tick = await one(
    `select count(*)::int n from xtal_private.price_ticks where ticker_id=$1`,
    [w.ids[0]],
  );
  assert.ok(tick.n >= 61);
  await step(w, e.end_step + 1);
  assert.equal(await price(w.ids[0]), prev);
  assert.equal((await start()).status, "completed");
  assert.equal((await start()).start_step, e.start_step);
});

test("a duplicate slot cannot transfer twice, and cancellation has no delayed effect", async () => {
  const w = await world(),
    e = await start();
  await step(w, e.start_step + 30);
  const px = await price(w.ids[0]);
  await step(w, e.start_step + 30);
  assert.equal(await price(w.ids[0]), px);
  assert.equal(
    (await one(`select xtal_private.admin_cancel_losi_timed_event() ok`)).ok,
    true,
  );
  await step(w, e.start_step + 31);
  assert.equal(await price(w.ids[0]), px);
  assert.equal((await start()).status, "cancelled");
  assert.deepEqual(await invariants(c), []);
});

test("after-hours event keeps 15-second steps without speeding normal after-hours coins", async () => {
  const w = await world(),
    e = await start();
  await step(w, e.start_step + 1, true);
  const a = await price(w.ids[0]);
  await step(w, e.start_step + 2, true);
  assert.ok((await price(w.ids[0])) < a);
  assert.deepEqual(await invariants(c), []);
});

test("halted trading pauses event movement; season closure and expired absence never force a late correction", async () => {
  const w = await world(),
    e = await start();
  await c.query(`update public.config set value=1 where key='TRADING_HALTED'`);
  await step(w, e.start_step + 10);
  assert.equal(await price(w.ids[0]), 100);
  await c.query(`update public.config set value=0 where key='TRADING_HALTED'`);
  await one(
    `select xtal_private.losi_event_advance($1,$2,$3::bigint[],'engine_catchup')`,
    [w.season, e.end_step + 10, w.ids],
  );
  assert.equal(await price(w.ids[0]), 100);
  assert.equal(
    (await one(`select status from xtal_private.losi_timed_event`)).status,
    "expired",
  );
  assert.deepEqual(await invariants(c), []);
});

test("recipient limits stop the correction without creating cash or violating a band", async () => {
  const w = await world(),
    e = await start();
  await c.query(
    `update public.pools set rot_up_limit=rot_net where ticker_id<>$1`,
    [w.ids[0]],
  );
  await step(w, e.end_step);
  assert.equal(await price(w.ids[0]), 100);
  assert.equal(
    (await one(`select status from xtal_private.losi_timed_event`)).status,
    "limited",
  );
  assert.deepEqual(await invariants(c), []);
});

test("player buys and sells continue; the correction follows current coin reserves, never player balances", async () => {
  const w = await world(),
    u = await addPlayer(c, "trader_qa"),
    e = await start();
  await c.query(
    `update xtal_private.market_state set last_step_no=floor(extract(epoch from now())/15)::bigint`,
  );
  await trade(c, u, w.ids[0], "buy", "1000");
  const coins = (
    await one(
      `select coins::text from public.holdings where user_id=$1 and ticker_id=$2`,
      [u, w.ids[0]],
    )
  ).coins;
  await trade(c, u, w.ids[0], "sell", String(BigInt(coins) / 2n));
  const wallet = (
    await one(
      `select cash::text from public.wallets where user_id=$1 and season_id=$2`,
      [u, w.season],
    )
  ).cash;
  for (let i = 1; i <= 60; i++) await step(w, e.start_step + i);
  assert.ok(Math.abs((await price(w.ids[0])) - 50) < 0.01);
  assert.equal(
    (
      await one(
        `select cash::text from public.wallets where user_id=$1 and season_id=$2`,
        [u, w.season],
      )
    ).cash,
    wallet,
  );
  assert.deepEqual(await invariants(c), []);
});

test("quiet catch-up applies one bounded correction and reports all affected coin changes", async () => {
  const w = await world(),
    e = await start();
  await one(
    `select xtal_private.engine_catchup($1,$2,30,decode($3,'hex'),$4::bigint[])`,
    [w.season, e.start_step + 30, secret, w.ids],
  );
  assert.ok((await price(w.ids[0])) >= 96 - 0.001);
  const b = (await one(`select last_catchup from xtal_private.market_state`))
    .last_catchup;
  assert.ok(
    b.moves.some((m: { ticker_id: string }) => m.ticker_id === w.ids[0]),
  );
  assert.deepEqual(await invariants(c), []);
});

test("real authenticated market polls advance the event once under concurrent requests, with a public notice", async () => {
  const w = await world();
  const cfg = local(),
    admin = createClient(cfg.API_URL, cfg.SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });
  const made = await admin.auth.admin.createUser({
    email: "event_http_qa@xtal.local",
    password: "synthetic-event-pass-123",
    email_confirm: true,
    user_metadata: { username: "event_http_qa", invite_code: await addCode(c) },
  });
  assert.equal(made.error, null);
  const api = createClient(cfg.API_URL, cfg.ANON_KEY, {
    auth: { persistSession: false },
  });
  assert.equal(
    (
      await api.auth.signInWithPassword({
        email: "event_http_qa@xtal.local",
        password: "synthetic-event-pass-123",
      })
    ).error,
    null,
  );
  await start();
  const current = Number(
    (await one(`select floor(extract(epoch from now())/15)::bigint s`)).s,
  );
  await c.query(
    `update xtal_private.losi_timed_event set start_step=$1-30,end_step=$1+30`,
    [current],
  );
  await c.query(`update xtal_private.market_state set last_step_no=$1-1`, [
    current,
  ]);
  const result = await Promise.all([
    api.rpc("get_market", { p_since: null }),
    api.rpc("get_market", { p_since: null }),
  ]);
  for (const r of result) assert.equal(r.error, null);
  assert.ok((await price(w.ids[0])) < 100);
  assert.equal(
    (
      await one(
        `select count(*)::int n from public.ledger where ticker_id=$1 and jump_idx=32760`,
        [w.ids[0]],
      )
    ).n,
    1,
  );
  const notice = await api.rpc("player_notices");
  assert.equal(notice.error, null);
  assert.equal(notice.data.marketEvent.symbol, "LOSI");
  assert.equal(notice.data.marketEvent.target, "50.00");
  const anon = createClient(cfg.API_URL, cfg.ANON_KEY, {
    auth: { persistSession: false },
  });
  assert.ok((await anon.rpc("player_notices")).error);
  assert.deepEqual(
    (await c.query(`select message from xtal_private.engine_errors`)).rows,
    [],
  );
  assert.deepEqual(await invariants(c), []);
});

test("outside the one-time event, the wrapper matches the original algorithm exactly", async () => {
  const w = await world();
  await c.query(
    `update xtal_private.engine_config set p_jump_bps=5000,ah_p_jump_bps=5000`,
  );
  const slot = 123457; // deliberately not an after-hours cadence boundary
  await c.query("begin");
  await c.query("savepoint baseline");
  await c.query(
    `select xtal_private.engine_step_before_losi_event($1,$2,true,decode($3,'hex'),$4::bigint[])`,
    [w.season, slot, secret, w.ids],
  );
  const expected = (
    await c.query(
      `select ticker_id::text,cash::text,rot_net::text from public.pools order by ticker_id`,
    )
  ).rows;
  await c.query("rollback to baseline");
  await step(w, slot, true);
  assert.deepEqual(
    (
      await c.query(
        `select ticker_id::text,cash::text,rot_net::text from public.pools order by ticker_id`,
      )
    ).rows,
    expected,
  );
  await c.query("rollback");
  assert.deepEqual(await invariants(c), []);
});

test("the existing owner stop control cancels the event and a normal glide cannot overwrite it", async () => {
  await world();
  await start();
  await assert.rejects(
    c.query(
      `select xtal_private.admin_engine_glide('LOSI',6000,interval '1 hour',interval '0')`,
    ),
    /TIMED_EVENT_ACTIVE/,
  );
  assert.equal(
    (await one(`select xtal_private.admin_engine_glide_stop('LOSI') ok`)).ok,
    true,
  );
  assert.equal(
    (await one(`select status from xtal_private.losi_timed_event`)).status,
    "cancelled",
  );
  assert.equal(
    (await one(`select xtal_private.admin_engine_glide_stop('LOSI') ok`)).ok,
    false,
  );
});

test("closing a season prevents the event from changing pools", async () => {
  const w = await world(),
    e = await start();
  await c.query(
    `update public.seasons set status='closed',closed_at=now() where id=$1`,
    [w.season],
  );
  await step(w, e.start_step + 20);
  assert.equal(await price(w.ids[0]), 100);
  assert.equal(
    (await one(`select xtal_private.losi_event_notice() n`)).n,
    null,
  );
});

test("old tabs receive exactly one disclosure; retries do not duplicate it and cancellation expires it", async () => {
  await world();
  const e = await start();
  await start();
  assert.equal(
    (
      await one(
        `select count(*)::int n from xtal_private.notices where title='One-time LOSI market event'`,
      )
    ).n,
    1,
  );
  const notice = await one(
    `select body,expires_at>now() as live from xtal_private.notices where id=$1`,
    [e.notice_id],
  );
  assert.ok(notice.body.includes("Administrator-directed"));
  assert.ok(notice.body.length <= 280);
  assert.equal(notice.live, true);
  await c.query(`select xtal_private.admin_cancel_losi_timed_event()`);
  assert.equal(
    (
      await one(
        `select expires_at<=clock_timestamp() as expired from xtal_private.notices where id=$1`,
        [e.notice_id],
      )
    ).expired,
    true,
  );
});
