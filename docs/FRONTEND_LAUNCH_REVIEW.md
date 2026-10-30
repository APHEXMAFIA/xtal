# XTAL frontend launch review — 2026-10-29

Scope: current uncommitted frontend in `~/XTAL-frontend-release` on `codex/frontend-live-sync`, based on `2a3c636`. Claude's independently tested QA branch and production are separate versions. This is not a legal opinion or a claim of WCAG conformance.

## Findings and fixes

| Finding | Evidence and impact | Status |
| --- | --- | --- |
| Prior receipt could remain beside a rejected subsequent trade | Claude's local QA found the receipt survived; the component retained `execution` while starting another attempt. A player could mistake the old receipt for the new attempt. | Fixed locally: clear the prior result when an eligible new attempt starts, including invalid input. The current-version confirmed/rejected trade sequence still needs combined backend/browser QA. |
| One-point chart could look blank | `pricePaths` has no visible line when the sole observation is already at the right edge; zero-point responses already had an explanation. | Fixed locally: one recorded price now gets an explicit explanation; the ticker's displayed price remains available. Server-render regression covers zero and one point. |
| Portfolio history could briefly cross account/season boundaries | Hook state from an earlier scope was returned during the render before its scope-change effect ran. The chart could briefly expose the earlier in-memory series. | Fixed locally: return no history immediately unless the active snapshot matches its account and season. Unit regression covers account, season and signed-out transitions. Full multi-account browser confirmation remains outstanding for this revision. |
| Local portfolio history persists on shared devices | Per-account and season `localStorage` holds observed cash, net-worth and timestamps, separate from preference records, and can remain after sign-out. | Disclosure now states that retention and the possibility of new observations. Clear removes that account/season key; deletion and isolation tested with storage mocks. Shared-device policy and other retention remain open. |
| Minimum-age instruction absent | User says XTAL is intended for high-school players worldwide and must not be used under 13. | Join now says at least 13. This is informational; no age verification or admission enforcement was added or verified. |
| Previously found section navigation defect | Claude's older QA reported refresh and Back losing sections. | Current uncommitted frontend has section URLs; manual browser verified Portfolio refresh and navigation. Older release candidate remains distinct. |
| Global activity, daily ranking and Friends | The UI explicitly reports unavailable. | NOT IMPLEMENTED, not evidence of working functionality. Global feed and ranking await an agreed backend contract. |
| Rights and privacy facts | Font license is present; submitted media/logo provenance and usage rights have not been established. Operator, precise geographic scope, processors' data practices and retention are not fully verified. | BLOCKED for final launch review pending owner confirmation, Claude's inventory and appropriate legal review. |

## Status by feature

PASSED means only the stated scope and evidence, not overall production readiness.

| Feature | Status for current working tree | Evidence / limit |
| --- | --- | --- |
| Join display and format errors | PASSED (local synthetic UI) | Labels, minimum-age text, empty-form error, `/join` no-referrer and no-store headers. Real registration not performed. |
| Sign-in display | PASSED (local UI) | Form labels and video controls visible. Two local video files have video streams and no audio streams; no credential submitted. |
| Market / search / charts | PASSED (synthetic UI and render tests) | Empty search recovery, keyboard chart navigation, zero/one-point message tests; no live backend claims. |
| Portfolio / personal history / trade entry | PASSED (synthetic UI and unit tests) | Scope guard, account-specific deletion, local-history explanation, holdings controls. Current browser trading remains unverified. |
| Leaderboard | PASSED (synthetic UI only) | Sample rankings shown as demo; current backend results not independently verified. |
| Profile / Settings / Rules | BLOCKED for fresh end-to-end verification | Prior frontend/Claude reports contain checks on earlier trees; this audit did not rerun signed-in integration on current tree. |
| Quote → buy → chart/portfolio → sell → receipt → sign-out | BLOCKED for current tree | No verified isolated integration environment for this working tree was available without wiping the shared local database. Claude reports 64/64 real Chrome tests on older `2a3c636` + his engine fix, not on this frontend. |
| Lost response, out-of-order, multiple tabs, expiry, reconnect | PASSED with mocks for current tree; BLOCKED for fresh real integration | Existing unit/transport tests and Claude's older real-backend QA; do not equate these with current-tree browser integration. |
| Global Trades / daily rankings, Friends | NOT IMPLEMENTED | Clear unavailable states. |
| Desktop sidebar collapse | NOT IMPLEMENTED | Removed per earlier user decision; mobile drawer remains. |
| Payments / subscriptions / refunds | NOT APPLICABLE | No such product features in scope. |
| Screen reader, exact 200% zoom and non-Chrome browsers | BLOCKED / not tested | Accessibility tree, focus and responsive-width checks are not a substitute for actual assistive-technology, zoom and cross-browser testing. |

## Accessibility and performance evidence

- Scripted browser assertions and visual/accessibility-tree checks at 390, 768 and 1440 CSS px: no document horizontal overflow in sampled Market/Join views. Dialog Escape/focus, mobile drawer and saved reduced motion were checked on this same frontend in the preceding performance session. Search recovery and current Portfolio disclosure were checked again. Not all controls, states or zoom combinations were audited.
- Measured text colours against white: muted `#696969` 5.49:1, green `#087b48` 5.33:1, red `#bd3030` 5.79:1, and main `#111111` 18.88:1. These samples meet the 4.5:1 normal-text threshold; other states/backgrounds need further checks. Direction also has Rising/Falling text. [W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/).
- React Profiler in the local development-only synthetic preview, 30 ArrowRight presses on the same 61-observation chart: before audit fixes 31 commits / 15.4 ms aggregate React actualDuration; after 31 / 13.7 ms. Single samples, not controlled enough to infer a real-world speed improvement, input latency, frame rate or production performance. Full browser CPU traces were not available. Earlier performance session's 24.4-to-15.5 ms samples are documented separately in `FRONTEND_PERFORMANCE_REVIEW.md`.
- 77 unit/render/mock-transport tests pass; production build and TypeScript pass. Tests include scoped history guarding/removal, single/empty chart, age message, exact integer calculations, polling/leader behavior, stale chart responses and slippage. No new dependency.

## Browser data and asset inventory (source inspection; server inventory pending)

- Preference localStorage: scoped display settings and optional default buy input. No password, invite code, actual trade receipt or balance is written in this preference record.
- Separate portfolio-history localStorage: scoped username/season, observed cash, portfolio value and timestamps, bounded to 1,500 points. Remains after sign-out unless removed or browser storage is cleared. The control now removes its selected key; new points may be recorded while signed in. Data is accessible to scripts on the same origin and to a person with access to that browser profile.
- Catch-up notice localStorage: season and shown step marker; no trade amount. BroadcastChannel coordinates same-browser tabs; messages are account-scoped and existing tests check balances from another account are not applied.
- Server source indicates HttpOnly SameSite=Lax session cookies and a separate random first-party shared-browser flag cookie; source says Secure in production and one-year lifetime for that flag. Claude must verify actual deployed settings, server processing, retention and log handling. Signed-in API helpers use no-store and same-origin credentials. `/join` returns `Referrer-Policy: no-referrer` locally; the authentication client removes invite fragments and requests no referrer.
- No analytics SDK or third-party embeds found in the reviewed app/client source and declared dependencies. Font, brand image and videos are same-origin assets; no complete network recording or deployed third-party inventory was available, so do not infer that every production request has been inventoried.
- Nunito includes its SIL OFL 1.1 text. Direct Next, React, React DOM and Supabase packages identify MIT licenses and installed license files. Lockfile also lists optional LGPL libvips variants and CC-BY-4.0 caniuse-lite; distribution and required notices still need review. Icon SVG paths are in source. User-provided logo and videos need an owner-provided rights/provenance confirmation; no blanket license clearance claimed.

## Privacy and launch decisions

The user says the audience is high-school players worldwide, with no users under 13. A notice is present but age is not checked. The operator/controller, actual player locations, availability restrictions, legal basis, precise processor/subprocessor and transfer details, data categories, retention/deletion/backups and contact mechanism remain unconfirmed. Supabase is a service provider, not by itself identification of XTAL's operator. Claude has been asked for a verified inventory; no privacy policy was drafted.

Review relevant jurisdictions with qualified counsel before launch. The [FTC COPPA guidance](https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions) discusses when US children's rules apply to under-13 data; an age statement alone does not establish eligibility. The [UK ICO children's code](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/childrens-code-guidance-and-resources/age-appropriate-design-a-code-of-practice-for-online-services/services-covered-by-this-code/) may apply to services likely to be accessed by under-18s. The [European Commission](https://commission.europa.eu/law/law-topic/data-protection/information-business-and-organisations/legal-grounds-processing-data/are-there-any-specific-safeguards-data-about-children_en) describes child-specific safeguards and country-dependent ages where consent is the basis. Applicability depends on actual facts and jurisdiction.

## Handoff to Claude

1. Supply the verified data-flow, cookie, log, IP/browser flag, provider, access, retention, backup and deletion inventory requested in the coordination file; include age-related assumptions without personal data or secrets.
2. Prepare an isolated XTAL environment that will not wipe the shared stack, combine this exact frontend with the backend, and rerun the full synthetic join/buy/sell/rejection/lost-response/sign-out and account-switch/browser-history tests. Specifically verify the rejected follow-up receipt and single-observation chart.
3. Confirm whether any age restriction mechanism is required by product/legal decisions; the current join statement is not a control. Confirm higher per-trade cap and global feed/daily ranking contracts separately.
4. Main advanced to `474f20d` after this checkout's base `2a3c636`; reconcile branch history without discarding uncommitted work before an approved release.

No commit, deploy, production data mutation or backend-owned file edit was performed in this review.
