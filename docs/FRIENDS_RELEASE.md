# Friends, blocking and cash ranking: production release plan

Status: **prepared, not approved, nothing applied.** Branch `claude/social-backend`. Contract:
`docs/SOCIAL_BACKEND.md`. A committed branch is not a live feature. Friends is live only after steps 2–5
below have run and passed.

## Verified targets (2 Nov 2026)

| What | Value |
|---|---|
| GitHub | account `APHEXMAFIA`, repo `APHEXMAFIA/xtal` (id 1436606274) |
| Supabase | project `nabjcpynsvmafijknawd`, organization "XTAL" |
| Vercel | team `team_cvwrbSpzTLPgVlwhEE2EVHvf`, project `prj_A1T7j9FDcS8nIP3oxuzKV9xXo8fj` (`xtal`), alias `xtal-market.vercel.app` |
| Production now | `main` = `f6830665`, deployment `dpl_5LFDZ1KLCBUfE17Jq8Ef6eCLqwKA`, 40 migrations, latest `20261102230949 remove_queue_wait`, trading not halted, invariants `[]` |

## The migration

`supabase/migrations/20261103000000_friends_and_cash_ranking.sql`, sha256
`5eec94ff70c1e8531e0b827855045410223f58e752ffffaa37614eda3cef3028`.

It is additive. It adds six `xtal_private` tables (RLS on, no grants), eight `xtal_private.social_*` helpers
(no client grants), four player functions (`get_friends`, `find_player`, `friend_action`,
`get_cash_leaderboard`; EXECUTE for `authenticated` only) and one trigger on `public.profiles`
(`profiles_social_forget`, fires only when a username changes, i.e. erasure). It replaces no existing
function and changes no money table.

Dependencies were checked read-only. These six production functions are byte-identical (md5 of
`pg_get_functiondef`) to the tested stack: `market_access_allowed`, `admin_erase_player`,
`leaderboard_lock_key`, `raise_code`, `refresh_leaderboard`, `season_standings`. None of the new objects
exist in production yet.

Existing drift, not caused by this release: production has five migrations that are not in the repo
(`season_one_opening_baseline`, `opening_readiness_fixes`, `season_display_number`,
`restore_season_reset_safety_guard`, `fix_join_confirm_gate_and_sell_cooldown`). They don't touch what this
migration uses, but the repo's chain still doesn't rebuild production exactly.

## Sequence (each step needs explicit approval of the exact change and target)

1. **Preflight (read-only).** Re-fetch `origin/main`. It must still be `f6830665`, or the branch is
   rebased and retested. Confirm production still has 40 migrations ending `20261102230949`, the six
   dependency hashes match, halt 0, invariants `[]`, and none of the new objects exist.
2. **Apply the migration** to `nabjcpynsvmafijknawd` through the Supabase connector, verbatim, one call
   (name `friends_and_cash_ranking`). It goes first because the current live code ignores it, while new
   code without it would show Friends errors.
   Verify: six tables with RLS on and no anon/authenticated grants; the four functions are SECURITY
   DEFINER with a pinned `search_path` and EXECUTE for `authenticated` only (not anon); helpers have no
   client EXECUTE; trigger present; 0 unpinned SECURITY DEFINER functions; security advisor shows no new
   ERROR; invariants `[]`; 41 migrations.
3. **Fast-forward `main`** to the tested branch head (main is its ancestor, so no merge commit), pushed
   as `APHEXMAFIA`.
4. **Deploy production** with a Git-source deployment of that exact SHA on the Vercel project above
   (the Git trigger marks pushes BLOCKED). Wait for READY and check the alias points to it.
5. **Safe live checks.** No test accounts, orders or friend requests in production.
   - Signed out: `GET /api/xtal/friends`, `GET /api/xtal/leaderboard/cash` and
     `POST /api/xtal/friends/find` answer 401.
   - A cross-site POST answers 403. Home answers 200.
   - Runtime errors show nothing new for 15 minutes.
   - The owner opens Friends and the cash ranking while signed in to their own account.
   - Only after all of that may Friends be called live.

## Rollback

- **Site:** promote the previous production deployment `dpl_5LFDZ1KLCBUfE17Jq8Ef6eCLqwKA` (instant), then
  revert on `main`. The old site never calls the new functions.
- **Fastest database switch (keeps data):**
  `revoke execute on function public.get_friends(), public.find_player(text), public.friend_action(text, text, text, uuid), public.get_cash_leaderboard() from authenticated;`
  Revoking only `get_cash_leaderboard()` turns off the cash ranking alone. That ranking shows every
  eligible player's available cash, which is the owner-approved exception.
- **Full removal (deletes all friendships, requests and blocks; only on the owner's instruction):**
  ```sql
  drop trigger profiles_social_forget on public.profiles;
  drop function public.get_friends(), public.find_player(text), public.friend_action(text, text, text, uuid),
    public.get_cash_leaderboard(), xtal_private.social_overview(uuid), xtal_private.social_player(uuid, bigint),
    xtal_private.social_fresh_ranks(), xtal_private.social_limit(uuid, text, integer, interval),
    xtal_private.social_ref(uuid), xtal_private.social_actor(), xtal_private.social_available(uuid),
    xtal_private.social_forget();
  drop table xtal_private.social_actions, xtal_private.social_attempts, xtal_private.player_blocks,
    xtal_private.friendships, xtal_private.friend_requests, xtal_private.player_refs;
  delete from supabase_migrations.schema_migrations where version = '20261103000000';
  ```
- No money, wallet, holding, ledger or season data is touched by the release, so no financial rollback exists or is needed.

## Evidence (disposable stack `xtal-social`, ports 593xx, never production)

- Database: `backend/tests/social.test.ts` 15/15, including two players at once and "being friends opens
  nothing private" (A reads 0 of B's wallet, holdings, ledger and trades; B reads its own).
- Real routes with real sessions: `backend/tests/social-http.test.ts` 3/3.
- Related backend files (lockdown, access, access-matrix, erasure, profile, leaderboard-trades): all pass.
- Full backend suite: 173 pass, 6 fail, 29 skipped. One failure (argument name) is fixed. The other five
  are not caused by this release: three still expect the removed launch queue (they fail the same way
  without this migration), and two operator tests need TOTP enabled in the local Auth config. The 29
  skipped are route tests that need `XTAL_APP_URL`.
- Frontend: 145/145 unit tests (including 4 adapter tests), `tsc --noEmit`, `next build` all pass.
- Browser, two synthetic players on the local app: sign-in, search, send, accept, block, cash ranking
  (rank, username and available cash only). No console errors.
