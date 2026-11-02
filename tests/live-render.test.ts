import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Live } from "../components/live-session";
import { LiveHistory, LivePortfolio } from "../components/live-views";
import { profileDisplay } from "../components/live-account";
import { AuthForm } from "../components/auth-form";
import { LiveTrend } from "../components/live-trend";
import { LiveTradeTicket } from "../components/live-trade-ticket";
import { liveTicker } from "../lib/live-display";
import { Change } from "../components/ticker-card";
import type { SnapshotResponse } from "../lib/wire";
const data: SnapshotResponse = {
  snapshot: {
    server_time: "2026-10-27T20:00:00Z",
    version: "1",
    season: {
      id: "1",
      starts_at: "2026-10-27T20:00:00Z",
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
      pct_return_bps: "123",
      rank: "2",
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
    holdings: [{ ticker_id: "1", coins: "1000001", liquidation_value: "2345" }],
  },
  leaderboard: [],
  seasons: [],
};
const context = {
  data,
  error: "",
  histories: {},
  historyErrors: {},
  refresh: async () => data,
  busy: false,
  setBusy: () => {},
  uncertain: null,
  setUncertain: () => {},
};
function render(child: React.ReactNode, changes = {}) {
  return renderToStaticMarkup(
    React.createElement(
      Live.Provider,
      { value: { ...context, ...changes } },
      child,
    ),
  );
}
test("live portfolio renders authoritative exact values and private holdings only in Portfolio", () => {
  const html = render(React.createElement(LivePortfolio));
  assert.ok(html.includes("90,071,992,547,409.93 XT"));
  // coins show two decimals; the exact 1.000001 stays in the data (tests/coin-display.test.ts)
  assert.ok(html.includes("1.00"));
  assert.ok(!html.includes("1.000001"));
  assert.ok(html.includes("23.45"));
  assert.ok(html.includes("+1.23%"));
  assert.ok(!html.includes("unused"));
});
test("live trade ticket needs an explicit quote and blocks execution while stale or uncertain", () => {
  const child = React.createElement(LiveTradeTicket, {
    ticker: liveTicker(data.snapshot.tickers[0], "open"),
  });
  const html = render(child);
  assert.match(html, /class="button trade-button buy"[^>]*>Buy<\/button>/);
  assert.ok(!html.includes("Get quote"));
  assert.ok(!html.includes("Confirm buy"));
  assert.ok(html.includes("No confirmed order"));
  assert.ok(render(child, { error: "stale" }).includes('disabled=""'));
  assert.ok(
    render(child, {
      uncertain: {
        baseline: null,
        intent: { tickerId: "1", side: "buy", amount: "100" },
      },
    }).includes("Check receipts"),
  );
});

test("one recorded price is explained instead of showing a blank chart", () => {
  const ticker = liveTicker(data.snapshot.tickers[0], "open");
  const point = { t: new Date(Date.parse(data.snapshot.server_time) - 3600000).toISOString(), version: "1", price_e8: "234500" };
  const child = React.createElement(LiveTrend, { ticker, range: 60, large: true });
  const single = render(child, { charts: { "1:60": [point] }, watchChart: () => () => {} });
  assert.match(single, /One recorded price/);
  assert.doesNotMatch(single, /role="slider"/);
  const empty = render(child, { charts: { "1:60": [] }, watchChart: () => () => {} });
  assert.match(empty, /Not enough price history for this window/);
});

test("join shows the minimum age without changing sign-in copy", () => {
  assert.match(renderToStaticMarkup(React.createElement(AuthForm, { join: true })), /aged 13 and over in the United States/);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(AuthForm, { join: false })), /aged 13/);
});

test("season controls show the display number and still submit the id", () => {
  const next = structuredClone(data);
  next.snapshot.season = { ...next.snapshot.season!, id: "2", number: 1 };
  next.seasons = [
    {
      id: "2",
      starts_at: "2026-10-27T20:00:00Z",
      ends_at: "2026-11-02T02:00:00Z",
      status: "open",
      number: 1,
    },
    {
      id: "1",
      starts_at: "2026-10-20T20:00:00Z",
      ends_at: "2026-10-27T20:00:00Z",
      status: "closed",
      number: null,
    },
  ];
  const html = render(React.createElement(LiveHistory, { kind: "leaderboard" }), {
    data: next,
    reviewOnly: true,
  });
  assert.match(html, /<option value="2"[^>]*>Season 1 \(current\)<\/option>/);
  assert.match(html, /<option value="1">Beta<\/option>/);
  assert.doesNotMatch(html, /Season 2/);
  assert.doesNotMatch(html, />Season 1<\/option>/);
  const seasons = [
    ...next.seasons,
    {
      id: "4",
      starts_at: "2026-10-13T20:00:00Z",
      ends_at: "2026-10-20T20:00:00Z",
      status: "closed" as const,
      number: 3,
    },
  ];
  const profile = profileDisplay({
    username: "orbit_test",
    current: {
      season: { ...next.snapshot.season!, number: 1 },
      ranked: true,
      rank: "1",
      pct_return_bps: "20",
      players: "4",
    },
    history: [
      {
        season_id: "1",
        starts_at: "2026-10-20T20:00:00Z",
        ends_at: "2026-10-27T20:00:00Z",
        rank: "1",
        pct_return_bps: "141",
        players: "3",
      },
      {
        season_id: "4",
        starts_at: "2026-10-13T20:00:00Z",
        ends_at: "2026-10-20T20:00:00Z",
        rank: "2",
        pct_return_bps: "40",
        players: "3",
      },
      {
        season_id: "9",
        starts_at: "2026-10-06T20:00:00Z",
        ends_at: "2026-10-13T20:00:00Z",
        rank: "3",
        pct_return_bps: "-10",
        players: "3",
      },
    ],
  }, seasons);
  assert.equal(profile.currentSeason?.id, "2");
  assert.equal(profile.currentSeason?.label, "Season 1");
  assert.equal(profile.history[0]?.id, "1");
  assert.equal(profile.history[0]?.label, "Beta");
  assert.equal(profile.history[1]?.label, "Season 3");
  assert.equal(profile.history[2]?.label, "Season 9");
});

test("Portfolio season return remains a server value distinct from the ticker window return", () => {
  const next = structuredClone(data);
  next.snapshot.tickers[0].price_e8 = "1040000";
  next.snapshot.tickers[0].change_bps = "-4800";
  const base = new Date(Date.parse(next.snapshot.server_time) - 3600000).toISOString();
  const ticker = liveTicker(next.snapshot.tickers[0], "open");
  const html = render(React.createElement(React.Fragment, null, React.createElement(LivePortfolio), React.createElement(Change, { ticker, range: 60 })), {
    data: next, valuationEstimated: true, charts: { "1:60": [
      { t: base, version: "0", price_e8: "1000000" },
      { t: next.snapshot.server_time, version: "1", price_e8: "1040000" },
    ] },
  });
  assert.match(html, /Season return \(last snapshot\)/);
  assert.match(html, /\+1\.23%/);
  assert.match(html, /class="change positive"[^>]*>\+4\.00%/);
});
