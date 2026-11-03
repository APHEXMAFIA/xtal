import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Rules from "../app/rules/page";

const text = () => renderToStaticMarkup(createElement(Rules)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("rules state the production cooldown, engine, ranking and comeback rules", () => {
  const rules = text();
  assert.match(rules, /wait two minutes after your latest buy of a coin before selling it/);
  assert.doesNotMatch(rules, /wait five minutes/);
  for (const phrase of [
    "the engine checks for moves in 15-second steps",
    "Coins drift toward hidden targets that change every few hours",
    "the engine only moves money between the coins’ pools, so one coin’s engine rise is paid for by the others",
    "Each coin can have up to two big moves a day: after 2:15 PM Pacific on school days",
    "closed on school days (Monday to Friday) from 7:45 AM to 2:15 PM Pacific",
    "announced about 5 minutes ahead, with its direction hidden",
    "one catch-up move of at most 5% per coin happens when someone returns",
    "gains are not guaranteed",
    "Return rankings value your cash plus selling each full holding after fees and price impact",
    "there is an available-cash ranking; holdings stay private",
    "If your cash plus the sale value of your coins falls below 10 XT, once per Pacific day you can top it back up to 10 XT",
    "The top-up counts as starting money for your season return",
  ])
    assert.ok(rules.includes(phrase), phrase);
  assert.doesNotMatch(rules, /does not show other players|Temporary beta access|daily moods/);
  assert.doesNotMatch(rules, /—/);
});
