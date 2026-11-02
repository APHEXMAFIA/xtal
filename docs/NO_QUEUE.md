# Immediate access

The production home page opens the live app directly. It no longer loads queue status or shows the prelaunch waiting screen. Signed-out visitors still sign in; invitation-only registration and session checks remain in place.

The database checks for a registered profile and valid session, rather than a queue admission row. Existing season readiness and expired-beta restrictions remain. New registrations are admitted immediately; older clients' status endpoint also reports immediate access. Historical admission records are preserved.

Only the obsolete queue-admission cron is retired. Financial records, accounts, maintenance jobs, fees, trading limits and the current pause setting are unchanged. The global pause still takes precedence over the app.

Rollback requires coordinated function/application restoration from the previous source, with owner approval; do not delete historical records or reset balances. Reintroducing timed admission would again make some players wait.

Verification: 131 unit tests, TypeScript and Next build passed. Real local Auth/Chrome checks: new enrollment admitted immediately; existing player with their queue row deleted signs in and opens Market and Portfolio at 390/768/1440 without queue requests; legacy status returns admitted immediately; anonymous/stale sessions denied; invariants clean. Local expired-season fixture was refreshed to the current synthetic season before the passing run; production season state was not changed. No production account, invitation or order was used in tests.
