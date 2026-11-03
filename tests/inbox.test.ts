import test from "node:test";
import assert from "node:assert/strict";
import { inboxText, setInboxUnread, unreadLabel, validateInbox } from "../lib/inbox";

const at = "2026-11-03T05:00:00.123+00:00";
const trade = { id: "trade:12", kind: "trade", at, unread: true, receipt: "12", side: "buy", symbol: "TBFZ", cash: "500", coins: "4925", fee: "5" };

test("inbox items read as one plain line each, with exact amounts", () => {
  const box = validateInbox({
    unread: 2,
    items: [
      trade,
      { ...trade, id: "trade:13", side: "sell", receipt: "13", cash: "495", fee: "6" },
      { id: "event:1", kind: "friend_request", at, unread: false, player: "orbit_bravo" },
      { id: "event:2", kind: "friend_accepted", at, unread: false, player: "orbit_bravo" },
      { id: "event:3", kind: "season_result", at, unread: false, season: "1", rank: "3", players: "21", pct_return_bps: "1250" },
    ],
  });
  assert.deepEqual(box.items.map((i) => inboxText(i).text), [
    "Bought 0.004925 TBFZ for 5.00 XT",
    "Sold 0.004925 TBFZ for 4.95 XT",
    "orbit_bravo sent you a friend request",
    "orbit_bravo accepted your friend request",
    "Season 1 ended: you finished #3 of 21",
  ]);
  assert.equal(inboxText(box.items[0]).detail, "Fee 0.05 XT · receipt #12");
  assert.equal(inboxText(box.items[4]).detail, "Season return +12.50%");
  assert.deepEqual(box.items.map((i) => inboxText(i).href), ["/?view=portfolio", "/?view=portfolio", "/friends", "/friends", "/profile"]);
});

test("malformed inbox data is refused rather than shown", () => {
  for (const bad of [
    null,
    { unread: -1, items: [] },
    { unread: 1.5, items: [] },
    { unread: 0, items: [{ ...trade, cash: "5.00" }] },
    { unread: 0, items: [{ ...trade, side: "gift" }] },
    { unread: 0, items: [{ ...trade, at: "yesterday" }] },
    { unread: 0, items: [{ id: "event:1", kind: "friend_request", at, unread: false, player: "<script>" }] },
    { unread: 0, items: [{ id: "event:1", kind: "anything", at, unread: false }] },
  ])
    assert.throws(() => validateInbox(bad), JSON.stringify(bad));
});

test("the unread count is clamped and labelled for screen readers", () => {
  setInboxUnread(250);
  setInboxUnread(-3);
  setInboxUnread("7");
  assert.equal(unreadLabel(0), "Inbox");
  assert.equal(unreadLabel(3), "Inbox, 3 unread");
  assert.equal(unreadLabel(99), "Inbox, 99 or more unread");
});
