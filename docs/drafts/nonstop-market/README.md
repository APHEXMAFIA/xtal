# Draft: 5-second non-stop market

UNFINISHED and UNREVIEWED. Do not run against the live database.

The design session stopped before the reviews. `apply.sql` moves the market to 5-second steps with a background job, wilder movement and history compaction; `revert.sql` is meant to undo it.
It has not been run on a real Postgres with pg_cron. `sim.mjs` and `test.mjs` need a local database dump that is not included.

A smaller alternative (15-second steps, same settings) is on the branch `claude/market-always-on`.
