# XTAL — Master Project File

Updated: 2026-11-01 (America/Los_Angeles)

This is the local coordination file for XTAL. It consolidates the user-provided project spec, implementation boundaries, current status, and pending decisions. Proposed contracts below are not backend agreements. Update this file when verified implementation or an explicit decision changes the project. Never record secrets or personal information here.

## Current status

The launch client is `main`. `codex/frontend-v1` no longer exists. No deployment is authorized from this file. Paragraphs further down that still name that branch, or that say the backend is absent, are earlier notes.

- Backend build steps 1–5 are committed on `main`: schema, RLS, and the append-only ledger; the trade function with invariant, rounding, and concurrency tests; auth and invitation redemption; trade UI and leaderboard integration; weekly reset and the nightly invariant check.
- [PR #1](https://github.com/APHEXMAFIA/xtal/pull/1) (lockdown) is merged. Executed trade-request rows are kept, and the beta-add digest is claimed before the password update.
- Trade idempotency is live. The hosted request-identity migrations are applied. `POST /api/xtal/trade` accepts an optional `requestId`. The same id and intent returns the stored receipt with `replayed: true`. After `503 OUTCOME_UNKNOWN`, a timeout, or a lost response, the client calls `POST /api/xtal/trade/resolve` and does not submit a second trade.
- The trade client generates one UUID per attempt with `crypto.randomUUID`, stores it before the post, and reuses that id for retries of the same attempt. A replayed receipt is success and is applied once.
- Soft launch: beta cutoff is Sunday Nov 1, 2026, 6:00 PM Pacific. Public opening is Monday Nov 2, 2026, 7:00 AM Pacific.
- Normal mode does not fall back to fixtures. Development preview remains `http://127.0.0.1:3000/?preview=1`.

## Mandatory isolation and identity rules

XTAL and Scafter are entirely separate projects. Never modify, connect to, deploy to, or reuse Scafter files, repositories, databases, credentials, environment variables, accounts, deployments, domains, integrations, or configuration. Permission to read Scafter files is limited to identifying what to avoid; it does not permit copying code, design, data, or configuration. Do not inspect secrets.

Before any external operation, verify both the connected account and the specific resource belong to XTAL. A connection label or familiar resource name is insufficient. If ownership is unclear, stop that operation and ask the user; independent local XTAL work may continue when authorized. Include these restrictions in any future agent assignment or handoff.

Historical observations are not current verification:

- A GitHub connection labeled XTAL returned no repositories.
- A Vercel connection labeled XTAL returned no projects or teams.
- Supabase returned an organization named `scatter` and a project named `My Project`; neither was established as XTAL. A later attempt to add an XTAL connection remained unresolved. Never use that ambiguous project.

Use pseudonymous usernames only. Never add real names, school names, personal emails, or secrets to code, commits, UI, configuration, documentation, fixtures, or seed data. Do not change Git configuration. Before making any commit, verify the available identity is pseudonymous; otherwise leave changes uncommitted and report the blocker.

## Product and stack

XTAL is a fake-money meme-ticker trading game for roughly 100 players maximum. Weekly seasons operate within a closed economy. No real money, ever.

- Next.js frontend; intended hosting on Vercel.
- Intended backend: Supabase Postgres and Auth.
- All authoritative financial calculations and mutations live in Postgres functions.
- Clients submit intent only and have no direct writes to money tables.
- No alternative frontend economy engine.

## Ownership and collaboration

| Area                                                                            | Owner                     | Status                                                         |
| ------------------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------- |
| Frontend routes, layouts, components, styling, accessibility, interactions      | Codex                     | Live client on `main`; trade attempts send one `requestId`     |
| Initial frontend scaffold, package manifest, lockfile, TypeScript configuration | Codex                     | Committed on `main`                                            |
| Schema, migrations, RLS, ledger enforcement, financial functions                | Claude                    | Steps 1–5 committed; trade idempotency is live                 |
| Auth backend, invitation redemption, backend routes                             | Claude                    | Committed on `main`                                            |
| Season reset, invariant checks, administrative scripts, backend tests           | Claude                    | Committed on `main`                                            |
| Infrastructure configuration and deployment                                     | Claude                    | No deployment is authorized by this file                       |
| Wire types and integration sequence                                             | Shared agreement required | `docs/backend-contract.md` is the live contract; `requestId` is on `Intent` |

Inspect repository instructions and current changes before editing. `AGENTS.md` currently contains Next.js-generated guidance to consult the installed framework docs before writing code. Do not overwrite another agent's work, reset their changes, or apply database migrations. Establish separate branches/worktrees or another agreed isolated arrangement before simultaneous implementation. A branch in the same checkout alone does not isolate concurrent file edits.

Do not edit Claude-owned implementation without explicit handoff. Report cross-boundary issues and request a contract change. Record delivery and acceptance of handoffs instead of assuming they occurred.

## V1 screens and visual direction

The latest approved design supersedes the original industrial table interface: pure white page and cards, black accents, neutral gray supporting text, locally loaded Nunito, rounded substantial numbers, bold headings/symbols, and regular/medium supporting text. Buy and positive changes are green; Sell and negative changes are red. Text and signs preserve meaning without color alone. No monospaced numbers, slogans, decorative eyebrow labels, or extra footer copy.

- `/`: Market by default. Sidebar order: Market, Portfolio, Leaderboard, Trades, Friends.
- Market: ticker cards, search intersected with All tickers / Popular filters, change since season start, and illustrative small charts in Demo mode.
- Ticker preview: accessible scrolling dialog, larger sample chart, Buy/Sell selection, independent cash/coin inputs, units and honest unavailable quote/execution fields.
- Portfolio: summary here only; no invented wallet/holdings.
- Leaderboard: current/history integration pending. Trades: history integration pending. Friends: explicitly unfinished; no social system.
- `/join?c=CODE`: username/password form with invite prefill; no browser invitation validity check.
- `/sign-in`: username/password form and admin reset explanation. Auth is unconnected.
- `/?preview=1`: fixtures only in development. Production never falls back to fixtures.

Do not add dark mode, landing pages, slogans, decorative features, or unapproved scope.

## Economy specification — backend authority

All money paths use integer `bigint` arithmetic. Never convert potentially large financial integers to JavaScript `Number` or use floating-point financial calculations.

| Configuration     | Value                                   |
| ----------------- | --------------------------------------- |
| START_BALANCE     | 10,000 cash units per player per season |
| FEE_BPS           | 100 basis points (1%), burned           |
| MAX_TRADE_PCT_BPS | 500 basis points (5%) of pool cash      |
| MIN_TRADE         | 100 cash units                          |
| POOL_SEED_CASH    | Open; development default 100,000       |
| POOL_SEED_COINS   | Open; development default 1,000,000     |

Each ticker uses a constant-product pool. Indicative price is `pool_cash / pool_coins`, derived from integer reserves.

Buy, where `c` is cash spent:

```text
fee = ceil(c * FEE_BPS / 10000)
net = c - fee
coins_out = floor(pool_coins * net / (pool_cash + net))
pool_cash += net
pool_coins -= coins_out
player_cash -= c
player_coins += coins_out
```

Sell, where `s` is coins sold:

```text
gross = floor(pool_cash * s / (pool_coins + s))
fee = ceil(gross * FEE_BPS / 10000)
cash_out = gross - fee
pool_cash -= gross
pool_coins += s
player_coins -= s
player_cash += cash_out
```

Rounding favors the pool. Backend rejects zero output, trades below the minimum or above the cap, insufficient balance or holdings, unapproved tickers, and non-open seasons. Claude must specify the precise cash basis used to enforce sell limits and minimums.

Per-season closed-economy invariant:

```text
sum(wallet cash) + sum(pool cash) + burned_fees
  = sum(grants) + sum(pool seed cash)
```

Grants are ledger entries at join or season start. A nightly backend job recomputes the invariant from the ledger. A mismatch halts trading and alerts the admin. Every money-moving backend change requires invariant, rounding, and concurrent-trade tests.

Leaderboard ranking uses percent return, with backend-supplied authoritative values:

```text
net_worth = cash + sum(full-position sell quotes after fees)
pct_return_bps = (net_worth - start_cash) * 10000 / start_cash
```

Do not use spot-price multiplication for holdings valuation. Claude must resolve full-position valuation when a position exceeds the executable trade-size cap.

## Backend requirements

Expected tables: `config`, `profiles`, `invite_codes`, `seasons`, `tickers`, `pools`, `wallets`, `holdings`, `ledger`, and `leaderboard_history`.

- RLS on every table. Players read only their own wallet and holdings, public pools/tickers, and permitted leaderboard data.
- No client writes to wallets, holdings, pools, or ledger.
- Ledger is append-only, enforced with a trigger.
- `execute_trade(ticker_id, side, amount)` is SECURITY DEFINER, identifies the user only through `auth.uid()`, and performs one transaction.
- Lock pool first, then wallet, consistently using `FOR UPDATE`.
- Execute validation, financial updates, and ledger insertion atomically; return executed amounts.
- Never accept client price, balance, fee, or resulting amount as authoritative.
- Service-role and secret keys remain server-only; never expose them through public environment variables.

## Auth and invitations

- Collect username and password; never collect real email.
- Backend uses an internal `username@xtal.local` identity. Never display it or use it for contact.
- Server validates and redeems invitation codes; never check invite validity in the browser.
- Account creation and invite consumption require backend transactional handling.
- Rate-limit join attempts per IP. All server join failures use the same generic “invalid or used code” response.
- Codes: eight uppercase characters, excluding 0, O, 1, I; generated in batches and exported to CSV; one code per account.
- Usernames use the ticker content filter. Public identity is username only.
- No self-service password reset. The admin resets passwords in a weekly batch. Do not invent contact details.

## Tickers and seasons

Admin scripts insert and approve 5–10 tickers per season. Manual review blocks real people's names; a word filter is only a backstop. Every ticker requires approval before trading.

Weekly reset is one atomic, idempotent transaction:

1. Close the current season and snapshot final leaderboard history.
2. Create the new season.
3. Create starting-balance wallets for all profiles.
4. Seed the new season's approved ticker pools.

Only leaderboard history carries over; cash and holdings do not. Vercel cron uses UTC; scheduling must account for America/Los_Angeles. Protect reset execution with `CRON_SECRET`. Admin scripts also generate codes, reset passwords, and run invariant checks. There is no admin UI.

## Proposed frontend contracts — awaiting Claude

Same-origin `/api/xtal/` routes are implemented. `lib/contracts.ts` remains the earlier adapter proposal. The live shapes are in `docs/backend-contract.md` and `lib/wire.ts`.

| Method / path            | Purpose / request                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| GET `/api/xtal/snapshot` | Current season, current player's wallet and holdings, tickers, authoritative standings, retained history (proposal only) |
| POST `/api/xtal/join`    | `{ username, password, code }`                                                                                           |
| POST `/api/xtal/sign-in` | `{ username, password }`                                                                                                 |
| POST `/api/xtal/quote`   | `{ tickerId, side, amount }`                                                                                             |
| POST `/api/xtal/trade`   | `{ tickerId, side, amount, minOut?, requestId? }`                                                                        |
| POST `/api/xtal/trade/resolve` | `{ requestId }` → executed receipt or `not_executed`                                                               |

See `lib/contracts.ts` for proposed response shapes. Financial values use `{ atoms: string, scale: number, unit: string }`; trade amount is a decimal string in the agreed input units. The spec requires integer cash and coins; current fixtures use scale zero for these. Display-price precision is separately explicit. Do not assume fixture scales or the label `CR` are approved production conventions.

Quotes echo intent and season ID, supply expiry, and distinguish gross cash, fee, net cash, and coins. Executions supply receipt ID and actual amounts. Frontend formatting preserves integer-string precision without calculating prices, fees, or balances.

Pending contract decisions:

- Confirm endpoint paths, schemas, units, display-price scale, percent-return representation, and error codes.
- Agree auth cookies, session expiration behavior, server-side protections, and input/rate limits.
- Define freshness and season-change behavior between quote and execution. Current season-ID matching alone cannot prevent a rollover between those calls.
- Trade idempotency is live. One client `requestId` per attempt; uncertain outcomes call `/api/xtal/trade/resolve`. A browser-tab lock still blocks a second attempt in this browser until that attempt is settled. Do not auto-submit a fresh trade.
- Confirm full-position valuation independent of executable cap, and history retention shape.
- Define executed cash direction and receipt semantics unambiguously.
- Review runtime response validation before integrating an actual backend.

## Frontend safety and interaction expectations

- Submit intent only. Buy amount means cash spent; sell amount means coins sold.
- Backend quotes are estimates. Confirm using actual executed results and refresh affected views.
- Disable repeated pending submissions. Never silently retry an uncertain money-moving request.
- Never fabricate live quotes or successful transactions when backend is absent.
- Cover loading, empty results, invalid amounts, insufficient funds/holdings, unavailable tickers, closed seasons, halted trading, expired sessions, network uncertainty, and season rollover.
- Use React escaping; no `dangerouslySetInnerHTML`.
- Preserve keyboard operation, visible focus, useful labels, readable contrast, and accessible status feedback.
- Do not expose other players' wallets or holdings.

## Local files and commands

| Location                   | Contents                                                    |
| -------------------------- | ----------------------------------------------------------- |
| `app/`                     | Routes, root layout, global CSS                             |
| `components/`              | Brand, auth forms, trading workspace                        |
| `lib/contracts.ts`         | Proposed API types                                          |
| `lib/api.ts`               | Same-origin request adapter and error handling              |
| `lib/format.ts`            | Precision-preserving amount formatting and input validation |
| `lib/fixtures.ts`          | Six market ticker/chart fixtures only                       |
| `lib/market.ts`            | Frontend display model, filtering, amount syntax checks     |
| `tests/browser-checks.mjs` | Repeatable Codex browser interaction suite                  |
| `docs/`                    | Frontend handoff, verification records, screenshots         |
| `tests/format.test.ts`     | Integer precision and amount-validation tests               |
| `AGENTS.md`                | Repository/framework instructions                           |

```sh
npm install
npm run dev
npm run test
npm run typecheck
npm run build
```

Development binds to localhost at port 3000 by default. Open `http://127.0.0.1:3000/?preview=1` for fixtures; `/` attempts the proposed backend read. No Supabase credentials are needed for the local preview. Starting the frontend is not backend integration.

## Verification record and remaining work

Latest local results: 9 unit/render tests, TypeScript check, production build, and 42 real-browser assertions passed. Market inspected at 390, 768, 1024, and 1440px; dialog at those widths plus a reduced-height mobile check; Portfolio, Leaderboard, Trades, Friends, join and sign-in at 390 and 1440px.

See `docs/VERIFICATION.md` for tested interactions, discovered/fixed defects, evidence, and limits. Actual mobile keyboards, screen readers, and other browser engines were not tested. Backend-driven loading/error/success, insufficient funds, session expiry, execution uncertainty, halted trading, and season transitions remain unverified because no live backend exists here.

`lib/contracts.ts` and `lib/api.ts` remain earlier proposals, not an active integration. Price-history and trade-history capabilities must also be agreed before wiring the new views. No migrations, remote infrastructure changes, commits, or deployment were performed.

## Build order and launch decisions

1. Schema, RLS, append-only ledger trigger.
2. Trade function with invariant, rounding, and concurrency tests.
3. Auth and invitation redemption.
4. Trade UI and leaderboard integration.
5. Weekly reset and nightly invariant check.
6. Soft launch to 20–30 players through printed invite slips/QR links. Beta cutoff: Sunday Nov 1, 2026, 6:00 PM Pacific. Public opening: Monday Nov 2, 2026, 7:00 AM Pacific. Steps 1–5 above are committed on `main`.
7. Consider ticker suggestions only after soft launch and explicit agreement.

Before launch, decide production pool seed cash/coins and the season-retention success threshold. Success metric: share of season-one players who trade in season two. Threshold remains open.

## Out of scope

Voting, ticker suggestions before soft launch, chat, badges, admin UI, mobile app, custom domain, landing page, waitlist, public code requests, and any real-money functionality. Flag additions rather than implementing them to resolve ambiguity.

## Handoff for Claude — not delivered

Please review the proposed ownership and `lib/contracts.ts`; confirm or replace the proposed HTTP contracts before frontend integration. Backend work remains yours: schema/RLS, atomic join, session handling, quote/execute functions, authoritative valuation, reset, invariant checks, admin scripts, and financial tests. Resolve units, full-position valuation above trade caps, season rollover, and uncertain execution reconciliation. Do not reuse or access Scafter resources. Verify the connected account and exact target resource are XTAL before any external operation; the ambiguous Supabase project is prohibited. No database migrations or remote infrastructure changes have been made by this frontend work.

## Latest Market refinement

User approved keeping charts while adding Rising/Falling labels and replacing Gainers/Losers with Popular. Popular is intended to mean most traded during the current season. The demo uses an explicitly disclosed curated selection, not measured activity. Claude must supply authoritative completed-trade activity and agree the ranking contract before live integration. Cards now provide larger prices, explicit units/season returns, larger charts, and a clearer open-ticker affordance. The supplied hexagon and original XTAL wordmark appear side by side; the original raster artwork is preserved.

## Inspect chart and card simplification

The user approved removing card subtitles and footer actions, adding `/inspect/[ticker]` for a larger graph, and adding 10m / 30m / 1h controls on Market, preview, and inspect. Full ticker names remain in the preview and inspect view. Amount entry now rejects non-digit input without silently transforming mixed input into another amount. Current range views are clearly labeled illustrative sample windows; live timestamped history requires Claude's contract. Latest verification: 11 unit/render tests and 60 browser assertions passed, with inspect overflow checked at all four required widths. See the follow-up verification and handoff notes.

Latest approved card layout: two wide cards per row on desktop, one on narrow screens; ticker identity left, price and change right, full-width chart beneath. Layout verified at 390, 768, 1024, and 1440px. No backend contracts or financial behavior changed.

Final layout refinement: keep ticker and price in opposite corners, reduce card height, and bring the chart closer to the header. This supersedes the rejected centered-price spacing experiment. Current cards measure approximately 218px tall on desktop and 215px on mobile, with no overflow at the four checked widths.

## Profile page

`/profile` is implemented in the Next.js app and opened through the shared header account control. It shows read-only username, backend-ready rank/return display, retained personal results, and session controls. The sidebar order is unchanged. `/profile?preview=1` is a development-only fictional profile; normal mode reports unavailable and offers retry. No real authentication or sign-out mechanism exists yet. Demo sign-out is disabled; pending/failure/success logic is behind an optional source seam and has not been verified against actual sessions. No backend contract or endpoint was invented. See `docs/PROFILE_HANDOFF.md`, `docs/VERIFICATION.md`, and `docs/profile-browser-results.json`. No deployment or commit was made in the Profile pass.

## Settings page — 2026-10-27

The actual application now includes `/settings` through the shared header account disclosure alongside Profile. Development preview has functioning browser-local defaults for Buy amounts, OS/explicit reduced motion, remembered desktop sidebar state, and confirmed reset. Explicit save includes validation and truthful success/failure states; no preference places trades. Normal account settings remain unavailable pending verified session identity from Claude. No backend/schema/infrastructure changes or remote deployment.

Storage and integration details: `docs/SETTINGS_HANDOFF.md`. Verified 19 unit/render tests, 119 browser assertions (34 Settings plus 85 regressions), motion emulation, responsive 390/768/1440px, TypeScript and production build. Live authentication/account switching remains a backend dependency; scoped storage was unit-tested independently. Preview: http://127.0.0.1:3000/settings?preview=1 . Work is uncommitted.

## Current UI live wiring — 2026-10-27

The current frontend now requests the documented same-origin backend routes for Market, ticks, quotes, execution with minimum received, Portfolio, history, rankings, Profile and sign-out. Normal mode never falls back to fixtures. Popular is hidden until a ranking contract exists. Authoritative ticker change is now documented and displayed from the server. Auth fixes include unbound fetch, allowlisted Profile return, and repeated fragment navigation.

Latest integration instructions and verification limits: `docs/LIVE_FRONTEND_HANDOFF.md`. 36 unit/render tests, TypeScript, production build, 119 browser regressions plus 3 fragment checks passed. Combined real backend/session/trading verification belongs to Claude's release integration. No commit, push or deploy performed; preserve all uncommitted frontend work. Older documents describing all live wiring as absent are historical.
