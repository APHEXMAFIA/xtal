# Interaction and annotation update

Local changes on `codex/engine-client-v2` in `~/XTAL-frontend-release`; no release.
These extend the pending engine-client work and preserve its transports and economy behavior.

## Changes

- Removed the card “This season” label and desktop season strip. The mobile navigation opener stays
  available; development samples remain labeled Demo beside the heading.
- Sidebar selection is a straight vertical line, with neutral hover feedback.
- A small CSS motion system uses 120 ms control feedback and 160–180 ms content/dialog/drawer entrances.
  No dependency, extra polling, data-key chart remount or animated financial numbers was added.
- Native preview dialogs fade/move slightly on opening and closing. Closing dialogs become inert;
  repeated close requests are ignored, the close timer is cleared on unmount, and reduced motion closes
  immediately. Backdrop dismissal now respects an in-flight trade, matching Escape and the close button.
- Scrollbar space is reserved during scroll locking. Focus returns to the connected trigger without
  scrolling. Manual focus containment now includes the chart's keyboard explorer.
- Navigation cancels superseded animation-frame focus/scroll work and remembers per-section scroll
  positions. Previously multiple queued callbacks could scroll after a newer navigation.
- Same-query history refreshes keep their rows instead of flashing loading text. Results are keyed to
  section/season/sort, so switching filters cannot show rows from a previous query; obsolete requests abort.
- Trade validation/feedback and quote values reserve space; Buy and Sell retain independent amounts.
- Chart exploration follows the selected timestamp when the rolling window drops earlier points,
  rather than silently inspecting a different price at the same array index. Axis rescaling snaps
  instead of tweening the newest point from an incompatible scale; common-point checks use a Map.

Existing user decisions still apply: no desktop collapse control, straight chart connections rather than
steps, no wealth/biggest-gain ranking, no fabricated live data, and no automatic trade retries.

## Page transition follow-up

User requested cleaner page-to-page transitions. The separate body-only entrance is replaced by one
native View Transition around the main content, including its heading. Sidebar and money panel stay
still. Old content fades out over 100 ms while the incoming page fades in over 160 ms; there is no
spatial/axis movement, layout tween or click-blocking overlay. State, scroll restoration and heading
focus commit together. Reduced motion and unsupported browsers navigate immediately.

`lib/page-transition.ts` cancels superseded snapshots and guards deferred callbacks so rapid clicks
cannot commit an obsolete page. Capture failures commit once; cancellation promise rejections are
handled, and unmount cancels the pending transition. No extra request or animation dependency added.

62 tests pass after this follow-up, with regression coverage for rapid deferred navigation, reduced
motion/fallback/capture failure and unmount cancellation. Browser verification: rapid Portfolio →
Leaderboard → Trades → Market ends with Market heading focused; mobile drawer selection closes into
Portfolio with its heading focused; 390/768/1440 px layouts remain usable, no console warnings/errors
observed. The native crossfade is an enhancement; it does not delay navigation for a minimum duration.

## Verification and limits

- 59 unit/render/mocked-transport tests passed, including the new rolling-window cursor regression and
  axis-rescale tween guard. Existing tests cover slow/stale/failed transports and duplicate requests.
- Production build and TypeScript passed; final checks are recorded in COORDINATION.md.
- Real browser at 390/768/1440 px: no observed horizontal overflow; mobile drawer Escape restores focus;
  three repeated preview/Escape cycles leave zero open dialogs and restore the ticker trigger; rapid
  Portfolio → Leaderboard → Market navigation ends on the correct focused heading.
- Layout measurement at 1440 px: the sample MOON card stayed at left 266 px / width 470 px both before
  and during modal scroll locking (0 px measured shift).
- Buy cash 12.34 survived switching to Sell, entering 0.25 coins and switching back. No order submitted.
  Keyboard chart End selects the final observation. Search still showed only the matching card after a
  sample balance update. At 768 px, document and viewport widths both measured 768 px.
- Saved reduced-motion preference was tested through Settings: the dialog's computed animation was
  `none`, and dismissal was immediate. Original system preference restored afterward.
- No console warnings/errors observed in these checks; local preview left open, viewport restored.
  Screenshot: `docs/screenshots/motion-annotations-1440.png`.

Browser tooling exposes viewport/visibility and DOM measurements, but no CPU/React profiler or frame
timeline. No before/after long-task, rerender-count or FPS improvement is claimed. Earlier screenshots
and source inspection document the abrupt baseline; layout measurements above are the measured evidence.
Real slow-network rendering, reconnection and actual server-confirmed trades still need combined-stack
end-to-end checks with Claude. No backend contract change is required for this interaction update.
