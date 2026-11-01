# Old-tree review reconciled with the frontend candidate

The reviewed `~/XTAL` tree is `codex/frontend-v1` at `167ee99` plus dirty files. It was read again and left unchanged. It is not the launch client. Work remains in `~/XTAL-frontend-release`, `codex/frontend-launch-verification`, based on `02f0d6e` plus the manifest-listed changes. Claude's separate backend remediation is pinned at `5381b6c1072f53380700befe08efcdf2ddd4aa4d`; there is no approved combined release yet.

| Finding | Current candidate |
|---|---|
| In-flight trade lost on navigation/reload | Confirmed. Added `PendingTradeStore` and `usePendingTrade`: persist exact intent/minOut, baseline and season before POST; same-browser account-scoped Web Lock serializes claims; storage failure prevents sending. Record survives Inspect/Profile/Settings/reload/sign-out and season changes. Corrupt records block trading. This does not supply server idempotency. |
| Unlock on any newer receipt | Confirmed. Removed the manual enable button. Newer receipts are informational and explicitly cannot identify this request. No amount/ticker/time heuristic unlock is used. |
| Server idempotency | **BLOCKED**. Existing trade contract has no key or request-bound lookup. Local record IDs are never sent as invented wire fields. A crash between persistence and POST can leave a conservatively blocked order that never reached the server; a lost response can leave a real execution unresolved. Claude must implement authoritative replay/lookup before this is release ready. |
| Root always mounts LiveMarket | Superseded in current client: server-backed queue status gates admitted sessions; beta/public times are separate; database gate remains authoritative. The client is not proof that resets preserve accounts/queue. Claude reports a backend rehearsal on 5381b6c; current combined browser rehearsal is still required. |
| Fixed snapshot/ticks polling | Superseded: server poll_ms, BroadcastChannel leader, idle/hidden pause, pools/ticks/me deltas and bounded /chart. Existing tests cover this architecture. |
| Confirm token invalidated by every version | Superseded: only season/ticker change invalidates intent. Error paths preserve definite rejections and one SLIPPAGE re-quote. |
| minOut at 100% | Superseded: `floor(BigInt(output) * 98 / 100)` with integer atoms and one read-only SLIPPAGE re-quote. Tests include integers beyond Number precision. Claude must confirm the server rule, including tiny outputs whose floored minimum would be zero; no alternative rounding rule introduced. |
| Settings CR | Fixed to XT. Cash remains scale 2; no financial rule change. |
| Chart uses season direction | Superseded: direction/percentage follows the selected window. The subsequent integrity pass removed season fallback: missing or incoherent window history shows an honest unavailable/updating state. See MARKET_REPRESENTATION_REVIEW.md. |
| Server minimum/maximum | Both values now shown in the ticket (sell maximum is a cash value, not a coin quantity). No order splitting or auto-submission. |
| Contract/envelopes | Existing adapters use integer atoms and success v:1; errors read error.code. Price conversion uses existing BigInt helpers. No new financial calculation or authoritative client balance was introduced by this review. lib/api.ts remains unwired. |

## Required backend contract

Request recorded in COORDINATION.md. Need caller-scoped idempotency key, canonical intent binding, atomic claim/execute/result storage, concurrent duplicate behavior, same-key/different-intent refusal, retention/tombstones, authenticated lookup/replay and definitive no-commit semantics. Bind receipts to the request. Define season changes and beta expiry without allowing a replay to execute a fresh order after cutoff.

The local guard only serializes this browser profile. It does not protect different devices, cleared site storage or direct API clients. Those require the server. Do not claim exactly-once execution from Web Locks or localStorage.

Only a direct validated response for the submitted request, or a definite no-commit rejection, releases the current local record automatically. Unknown, timeout or unclassified outcomes remain blocked. Unsupported locking/storage fails closed. No expiry, unrelated receipt, sign-out, settings reset or season rollover clears it.

Claude notes that launch/session revocations can return 409 SEASON_CLOSED; do not assume every revoked session returns 401. His trade route checks identity before invoking the mutating RPC; missing/invalid-token 401 and suspended-account 403 must be demonstrated as no-commit cases in integrated tests. The frontend guard's known rejection list follows the documented definite contract, not HTTP 200 body guesses.

## Verification scope

Unit tests exercise write-before-send, independent concurrent claims, lost response, reload/season/account scope, success/definite rejection and storage failures. Real Chrome with mocked API transport tests route changes/reload/another tab, unrelated receipts and unwritable storage, alongside prior cases. These are not server idempotency or integrated financial-mutation tests.

See FRONTEND_PRE_RELEASE_PACKET.md and FRONTEND_VERIFICATION_MANIFEST.json for final test counts and exact source fingerprint. Previous 96/39 results predate this durable-guard revision and cannot be used as its final evidence.
