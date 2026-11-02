# XTAL pause / resume

The site reads the existing server halt switch. No deployment is needed to toggle: refresh for immediate status; open visible tabs check within 15 seconds, paused tabs within one minute. Hidden tabs check on return.

Use the verified XTAL Supabase project's SQL editor with its owner account:

```sql
-- Pause: preserve registrations, balances, holdings, receipts and schedules.
select xtal_private.admin_set_trading_halted(true);

-- Resume only when the owner approves reopening. Invariant checks apply.
select xtal_private.admin_set_trading_halted(false);
```

Players cannot run this control. No public toggle or shared browser password is introduced. The status endpoint returns only a boolean and cannot change state. Operator access stays disabled until its separate secure setup is complete.

Paused pages show only “XTAL is paused”. Existing halt rules stop trades and engine advances; scheduled maintenance stays scheduled. No reset, deletion or automatic reopening. Existing unfinished signup work is separate from this release.

Rollback: revert this application commit if necessary; the database halt stays set until the owner deliberately resumes. Do not clear the halt simply to roll back presentation.

Validation: 131 unit tests, TypeScript and Next production build passed. Real Chrome checks passed on 390/768/1440 across home, Portfolio, sign-in, join, inspect, profile, settings, rules and privacy; the live tab switched both ways without a build. Status is uncached, public POST is refused, and database grants deny ordinary players. Only the owned disposable database was resumed during testing. Production stays paused.
