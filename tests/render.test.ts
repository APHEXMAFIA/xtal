import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Price, Trend, TickerIdentity } from "../components/ticker-card";
import type { MarketTicker } from "../lib/market";
const empty: MarketTicker = {
  id: "missing",
  symbol: "LONG_SYMBOL",
  name: "A very long ticker name <script> remains text",
  price: null,
  seasonChange: null,
  sampleTrend: null,
  status: "unavailable",
};
test("missing price and history have explicit fallback text", () => {
  assert.match(
    renderToStaticMarkup(createElement(Price, { ticker: empty })),
    /Price unavailable/,
  );
  assert.match(
    renderToStaticMarkup(createElement(Trend, { ticker: empty })),
    /Price history unavailable/,
  );
});
test("large financial values preserve every digit when rendered", () => {
  const markup = renderToStaticMarkup(
    createElement(Price, {
      ticker: {
        ...empty,
        price: { atoms: "900719925474099312345", scale: 0, unit: "CR" },
      },
    }),
  );
  assert.match(markup, /900,719,925,474,099,312,345/);
});
test("long ticker names are preserved and escaped", () => {
  const markup = renderToStaticMarkup(
    createElement(TickerIdentity, { ticker: empty }),
  );
  assert.match(markup, /&lt;script&gt;/);
  assert.doesNotMatch(markup, /<script>/);
  assert.match(markup, /LONG_SYMBOL/);
});
