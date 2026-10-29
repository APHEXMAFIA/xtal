# After hours in the interface

Between **10 PM and 7 AM Los Angeles time** the market is in its quiet overnight mode (`docs/ENGINE_OPS.md`).
While that's true, the market pages:

- turn dark (`html[data-after-hours]` overrides the colour tokens in `app/globals.css`);
- show an **After hours** chip with a crescent moon in the top bar (`components/after-hours-badge.tsx`).

**Source of truth:** the `regime` field of `/market` (`after_hours` | `active` | `quiet`), set by the server from the
engine's configured hours. `quiet` (nobody was looking for five minutes) keeps whatever the page already showed.
Until the first response arrives, `lib/after-hours.ts` guesses from the Los Angeles clock, so the page doesn't flash
light first.

**Scope:** only pages inside `LiveMarket` (Market, Portfolio, Leaderboard, Trades, ticker pages). Sign-in and join
stay light. The attribute is removed when the market page unmounts.

**Not covered by tests:** the end-to-end switch with a live session. Unit tests cover the hour boundaries (summer and
winter time), the regime rule, and the badge markup; the dark colours were checked in a browser on injected markup.
