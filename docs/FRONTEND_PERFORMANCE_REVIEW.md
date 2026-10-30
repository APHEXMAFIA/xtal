# Frontend performance and interaction review — local only

Branch: `codex/frontend-live-sync`, based on `2a3c636`. This pass preserves the earlier uncommitted Portfolio/trade/chart work. No commit, push, deployment, production data access, backend file change, dependency or economy-rule change.

## Changes

- Memoize the chart drawing component at the recorded-points boundary. Cursor selection still updates the readout, marker and accessible slider value, but no longer rebuilds unchanged solid/dashed paths. Path generation also reuses results when only the preferences context changes. Actual new points, animation frames and reduced-motion changes still render.
- Reuse one Intl date/time formatter per chart and skip constructing the unused legacy polyline for live charts. No financial values pass through Number for these optimizations.
- Use Next's supported native History integration for section navigation (`view=portfolio`, etc.). Back/Forward update the existing app, the server initializes the correct section on refresh, and unknown view tokens fall back to Market. Existing preview flags and fragments survive; duplicate selected-page clicks do not create entries. Existing transition generation guards, scroll/focus handling and cleanup remain. Navigation dismisses inactive dialogs; a pending transaction keeps its dialog available until its outcome arrives.
- Make Portfolio trade and amount shortcut targets at least 44 px tall.
- Serialize the synthetic review start time from the server. A direct Portfolio refresh exposed a pre-existing server/browser Date.now hydration mismatch; this removes it.
- Add an opt-in development-only React Profiler harness at `/?preview=1&review=1&perf=1`. It records aggregate timings to a local DOM output, with no telemetry, account data, persistence or network calls. Passive PerformanceObservers disconnect on unmount. The ordinary app has no profiling overlay.

## Before / after evidence

Measured in the real in-app browser against the Next development app, using the same synthetic 61-observation MOON chart and normal browser viewport. No CPU throttling or production React build. Open preview, read profiler counters, send 30 ArrowRight keys, read counters again.

| Sample | Additional commits | Aggregate React actualDuration |
| --- | ---: | ---: |
| Before optimization | 32 | 24.4 ms |
| After optimization | 31 | 15.5 ms |

Both finish on observation index 30. The workload includes focus-related commits; counts differ by one. These are single development samples, not a statistically controlled benchmark, input-to-paint measurement or FPS claim. The harness root retained one mount through repeated section changes, search, synthetic balance updates and dialog interactions. Profiling established redundant drawing work; this pass does not claim that every render disappeared.

Full browser CPU traces and production React profiling are not exposed by the available browser controls. The harness exposes supported PerformanceObserver entry types in `#performance-review[data-supported-entries]`; unsupported entries must not be interpreted as zero. No bundle-size improvement is claimed.

## Validation

- 73 unit/render/mock-transport tests pass, including new allowed-section and URL preservation regressions. Existing regressions cover stale/out-of-order charts, burst bounds, polling cadence/backoff, hidden/idle pauses, cross-tab leader transfer, session failure classification, exact BigInt minOut, one SLIPPAGE re-quote, reduced-motion no-frame behavior and canceled transitions. These are mocked checks, not new live backend tests.
- TypeScript, production build and whitespace checks pass.
- Real browser at 390, 768 and 1440 px: no document horizontal overflow observed. Mobile drawer closes on navigation, focuses the heading, and adapts when resized open to tablet width. Dialog fits mobile viewport (356 px at 390 px screen), Escape closes and restores trigger focus. Buy/Sell keep separate values; switching back retains the entered 10 XT. No order submitted.
- Back, Forward, direct Portfolio refresh, and Back with an inactive trade dialog verified. Repeated section navigation retains the app shell. Search remains entered and filters correctly during a synthetic balance update.
- Saved Reduce motion selected through demo Settings; navigation and dialog close work without the spatial transition. Original Follow system preference restored afterward. Existing unit tests verify chart reduced-motion schedules no frames; OS-level emulation was unavailable.
- During source editing, hot refresh also logged transient prop/dependency-shape errors; a full reload cleared them. Final reload introduced no new warning/error in the captured log.
- Hydration warning reproduced on direct review Portfolio refresh, corrected by the serialized start time; fresh local reload no longer emits it.
- Final local preview is open without profiling controls. Screenshots: `docs/screenshots/performance-market-{390,768,1440}.png`.

## Limits and next work

Actual quote/trade execution, slow or expired real sessions, hidden/restored real-tab network traffic and reconnects need Claude's isolated combined backend QA; this pass uses synthetic browser data and mocked transports for those cases. No production action was performed. The broad market context can still rerender consumers on updates; a subscription redesign was not justified by this small profile. Very large histories remain contract-bounded. Higher trade-cap review and global activity/daily leaderboard contracts remain Claude dependencies from earlier requests.
