# Market and Portfolio UI update

Worktree: `~/XTAL-frontend-release`, branch `codex/sign-in-videos`, based on published `129bfb5`.

- Sidebar shows authenticated available cash and portfolio value. Account menu sits below them; sidebar order stays Market, Portfolio, Leaderboard, Trades, Friends.
- Market has one search/time-range toolbar. The requested disclosure block and redundant one-item filter are removed. Rules retains the price-drift explanation.
- Displayed ticker prices round to two decimals using integer arithmetic. Exact amount formatting, balances, inputs, quote amounts and execution precision are unchanged.
- Expanded price charts use recorded timestamps and integer-derived display prices. Pointer, touch and keyboard select the nearest actual observation; no interpolated price is presented as a quote.
- Buy/Sell first loads a quote; Confirm buy/sell still submits with `minOut`. Pending/unknown-outcome safeguards remain.
- Portfolio charts show observed server-supplied net worth or cash, plus held-ticker price histories. They do not calculate the economy, rankings or returns.
- Local history starts with observed balances. It is schema-validated, bounded to 1,500 observations and isolated by authenticated username and season. Browser storage failure falls back to tab memory with a visible status. Clear local history affects this scoped chart only. Other devices and earlier history are not reconstructed.
- Development review: `/?preview=1&review=1`, development mode only. It uses an explicit sample account, disables trading, and stores sample graph history in a separate review namespace. Production ignores these query flags and uses normal authenticated live loading.

## Pending backend contract

The requested ranking menu needs authoritative support for total wealth, trade count and biggest single-trade gain, including privacy rules, cost basis, fee handling and ties. Current contract supports season return only and explicitly excludes other players' wealth. Requested in the shared coordination file. No endpoints or response fields invented; no alternate rankings fabricated.

## Validation

40 unit/render tests, TypeScript and production build. Browser: 42 Market assertions and 18 Inspect assertions, plus new cursor/keyboard, wallet/menu, local-history clear/refresh and chart-metric checks. Layouts checked at 390, 768 and 1440px with development data. No real account/order/backend changes performed in this UI session.

## Sidebar/card refinement

- Removed collapse/expand control and its Settings selector. Desktop navigation remains expanded, including when older saved preferences say collapsed; the stored schema is retained for compatibility. Cash/value/account footer ends 16px above the viewport bottom.
- Market heading, toolbar and card grid are capped at 960px: two 470px cards with a 20px gap on wide screens, responsive single column below the existing breakpoint.
- Season selects use an inset chevron; disabled empty selects have no arrow. Development review Leaderboard/Trades no longer call real APIs and correctly show empty samples.
- Most traded placement is preview-only and disabled, awaiting the agreed completed-trade ranking contract for the selected 10/30/60-minute window. No volume/activity inferred from price drift.
- Updated checks: 40 unit/render tests, TypeScript and build pass. 41 Market browser assertions pass after removing obsolete collapse assertions; footer position, card width, empty-select arrow and Settings absence verified in the browser.
