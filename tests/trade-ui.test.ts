import test from "node:test";
import assert from "node:assert/strict";
import { atomsToInput, buyPresetAtoms, maxSellAtoms, sellInputDisplay, sellPresetAtoms, tradeLimitMessage } from "../lib/trade-ui";
import { toAtoms } from "../lib/live-display";
import { localQuote } from "../lib/trade-preview";
import type { WireSnapshot } from "../lib/wire";

const at = "2026-10-29T20:00:00Z";
const snapshot: WireSnapshot = {
  version:"1", server_time:at,
  season:{id:"1",starts_at:at,ends_at:"2026-11-02T02:00:00Z",status:"open"},
  rules:{fee_bps:"100",min_trade_cash:"100",max_trade_pct_bps:"500"},
  player:{username:"orbit_test",display_name:"",in_season:true,cash:"2800",start_cash:"5000",net_worth:"3600",pct_return_bps:"0",rank:"1",last_receipt_id:null},
  tickers:[{id:"1",symbol:"MOON",name:"Moon",pool_cash:"27500",pool_coins:"11129097",price_e8:"247100",max_trade_cash:"1375",seed_cash:"27500",seed_coins:"11129097",change_bps:"0"}],
  holdings:[{ticker_id:"1",coins:"334829",liquidation_value:"795"}],
};

test("full-position prefill preserves coin precision without grouping or Number rounding", () => {
  for (const atoms of ["1","334829","1000000","9007199254740993"]) {
    assert.equal(toAtoms(atomsToInput(atoms,6),6),atoms);
  }
  assert.equal(atomsToInput("334829",6),"0.334829");
  assert.equal(atomsToInput("0",6),"0");
  const quote = localQuote(snapshot,{tickerId:"1",side:"sell",amount:toAtoms(atomsToInput(snapshot.holdings[0].coins,6),6)!});
  assert.equal(quote.ok,true);
  assert.equal(quote.coins,"334829");
});

test("the sell-limit shortcut never exceeds the position and finds the last legal coin atom", () => {
  assert.equal(maxSellAtoms(snapshot,"1"),snapshot.holdings[0].coins);
  const larger = {...snapshot,holdings:[{...snapshot.holdings[0],coins:"10000000"}]};
  const amount = maxSellAtoms(larger,"1");
  assert.equal(localQuote(larger,{tickerId:"1",side:"sell",amount}).ok,true);
  assert.equal(localQuote(larger,{tickerId:"1",side:"sell",amount:(BigInt(amount)+1n).toString()}).code,"ABOVE_MAXIMUM");
});

test("a 28 XT wallet cannot bypass a 13.75 XT per-trade cap; copy distinguishes both limits", () => {
  const rejected = localQuote(snapshot,{tickerId:"1",side:"buy",amount:"2500"});
  assert.equal(rejected.code,"ABOVE_MAXIMUM");
  assert.match(tradeLimitMessage(rejected,"buy")!,/13\.75 XT/);
  assert.match(tradeLimitMessage(rejected,"buy")!,/available cash is higher/);
  assert.equal(localQuote(snapshot,{tickerId:"1",side:"buy",amount:"1375"}).ok,true);
  assert.equal(tradeLimitMessage({ok:false,code:"INSUFFICIENT_CASH"},"buy"),null);
});

 test("short sell display retains the exact amount including small holdings", () => {
  assert.deepEqual(sellInputDisplay("0.334829"), { text: "0.3348", rounded: true });
  assert.deepEqual(sellInputDisplay("0.000004"), { text: "0.000004", rounded: false });
  assert.deepEqual(sellInputDisplay("1234.5678"), { text: "1234.57", rounded: true });
  assert.deepEqual(sellInputDisplay("1"), { text: "1.00", rounded: false });
  assert.deepEqual(sellInputDisplay(""), { text: "", rounded: false });
});

test("quick buy presets use BigInt math and respect the per-trade cap", () => {
  // player cash 2800 (28.00 XT), max_trade_cash 1375 (13.75 XT)
  assert.equal(buyPresetAtoms(snapshot, "1", 25), "700");
  assert.equal(buyPresetAtoms(snapshot, "1", 50), "1375");
  assert.equal(buyPresetAtoms(snapshot, "1", 100), "1375");
  const smallCash = { ...snapshot, player: { ...snapshot.player, cash: "1000" } };
  assert.equal(buyPresetAtoms(smallCash, "1", 25), "250");
  assert.equal(buyPresetAtoms(smallCash, "1", 50), "500");
  assert.equal(buyPresetAtoms(smallCash, "1", 100), "1000");
  const noCash = { ...snapshot, player: { ...snapshot.player, cash: null } };
  assert.equal(buyPresetAtoms(noCash, "1", 50), "0");
});

test("quick sell presets compute exact BigInt shares of holdings", () => {
  assert.equal(sellPresetAtoms("334829", 25), "83707");
  assert.equal(sellPresetAtoms("334829", 50), "167414");
  assert.equal(sellPresetAtoms("334829", 75), "251121");
  assert.equal(sellPresetAtoms("334829", 100), "334829");
  assert.equal(sellPresetAtoms("0", 50), "0");
});
