# Player inbox

Requested by the owner on 2026-11-02: notifications and an inbox. A bell with an unread count sits in the sidebar
(and beside the cash in the phone top bar); the account menu has an Inbox link with the same count. Nothing pops up.
Staff pop-ups (docs/STAFF_PANELS.md) are separate and unchanged.

## What lands in the inbox

The owner chose these three:

| Item | Shown as | Opens |
|---|---|---|
| Your trades | "Bought 0.004925 TBFZ for 5.00 XT", with the fee and receipt | Portfolio |
| Friends | "orbit_bravo sent you a friend request", "orbit_bravo accepted your friend request" | Friends |
| Season results | "Season 1 ended: you finished #3 of 21", with the season return | Profile |

The inbox covers the last 30 days, newest first, 30 at a time ("Show older" for more).

## How it works

- Migration `supabase/migrations/20261103060000_player_inbox.sql`.
- Trades add nothing to the trade path. Receipts are read from `public.ledger` when the inbox is opened.
- Friend events come from small triggers on `xtal_private.friend_requests` and `friendships`. Season results come
  from a trigger on `public.leaderboard_history`, which the season reset writes. Each trigger only inserts inbox rows.
- A friend request makes at most one event a day per sender and recipient, so cancel-and-resend can't flood an
  inbox. Blocking a player removes their friend events from your inbox.
- Read state is one "read through" time per player (`xtal_private.inbox_state`). Opening the inbox marks everything
  up to the newest item as read; that visit still highlights what was new. Existing players started with everything
  before the release marked read.
- The unread count (at most 99) rides on `player_notices()`, which the app already checks once a minute, and is
  refreshed straight after a confirmed trade. No new polling.
- `GET /api/xtal/inbox?before=<time>` and `POST /api/xtal/inbox {through}`; database functions `get_inbox` and
  `mark_inbox_read`, signed-in players only, own items only. Other players appear by username, never by account id.

## Tests

`backend/tests/inbox.test.ts` (access, trades, friends, season results, read state, paging) and `tests/inbox.test.ts`
(wording, validation, the unread count).

## Release

1. Apply the migration. It adds triggers on four existing tables and patches `player_notices()` in place by anchor,
   so the LOSI market event that `20261103055055` added there stays; it stops with `INBOX_NOTICES_REVIEW_REQUIRED`
   if that function has changed shape.
2. Ship the app. Before the migration, `/api/xtal/inbox` would fail; after it, older app versions simply ignore the
   extra `unread` field.

Rollback of the app: the previous deployment ignores the inbox. The database part is inert without the app; a full
removal drops the four triggers, the two tables and the functions, and removes the `'unread'` entry from
`player_notices()`.
