# Frontend handoff

## Current implementation

The Next.js app is the current implementation. The unchanged `prototypes/card-market/index.html` is a visual reference only. Use the Next.js development preview at `http://127.0.0.1:3000/?preview=1`; the older prototype server at port 4318 does not show these application changes.

Codex owns `app/`, `components/`, frontend view models, fixtures, styling, and frontend checks. Backend ownership remains with Claude. No shared API types, backend implementation, manifests, lockfiles, database, or infrastructure configuration were changed in this polish pass. No direct handoff to Claude has occurred.

The approved card design has been implemented in React, with a coherent CSS token system and locally served Nunito. Market, Portfolio, Leaderboard, Trades, and Friends are navigable. Portfolio summaries are confined to Portfolio. Cards use 18px corners. Mobile uses an expandable drawer; desktop supports collapse with accessible names and tooltips.

The ticker dialog has Escape/close/backdrop dismissal, explicit focus wrapping, focus restoration, a sticky close control, scrolling, and independent cash/coin input values. Validation checks positive whole integers and the signed bigint boundary without floating-point conversion. It does not enforce economic limits or calculate quotes.

## Honest unavailable behavior

Only the six market tickers and their charts are fixtures, derived from the approved prototype and loaded only in development with `?preview=1`. They are labeled Demo and sample data. No player identities, balances, holdings, ranks, or trade records are invented. Normal mode shows unavailable states and sends no requests to guessed backend routes.

The current forms collect no real email and do not send credentials anywhere. Join preserves URL code prefill. Joining, sign-in, quotes, execution, retained rankings, and trade history remain unconnected. Local validation is not invitation validation or a financial authorization. No success, balance changes, fee calculations, or executed result is fabricated.

`lib/contracts.ts` and `lib/api.ts` retain the earlier proposed contracts/adapter for review. They are not an agreed or active integration. The new `lib/market.ts` is a frontend display model, not a replacement backend contract.

## Dependencies for Claude

Agree the live data contract before wiring it. Required capabilities:

- Current season and season transition/closed/halted state.
- Approved ticker identity, explicit price units/scale, change period and authoritative change, plus price history and its timestamps. Fixture chart coordinates cannot supply live price history.
- Own cash and holdings, authoritative net worth and return, current and retained rankings. Resolve full-position liquidation valuation when executable trade caps apply.
- Username/password auth, session expiration, atomic invite redemption, generic server join failures, and rate limits.
- Intent-only quote and execution contracts with explicit cash/coin units, fee, estimated versus executed results, expiry, season handling, error codes, and receipts.
- Idempotency/reconciliation for uncertain execution; never silently retry.
- A permitted trade history read contract for the existing Trades destination. Do not implement Friends/social behavior as part of this handoff.

Retain backend ownership of Postgres calculations, schema/RLS, migrations, ledger, auth, jobs, admin scripts, and economy tests. Browser validation never authorizes a trade. Add runtime response validation and actual request lifecycle handling when agreed contracts arrive; test slow/rejected requests, insufficient funds/holdings, expired sessions, repeated clicks, interrupted execution, halted trading, and season rollover at that point.

XTAL must remain entirely separate from Scafter. Never modify, reuse, or connect to Scafter resources or inspect secrets. Verify both the connected account and exact target resource are XTAL before external operations. The previously ambiguous Supabase project must not be used. No external operations or deployment are included in this pass.

## Local verification

Run `npm run test`, `npm run typecheck`, and `npm run build`. Start the app with `npm run dev`. The browser regression suite in `tests/browser-checks.mjs` accepts a Codex browser tab and viewport capability; execute `runBrowserChecks(tab, viewport)` in that browser session. It is not included in `npm run test` and does not mock a backend.

See `VERIFICATION.md`, `browser-results.json`, and `screenshots/` for the recorded checks and limits. No commits or deployments were made.

## Popular filter follow-up

The user replaced directional filters with All tickers / Popular and approved retaining charts with Rising/Falling labels. Intended popularity is most completed trades in the current season; confirm the precise backend ranking contract, including ties and self-trade/abuse handling if applicable. `demoPopularIds` is only a curated visual selection, explicitly disclosed in the UI. It is not authoritative or measured. Do not infer popularity from price changes.

## Inspect charts and numeric input

The user approved `/inspect/[ticker]` as an expanded chart view, with 10m / 30m / 1h controls on Market, ticker preview, and inspect. Current charts slice illustrative fixture coordinates; they are explicitly not timestamped live history. Backend integration needs actual timestamped history for each requested window; changing a chart window must not reinterpret the season return percentage. No financial values are inferred from chart coordinates.

Card subtitles and footer actions were removed; full identities remain in previews and inspect. Numeric amount entry rejects non-digit edits/pastes as a whole, preserving the prior value instead of stripping characters into a different order amount. Server validation remains authoritative. No backend-owned files were changed.
