# Portfolio trading and chart/readability update

Local, uncommitted frontend work on `codex/frontend-live-sync`, based on released `2a3c636`.
No backend files, economic rules, account data or remote resources changed.

- Portfolio holdings have Buy and Sell actions opening the existing ticker transaction dialog.
  Sell prefills the exact full holding from authenticated session state; “Use all” refills it without
  grouping or floating-point conversion. All existing preview/confirmation, suspension, minOut,
  slippage and unknown-outcome guards remain in place. No order is submitted by opening/prefilling.
- “Use trade limit” prefills the greatest owned coin quantity within the existing cash-basis cap,
  using BigInt and the existing economy library. It neither splits nor submits trades. Server execution
  remains authoritative; the preview can still fail the minimum size or another business rule.
- Buy shows its per-trade maximum before submission. Above-cap previews explain the numeric limit
  separately from available wallet cash. Fee and price-impact wording clarifies estimated proceeds.
- Chart markers use a fixed 7 × 7 CSS circle outside the stretched SVG. Green/red color follows the
  chart; the marker no longer stretches into an ellipse. The readout always shows the latest recorded
  price/time and switches to the inspected observation on pointer/keyboard interaction.
- Market cards have stronger neutral borders and a subtle static shadow. Leaderboard rows use a
  760 px maximum table width, smaller padding and rounded bordered row ends.
- Explicit development review fixtures now use consistent pool units for local trade previews,
  holdings sell values and portfolio total. Sample leaderboard rows remain development-only; no
  fabricated player results or fixture data are exposed as live integration.

## Cap investigation and user decision

A 25 XT buy with 28 XT cash is rejected because the existing rule permits only 5% of pool cash per
trade. At a 275 XT pool that is 13.75 XT, independently of wallet balance. A spot price is also not a
guaranteed execution price because fees and pool price impact apply. The frontend does not remove
these rules or automatically break an order into smaller trades.

The user explicitly chose “Have Claude review a higher limit.” Recorded under To Claude in the shared
COORDINATION.md. That authorizes review, not an invented cap, immediate migration or production change.
Claude owns the economic decision/implementation and local end-to-end QA. Existing rules stay active.

## Verification

- 71 tests passed; production build/TypeScript and whitespace passed. New tests cover exact six-decimal
  position prefill beyond JS safe integers, cap versus balance, and the maximal legal sell atom.
- Real local browser with labeled development fixtures: Portfolio Sell opened with all 0.780000 coins
  represented exactly as input 0.78; limit shortcut filled 0.594246 with matching preview proceeds;
  closing restored focus to Sell MOON. A 25 XT input immediately showed the 13.75 XT cap explanation.
- Green and red chart markers measured 7 × 7 px, including at 390 px. Price and timestamp readouts
  showed the selected actual observation. Leaderboard measured 760 px with 12 px row corner radius.
- 390/768/1440 px reviewed, no observed document overflow or console warnings/errors. Viewport reset.
  Demo preview remains open; no real order or server quote submitted. Full backend execution remains
  Claude's independent QA responsibility; no new backend contract is required for the controls.
- Evidence: `docs/screenshots/portfolio-sell-preview-1440.png`, `docs/screenshots/leaderboard-compact-1440.png`.

This update is not committed, pushed or deployed. Existing release approval was for the earlier release.
