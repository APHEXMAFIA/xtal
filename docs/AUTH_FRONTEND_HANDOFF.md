# Auth frontend integration

Implemented on `codex/frontend-v1` in `~/XTAL` using only Claude's integration `docs/backend-contract.md` and `docs/JOIN_HANDOFF.md` auth contracts. Earlier proposed generic API files remain untouched. Profile and Settings work is preserved.

Files: `components/auth-form.tsx`, `lib/auth-client.ts`, `app/join/page.tsx`, `next.config.ts`, `tests/auth-client.test.ts`.

- Join reads only the initial fragment in a client effect, sets the code field, then replaces browser history with the clean join path. A read-once ref preserves the value during React StrictMode repeated effects. Query prefill is deliberately unsupported. Metadata and the HTTP response both specify no-referrer.
- Format hints check normalized username syntax, UTF-8 password byte length for join, and invite alphabet/length. They never check availability or redeemability. Server refusal, missing routes, malformed success bodies, timeouts and network failures share one join error message. Sign-in also has a generic error.
- Requests contain only the documented fields, use same-origin cookies and no-referrer, and have no automatic retry. A synchronous form ref and adapter in-flight lock suppress concurrent submissions. Pending disables all relevant fields and submit. Failure unlocks explicit retry.
- Valid v1 success responses alone authorize fixed replacement navigation. Joined and signed in goes to root; joined but not signed in goes to sign-in. Sign-in success goes to root. Full navigation refreshes server session state. Response usernames are validated but never rendered by the form; internal addresses cannot authorize successful navigation.
- No code, full join URL, password, response detail or username is logged or stored by this adapter. No invite/QR/private CSV accessed.

## Verification

24 unit/render tests passed. Five auth tests cover UTF-8 and format validation, exact request shape/credentials, concurrent submission suppression and retry, both post-join destinations, sign-in without invite data, network failures and rejection of malformed/version/internal-address success responses. Adapter tests use mocked transport and disposable generated in-memory syntax values, not registered invites or real accounts.

Real browser checks passed for fragment prefill, cleaned URL, document referrer policy, format feedback, generic failure with explicit retry on missing join route, blank fragment field after reload, and sign-in failure/retry. Layout and visible button checks passed at 390, 768 and 1440px. HTTP HEAD confirmed the no-referrer header. TypeScript and production build passed. A code-free screenshot is in `docs/screenshots/join-1440.png`.

This frontend checkout contains no backend routes: attempted join and sign-in returned expected local 404s and were shown as failures. Successful browser authentication, actual cookies/session invalidation, real server rate limiting and redemption remain untested here. The success navigation branches were verified at adapter level only. Claude must run end-to-end tests in the owned integration workspace. No database, remote service, deployment, Git settings or other worktree was modified. No commit created.
