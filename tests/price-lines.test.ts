import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  activeLines,
  fitPriceLines,
  lineAmountText,
  lineReached,
  outcomeText,
  parsePrice,
  previewPriceLines,
  priceLinesApi,
  priceText,
  sellAmount,
  validatePriceLines,
  withLine,
  type PriceLine,
} from "../lib/price-lines";
import { priceChartPoints } from "../lib/price-chart";
import { fromDbError } from "../lib/server/http";
import { messages, WireError } from "../lib/wire-api";
import { PriceLinesContext, PriceLinesLink, PriceLinesPanel, type PriceLinesState } from "../components/price-lines";
import { InteractiveChart } from "../components/interactive-chart";
import { GET, POST } from "../app/api/xtal/lines/route";
import { POST as CANCEL } from "../app/api/xtal/lines/cancel/route";
import type { MarketTicker } from "../lib/market";

const line = (over: Partial<PriceLine> = {}): PriceLine => ({
  id: "7", ticker_id: "1", kind: "buy_limit", price_e8: "238875", amount: "500", status: "open", reason: null,
  receipt_id: null, created_at: "2026-12-27T20:00:00+00:00", closed_at: null, ...over,
});
const moon: MarketTicker = {
  id: "1", symbol: "MOON", name: "Moon", price: { atoms: "243750", scale: 4, unit: "XT" },
  seasonChange: null, sampleTrend: null, status: "open",
};

test("a typed price becomes an exact price_e8, and shows back without losing digits", () => {
  assert.equal(parsePrice("24.375"), "243750");
  assert.equal(parsePrice("0.0001"), "1");
  assert.equal(parsePrice("900719925474.0993"), "9007199254740993");
  for (const bad of ["", "0", "0.00001", "-1", "1,5", "1e3", ".5", "12."]) assert.equal(parsePrice(bad), null, bad);
  assert.equal(priceText("243750"), "24.375");
  assert.equal(priceText("520000"), "52.00");
  assert.equal(priceText("12434"), "1.2434");
  assert.equal(priceText("9007199254740993"), "900,719,925,474.0993");
});

test("sides match the database: a line at or past the current price is refused", () => {
  // place_price_line: take_profit needs price > current; buy_limit and stop_loss need price < current.
  for (const kind of ["buy_limit", "stop_loss"] as const) {
    assert.equal(lineReached(kind, "99", "100"), false);
    assert.equal(lineReached(kind, "100", "100"), true);
    assert.equal(lineReached(kind, "101", "100"), true);
  }
  assert.equal(lineReached("take_profit", "101", "100"), false);
  assert.equal(lineReached("take_profit", "100", "100"), true);
});

test("sell parts use integer coin units, rounding down, and All is the exact holding", () => {
  assert.equal(sellAmount("9007199254740993", 100), "9007199254740993");
  assert.equal(sellAmount("9007199254740993", 50), "4503599627370496");
  assert.equal(sellAmount("7", 25), "1");
  assert.equal(sellAmount("3", 25), "0");
  assert.equal(lineAmountText(line(), "MOON"), "Spend 5.00 XT");
  assert.equal(lineAmountText(line({ kind: "stop_loss", amount: "2500000" }), "MOON"), "Sell 2.50 MOON");
});

test("closed lines say why in plain words", () => {
  assert.equal(outcomeText(line({ status: "filled", receipt_id: "12" })), "Filled, receipt #12.");
  for (const reason of ["USER", "NO_COINS", "NOT_ENOUGH_CASH", "TOO_SMALL", "SEASON_ENDED"]) {
    const text = outcomeText(line({ status: "cancelled", reason }));
    assert.match(text, /^Cancelled\. .+\.$/, reason);
    assert.ok(!text.includes(reason));
  }
  assert.equal(outcomeText(line({ status: "cancelled", reason: "SOMETHING_NEW" })), "Cancelled.");
});

test("the list is validated, and the feature stays hidden when off, unread or from another season", () => {
  const data = { max_open: 5, lines: [line(), line({ id: "8", status: "filled", receipt_id: "3", closed_at: "2026-12-27T21:00:00Z" })] };
  assert.deepEqual(validatePriceLines(data), data);
  for (const bad of [
    null,
    { lines: [] },
    { max_open: "5", lines: [] },
    { max_open: 5 },
    { max_open: 5, lines: [line({ price_e8: "1.5" })] },
    { max_open: 5, lines: [{ ...line(), id: 7 }] },
    { max_open: 5, lines: [{ ...line(), kind: "limit" }] },
    { max_open: 5, lines: [{ ...line(), closed_at: undefined }] },
  ])
    assert.throws(() => validatePriceLines(bad), WireError, JSON.stringify(bad));
  assert.equal(activeLines(null, "1"), null);
  assert.equal(activeLines({ season: "1", data: { max_open: 0, lines: data.lines } }, "1"), null);
  assert.equal(activeLines({ season: "1", data }, "2"), null);
  assert.equal(activeLines({ season: "1", data }, "1"), data);
  assert.deepEqual(withLine(data, line({ status: "cancelled", reason: "USER" })).lines.map((l) => [l.id, l.status]), [["7", "cancelled"], ["8", "filled"]]);
});

test("the client calls /api/xtal/lines as the routes expect and keeps the server's code", async () => {
  const calls: { path: string; init?: RequestInit }[] = [];
  const transport = (body: unknown, status = 200): typeof fetch => async (path, init) => {
    calls.push({ path: String(path), init });
    return new Response(JSON.stringify(body), { status });
  };
  const list = { max_open: 5, lines: [line()] };
  assert.deepEqual(await priceLinesApi.list(undefined, transport({ v: 1, priceLines: list })), list);
  const input = { tickerId: "1", kind: "buy_limit" as const, priceE8: "238875", amount: "500" };
  assert.deepEqual(await priceLinesApi.place(input, transport({ v: 1, line: line() })), line());
  await priceLinesApi.cancel("7", transport({ v: 1, line: line({ status: "cancelled", reason: "USER" }) }));
  assert.deepEqual(calls.map((c) => [c.init?.method, c.path, c.init?.body]), [
    ["GET", "/api/xtal/lines", undefined],
    ["POST", "/api/xtal/lines", JSON.stringify(input)],
    ["POST", "/api/xtal/lines/cancel", '{"lineId":"7"}'],
  ]);
  // A database without the functions answers 503: the caller gets an error and shows nothing.
  await assert.rejects(priceLinesApi.list(undefined, transport({ v: 1, error: { code: "UNAVAILABLE" } }, 503)), WireError);
  for (const code of ["LINES_OFF", "LINE_LIMIT", "LINE_WRONG_SIDE", "LINE_NOT_FOUND", "INVALID_PRICE", "INVALID_AMOUNT", "INVALID_SIDE", "BELOW_MINIMUM", "ABOVE_MAXIMUM", "INSUFFICIENT_HOLDINGS", "SEASON_CLOSED"]) {
    assert.ok(messages[code], code);
    const response = fromDbError({ code: "XT400", message: code });
    assert.equal(response.status, 409, code);
    await assert.rejects(priceLinesApi.place(input, transport(await response.json(), 409)), (e: unknown) => e instanceof WireError && e.code === code && e.message === messages[code]);
  }
});

test("routes refuse cross-site writes and malformed input before touching the database", async () => {
  const post = (path: string, body: unknown, headers: Record<string, string> = { origin: "http://localhost", host: "localhost" }) =>
    new Request(`http://localhost/api/xtal/${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const code = async (r: Response) => [r.status, (await r.json()).error.code];
  const good = { tickerId: "1", kind: "stop_loss", priceE8: "100", amount: "5" };
  const foreign = { origin: "http://attacker.invalid", host: "localhost" };
  assert.deepEqual(await code(await POST(post("lines", good, foreign))), [403, "FORBIDDEN"]);
  assert.deepEqual(await code(await CANCEL(post("lines/cancel", { lineId: "1" }, foreign))), [403, "FORBIDDEN"]);
  for (const [body, expected] of [
    [{ ...good, kind: "buy" }, "INVALID_SIDE"],
    [{ ...good, tickerId: 1 }, "TICKER_UNAVAILABLE"],
    [{ ...good, priceE8: "1.5" }, "INVALID_PRICE"],
    [{ ...good, priceE8: "0" }, "INVALID_PRICE"],
    [{ ...good, amount: "9223372036854775808" }, "INVALID_AMOUNT"],
  ] as const)
    assert.deepEqual(await code(await POST(post("lines", body))), [400, expected], expected);
  for (const body of [{}, { lineId: 3 }, { lineId: "-1" }])
    assert.deepEqual(await code(await CANCEL(post("lines/cancel", body))), [400, "LINE_NOT_FOUND"]);
  assert.equal(typeof GET, "function");
});

test("chart lines share the price scale; near lines widen it and far ones are listed instead", () => {
  const now = Date.parse("2026-12-27T20:00:00Z");
  const chart = priceChartPoints(
    [{ t: new Date(now - 3600000).toISOString(), version: "1", price_e8: "240000" }, { t: new Date(now).toISOString(), version: "2", price_e8: "243750" }],
    60, now,
  );
  const untouched = fitPriceLines(chart.points, chart.band, []);
  assert.equal(untouched.points, chart.points);
  assert.deepEqual(untouched.marks, []);

  const fitted = fitPriceLines(chart.points, chart.band, [
    line({ id: "a", price_e8: "241000" }),
    line({ id: "b", kind: "take_profit", price_e8: "248000" }),
    line({ id: "c", kind: "stop_loss", price_e8: "100000" }),
  ]);
  assert.deepEqual(fitted.marks.map((m) => m.id), ["b", "a"]);
  assert.deepEqual(fitted.outside.map((l) => l.id), ["c"]);
  // The line above the old scale is now its top, and both price points moved down to make room.
  assert.equal(fitted.marks[0].y, 10);
  assert.ok(fitted.marks.every((m) => m.y >= 0 && m.y <= 80));
  assert.ok(fitted.points[1].y > chart.points[1].y);
  assert.ok(fitted.marks[1].y > fitted.points[1].y && fitted.marks[1].y < fitted.points[0].y);
  assert.equal(fitted.points[1].atoms, "243750");
  assert.equal(fitted.marks[0].label, "Take profit 24.80 XT");
  // Two lines at nearly the same price get side-by-side labels.
  const crowded = fitPriceLines(chart.points, chart.band, [line({ id: "a", price_e8: "241000" }), line({ id: "b", price_e8: "241010" })]);
  assert.deepEqual(crowded.marks.map((m) => m.column), [0, 1]);
});

test("the chart draws labelled lines without adding anything that takes focus or changes the slider", () => {
  const chart = priceChartPoints([{ t: "2026-12-27T19:00:00Z", version: "1", price_e8: "240000" }, { t: "2026-12-27T20:00:00Z", version: "2", price_e8: "243750" }], 60, Date.parse("2026-12-27T20:00:00Z"));
  const fitted = fitPriceLines(chart.points, chart.band, [line({ price_e8: "241000" })]);
  const html = renderToStaticMarkup(React.createElement(InteractiveChart, { points: fitted.points, label: "Explore", marks: fitted.marks, stepped: true }));
  assert.match(html, /class="chart-price-line buy_limit"[^>]*aria-hidden="true"/);
  assert.match(html, /Buy limit 24\.10 XT/);
  assert.equal(html.match(/role="slider"/g)?.length, 1);
  assert.equal(html.match(/tabindex/g)?.length, 1);
});

const state = (over: Partial<PriceLinesState> = {}): PriceLinesState => ({
  maxOpen: 5, lines: [], stale: false, href: (id) => `/inspect/${id}#price-lines`,
  place: async () => {}, cancel: async () => {}, reload: () => {}, ...over,
});
const render = (child: React.ReactElement, value: PriceLinesState | null) =>
  renderToStaticMarkup(React.createElement(PriceLinesContext.Provider, { value }, child));

test("nothing at all is rendered while the feature is hidden", () => {
  assert.equal(render(React.createElement(PriceLinesPanel, { ticker: moon }), null), "");
  assert.equal(render(React.createElement(PriceLinesLink, { ticker: moon }), null), "");
});

test("the panel explains the three lines, warns about the price and lists this coin's lines", () => {
  const html = render(React.createElement(PriceLinesPanel, { ticker: moon }), state({
    lines: [
      line(),
      line({ id: "8", kind: "take_profit", price_e8: "260000", amount: "4000000", receipt_id: "31" }),
      line({ id: "9", ticker_id: "2", price_e8: "111100" }),
      line({ id: "10", status: "cancelled", reason: "NOT_ENOUGH_CASH", closed_at: "2026-12-27T21:00:00Z" }),
    ],
  }));
  for (const text of [
    "Buys if the price falls to your line.",
    "Sells if the price rises to your line, to lock in a gain.",
    "Sells if the price falls to your line, to limit a loss.",
    "The price is not guaranteed",
    "may happen later, or at a worse price",
    "only while someone has XTAL open",
    "Maximum per trade right now: 13.75 XT",
    "3 of 5 open lines used",
    "Buy limit at 23.8875 XT",
    "Take profit at 26.00 XT",
    "Sell 4.00 MOON",
    "Partly sold, receipt #31",
    "You did not have enough cash",
    "Ticker 2",
  ])
    assert.ok(html.includes(text), text);
  assert.match(html, /aria-label="Cancel buy limit line at 23\.8875 XT"/);
  assert.equal(html.match(/aria-label="Cancel /g)?.length, 2);
  assert.ok(!html.includes("11.11"), "another coin's line stays off this coin's list");
});

test("at the limit the place button is disabled, and the trade box link counts open lines", () => {
  const full = render(React.createElement(PriceLinesPanel, { ticker: moon }), state({ maxOpen: 1, lines: [line()] }));
  assert.match(full, /<button class="button line-place" disabled="">/);
  assert.match(full, /Cancel one to place another/);
  const link = render(React.createElement(PriceLinesLink, { ticker: moon }), state({ lines: [line()] }));
  assert.match(link, /href="\/inspect\/1#price-lines"/);
  assert.match(link, /1 open on MOON/);
});

test("preview lines live in memory with the same limit and sides", async () => {
  const source = previewPriceLines("1", "243750", Date.parse("2026-12-27T20:00:00Z"));
  const first = validatePriceLines(await source.list());
  assert.equal(first.max_open, 5);
  assert.equal(first.lines.filter((l) => l.status === "open").length, 3);
  const input = { tickerId: "1", kind: "buy_limit" as const, priceE8: "200000", amount: "500" };
  await assert.rejects(source.place({ ...input, priceE8: "250000" }), (e: unknown) => e instanceof WireError && e.code === "LINE_WRONG_SIDE");
  const made = await source.place(input);
  await source.place(input);
  await assert.rejects(source.place(input), (e: unknown) => e instanceof WireError && e.code === "LINE_LIMIT");
  assert.equal((await source.cancel(made.id)).reason, "USER");
  await assert.rejects(source.cancel(made.id), (e: unknown) => e instanceof WireError && e.code === "LINE_NOT_FOUND");
});
