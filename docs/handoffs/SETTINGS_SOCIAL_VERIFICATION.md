# Settings, profile summaries and Friends frontend verification

Candidate: `codex/settings-social-ui`, based on `f6830665fdc876a36cdb72154a1d78419a4531af`. The exact committed revision is recorded in the shared coordination completion entry. Owned checkout: `~/XTAL-settings-release`. No production changes in this task.

## Delivered locally

- Reused own Profile and account-scoped browser preferences. Settings adds an authoritative account summary, default chart range, compact Market spacing, save/discard/reset feedback, and Privacy/Rules/Support access. Legacy preferences remain valid. No balances are calculated by Settings.
- Visible chart choices are 10 minutes, 1 hour, 1 day. Legacy 30-minute inspect URLs normalize to 1 hour; underlying backend windows remain compatible.
- Sell limits and full-precision amount shortcuts use a compact two-button row. No fee, limit, minimum, economic formula, order splitting, or minOut changes. The dialog body scrolls with its header visible.
- Current-season return leaderboard names open summaries containing only username, rank and season return. Own name opens the existing own Profile. Historical and other-sort ranks are not mislabeled as current season-return rank.
- Available-cash ranking UI has a strict injectable adapter and exact integer cash formatting. Production option is disabled until an authoritative backend contract exists. Fictional sorting is restricted to the labeled development review transport.
- Friends frontend supports exact lookup, mutual requests, accept/decline/cancel/remove, block/unblock, approved summaries, busy states and conservative uncertain-action recovery. Production displays an honest unavailable state. All apparent social actions in the preview are simulated.
- Sign-in return destinations allow only the three known account pages; arbitrary/internal-unapproved/external destinations are rejected.

## Confirmed decisions

Profiles: username/current rank/season return. Friends: exact username and mutual acceptance. Blocking: stop requests and hide the player from the blocker's Friends list. Unblocking does not silently accept a new request or delete the underlying existing friendship. Cash sharing is approved for the requested leaderboard only, not for profile summaries, holdings, net worth or receipts.

## Evidence and limits

PASSED: all 141 unit tests, TypeScript, production build and whitespace check. Browser checks use Chrome against loopback XTAL, not production. Settings and Friends layouts checked at 390/768/1440 pixels; sell controls at 390/768/1125/1440.

PASSED with fictional transports: save/reload/discard/reset and unavailable storage; approved dialog fields and Escape/focus return; search/missing/self/rate-limit/session states; request/accept/decline/cancel/remove/block/unblock; action failure followed by read-only refresh; slow/double-click actions; empty lists; cash dropdown; no 30-minute button. Screenshot inspection confirmed the compact shortcut row and reachable form controls. These checks do not establish server authorization.

PASSED: 16 development UI browser checkpoints plus 15 additional interaction/local-route checkpoints, with no page errors. Built-production local smoke also passed: authenticated Settings, signed-out profile 401, preview fixtures disabled, unavailable cash/Friends, no overflow at 390/768/1440.

PASSED through real local routes: an existing synthetic account signs in and loads own Profile/Settings. Friends is unavailable without an adapter; live cash choice is disabled. No orders, account creation or financial writes performed. Local environment: existing disposable `xtal-provision-fix`, API loopback port 59821; no schema changes made for this task. This environment contains earlier local-only provisioning work and is not proof of production signup readiness.

BLOCKED on Claude: social routes/RPC/RLS access matrix, independent Player A/B concurrency, direct private-data denial checks, request retention/deletion semantics, blocked/restricted/deleted player handling through real endpoints, and authoritative cash ranking. See SETTINGS_SOCIAL_FRONTEND.md. No social privacy/security claim beyond frontend projection and existing leaderboard data is made.

## Reproduce

With a development server connected to the isolated XTAL database:

- `npm test`
- `npx tsc --noEmit`
- `npx next build` (stop development server first)
- `git diff --check`
- `XTAL_BROWSER_BASE=http://127.0.0.1:3504 node tests/settings-social.browser.cjs`
- Run `tests/settings-social-integration.browser.cjs` with `XTAL_BROWSER_BASE` plus an existing isolated account supplied through `XTAL_SYNTHETIC_USERNAME` / `XTAL_SYNTHETIC_PASSWORD`. Never supply real player credentials. Tests refuse remote hosts and never create accounts/orders. Chrome is the default installed browser.

## Decisions made while away / rollback

Frontend preparations only: preserve backward-compatible optional preference fields; keep cash disabled and Friends unavailable until backend support; normalize removed 30-minute links to 1 hour. This avoids invented endpoints, financial data or social success. Revert the candidate commit to remove these UI additions; old preference records continue to work, and optional new fields can be ignored. No database rollback is needed. Browser preference changes are reversible through Reset preferences. No deployment is authorized by this request.
