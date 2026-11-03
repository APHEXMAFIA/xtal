import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { currentMove, moveBadge, sameEvents, START_GRACE_MS } from "../lib/move-alerts";
import { clockTime } from "../lib/pump-guard";
import { liveTicker } from "../lib/live-display";
import { Live } from "../components/live-session";
import { TickerCard } from "../components/ticker-card";
import type { SnapshotResponse, WireMarketEvent } from "../lib/wire";

const start = "2026-11-03T22:36:00Z", end = "2026-11-03T22:41:15Z";
const t = (iso: string) => Date.parse(iso);
const warning: WireMarketEvent = { ticker_id: "1", phase: "warning", until: start };
const active: WireMarketEvent = { ticker_id: "1", phase: "active", until: end };

test("warning counts down in whole minutes with the direction stated as unknown", () => {
  const at = (ms: number) => moveBadge([warning], "1", "MOON", t(start) - ms)!;
  assert.equal(at(4 * 60_000 + 30_000).text, "Big move in 5 min");
  assert.equal(at(4 * 60_000).text, "Big move in 4 min");
  assert.equal(at(30_000).text, "Big move in 1 min");
  assert.equal(at(1).text, "Big move in 1 min");
  const badge = at(4 * 60_000 + 30_000);
  assert.equal(badge.phase, "warning");
  assert.equal(badge.detail, "direction unknown");
  // The label next changes when the countdown reaches four whole minutes.
  assert.equal(badge.nextChange, t(start) - 4 * 60_000);
  // The announcement names the start time, so it stays the same for the whole warning.
  assert.equal(badge.announce, `MOON: big move expected at ${clockTime(start)}, direction unknown.`);
  assert.equal(at(60_000).announce, badge.announce);
  // Never a hint of direction.
  for (const ms of [1, 60_000, 299_000])
    assert.doesNotMatch(JSON.stringify(at(ms)), /ris|fall|up\b|down|gain|loss|pump|crash/i);
});

test("an active move shows its local end time and disappears when it ends", () => {
  const badge = moveBadge([active], "1", "MOON", t(end) - 120_000)!;
  assert.equal(badge.phase, "active");
  assert.equal(badge.text, `Big move now · until ${clockTime(end)}`);
  assert.equal(badge.detail, null);
  assert.equal(badge.nextChange, t(end));
  assert.equal(moveBadge([active], "1", "MOON", t(end)), null);
  assert.equal(moveBadge([active], "2", "GOOB", t(end) - 1), null);
});

test("a warning past its start reads as under way briefly, until the next poll reports it", () => {
  const badge = moveBadge([warning], "1", "MOON", t(start) + 1000)!;
  assert.equal(badge.phase, "active");
  assert.equal(badge.text, "Big move now");
  assert.equal(badge.nextChange, t(start) + START_GRACE_MS);
  // A paused tab never keeps an old warning on screen.
  assert.equal(moveBadge([warning], "1", "MOON", t(start) + START_GRACE_MS), null);
});

test("one coin with two flags shows the move under way, otherwise the soonest warning", () => {
  const later: WireMarketEvent = { ticker_id: "1", phase: "warning", until: "2026-11-03T23:50:00Z" };
  assert.equal(currentMove([later, active], "1", t(end) - 1000), active);
  assert.equal(currentMove([later, warning], "1", t(start) - 1000), warning);
  assert.ok(sameEvents([warning, active], [{ ...warning }, { ...active }]));
  assert.ok(!sameEvents([warning], [active]));
  assert.ok(!sameEvents([warning], []));
});

const data: SnapshotResponse = {
  snapshot: {
    server_time: "2026-11-03T22:33:00Z",
    version: "1",
    season: { id: "1", starts_at: "2026-11-02T02:00:00Z", ends_at: "2026-11-09T02:00:00Z", status: "open" },
    rules: { fee_bps: "100", min_trade_cash: "100", max_trade_pct_bps: "500" },
    player: { username: "orbit_test", display_name: "", in_season: true, cash: "5000", start_cash: "5000", net_worth: "5000", pct_return_bps: "0", rank: "1", last_receipt_id: null },
    tickers: [{ id: "1", symbol: "MOON", name: "Moon", pool_cash: "27500", pool_coins: "100000000", price_e8: "27500", max_trade_cash: "1375", seed_cash: "27500", seed_coins: "100000000", change_bps: "0" }],
    holdings: [],
  },
  leaderboard: [],
  seasons: [],
};
function card(events: WireMarketEvent[], serverNow: number) {
  const value = {
    data, error: "", histories: {}, historyErrors: {}, charts: {}, watchChart: () => () => {},
    refresh: async () => data, busy: false, setBusy: () => {}, uncertain: null, setUncertain: () => {},
    // The card reads the time as this device's clock plus the measured server offset.
    events: { items: events, offset: serverNow - Date.now() },
  };
  return renderToStaticMarkup(
    React.createElement(Live.Provider, { value },
      React.createElement(TickerCard, { ticker: liveTicker(data.snapshot.tickers[0], "open"), onOpen: () => {} })),
  );
}

test("market card shows the big-move badge beside the trend label and describes the card with it", () => {
  const html = card([warning], t(start) - 3 * 60_000 - 30_000);
  assert.match(html, /<span id="([^"]+)" class="move-badge warning"><span>Big move in 4 min<\/span> <span class="move-detail">direction unknown<\/span><\/span>/);
  const id = html.match(/<span id="([^"]+)" class="move-badge/)![1];
  assert.ok(html.includes(`aria-describedby="${id}"`));
  // The trend label is unchanged and comes first.
  assert.ok(html.indexOf("trend-label") < html.indexOf("move-badge"));
  // A polite live region announces the phase, not every minute of the countdown.
  assert.ok(html.includes(`<span class="sr-only" aria-live="polite">MOON: big move expected at ${clockTime(start)}, direction unknown.</span>`));

  const now = card([active], t(end) - 60_000);
  assert.ok(now.includes(`class="move-badge active"><span>Big move now · until ${clockTime(end)}</span></span>`));
  assert.doesNotMatch(now, /direction unknown/);

  // No flags: no badge and no description, but the live region stays in place for the next announcement.
  const none = card([], t(start));
  assert.doesNotMatch(none, /move-badge|aria-describedby/);
  assert.ok(none.includes('<span class="sr-only" aria-live="polite"></span>'));
  // Another coin's flag is not shown on this card.
  assert.doesNotMatch(card([{ ...active, ticker_id: "2" }], t(end) - 60_000), /move-badge/);
});
