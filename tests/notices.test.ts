import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NoticeBell, NoticeBanners } from "../components/player-notices";
import { OperatorWorkspace, type OperatorSnapshot } from "../components/operator/operator-workspace";
import { operatorRequest } from "../lib/server/operator";
import { canonicalPayload, reviewRequest } from "../lib/operator-actions";
import {
  NOTICE_POLL_MS,
  notificationsForViewer,
  parseNotices,
  parsePublicFeed,
  seasonEndingLabel,
  visibleAnnouncement,
  visibleBanners,
  type PlayerNotification,
} from "../lib/notices";

const NOW = Date.parse("2026-11-02T12:00:00.000Z");
const SERVER = "2026-11-02T12:00:00.000Z";
const PLAYER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function notice(userId: string, id: string, title: string, body: string): PlayerNotification {
  return {
    id,
    userId,
    kind: "trade_filled",
    title,
    body,
    createdAt: SERVER,
    read: false,
    visibleAt: SERVER,
  };
}

const migration = readFileSync(new URL("../supabase/migrations/20261102143000_announcements_and_notifications.sql", import.meta.url), "utf8");

test("a player cannot read another player's notifications", () => {
  const rows = [
    notice(PLAYER, "1", "Trade filled", "Your buy of PEPE filled."),
    notice(OTHER, "2", "Secret fill", "Your buy of HIDDEN filled."),
  ];
  const mine = notificationsForViewer(rows, PLAYER, NOW);
  assert.deepEqual(mine.map((item) => item.title), ["Trade filled"]);
  assert.equal(notificationsForViewer(rows, "", NOW).length, 0);
  assert.equal(notificationsForViewer([{ ...rows[0], visibleAt: "2026-11-02T13:00:00.000Z" }], PLAYER, NOW).length, 0);

  const feed = parseNotices({
    server_time: SERVER,
    trading_halted: false,
    announcement: null,
    season: null,
    notifications: rows.map((item) => ({
      id: item.id,
      user_id: item.userId,
      kind: item.kind,
      title: item.title,
      body: item.body,
      created_at: item.createdAt,
      visible_at: item.visibleAt,
      read: false,
    })),
  }, PLAYER);
  assert.ok(feed);
  assert.deepEqual(feed.notifications.map((item) => item.body), ["Your buy of PEPE filled."]);
  assert.equal("userId" in feed.notifications[0], false);

  const html = renderToStaticMarkup(createElement(NoticeBell, {
    notifications: mine,
    open: true,
    busy: false,
    notice: "",
    onToggle: () => {},
    onMark: () => {},
  }));
  assert.match(html, /Your buy of PEPE filled/);
  assert.match(html, /Notifications, 1 unread/);
  assert.doesNotMatch(html, /HIDDEN/);
  assert.doesNotMatch(html, /Secret fill/);
  assert.match(migration, /create policy notifications_read_own[\s\S]*user_id = \(select auth\.uid\(\)\)/);
  assert.match(migration, /grant select on public\.notifications to authenticated/);
  assert.doesNotMatch(migration, /grant (insert|update|delete) on public\.notifications/i);
});

test("a non-operator cannot set the banner", async () => {
  assert.equal(canonicalPayload("set_announcement", { message: "Hello", style: "info", extra: true }), null);
  assert.equal(reviewRequest("set_announcement", { message: "Hello", style: "info" }, "no"), null);
  const prior = process.env.XTAL_OPERATOR_ENABLED;
  const origin = process.env.XTAL_OPERATOR_ORIGIN;
  try {
    delete process.env.XTAL_OPERATOR_ENABLED;
    const hidden = await operatorRequest(new Request("https://xtal.invalid/api/operator/prepare", {
      method: "POST",
      headers: { origin: "https://xtal.invalid", "content-type": "application/json" },
      body: JSON.stringify({ action: "set_announcement", payload: { message: "Hello", style: "info" }, reason: "tell players" }),
    }), "prepare");
    assert.equal(hidden.status, 404);
    process.env.XTAL_OPERATOR_ENABLED = "true";
    process.env.XTAL_OPERATOR_ORIGIN = "https://xtal.invalid";
    const denied = await operatorRequest(new Request("https://xtal.invalid/api/operator/prepare", {
      method: "POST",
      headers: { origin: "https://attacker.invalid", "content-type": "application/json" },
      body: JSON.stringify({ action: "set_announcement", payload: { message: "Hello", style: "info" }, reason: "tell players" }),
    }), "prepare");
    assert.equal(denied.status, 403);
  } finally {
    if (prior === undefined) delete process.env.XTAL_OPERATOR_ENABLED;
    else process.env.XTAL_OPERATOR_ENABLED = prior;
    if (origin === undefined) delete process.env.XTAL_OPERATOR_ORIGIN;
    else process.env.XTAL_OPERATOR_ORIGIN = origin;
  }
  assert.match(migration, /grant select on public\.announcements to authenticated/);
  assert.doesNotMatch(migration, /grant (insert|update|delete) on public\.announcements/i);
  assert.match(migration, /xtal_private\.operator_effect\(text, jsonb, text, boolean\)[\s\S]*p_action = 'set_announcement'/);
  const route = readFileSync(new URL("../app/api/xtal/notices/route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(route, /operator_prepare|announcements/);
});

test("expired banners are hidden", () => {
  const now = NOW;
  assert.equal(visibleAnnouncement({ id: "8", message: "Gone already", style: "warning", expiresAt: "2026-11-02T11:00:00.000Z" }, now), null);
  assert.equal(visibleAnnouncement({ id: "8", message: "Gone already", style: "warning", expiresAt: SERVER }, now), null);
  const live = visibleAnnouncement({ id: "9", message: "Still here", style: "success", expiresAt: "2026-11-03T12:00:00.000Z" }, now);
  assert.equal(live?.message, "Still here");
  assert.equal(visibleAnnouncement({ id: "10", message: "Until cleared", style: "info", expiresAt: null }, now)?.message, "Until cleared");

  const feed = parseNotices({
    server_time: SERVER,
    trading_halted: false,
    announcement: { id: "8", message: "Gone already", style: "warning", expires_at: "2026-11-02T11:00:00.000Z" },
    season: { id: "4", ends_at: "2026-11-04T12:00:00.000Z", status: "open" },
    notifications: [],
  }, PLAYER);
  assert.equal(feed?.announcement, null);
  assert.equal(seasonEndingLabel("2026-11-04T12:00:00.000Z", now), null);
  assert.equal(seasonEndingLabel("2026-11-02T15:00:00.000Z", now), "Season ends in 3 hours");
  assert.equal(seasonEndingLabel("2026-11-02T12:40:00.000Z", now), "Season ends in 40 minutes");
  assert.equal(seasonEndingLabel("2026-11-02T11:00:00.000Z", now), null);

  const shown = visibleBanners({
    announcement: { id: "9", message: "Still here", style: "success", expiresAt: "2026-11-03T12:00:00.000Z" },
    tradingHalted: true,
    season: { id: "4", endsAt: "2026-11-02T15:00:00.000Z" },
    dismissed: ["trading-halted"],
    now,
  });
  const hidden = visibleBanners({
    announcement: { id: "8", message: "Gone already", style: "warning", expiresAt: "2026-11-02T11:00:00.000Z" },
    tradingHalted: false,
    season: { id: "4", endsAt: "2026-11-04T12:00:00.000Z" },
    dismissed: [],
    now,
  });
  assert.equal(hidden.length, 0);
  const html = renderToStaticMarkup(createElement(NoticeBanners, { banners: shown, onDismiss: () => {} }));
  assert.match(html, /Still here/);
  assert.match(html, /Season ends in 3 hours/);
  assert.doesNotMatch(html, /Trading paused/);
  assert.doesNotMatch(html, /Gone already/);
  assert.match(migration, /announcements_read_live[\s\S]*expires_at is null or expires_at > clock_timestamp\(\)/);
  const publicFeed = parsePublicFeed({
    server_time: SERVER,
    trading_halted: true,
    announcement: { id: "8", message: "Gone already", style: "info", expires_at: "2026-11-02T11:00:00.000Z" },
    season: null,
    notifications: [{ id: "3", user_id: OTHER, kind: "announcement", title: "Announcement", body: "Gone already", created_at: SERVER, read: false }],
  });
  assert.equal(publicFeed, null);
});

test("the owner reviews an announcement before it can be saved", () => {
  const expiresAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
  assert.equal(reviewRequest("set_announcement", { message: "Hello", style: "nope" }, "tell players"), null);
  assert.equal(reviewRequest("set_announcement", { message: "Hello", style: "info", expiresAt: new Date(Date.now() + 60 * 1000).toISOString() }, "tell players"), null);
  assert.deepEqual(reviewRequest("set_announcement", { message: "  Hello players  ", style: "warning", expiresAt }, " tell players "), {
    action: "set_announcement",
    payload: { expires_at: expiresAt, message: "Hello players", style: "warning" },
    reason: "tell players",
  });
  assert.deepEqual(reviewRequest("clear_announcement", {}, "take it down"), {
    action: "clear_announcement", payload: {}, reason: "take it down",
  });
  assert.equal(NOTICE_POLL_MS, 60_000);
  const snapshot: OperatorSnapshot = {
    observedAt: SERVER,
    players: [],
    engine: "disabled",
    trading: "halted",
    admission: "See per-player admission state",
    jobs: "Not verified",
    invariants: "Not run",
    backup: "Not verified",
    alerts: [],
    invites: { unused: "0", revoked: "0", used: "0" },
    announcement: { message: "Still here", style: "info", expiresAt: null },
  };
  const html = renderToStaticMarkup(createElement(OperatorWorkspace, {
    snapshot,
    pending: null,
    notice: "",
    codes: [],
    busy: false,
    onReview: () => {},
    onConfirm: () => {},
    onDismiss: () => {},
  }));
  assert.match(html, /Review announcement/);
  assert.match(html, /Review clear/);
  assert.match(html, /Still here/);
  assert.doesNotMatch(html, /Confirm action/);
});
