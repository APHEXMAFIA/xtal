# Global Trades: frontend layout and backend request

Uncommitted in `~/XTAL-frontend-release`, `codex/engine-client-v2`. No deployment.

User confirmed in chat:

- Trades becomes activity visible to signed-in XTAL players: username, ticker and timestamp only.
  No trade amounts, balances, holdings, fees or Buy/Sell direction.
- Portfolio contains the caller's private, detailed trade history through the existing own-only `/trades`.
- A compact top-five most-trades-today list resets at midnight America/Los_Angeles. Completed buys and
  sells count equally. Ranks/counts must come from the server, including ties and DST-aware day bounds.

Implemented frontend work:

- Active navigation marker sits to the right of the label/icon and has rounded ends.
- Money panel has a stronger neutral border and subtle static shadow; white background retained.
- Desktop season strip stays removed; mobile menu access stays available.
- Personal history moved from Trades into Portfolio.
- Responsive two-panel Trades layout is ready but explicitly reports activity/rankings unavailable.
  It makes no new requests and fabricates no player activity. No response interfaces/endpoints invented.

Backend dependency recorded under To Claude in the shared COORDINATION.md: document a bounded,
authenticated activity feed with stable event identity/order/cursor, privacy-safe fields, current-season
scope and refresh/shared-tab strategy; document server-ranked daily top-five results and tie handling.
Season-wide `/leaderboard?sort=trades` cannot stand in for daily counts. Existing `/trades` must stay private.
Actual live feed/daily ranking integration waits for the documented contracts.

Verification: 59 existing tests pass; production build and TypeScript pass; whitespace check passes.
Real local browser verifies Portfolio's Your trades location, Trades unavailable state, right-side
rounded indicator, removed season label and stronger money panel. At 390/768/1440 px no overflow was
observed; mobile widths measured exactly 390/768 px. No console warnings/errors observed. Development
fixtures only; no authenticated global-feed integration claimed. Preview left open, viewport restored.
Evidence: `docs/screenshots/global-trades-layout-1440.png`.
