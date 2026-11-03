# One-time LOSI controlled market event

Approved scope: LOSI only, target 50 XT, 15-minute descent, disclosed, no repeat and no hold. Existing random glides do not enforce a movement rate; this separate one-shot event controls bounded engine cash transfers instead. Installation creates no event and changes no balances.

Activation is postgres-only `select xtal_private.admin_start_losi_timed_event();`. It has no player/staff start route. Repeated activation returns the original row and never restarts it, including after completion/cancellation. It rejects an unavailable/closed season, disabled engine, accounting error, price already at/below 50, insufficient pool headroom, or descent exceeding existing step limits. It starts at a 15-second boundary at least one minute after activation so the disclosure can load first.

Each eligible engine slot follows a log-linear path from activation price to 50. Cash removed from LOSI is distributed to the other approved pools, exactly zero-sum, with a ledger entry and real versioned tick for every affected pool. Wallets/holdings are not edited. Each transfer respects the existing jump cap, donor lower band, recipient upper bands, positive cash and cash ceiling. If LOSI is already below the path it is not pumped upward. Player trades continue, changing reserves; they may counteract the event. Liquidity limits, trading halt, inactivity or trades can prevent arrival at exactly 50. No claim of a guaranteed execution price.

During the window LOSI is excluded from ordinary random moves and their donor lists. Other coins keep their normal active/after-hours cadence; they can still move due to the disclosed cash redistribution. Catch-up is one bounded correction, reports combined changes, and never replays an expired event. On completion the original engine resumes; there is no holding phase, recurrence, cron or idle poller. No synthetic historical points are inserted.

All signed-in players get an additive `marketEvent` projection from the existing authenticated notices RPC. The app shows a non-dismissible, explicitly administrator-directed banner and hides it at expiry even if a subsequent request fails. Ordinary staff announcements remain separate. The owner/TOTP Market panel shows the event and its existing Stop control cancels it; a normal glide cannot replace a running event.

## Verification

Isolated stack: xtal-losi-event, loopback API 59621 / database 59622, /tmp/xtal-losi-event-db. Synthetic data only; tests simulate slots without waiting fifteen minutes. No production accounts/orders are used to test the release. New suite covers exact conservation, path/step limits, real ticks, player trades, duplicate/concurrent polls, raw role denials, API notice, halt/expiry/cancel and scarce headroom. Existing engine, access and staff tests are rerun. Final counts/source revision/deployment recorded in coordination.

## Release / recovery

Verify XTAL account/project, compare production engine/notice dependencies with the tested baseline, apply the exact candidate migration while inert, verify roles/invariants, then deploy that exact GitHub main SHA. Activate only after the new build is READY on the production alias and signed-out access/headers pass. Read back the single event row and observe scheduled steps; never retry activation by deleting the row.

Stop safely: `select xtal_private.admin_cancel_losi_timed_event();`, or use the existing owner/TOTP Stop control for LOSI. Cancellation prevents future controlled movement but CANNOT reverse trades or price changes already made. Do not restore an old glide automatically. An application rollback can keep the inert migration, but active events must be cancelled first because an older UI lacks the disclosure. No destructive down migration is proposed. Preserve event/ledger audit history.

## Candidate verification results

- 161 app/unit tests passed; frontend and backend TypeScript checks passed; production build and whitespace check passed.
- 59 targeted backend/access/staff/engine tests passed, including all 12 new event cases. The separate glide/swings/v3/REST regression cases completed without failures before an old 100,000-step stress run was interrupted. The legacy 100,000-step and 10,000-random-pool stress cases were intentionally omitted from the final targeted run; no full-backend-suite claim.
- Existing 10,000-operation concurrent trading/polling, 50 simultaneous polls, reset-during-polling, step/catch-up cap and conservation tests passed. Staff owner/moderator/TOTP/stop/audit checks passed using enabled MFA on the disposable stack only.
- Chrome against the locally built production app: real synthetic sign-in and authenticated notice route; signed-out notice 401; banner visible at 390/768/1440 with no horizontal overflow or page errors; simulated near-expiry response disappears locally on time. No production player sign-in/order used.
- Baseline integration hashes match the verified production engine/apply/glide/staff/notice functions. Migration contains its own exact-hash preflight and installs inert. SHA-256: 930aff7e6e5552a8e2f5d66dc2ff7fa0d86ab20609a12a0ec8beedcdc9a9ef2e.

### Compatibility follow-up

Migration 20261103061351_losi_event_legacy_notice.sql (SHA-256 037996f805f0458c55229b7207eac498c7072fd5dd485045551b27592cd3cf04) adds one ordinary notice at activation for clients loaded before this release. Activation retries do not duplicate it; cancellation expires it. The new client uses its persistent banner and suppresses the duplicate pop-up. All 13 event tests passed on the follow-up, including legacy disclosure/retry/cancel. The production build/type checks and 161 app tests passed again. Browser verification checks both the new projection and a response without that field, proving the pre-existing notice path still displays the message.

## Outcome and retirement (3 Nov 2026)

Read from production (read-only) on 3 Nov 2026:
- The event was started at 06:19 UTC (10:19 PM Pacific) with LOSI at 91.38 XT (about 1.66x its seed cash), target
  50.00 XT over 60 steps of 15 s. Its final status is **`expired`**: it applied **1 of its 60 steps** (one transfer of
  4 ledger rows, `jump_idx = 32760`, zero-sum) and ran out at 06:36 UTC.
- Why: the engine only advances when players poll or trade. At 10 PM the gaps between polls were longer than 20 steps
  (5 minutes), so `advance_market` took the single catch-up path, and the event only advanced on step-by-step replay.
  Price ticks in the window are all `catchup`.
- LOSI came back down anyway through ordinary swing steps and catch-ups (about 57.65 XT, 1.11x its start, at 15:20 UTC).
- The root cause of the run-up is engine v4 working as designed (targets up to 2.25x, band +130%). It can happen to any
  coin again. To bring a coin back, use the glide (docs/ENGINE_OPS.md); don't build step-by-step events.

`20261103180000_engine_retire_event_wrappers.sql` restores `engine_step` (with the section 17 donor fix),
`engine_catchup` and `advance_market` to definitions without the event and drops the two `*_before_losi_event`
functions. The table, the expired notice, `losi_event_*` helpers and `admin_cancel_losi_timed_event` stay: they are
inert while no event runs, and the staff panel and `admin_engine_glide` still reference them.
