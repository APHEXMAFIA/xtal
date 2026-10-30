import test from "node:test";
import assert from "node:assert/strict";
import { pageFromView, pageUrl, pages } from "../lib/navigation";
test("only known sections are accepted, including direct refresh", () => {
  for (const page of pages) assert.equal(pageFromView(page.toLowerCase()), page);
  for (const bad of [null, undefined, "", "https://elsewhere.test", "PORTFOLIO"]) assert.equal(pageFromView(bad), "Market");
});
test("section navigation preserves preview flags and fragments without leaking absolute origins", () => {
  assert.equal(pageUrl("http://127.0.0.1:3200/?preview=1&review=1#main", "Portfolio"), "/?preview=1&review=1&view=portfolio#main");
  assert.equal(pageUrl("https://example.test/?view=portfolio&preview=1", "Market"), "/?preview=1");
});
