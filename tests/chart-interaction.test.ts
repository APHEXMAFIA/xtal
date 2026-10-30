import test from "node:test";
import assert from "node:assert/strict";
import { formatAmount, formatRoundedAmount } from "../lib/format";
import {
  priceObservations,
  nearestObservation,
  observationPoints,
  observationAtTime,
} from "../lib/chart-display";
import {
  readPortfolioSeries,
  portfolioHistoryKey,
  observePortfolio,
} from "../lib/portfolio-observations";
import type { WireSnapshot } from "../lib/wire";
test("chart selection stays on the same recorded time when earlier observations roll out", () => {
  const points = observationPoints([
    {at:"2026-10-28T20:00:00Z",atoms:"100"},
    {at:"2026-10-28T20:01:00Z",atoms:"200"},
    {at:"2026-10-28T20:02:00Z",atoms:"300"},
  ], 2, Date.parse("2026-10-28T20:00:00Z"), Date.parse("2026-10-28T20:02:00Z"));
  assert.equal(observationAtTime(points, points[1].at), 1);
  assert.equal(observationAtTime(points.slice(1), points[1].at), 0);
  assert.equal(observationAtTime([], points[1].at), null);
});
test("two-decimal display rounding carries and preserves exact underlying values", () => {
  const amount = { atoms: "90071992547409939999", scale: 4, unit: "XT" };
  assert.equal(formatRoundedAmount(amount), "9,007,199,254,740,994.00");
  assert.equal(formatAmount(amount), "9,007,199,254,740,993.9999");
  assert.equal(
    formatRoundedAmount({ atoms: "-125", scale: 3, unit: "XT" }),
    "−0.13",
  );
  assert.equal(
    formatRoundedAmount({ atoms: "2", scale: 0, unit: "XT" }),
    "2.00",
  );
});
test("cursor matches timestamped observations rather than equally spaced samples", () => {
  const end = Date.parse("2026-10-28T20:00:00Z");
  const ticks = [
    {
      version: "1",
      cash: "100",
      coins: "1000000",
      at: new Date(end - 600000).toISOString(),
    },
    {
      version: "2",
      cash: "200",
      coins: "1000000",
      at: new Date(end - 540000).toISOString(),
    },
    {
      version: "3",
      cash: "150",
      coins: "1000000",
      at: new Date(end).toISOString(),
    },
  ];
  const points = priceObservations(ticks, 10, end);
  assert.deepEqual(
    points.map((p) => p.x),
    [0, 32, 320],
  );
  assert.deepEqual(
    points.map((p) => p.atoms),
    ["10000", "20000", "15000"],
  );
  assert.equal(nearestObservation(points, 170), 1);
  assert.equal(nearestObservation(points, 300), 2);
  assert.equal(priceObservations(ticks, 1, end).length, 1);
  assert.equal(
    observationPoints(
      [
        { atoms: "5", at: ticks[0].at },
        { atoms: "5", at: ticks[2].at },
      ],
      2,
      end - 600000,
      end,
    )[0].y,
    41,
  );
});
test("portfolio graph records supplied net worth only and clears between users/seasons", () => {
  const snapshot = {
    server_time: "2026-10-28T20:00:00Z",
    season: { id: "1" },
    player: {
      username: "first_player",
      in_season: true,
      net_worth: "9007199254740993",
      cash: "5000",
    },
  } as WireSnapshot;
  const first = observePortfolio({ scope: "", points: [] }, snapshot);
  assert.equal(first.points[0].atoms, "9007199254740993");
  assert.equal(observePortfolio(first, snapshot), first);
  const second = observePortfolio(first, {
    ...snapshot,
    server_time: "2026-10-28T20:01:00Z",
    player: { ...snapshot.player, net_worth: "4999" },
  });
  assert.equal(second.points.length, 2);
  assert.equal(second.points[1].atoms, "4999");
  assert.equal(
    observePortfolio(second, {
      ...snapshot,
      player: { ...snapshot.player, username: "second_player" },
    }).points.length,
    1,
  );
  assert.equal(
    observePortfolio(second, {
      ...snapshot,
      season: { ...snapshot.season!, id: "2" },
    }).points.length,
    1,
  );
  assert.equal(
    observePortfolio(second, {
      ...snapshot,
      player: {
        ...snapshot.player,
        in_season: false,
        net_worth: null,
        cash: null,
      },
    }).points.length,
    0,
  );
});

test("local history validates schema, scope, precision and chronology without sharing accounts", () => {
  const scope = '["first_player","1"]';
  assert.notEqual(
    portfolioHistoryKey(scope, "review"),
    portfolioHistoryKey(scope),
  );
  const data = {
    v: 1,
    scope,
    points: [
      { at: "2026-10-28T20:00:00Z", atoms: "9007199254740993", cash: "5000" },
    ],
  };
  assert.equal(
    readPortfolioSeries(JSON.stringify(data), scope).points[0].atoms,
    "9007199254740993",
  );
  assert.equal(
    readPortfolioSeries(JSON.stringify(data), '["second_player","1"]').points
      .length,
    0,
  );
  for (const raw of [
    "broken",
    JSON.stringify({ ...data, v: 2 }),
    JSON.stringify({ ...data, points: [{ ...data.points[0], cash: "1.2" }] }),
    JSON.stringify({ ...data, points: [...data.points, ...data.points] }),
  ])
    assert.equal(readPortfolioSeries(raw, scope).points.length, 0);
  assert.notEqual(
    portfolioHistoryKey(scope),
    portfolioHistoryKey('["first_player","2"]'),
  );
});

test("clearing portfolio history removes only the selected account and season", async () => {
  const { clearStoredPortfolioHistory, portfolioHistoryKey } = await import("../lib/portfolio-observations");
  const a = '["player_a","1"]', b = '["player_b","1"]';
  const records = new Map([[portfolioHistoryKey(a), "private A"], [portfolioHistoryKey(b), "private B"]]);
  clearStoredPortfolioHistory({ removeItem: key => { records.delete(key); } }, a);
  assert.equal(records.has(portfolioHistoryKey(a)), false);
  assert.equal(records.get(portfolioHistoryKey(b)), "private B");
  assert.throws(() => clearStoredPortfolioHistory({ removeItem: () => { throw Error("blocked"); } }, a), /blocked/);
});

test("portfolio history is hidden immediately when the account or season changes", async () => {
  const { visiblePortfolioSeries } = await import("../lib/portfolio-observations");
  const series = { scope: '["player_a","1"]', points: [{ at: "2026-10-28T20:00:00Z", atoms: "5000", cash: "4000" }] };
  const snapshot = { player: { username: "player_a" }, season: { id: "1" } } as never;
  assert.equal(visiblePortfolioSeries(series, snapshot), series);
  assert.deepEqual(visiblePortfolioSeries(series, { player: { username: "player_b" }, season: { id: "1" } } as never).points, []);
  assert.deepEqual(visiblePortfolioSeries(series, { player: { username: "player_a" }, season: { id: "2" } } as never).points, []);
  assert.deepEqual(visiblePortfolioSeries(series, null).points, []);
});
