import test from "node:test";
import assert from "node:assert/strict";
import {
  toAtoms,
  cash,
  price,
  tickPoints,
  quotedIntent,
  liveTicker,
} from "../lib/live-display";
import { formatAmount } from "../lib/format";
import {
  validateSnapshot,
  validateProfileWire,
  validateTick,
  validateQuote,
  validateExecution,
  validateMarket,
  wireRequest,
  WireError,
  liveApi,
} from "../lib/wire-api";
import { signInDestination } from "../lib/auth-client";
import { seasonLabel, type SnapshotResponse } from "../lib/wire";
const at = "2026-10-27T20:00:00Z";
const sample = (): SnapshotResponse & { v: 1 } => ({
  v: 1,
  snapshot: {
    server_time: at,
    version: "9007199254740993",
    season: {
      id: "1",
      starts_at: at,
      ends_at: "2026-11-02T02:00:00Z",
      status: "open",
    },
    rules: { fee_bps: "100", min_trade_cash: "100", max_trade_pct_bps: "500" },
    player: {
      username: "orbit_test",
      display_name: "unused",
      in_season: true,
      cash: "9007199254740993",
      start_cash: "5000",
      net_worth: "9007199254740993",
      pct_return_bps: "-125",
      rank: "1",
      last_receipt_id: null,
    },
    tickers: [
      {
        id: "1",
        symbol: "MOON",
        name: "Moon",
        pool_cash: "27500",
        pool_coins: "100000000",
        price_e8: "234500",
        max_trade_cash: "1375",
        seed_cash: "27500",
        seed_coins: "100000000",
        change_bps: "-125",
      },
    ],
    holdings: [],
  },
  leaderboard: [
    { rank: "1", username: "orbit_test", pct_return_bps: "-125", is_you: true },
  ],
  seasons: [
    { id: "1", starts_at: at, ends_at: "2026-11-02T02:00:00Z", status: "open" },
  ],
});
const intent = { tickerId: "1", side: "buy" as const, amount: "1250" };
const quote = {
  ok: true,
  code: "OK",
  season_id: "1",
  ticker_id: "1",
  side: "buy" as const,
  amount: "1250",
  gross_cash: "1250",
  fee: "12",
  net_cash: "1238",
  coins: "500000",
  pool_cash: "27500",
  pool_coins: "100000000",
  quoted_at: at,
};
const execution = {
  receipt_id: "8",
  season_id: "1",
  ticker_id: "1",
  side: "buy" as const,
  gross_cash: "1250",
  fee: "12",
  net_cash: "1238",
  coins: "500000",
  wallet_cash: "3750",
  holding_coins: "500000",
  pool_cash: "28738",
  pool_coins: "99500000",
  executed_at: at,
};
test("wire units and decimal entry preserve every integer digit", () => {
  assert.equal(toAtoms("12.50", 2), "1250");
  assert.equal(toAtoms("0.000001", 6), "1");
  assert.equal(toAtoms("90071992547409.93", 2), "9007199254740993");
  assert.equal(formatAmount(cash("9007199254740993")), "90,071,992,547,409.93");
  assert.equal(formatAmount(price("234500")), "23.4500");
  for (const amount of [
    "1e3",
    "-1",
    "0",
    "1.001",
    " 12",
    "92233720368547758.08",
  ])
    assert.equal(toAtoms(amount, 2), null);
});
test("snapshot preserves authoritative ranks and rejects malformed values or identities", () => {
  const good = sample();
  assert.throws(() =>
    validateSnapshot({
      ...good,
      snapshot: {
        ...good.snapshot,
        tickers: [{ ...good.snapshot.tickers[0], seed_cash: undefined }],
      },
    }),
  );
  assert.equal(validateSnapshot(good).snapshot.player.cash, "9007199254740993");
  assert.throws(() =>
    validateSnapshot({
      ...good,
      snapshot: {
        ...good.snapshot,
        player: { ...good.snapshot.player, username: "invalid@internal" },
      },
    }),
  );
  assert.throws(() =>
    validateSnapshot({
      ...good,
      snapshot: {
        ...good.snapshot,
        player: { ...good.snapshot.player, cash: 5000 },
      },
    }),
  );
});
test("season display number is optional and does not replace the id", () => {
  const plain = sample();
  assert.equal(validateSnapshot(plain).seasons[0].number, undefined);
  assert.equal(seasonLabel(plain.seasons[0]), "Season 1");
  const unlabeled = sample();
  const unlabeledSeason = unlabeled.snapshot.season;
  assert.ok(unlabeledSeason);
  unlabeled.seasons[0].number = null;
  unlabeledSeason.number = null;
  assert.equal(validateSnapshot(unlabeled).snapshot.season?.number, null);
  assert.equal(seasonLabel({ id: "1", number: null }), "Season 1");
  const labeled = sample();
  const labeledSeason = labeled.snapshot.season;
  assert.ok(labeledSeason);
  labeled.seasons[0] = { ...labeled.seasons[0], id: "2", number: 1 };
  labeled.snapshot.season = { ...labeledSeason, id: "2", number: 1 };
  const parsed = validateSnapshot(labeled);
  assert.equal(parsed.seasons[0].id, "2");
  assert.equal(parsed.seasons[0].number, 1);
  assert.equal(seasonLabel(parsed.seasons[0]), "Season 1");
  assert.throws(() =>
    validateSnapshot({
      ...labeled,
      seasons: [{ ...labeled.seasons[0], number: "1" }],
    }),
  );
  assert.throws(() =>
    validateSnapshot({
      ...labeled,
      seasons: [{ ...labeled.seasons[0], number: 1.5 }],
    }),
  );
  const market = validateMarket({
    version: "2",
    changed: false,
    season: { id: "2", status: "open", number: 1 },
  });
  assert.equal(market.season?.id, "2");
  assert.equal(market.season?.number, 1);
  assert.equal(
    validateMarket({ version: "2", changed: false, season: { id: "2", status: "open" } }).season
      ?.number,
    undefined,
  );
  assert.throws(() =>
    validateMarket({
      version: "2",
      changed: false,
      season: { id: "2", status: "open", number: "1" },
    }),
  );
  const profile = validateProfileWire({
    username: "orbit_test",
    current: {
      season: {
        id: "2",
        starts_at: at,
        ends_at: "2026-11-02T02:00:00Z",
        status: "open",
        number: 1,
      },
      ranked: false,
      rank: null,
      pct_return_bps: null,
      players: "4",
    },
    history: [],
  });
  assert.equal(profile.current.season?.id, "2");
  assert.equal(profile.current.season?.number, 1);
  assert.equal(seasonLabel(profile.current.season!), "Season 1");
});
test("profile absence and null unranked values remain distinct", () => {
  const p = {
    username: "orbit_test",
    current: {
      season: null,
      ranked: false,
      rank: null,
      pct_return_bps: null,
      players: "0",
    },
    history: [],
  };
  assert.equal(validateProfileWire(p).current.season, null);
  assert.throws(() =>
    validateProfileWire({ ...p, current: { ...p.current, ranked: true } }),
  );
});
test("timestamped chart windows use actual times and huge price ratios safely", () => {
  const now = Date.parse(at);
  const ticks = [0, 1, 2].map((i) => ({
    version: String(i + 1),
    cash: String(10n ** 40n + BigInt(i) * 10n ** 35n),
    coins: "1000000",
    at: new Date(now - (20 - i * 10) * 60000).toISOString(),
  }));
  assert.ok(tickPoints(ticks, 30, now));
  assert.ok(tickPoints(ticks, 10, now));
  assert.equal(tickPoints(ticks, 10, now + 11 * 60000), null);
  assert.throws(() => validateTick({ ...ticks[0], coins: "0" }));
});
test("confirmation binds quote to exact intent and uses correct minimum received", () => {
  assert.equal(
    quotedIntent(intent, validateQuote(quote), "1").minOut,
    "490000",
  );
  const sell = { ...intent, side: "sell" as const };
  assert.equal(
    quotedIntent(sell, { ...quote, side: "sell" }, "1").minOut,
    "1213",
  );
  assert.throws(() => quotedIntent({ ...intent, amount: "1300" }, quote, "1"));
  assert.throws(() => quotedIntent(intent, quote, "2"));
  assert.throws(() => quotedIntent(intent, { ...quote, coins: "0" }, "1"));
  assert.equal(validateExecution(execution).wallet_cash, "3750");
});
test("transport classifies session expiry, definite rejection and unknown trade outcome without retry", async () => {
  const mock =
    (status: number, body: unknown): typeof fetch =>
    async () =>
      new Response(JSON.stringify(body), { status });
  await assert.rejects(
    wireRequest(
      "snapshot",
      undefined,
      undefined,
      false,
      mock(401, { v: 1, error: { code: "SESSION_EXPIRED" } }),
    ),
    (e) => e instanceof WireError && e.code === "SESSION_EXPIRED",
  );
  await assert.rejects(
    wireRequest(
      "trade",
      intent,
      undefined,
      true,
      mock(409, { v: 1, error: { code: "SLIPPAGE" } }),
    ),
    (e) => e instanceof WireError && e.code === "SLIPPAGE",
  );
  for (const transport of [
    mock(503, { v: 1, error: { code: "UNAVAILABLE" } }),
    mock(200, {}),
    async () => {
      throw Error("offline");
    },
  ])
    await assert.rejects(
      wireRequest("trade", intent, undefined, true, transport),
      (e) => e instanceof WireError && e.code === "OUTCOME_UNKNOWN",
    );
});
test("live API uses only documented paths and never trusts malformed execution success", async () => {
  const original = globalThis.fetch;
  const paths: string[] = [];
  globalThis.fetch = async (path, init) => {
    paths.push(String(path));
    assert.equal(init?.credentials, "same-origin");
    const p = String(path);
    let body: unknown = { v: 1 };
    if (p.endsWith("/snapshot")) body = sample();
    if (p.includes("/market?"))
      body = {
        v: 1,
        market: {
          version: "2",
          changed: false,
          season: { id: "1", status: "open" },
        },
      };
    if (p.includes("/ticks?")) body = { v: 1, ticks: [] };
    if (p.includes("/trades?")) body = { v: 1, trades: [] };
    if (p.includes("/leaderboard?")) body = { v: 1, leaderboard: [] };
    if (p.endsWith("/quote")) body = { v: 1, quote };
    if (p.endsWith("/trade")) {
      const request = JSON.parse(init?.body as string);
      assert.equal(request.minOut, "490000");
      body = { v: 1, execution: { ...execution, ticker_id: "2" } };
    }
    if (p.endsWith("/sign-out")) body = { v: 1, signedOut: true };
    return new Response(JSON.stringify(body));
  };
  try {
    await liveApi.snapshot();
    await liveApi.market("2");
    await liveApi.ticks("1", "2");
    await liveApi.trades("1");
    await liveApi.leaderboard("1");
    await liveApi.leaderboard("1", undefined, "trades");
    await liveApi.quote(intent);
    await assert.rejects(
      liveApi.trade(quotedIntent(intent, quote, "1")),
      (e) => e instanceof WireError && e.code === "OUTCOME_UNKNOWN",
    );
    await liveApi.signOut();
    assert.equal(paths.length, 9);
    assert.ok(paths.includes("/api/xtal/leaderboard?season=1&sort=trades"));
    assert.ok(paths.includes("/api/xtal/ticks?ticker=1&after=2"));
  } finally {
    globalThis.fetch = original;
  }
});
test("sign-in return paths allow approved account pages and reject other destinations", () => {
  assert.equal(signInDestination("/profile"), "/profile");
  assert.equal(signInDestination("/settings"), "/settings");
  assert.equal(signInDestination("/friends"), "/friends");
  for (const target of [
    "https://example.invalid",
    "//example.invalid",
    "/operator",
    undefined,
  ])
    assert.equal(signInDestination(target), "/");
});

test("live ticker uses the newly documented server season change without recomputation", () => {
  const ticker = sample().snapshot.tickers[0];
  assert.equal(liveTicker(ticker, "open").seasonChange, "−1.25");
  assert.equal(
    liveTicker({ ...ticker, change_bps: "0" }, "open").seasonChange,
    "0.00",
  );
  assert.equal(
    liveTicker({ ...ticker, change_bps: "123456789012345678901" }, "open")
      .seasonChange,
    "+1234567890123456789.01",
  );
});

test("market big-move events keep valid entries in changed and unchanged polls and drop malformed ones", () => {
  const warning = { ticker_id: "1", phase: "warning", until: "2026-10-27T20:05:00+00:00" };
  const active = { ticker_id: "2", phase: "active", until: "2026-10-27T20:41:15Z" };
  const unchanged = { version: "2", changed: false, season: { id: "1", status: "open" }, server_time: at };
  // Unchanged polls carry the flags too.
  assert.deepEqual(validateMarket({ ...unchanged, events: [warning, active] }).events, [warning, active]);
  assert.deepEqual(validateMarket({ ...unchanged, events: [] }).events, []);
  // No field: nothing to show, and the poll itself is untouched.
  assert.equal(validateMarket(unchanged).events, undefined);
  // Each bad entry is dropped on its own; the poll, its prices and the good entries survive.
  const bad = [
    null,
    "1",
    [warning],
    { ...warning, ticker_id: 1 },
    { ...warning, ticker_id: "-1" },
    { ...warning, ticker_id: "MOON" },
    { ...warning, phase: "rising" },
    { ...warning, phase: undefined },
    { ...warning, until: "soon" },
    { ...warning, until: null },
    { ticker_id: "1", phase: "warning", starts: warning.until },
  ];
  const changed = {
    ...unchanged,
    changed: true,
    pools: [{ ticker_id: "1", cash: "28000", coins: "100000000" }],
    ticks: [],
    ticks_truncated: false,
  };
  const parsed = validateMarket({ ...changed, events: [...bad, active] });
  assert.deepEqual(parsed.events, [active]);
  assert.equal(parsed.pools?.[0].cash, "28000");
  // Extra fields (a direction, say) never pass through to the display.
  assert.deepEqual(validateMarket({ ...unchanged, events: [{ ...warning, direction: "up" }] }).events, [warning]);
  // A list that is not a list is treated as no events, never as a rejected poll.
  for (const events of [null, {}, "warning", 5, true])
    assert.deepEqual(validateMarket({ ...unchanged, events }).events, []);
});
