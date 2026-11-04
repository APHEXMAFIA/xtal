# Production parity

A database built from `supabase/migrations` should match production. On 2026-11-02 it did not: five migrations had
been applied to production from side branches, or from another machine, and never landed on `main`. This page
records how they were brought back and how to check parity again.

## The five migrations

They use production's own version numbers, so they sort in the order production applied them: after
`operator_boundary`, before `site_pause_status`.

| Version | Name | Source | Matches what production ran |
|---|---|---|---|
| 20261101225824 | season_one_opening_baseline | commit 5d5c5d5 | byte for byte (md5 96fcb212…) |
| 20261102020107 | opening_readiness_fixes | commit 7bb1768 | byte for byte (md5 4694e960…) |
| 20261102022207 | season_display_number | commit b8eb26b | byte for byte (md5 6f0f92ca…) |
| 20261102065243 | restore_season_reset_safety_guard | commit 7bb1768, header comment removed | byte for byte (md5 113a45a7…) |
| 20261102164246 | fix_join_confirm_gate_and_sell_cooldown | reconstructed | same resulting schema |

Production keeps the SQL of each migration in `supabase_migrations.schema_migrations`. For the fifth, that row holds
only a comment pointing at a file on another machine, so the file here is rebuilt from production's state. It does
two things:

- it removes the confirmed-email check from the join trigger;
- it sets `SELL_COOLDOWN_SECONDS` to 120.

Production already has all five. **Never apply them to production again.**

## Values set by hand in production

These are operational tuning, deliberately kept out of migrations. A fresh database keeps the defaults until you set
them:

```sql
update public.config set value = 60, updated_at = now() where key = 'JOIN_RATE_LIMIT';
```

(`poll_quiet_ms = 15000` was the second hand-set value until `20261104051751_engine_retire_event_wrappers.sql`, which
sets it and makes it the column default.)

The test harness overwrites `public.config` with its own values in `wipe()`, so tests don't depend on them.

## The 3 Nov 2026 release

Applied to production on 4 Nov 2026 between 05:17 and 05:21 UTC with `apply_migration`, file contents verbatim (the
stored statement md5 equals each file's md5), and the files renamed to the versions production recorded:

| Version | Name | md5 |
|---|---|---|
| 20261104051751 | engine_retire_event_wrappers | f6787d1e… |
| 20261104051836 | engine_daytime_events | 98c82c28… |
| 20261104051950 | comeback_floor | d8a1563b… |
| 20261104052054 | school_hours | b5645b5b… |

After the last one: 19 function md5s matched a production-like clone with the same four applied, `check_invariants()`
was `[]`, and the ledger rows, price ticks and engine secret that existed before the release were unchanged (md5 of
every row up to the pre-release max id).

## Checking parity

Run `backend/scripts/schema-fingerprint.sql` on production (read-only) and on a database freshly reset from this
repo, with the value above applied. Then compare the group hashes. On 2026-11-02 every group matched; re-run it after
every release (the 3 Nov 2026 engine retune and comeback floor add objects, so the count below is from 2 Nov).

The script covers functions, columns, constraints, indexes, triggers, policies, grants, config and engine config: 808
objects. It skips `rls_auto_enable()`, a function Supabase creates on hosted projects only.

## Keeping it this way

Every migration applied to production lands on `main` the same day, with the exact SQL that ran. The release
procedure applies files from the repo verbatim. A change made any other way, such as a plain UPDATE, is recorded in
the coordination log and, if it is meant to last, here.
