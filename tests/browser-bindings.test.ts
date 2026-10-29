import test from "node:test";
import assert from "node:assert/strict";
import { browserClock, MarketPolling } from "../lib/market-polling";
import { browserFrames, tweenLatest } from "../lib/price-chart";

test("polling activity and cleanup invoke browser timers without an object receiver", () => {
  const oldSet = globalThis.setTimeout, oldClear = globalThis.clearTimeout;
  let scheduled = 0, cleared = 0;
  const check = (receiver: unknown) => assert.ok(receiver === undefined || receiver === globalThis, "Illegal invocation");
  try {
    globalThis.setTimeout = function(this: unknown) {
      check(this); scheduled++; return scheduled as unknown as ReturnType<typeof setTimeout>;
    } as unknown as typeof setTimeout;
    globalThis.clearTimeout = function(this: unknown) { check(this); cleared++; } as typeof clearTimeout;
    const poller = new MarketPolling({poll: async () => { throw Error("not requested"); },result() {},error() {},pause() {}});
    poller.activity();
    poller.stop();
    assert.equal(scheduled, 2);
    assert.equal(cleared, 2);
    browserClock.clear(1 as unknown as ReturnType<typeof setTimeout>);
    assert.equal(cleared, 3);
  } finally { globalThis.setTimeout = oldSet; globalThis.clearTimeout = oldClear; }
});

test("chart tween scheduling and cleanup invoke RAF globals without a driver receiver", () => {
  const oldRequest = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
  const oldCancel = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");
  let scheduled = 0, cancelled = 0;
  const check = (receiver: unknown) => assert.ok(receiver === undefined || receiver === globalThis, "Illegal invocation");
  try {
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable:true, value:function(this:unknown) { check(this); scheduled++; return 7; } });
    Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable:true, value:function(this:unknown,id:number) { check(this); assert.equal(id,7); cancelled++; } });
    const point = {at:"2026-10-29T20:00:00Z",atoms:"100",scale:4,x:0,y:30,version:"1"};
    const stop = tweenLatest([point],[{...point,version:"2",y:40}],false,browserFrames,() => {});
    stop();
    assert.equal(scheduled,1); assert.equal(cancelled,1);
  } finally {
    if (oldRequest) Object.defineProperty(globalThis,"requestAnimationFrame",oldRequest); else Reflect.deleteProperty(globalThis,"requestAnimationFrame");
    if (oldCancel) Object.defineProperty(globalThis,"cancelAnimationFrame",oldCancel); else Reflect.deleteProperty(globalThis,"cancelAnimationFrame");
  }
});
