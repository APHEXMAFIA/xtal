# Frontend verification

Local application checks performed on 2026-10-26. Scope: Next.js frontend, not just the original prototype. No backend mocks, accounts, database writes, or trades were used.

## Results

- `npm run test`: 9 tests passed. Covers exact large integer formatting, explicit scales, invalid input, signed bigint bounds, combined search/Popular selection, zero/missing change, missing price/history, escaping, and large-value rendering.
- `npm run typecheck`: passed.
- `npm run build`: passed.
- Repeatable real-browser suite: 42 assertions passed after fixes. Source: `tests/browser-checks.mjs`; results: `browser-results.json`.
- Additional browser checks: invite URL prefill, unavailable join response, normal mode with no fixture cards, and reduced-motion styles.

## Browser coverage

| Interface                               | Visual inspection                                                 |
| --------------------------------------- | ----------------------------------------------------------------- |
| Market cards/grid                       | 390, 768, 1024, 1440px                                            |
| Ticker dialog                           | 390, 768, 1024, 1440px; 390 × 430px reduced-height viewport check |
| Portfolio, Leaderboard, Trades, Friends | 390 and 1440px                                                    |
| Join and sign-in                        | 390 and 1440px                                                    |
| Mobile navigation drawer                | 390px                                                             |

Verified search and Popular intersection, no-results/reset behavior, sidebar ordering and collapse/expand, all mobile destinations, drawer Escape/focus wrapping, card opening, close button and Escape dismissal, modal forward/reverse Tab wrapping and focus return, independent Buy/Sell values, empty/zero/negative/fractional/oversized validation, and no simulated execution for valid input. Checked no horizontal overflow at the four required widths and modal bounds at reduced height.

Browser computed styles and resource responses confirmed Nunito loads locally, white backgrounds, and 18px card corners. Reduced-motion emulation confirmed no card animation or transition; the temporary emulation was cleared. Styling uses explicit signed changes/arrows and textual side labels alongside red/green. Keyboard focus is visible on interactive controls; the amount field has a focus-within outline. Ordinary text colors use black and neutral gray; disabled controls and subtle borders are not relied on to convey transaction state.

No console warnings/errors were observed in the inspected session. The network audit recorded successful local assets, including Nunito, and no HTTP error responses. A Next.js RSC prefetch was canceled during deliberate navigation (`ERR_ABORTED`); this was not a failed asset or trade request. `network-results.json` contains the summary.

## Defects found and fixed

- Dialog immediately closing in React development effect replay: removed the close-event callback that misread effect cleanup as user dismissal.
- Native dialog allowing focus to leave the last control: explicit forward/reverse Tab wrapping.
- Amount unit squeezed into individual letters: corrected flex sizing.
- Prototype reinterpreting the same value across Buy/Sell: separate per-side state.
- Inaccessible mobile collapsed navigation: expandable named drawer with focus handling.
- Desktop collapse control overlapping the framework's development tool control: reserved clearance beneath it.
- Page navigation retaining scroll from the prior view: reset scroll and move focus deliberately.

## Limits and remaining integrations

Testing used the local Chromium-based browser. No physical phone, real on-screen keyboard, screen reader, Safari, or Firefox was tested. Reduced viewport height approximates keyboard pressure; it is not a real mobile keyboard test. Long names and huge values were checked by render/unit tests and wrapping rules, not an exhaustive browser stress dataset.

Authentication, invitation validity, live prices/history, quotes, fees, balances, execution, retained results, and trade history remain unavailable. Consequently slow network, backend errors, insufficient funds/holdings, session expiry, uncertain execution, live success feedback, halted seasons, and season rollover cannot be verified against a backend. No backend behavior was manufactured to claim those tests pass. Friends remains unfinished. No claim of zero bugs or complete coverage is made.

## Market refinement follow-up

The suite was updated for All tickers / Popular and all 42 assertions passed again. Nine unit/render tests passed; type checking and the production build passed. Desktop, mobile, and tablet cards were visually inspected with Rising/Falling labels, retained charts, larger prices, and clearer per-coin/season context. Popular is a disclosed sample selection in Demo mode; no trading counts or live ranking are invented. Backend popularity data remains a dependency.

## Inspect and input follow-up

11 unit/render tests passed, including fixture chart window boundaries and allowed range parsing. The existing 42 browser assertions plus 18 inspect/input assertions passed (60 total). Additional coverage checks removed subtitles/footer actions, chart window changes, selected range transfer into the inspect route, expanded chart size, mixed-character input rejection without amount reinterpretation, digit entry recovery, and return navigation. Inspect overflow checks passed at 390, 768, 1024, and 1440px. The expanded graph was visually inspected at desktop and mobile widths. No console warnings/errors were observed. Build and type checking passed.

This remains a local Demo: the 10m / 30m / 1h windows use illustrative chart-coordinate subsets, not actual timestamped price history. Live history and execution remain unavailable.

## Wider-card layout follow-up

Market now uses two cards per row at desktop widths and one when the available layout is narrow. Ticker identity is left-aligned; price, signed return, and Rising/Falling are grouped on the right above a full-width chart. Browser checks at 1440, 1024, 768, and 390px confirmed expected columns (2, 2, 1, 1), no page overflow, no overflowing price blocks, and no overlap between identity and price. Desktop and mobile screenshots were inspected. Type checking and production build passed. This changes presentation only; data remains Demo fixtures.

Final compact-card refinement: opposite-corner ticker/price layout restored, return/period grouped together, padding reduced, and charts moved up. Browser measurements confirmed approximately 218px desktop and 215px mobile card heights, with no page or price-block overflow at 1440, 1024, 768, and 390px. Desktop and mobile screenshots were inspected; TypeScript passed.

## Profile page — 2026-10-27

Implemented in the Next.js app at `/profile`, with a shared header account control on Market and inspect. No static prototype, backend contracts, auth implementation, schema, migrations, or infrastructure were modified.

- 15 unit/render tests passed. Profile tests cover exact integer-string rank/return formatting, rejection of internal-address identities/malformed results, distinct absence states, and no fake success from the unavailable source.
- TypeScript and production build passed.
- 25 Profile browser assertions passed, plus 42 Market and 18 inspect regressions (85 total). Profile results are saved in `profile-browser-results.json`.
- Verified account-link navigation, current sample identity/rank/return, personal history, back/forward, refresh, accessible loading, failed fixture read with successful retry, missing profile, no active season, unranked player, no history, signed-out/expired state views, and links to the existing sign-in page.
- Long username and integer values above the JS safe limit passed overflow checks at 390, 768, and 1440px. Large-value performance blocks use a single column for legibility. Default desktop, tablet, and mobile layouts were visually inspected.
- Computed styles confirmed pure white, locally loaded Nunito, and 18px season-panel corners. No editable identity fields or portfolio cash/holdings are present.

Profile results in preview are explicitly fictional and are only loaded inside development-preview branches. Normal mode renders unavailable, with a retry that invokes the source again; it never falls back to fixtures. The error-once scenario is a local display test, not a successful backend request.

There is no existing real session service. Sign out is disabled in the preview and no successful sign-out is simulated. Pending, failure/revalidation, success/data-clearing/replacement-navigation, and session-notification hooks are implemented behind the optional frontend source seam but cannot be verified against real auth. Server authorization, actual current-player identity, session expiration/revocation, and prevention of protected-content access after logout remain blocked on Claude's implementation. No mock session was used to claim these work. See `PROFILE_HANDOFF.md` for exact dependencies.

No physical mobile keyboard, screen-reader pass, or additional browser engines were tested. No claim of complete coverage is made.

Fresh Profile-tab verification: 22 local responses, no HTTP errors, no failed requests, and no console warnings/errors. Summary: `profile-network-results.json`. During editing, Fast Refresh emitted a hook-dependency-array warning when the dependency list was changed; a fresh tab and reload confirmed it does not occur with the final source. No runtime workaround or mock backend was added.

## Settings — 2026-10-27

19 unit/render tests passed, including positive whole amount validation, exact large integer persistence, independent account keys, scoped reset preserving unrelated records, malformed/future versions and storage exceptions. TypeScript and application build passed with `/settings` included.

34 Settings interaction assertions passed in a real browser, plus 42 Market, 18 Inspect and 25 Profile regressions (119 browser assertions total). The account-menu Profile regression now opens the disclosure first. Covered explicit saving, refresh persistence, unsaved draft isolation, Buy/Sell separation, live motion preference, saved desktop collapse with usable mobile labels, reset cancellation/success/persistence, failed save/reset without false success, and unavailable normal mode. Result details: `settings-browser-results.json`.

System reduced-motion emulation separately confirmed `system` preference, matching media query, zero transition duration and no animation; emulation was then cleared. Responsive screenshots at 390, 768 and 1440px show white background/local Nunito with no horizontal overflow. No warnings/errors in the new verification tab. Test overrides were reset to defaults. No external requests were introduced.

Storage is versioned browser-local data, isolated to the development demo scope. Pure storage tests establish key separation; real authenticated account switching and session expiry remain unverified until Claude supplies the session identity. See `SETTINGS_HANDOFF.md`. No cross-device sync or functioning backend execution is claimed.

## Live frontend wiring — 2026-10-27

36 unit/render tests passed, TypeScript passed and production build passed. New coverage includes wire precision, schema checks, authoritative season-change formatting, timestamped chart windows, bound quote minimums, unknown execution outcomes, unbound-fetch regression, Profile-only sign-in return, and live render states.

119 real-browser regressions passed (42 Market, 18 Inspect, 25 Profile, 34 Settings) plus 3 fragment checks for initial prefill, same-page replacement and cleanup. Preview layouts at 390/768/1440px were visually inspected and saved in `screenshots/live-wiring-preview-*.png`. No console warnings/errors were observed in the verification tab. Result summary: `live-wiring-browser-results.json`.

These are frontend tests, mocked transport tests and preview/unavailable-state browser checks. No backend-owned routes are in this checkout; no production session, successful real trade, live polling/rollover, or logout revocation was exercised. See `LIVE_FRONTEND_HANDOFF.md` for Claude's combined test/release checklist. The earlier auth-browser claim that failures reached missing routes was incorrect due to the native-fetch receiver bug Claude found; this is now repaired and regression-tested.
