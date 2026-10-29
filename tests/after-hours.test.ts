import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterHoursFromRegime, isAfterHoursLA, laHour } from "../lib/after-hours";
import { AfterHoursBadge } from "../components/after-hours-badge";
import { validateChart } from "../lib/wire-api";
import { Live } from "../components/live-session";

test("after hours is 10 PM to 7 AM Los Angeles time, in summer and winter", () => {
  // PDT (UTC-7) in July, PST (UTC-8) in January
  const at = (iso: string) => new Date(iso);
  assert.equal(laHour(at("2026-07-01T05:00:00Z")), 22);
  assert.equal(isAfterHoursLA(at("2026-07-01T04:59:00Z")), false); // 9:59 PM PDT
  assert.equal(isAfterHoursLA(at("2026-07-01T05:00:00Z")), true);  // 10:00 PM PDT
  assert.equal(isAfterHoursLA(at("2026-07-01T13:59:00Z")), true);  // 6:59 AM PDT
  assert.equal(isAfterHoursLA(at("2026-07-01T14:00:00Z")), false); // 7:00 AM PDT
  assert.equal(isAfterHoursLA(at("2026-01-15T05:59:00Z")), false); // 9:59 PM PST
  assert.equal(isAfterHoursLA(at("2026-01-15T06:00:00Z")), true);  // 10:00 PM PST
  assert.equal(isAfterHoursLA(at("2026-01-15T14:59:00Z")), true);  // 6:59 AM PST
  assert.equal(isAfterHoursLA(at("2026-01-15T15:00:00Z")), false); // 7:00 AM PST
  assert.equal(isAfterHoursLA(at("2026-01-15T20:00:00Z")), false); // noon
});

test("the server's regime decides; quiet keeps the previous answer", () => {
  assert.equal(afterHoursFromRegime("after_hours", false), true);
  assert.equal(afterHoursFromRegime("active", true), false);
  assert.equal(afterHoursFromRegime("quiet", true), true);
  assert.equal(afterHoursFromRegime("quiet", false), false);
  assert.equal(afterHoursFromRegime(undefined, true), true);
});

test("the badge shows 'After hours' with a crescent only while after hours", () => {
  const render = (afterHours: boolean | undefined) =>
    renderToStaticMarkup(createElement(Live.Provider, { value: { afterHours } as never }, createElement(AfterHoursBadge)));
  const on = render(true);
  assert.match(on, /After hours/);
  assert.match(on, /<svg/);
  assert.equal(render(false), "");
  assert.equal(render(undefined), "");
  assert.equal(renderToStaticMarkup(createElement(AfterHoursBadge)), ""); // no market session at all
});

test("a chart window may carry 242 points (241 buckets plus the starting point), not 243", () => {
  const chart = (n: number) => ({
    ticker_id: "1", minutes: 60, bucket_seconds: 15, from: "2026-10-28T10:00:00Z", to: "2026-10-28T11:00:00Z", market_version: "1000",
    points: Array.from({ length: n }, (_, i) => ({ t: "2026-10-28T10:30:00Z", version: String(i + 1), price_e8: "100000000", catchup: false })),
  });
  assert.equal(validateChart(chart(242)).points.length, 242);
  assert.throws(() => validateChart(chart(243)));
});
