# End-to-end tests (real Chrome, real app, local Supabase)

These tests drive the **built Next.js app** in the installed Google Chrome against the **local Supabase stack**. They
use synthetic players created through the real invitation link and join form. They never touch production:
`backend/e2e/support.ts` refuses any target other than localhost, and the database helper refuses non-local databases.

## Run

```bash
# 1. local Supabase with every migration applied
npx supabase start && npx supabase db reset --local
# 2. the app, built from the working tree, with .env.local pointing at the LOCAL stack (127.0.0.1)
npx next build && npx next start -p 3300 --hostname 127.0.0.1
# 3. the tests (from the repo root)
npx playwright test -c backend/playwright.config.ts            # everything, about 6 minutes
npx playwright test -c backend/playwright.config.ts journey    # one file
```

`XTAL_E2E_URL` overrides the app address (still localhost only). Each spec re-seeds the database (`seedWorld`),
so the specs wipe the LOCAL database. Screenshots land in `e2e/shots/`, failures in `backend/e2e/.results/`.

## What each file covers

| File | Covers |
|---|---|
| `journey.spec.ts` | Invite link → join → Market → quote → Buy → wallet/holdings/pool/ledger vs the reference formula → price and chart → Portfolio and Trades → Sell → Leaderboard and Profile (server valuation) → sign out/in |
| `rejections.spec.ts` | Bad and abnormal trades: malformed/zero/negative/fractional/oversized input, API error codes, origin checks, unapproved ticker, halt, closed season, double click, simultaneous requests, stale quote, lost response after commit |
| `limits.spec.ts` | Exact minimum and maximum trade, one under/over, measured Confirm-to-receipt latency |
| `market.spec.ts` | Engine on: another player sees a trade, privacy of account data, tabs/refreshes cannot multiply engine steps, hidden tab quiet, idle request volume, chart integrity (order, uniqueness, real prices, ends at the live price), no chart remount on updates, ticker-switch race, offline reconnection, out-of-order answer, halt stops the engine, reduced motion |
| `site.spec.ts` | Every route and control, dialog focus rules, search, settings persistence/reset, form validation, session expiry, two tabs, keyboard focus, layout at 390/768/1440 px |
| `failures.spec.ts` | Slow trade, server error on a trade, halt and closed season shown to the player, idle pause and resume, season transition with an open quote |
| `security.spec.ts` | Signed-out access, player A vs player B, Data API refusals with a real player token, leaderboard exposes no wealth, no secrets in anything downloaded, cookie flags |

## Known timing facts the tests account for

- The engine advances only when a signed-in player polls or trades, in 30-second steps tied to the clock.
- The server suggests the poll interval: about 5 s in a busy market, 15 s normally, 45 s after hours, 60 s when nobody
  has traded for 30 minutes. A page opened during a quiet spell can therefore be up to a minute behind.
- Trades by the same player are spaced 2 s apart (`RATE_LIMITED`); tests wait on the database clock, not a fixed delay.
- The leaderboard return comes from a cache refreshed at most once a minute; the trade count is live.
- Saving settings completes on the next animation frame; tests wait for "Saved in this browser."
