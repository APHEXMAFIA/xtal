# Settings frontend handoff

Implemented in `~/XTAL`, actual Next.js application. No auth, database, migrations, backend contracts, credentials, external resources, deployment, or Git configuration changed.

## Available now

`/settings?preview=1` in development exposes working browser-local preferences. Account control is now an accessible disclosure with Profile and Settings links. Sidebar order remains Market, Portfolio, Leaderboard, Trades, Friends.

Explicit Save changes persists optional positive whole cash-unit Buy default, motion (`system` or `reduce`), and desktop sidebar state. New Buy dialogs read the saved default; Sell retains its separate empty initial amount. No action places trades. Invalid values remain visible and are rejected without reinterpretation. Save success follows successful synchronous storage; failures retain saved state. Desktop collapse control is itself an immediate save action. Mobile navigation ignores desktop collapse for its visible labels.

Preferences are stored under `xtal:interface-preferences:v1:${encodeURIComponent(scope)}`, as `{version:1,preferences:{defaultBuyAmount,motion,sidebar}}`. Amounts remain strings with existing signed-64-bit validation. No tokens, credentials, financial records, or emails are stored. Invalid/future data uses defaults with a warning without overwriting the record. Cross-tab storage notifications re-read the scoped key. Reset removes only that key after native-dialog confirmation; it never calls financial services. OS reduced motion is honored by CSS, with an explicit reduce override on the document. Charts are currently static SVGs.

## Claude dependency: authenticated scope

Real authentication is still absent. Normal `/settings` explains account settings are unavailable and links to existing sign-in. Preview uses only `demo:orbit`, never a guessed current-player ID. This is not a mock session or a working authenticated integration.

When the session contract is available, provide a stable opaque current-account ID obtained from the verified session to the preference provider across Market, Profile, Inspect, and Settings. Never use a user-supplied query ID, username, or internal email as authenticated identity. Remount the provider with `key={verifiedAccountId}` when the account changes, and unmount/clear in-memory state on logout or expiry. Gate Settings through the same verified session flow as Profile. The ID scopes convenience settings only and must never authorize backend requests. No database synchronization is requested.

This is a written handoff, not a claim Claude has received or agreed to a new backend contract. Live account switching, logout and expiry still require integration and verification. Unit tests demonstrate storage-key separation and scoped reset, not real session isolation.

## Verification

19 unit/render tests passed. 34 Settings browser assertions and 85 existing Market/Inspect/Profile assertions passed. Additional CDP system-motion emulation confirmed `system` plus OS reduce disables transitions/animation. Layouts visually inspected and screenshots saved at 390/768/1440px. New test tab reported no console warnings/errors. TypeScript and production build passed. Storage failure injection is development-only (`preview=1&storage=blocked`). Failure tests confirm prior saved data is preserved; successful reset leaves preview defaults for review.

No physical device, screen-reader run, cross-device sync, actual backend trade submission, live authentication/session isolation, or remote deployment was tested or claimed.
