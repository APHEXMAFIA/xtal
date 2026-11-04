import test from "node:test";
import assert from "node:assert/strict";
import { MarketPolling, MarketTabs, type Clock, type TabChannel } from "../lib/market-polling";
import { MarketStore } from "../lib/market-store";
import { acceptSnapshot, appendTicks, applyMarket, CatchupSeen } from "../lib/market-state";
import { pricePaths, tweenLatest } from "../lib/price-chart";
import { localQuote, submitPreviewTrade } from "../lib/trade-preview";
import { quotedIntent } from "../lib/live-display";
import { validateChart, validateMarket, validateStanding, WireError } from "../lib/wire-api";
import type { SnapshotResponse, WireMarket, WireChart, WireExecution } from "../lib/wire";
const flush = async () => {
    for (let i = 0; i < 12; i++)
        await Promise.resolve();
};
class FakeClock implements Clock {
    time = Date.parse("2026-10-28T20:00:00Z");
    sequence = 0;
    jobs = new Map<number, {
        at: number;
        fn: () => void;
    }>();
    now = () => this.time;
    set = (fn: () => void, ms: number) => { const id = ++this.sequence; this.jobs.set(id, { at: this.time + ms, fn }); return id as unknown as ReturnType<typeof setTimeout>; };
    clear = (id: ReturnType<typeof setTimeout>) => { this.jobs.delete(id as unknown as number); };
    async advance(ms: number) {
        const end = this.time + ms;
        await flush();
        while (true) {
            const next = [...this.jobs].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (!next)
                break;
            this.time = next[1].at;
            this.jobs.delete(next[0]);
            next[1].fn();
            await flush();
        }
        this.time = end;
        await flush();
    }
}
const at = "2026-10-28T20:00:00Z";
function snapshot(): SnapshotResponse { return { snapshot: { server_time: at, version: "1", season: { id: "1", starts_at: at, ends_at: "2026-11-01T20:00:00Z", status: "open" }, rules: { fee_bps: "100", min_trade_cash: "100", max_trade_pct_bps: "500" }, player: { username: "orbit_test", display_name: "", in_season: true, cash: "5000", start_cash: "5000", net_worth: "5269", pct_return_bps: "0", rank: "1", last_receipt_id: null }, tickers: [{ id: "1", symbol: "MOON", name: "Moon", pool_cash: "27500", pool_coins: "100000000", price_e8: "27500", seed_cash: "27500", seed_coins: "100000000", change_bps: "0", max_trade_cash: "1375" }], holdings: [{ ticker_id: "1", coins: "1000000", liquidation_value: "269" }] }, leaderboard: [], seasons: [] }; }
function market(version = "2"): WireMarket { return { version, changed: true, season: { id: "1", status: "open" }, server_time: "2026-10-28T20:00:30Z", poll_ms: 15000, pools: [{ ticker_id: "1", cash: "28000", coins: "100000000" }], ticks: [{ version, ticker_id: "1", cash: "28000", coins: "100000000", at: "2026-10-28T20:00:30Z" }], ticks_truncated: false, me: { cash: "4900", holdings: [{ ticker_id: "1", coins: "1200000" }], last_receipt_id: "7" } }; }
const chart = (version = "1"): WireChart => ({ ticker_id: "1", minutes: 60, bucket_seconds: 15, from: "2026-10-28T19:00:00Z", to: at, market_version: version, points: [{ t: at, version: "1", price_e8: "27500" }] });
test("documented chart catch-up provenance survives a cold history load; trade counts retain integer precision", async () => {
    const history = { ...chart(), points: [{ ...chart().points[0], catchup: true }] };
    const store = new MarketStore(() => {}, { snapshot: async () => snapshot(), market: async () => market(), chart: async () => validateChart(history) }, () => 0);
    await store.snapshot();
    const stop = store.watch("1", 60);
    await flush();
    assert.equal(store.charts["1:60"][0].catchup, true);
    assert.equal(validateStanding({ rank: "1", username: "orbit_test", pct_return_bps: "0", is_you: true, trades: "9007199254740993" }).trades, "9007199254740993");
    assert.throws(() => validateStanding({ rank: "1", username: "orbit_test", pct_return_bps: "0", is_you: true, trades: -1 }));
    stop(); store.stop();
});
test("poll_ms controls completion-to-next-request delay, unfocused doubles it, hidden stops and return polls once", async () => {
    const clock = new FakeClock();
    let calls = 0;
    const loop = new MarketPolling({ clock, random: () => 0, poll: async () => { calls++; return { ...market(), poll_ms: 45000 }; }, result: () => { }, error: () => { }, pause: () => { } });
    loop.setLeader(true);
    await flush();
    assert.equal(calls, 1);
    await clock.advance(44999);
    assert.equal(calls, 1);
    await clock.advance(1);
    assert.equal(calls, 2);
    loop.focus(false);
    await clock.advance(89999);
    assert.equal(calls, 2);
    await clock.advance(1);
    assert.equal(calls, 3);
    loop.visibility(true);
    await clock.advance(60000);
    assert.equal(calls, 3);
    loop.visibility(false);
    await flush();
    assert.equal(calls, 4);
    loop.stop();
});
test("five minutes idle pauses and input resumes with one poll; hidden in-flight data is discarded", async () => {
    const clock = new FakeClock();
    let calls = 0, applied = 0;
    const states: boolean[] = [];
    const loop = new MarketPolling({ clock, random: () => 0, poll: async () => { calls++; return { ...market(), poll_ms: 60000 }; }, result: () => applied++, error: () => { }, pause: p => states.push(p) });
    loop.setLeader(true);
    await clock.advance(300000);
    const before = calls;
    assert.equal(loop.paused, true);
    await clock.advance(120000);
    assert.equal(calls, before);
    loop.activity();
    await flush();
    assert.equal(calls, before + 1);
    assert.deepEqual(states, [true, false]);
    loop.stop();
    let resolve!: (m: WireMarket) => void;
    const pending = new MarketPolling({ clock, poll: () => new Promise(r => resolve = r), result: () => applied++, error: () => { }, pause: () => { } });
    pending.setLeader(true);
    const prior = applied;
    pending.visibility(true);
    resolve(market());
    await flush();
    assert.equal(applied, prior);
    pending.stop();
});
test("network errors back off 5,10,20,60 seconds and duplicate triggers do not overlap", async () => {
    const clock = new FakeClock(), times: number[] = [];
    const loop = new MarketPolling({ clock, random: () => 0, poll: async () => { times.push(clock.now()); throw Error("offline"); }, result: () => { }, error: () => { }, pause: () => { } });
    loop.setLeader(true);
    await clock.advance(95000);
    assert.deepEqual(times.slice(1).map((t, i) => t - times[i]), [5000, 10000, 20000, 60000]);
    loop.stop();
    let resolve!: (m: WireMarket) => void, calls = 0;
    const one = new MarketPolling({ clock, random: () => 0, poll: () => { calls++; return new Promise(r => resolve = r); }, result: () => { }, error: () => { }, pause: () => { } });
    one.setLeader(true);
    one.immediate();
    one.immediate();
    assert.equal(calls, 1);
    resolve(market());
    await flush();
    assert.equal(calls, 2);
    one.stop();
});
test("BroadcastChannel elects one visible checking tab, relays responses and transfers leadership", async () => {
    const clock = new FakeClock(), ports: TabChannel[] = [];
    const port = (): TabChannel => {
        const p: TabChannel = { onmessage: null, postMessage: m => {
                for (const other of ports)
                    if (other !== p)
                        other.onmessage?.({ data: m } as MessageEvent);
            }, close: () => { ports.splice(ports.indexOf(p), 1); } };
        ports.push(p);
        return p;
    };
    let a = false, b = false, received = 0, requested = 0;
    const first = new MarketTabs({ id: "a", scope: "orbit_test", channel: port(), clock, leader: v => a = v, market: () => { }, request: () => requested++ });
    const second = new MarketTabs({ id: "b", scope: "orbit_test", channel: port(), clock, leader: v => b = v, market: () => received++, request: () => { } });
    first.setEligible(true);
    second.setEligible(true);
    await clock.advance(120);
    assert.equal(Number(a) + Number(b), 1);
    assert.equal(a, true);
    first.publish(market());
    assert.equal(received, 1);
    second.request();
    assert.equal(requested, 1);
    first.setEligible(false);
    assert.equal(a, false);
    assert.equal(b, true);
    first.stop();
    second.stop();
});
test("tab messages never apply another account's own balances, and lost leaders expire within one interval", async () => {
    const clock = new FakeClock();
    let leader = false, received = 0;
    const p: TabChannel = { onmessage: null, postMessage: () => { }, close: () => { } };
    const tabs = new MarketTabs({ id: "b", scope: "orbit_test", channel: p, clock, leader: v => leader = v, market: () => received++, request: () => { } });
    tabs.setEligible(true);
    p.onmessage!({ data: { scope: "other_player", from: "a", type: "market", market: market() } } as MessageEvent);
    assert.equal(received, 0);
    p.onmessage!({ data: { scope: "orbit_test", from: "a", type: "presence", eligible: true } } as MessageEvent);
    await clock.advance(120);
    assert.equal(leader, false);
    await clock.advance(3000);
    assert.equal(leader, true);
    tabs.stop();
});
test("in-place market updates use me, preserve rank, ignore stale and duplicate versions", () => {
    const first = snapshot(), next = applyMarket(first, market());
    assert.equal(next.snapshot.player.cash, "4900");
    assert.equal(next.snapshot.holdings[0].coins, "1200000");
    assert.equal(next.snapshot.tickers[0].price_e8, "28000");
    assert.equal(next.snapshot.player.rank, "1");
    assert.equal(applyMarket(next, market("1")), next);
    assert.equal(applyMarket(next, { ...market(), pools: [{ ticker_id: "1", cash: "999", coins: "1" }] }), next);
    assert.equal(acceptSnapshot(next, first), next);
    const ticks = market().ticks!;
    const points = appendTicks(chart().points, [...ticks, ...ticks], "1", 60, Date.parse(market().server_time!));
    assert.deepEqual(points.map(p => p.version), ["1", "2"]);
});
test("mocked store makes no snapshot or ticks refetch after market changes; truncated refills one visible chart", async () => {
    const calls: string[] = [];
    let version = "1";
    const store = new MarketStore(() => { }, { snapshot: async () => { calls.push("snapshot"); return snapshot(); }, market: async () => { calls.push("market"); return market(version); }, chart: async () => { calls.push("chart"); return chart(version); } }, () => 0);
    await store.snapshot();
    const stop = store.watch("1", 60);
    await flush();
    assert.deepEqual(calls, ["snapshot", "chart"]);
    version = "2";
    await store.receive(await store.poll(new AbortController().signal));
    assert.deepEqual(calls, ["snapshot", "chart", "market"]);
    assert.equal(store.charts["1:60"].at(-1)?.version, "2");
    await store.receive(market("1"));
    assert.equal(store.data!.snapshot.version, "2");
    version = "3";
    await store.receive({ ...market("3"), ticks_truncated: true, ticks: [] });
    await flush();
    assert.deepEqual(calls, ["snapshot", "chart", "market", "chart"]);
    stop();
    store.stop();
});
test("rank snapshots are limited to three minutes and season change reloads snapshot once", async () => {
    let now = 0, count = 0;
    const store = new MarketStore(() => { }, { snapshot: async () => { count++; return snapshot(); }, market: async () => market(), chart: async () => chart() }, () => now);
    await store.snapshot();
    now = 179999;
    await store.rankIfDue();
    assert.equal(count, 1);
    now = 180000;
    await Promise.all([store.rankIfDue(), store.rankIfDue()]);
    assert.equal(count, 2);
    await store.receive({ ...market(), season: { id: "2", status: "open" } });
    assert.equal(count, 3);
    store.stop();
});
test("catch-up marker persists once per season/step and survives blocked storage", () => {
    const values = new Map<string, string>(), storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } };
    assert.equal(new CatchupSeen(storage).take("1", "20"), true);
    assert.equal(new CatchupSeen(storage).take("1", "20"), false);
    assert.equal(new CatchupSeen(storage).take("1", "19"), false);
    assert.equal(new CatchupSeen(storage).take("2", "20"), true);
    const blocked = new CatchupSeen({ getItem: () => { throw Error("blocked"); }, setItem: () => { throw Error("blocked"); } });
    assert.equal(blocked.take("1", "20"), true);
    assert.equal(blocked.take("1", "20"), false);
});
test("straight lines connect recorded points with one dashed catch-up segment; reduced motion schedules no frames", () => {
    const points = [{ at, atoms: "100", scale: 4, x: 0, y: 70, version: "1" }, { at, atoms: "103", scale: 4, x: 160, y: 10, version: "2", catchup: true }];
    const path = pricePaths(points);
    assert.equal(path.dashed, "M0,70L160,10");
    assert.equal(pricePaths(points.map(p => ({ ...p, catchup: false }))).solid, "M0,70L160,10H320");
    assert.equal(points.length, 2);
    let frames = 0;
    const driver = { request: () => ++frames, cancel: () => { } };
    tweenLatest(points.slice(0, 1), [{ ...points[1], catchup: false }], true, driver, p => assert.equal(p[0].atoms, "103"));
    assert.equal(frames, 0);
    tweenLatest(points.slice(0, 1), [{ ...points[1], catchup: false }], false, driver, () => { });
    assert.equal(frames, 1);
    frames = 0;
    tweenLatest(points, [{ ...points[0], y: 20 }, { ...points[1], catchup: false, version: "3" }], false, driver, () => {});
    assert.equal(frames, 0, "axis rescaling snaps rather than tweening misleading geometry");
});
test("local trade previews use exact BigInt minOut and SLIPPAGE re-quotes once without another trade", async () => {
    const intent = { tickerId: "1", side: "buy" as const, amount: "100" }, quote = localQuote(snapshot().snapshot, intent);
    assert.equal(quote.ok, true);
    const huge = { ...quote, coins: "9007199254740993123" };
    assert.equal(quotedIntent(intent, huge, "1").minOut, (9007199254740993123n * 98n / 100n).toString());
    let trades = 0, quotes = 0;
    const result = await submitPreviewTrade({ trade: async () => { trades++; throw new WireError("SLIPPAGE"); }, quote: async () => { quotes++; return quote; } }, intent, quote, "1");
    assert.equal(result.kind, "moved");
    assert.equal(trades, 1);
    assert.equal(quotes, 1);
    await assert.rejects(() => submitPreviewTrade({ trade: async () => { throw new WireError("ACCOUNT_SUSPENDED"); }, quote: async () => { quotes++; return quote; } }, intent, quote, "1"), e => e instanceof WireError && e.code === "ACCOUNT_SUSPENDED");
    assert.equal(quotes, 1);
});
test("optional market metadata degrades while malformed finances and chart ordering fail closed", () => {
    assert.equal(validateMarket(market()).poll_ms, 15000);
    assert.equal(validateMarket({ ...market(), poll_ms: 1 }).poll_ms, 60000);
    assert.equal(validateMarket({ ...market(), poll_ms: 20000 }).poll_ms, 20000);
    assert.equal(validateMarket({ ...market(), poll_ms: 120001 }).poll_ms, 60000);
    const catchup = (bps: number) => ({ ...market(), catchup: { step_no: "1", moves: [{ ticker_id: "1", bps }] } });
    for (const bps of [450, -3000, 6500, 25000]) assert.doesNotThrow(() => validateMarket(catchup(bps)));
    for (const bps of [-10000, 1.5]) assert.equal(validateMarket(catchup(bps)).catchup, undefined);
    assert.throws(() => validateMarket({ ...market(), pools: [{ ticker_id: "1", cash: "1", coins: "0" }] }));
    assert.equal(validateChart(chart()).points.length, 1);
    assert.throws(() => validateChart({ ...chart(), points: [...chart().points, ...chart().points] }));
});
test("rank snapshot cannot skip unseen chart ticks by advancing the poll cursor", async () => {
    const queries: string[] = [];
    let reads = 0;
    const store = new MarketStore(() => { }, { snapshot: async () => { const s = snapshot(); if (reads++)
            s.snapshot.version = "2"; return s; }, market: async (since) => { queries.push(since); return market(); }, chart: async () => chart() });
    await store.snapshot();
    const unwatch = store.watch("1", 60);
    await flush();
    await store.snapshot();
    assert.equal(store.data!.snapshot.version, "2");
    await store.receive(await store.poll(new AbortController().signal));
    assert.deepEqual(queries, ["1"]);
    assert.equal(store.charts["1:60"].at(-1)?.version, "2");
    unwatch();
    store.stop();
});
test("stale chart responses retry once and cannot overwrite a newer market", async () => {
    let resolve!: (c: WireChart) => void, calls = 0;
    const store = new MarketStore(() => { }, { snapshot: async () => snapshot(), market: async () => market(), chart: async () => { calls++; if (calls === 1)
            return new Promise(r => resolve = r); return { ...chart("2"), points: [{ t: market().server_time!, version: "2", price_e8: "28000" }], to: market().server_time! }; } });
    await store.snapshot();
    const unwatch = store.watch("1", 60);
    await store.receive(market());
    resolve(chart());
    await flush();
    assert.equal(calls, 2);
    assert.equal(store.charts["1:60"].at(-1)?.price_e8, "28000");
    unwatch();
    store.stop();
});
test("a newer chart watermark rejects older market/snapshot responses without skipping the poll cursor", async () => {
    const queries: string[] = [];
    let next = "2";
    const store = new MarketStore(() => { }, { snapshot: async () => snapshot(), market: async (since) => { queries.push(since); return market(next); }, chart: async () => chart("3") });
    await store.snapshot();
    const unwatch = store.watch("1", 60);
    await flush();
    assert.equal(await store.receive(await store.poll(new AbortController().signal)), false);
    assert.equal(store.data!.snapshot.version, "1");
    await store.snapshot();
    next = "3";
    await store.receive(await store.poll(new AbortController().signal));
    assert.deepEqual(queries, ["1", "1"]);
    assert.equal(store.data!.snapshot.version, "3");
    unwatch();
    store.stop();
});
test("returning followers request their missing delta through the leader, not a snapshot", async () => {
    const queries: string[] = [];
    const api = { snapshot: async () => snapshot(), market: async (since: string) => { queries.push(since); return market("2"); }, chart: async () => chart() };
    const leader = new MarketStore(() => { }, api), follower = new MarketStore(() => { }, api);
    await leader.snapshot();
    await follower.snapshot();
    const unwatch = follower.watch("1", 60);
    await flush();
    await leader.receive(market());
    assert.equal(await follower.receive({ version: "2", changed: false, season: { id: "1", status: "open" }, poll_ms: 15000, server_time: market().server_time }), false);
    assert.equal(follower.data!.snapshot.version, "1");
    const replay = await leader.poll(new AbortController().signal, follower.cursor());
    await follower.receive(replay);
    assert.deepEqual(queries, ["1"]);
    assert.equal(follower.data!.snapshot.player.cash, "4900");
    assert.equal(follower.charts["1:60"].at(-1)?.version, "2");
    unwatch();
    leader.stop();
    follower.stop();
});
test("burst histories stay bucket-bounded while preserving real catch-up observations", () => {
    const now = Date.parse(at), ticks = Array.from({ length: 10000 }, (_, i) => ({ version: String(i + 1), ticker_id: "1", cash: String(10000 + i), coins: "100000000", at: new Date(now - 2000000 + i * 200).toISOString(), catchup: i === 5000 }));
    const points = appendTicks([], ticks, "1", 60, now);
    assert.ok(points.length < 245);
    assert.equal(points.at(-1)?.version, "10000");
    assert.ok(points.some(p => p.version === "5001" && p.catchup));
    for (const p of points)
        assert.equal(p.t, ticks[Number(p.version) - 1].at);
});
test("reload fetches a snapshot that starts after the call, for cash changes the market version does not show", async () => {
    let reads = 0, release!: () => void;
    const gate = new Promise<void>(r => release = r);
    const store = new MarketStore(() => { }, { snapshot: async () => {
            const n = ++reads, s = snapshot();
            if (n === 1)
                await gate;
            // A comeback claim between the two reads adds cash at the same market version.
            if (n === 2)
                s.snapshot.player.cash = s.snapshot.player.net_worth = "6000";
            return s;
        }, market: async () => market(), chart: async () => chart() });
    const first = store.snapshot();
    const reloaded = store.reload();
    release();
    await first;
    assert.equal((await reloaded).snapshot.player.cash, "6000");
    assert.equal(reads, 2);
    assert.equal(store.data!.snapshot.version, "1");
    store.stop();
});
test("big-move flags come from every poll, including unchanged and unappliable ones, newest server time first", async () => {
    let notified = 0, local = 0;
    const store = new MarketStore(() => { notified++; }, { snapshot: async () => snapshot(), market: async () => market(), chart: async () => chart() }, () => local);
    await store.snapshot();
    const warning = { ticker_id: "1", phase: "warning" as const, until: "2026-10-28T20:05:00Z" };
    const active = { ticker_id: "1", phase: "active" as const, until: "2026-10-28T20:20:00Z" };
    // This device's clock runs 30 seconds behind the server's.
    const unchanged = (time: string, events?: WireMarket["events"], version = "1"): WireMarket => {
        local = Date.parse(time) - 30000;
        return { version, changed: false, season: { id: "1", status: "open" }, server_time: time, events };
    };
    // Prices did not change: the poll is applied and its flags are kept, with the server clock offset.
    notified = 0;
    assert.equal(await store.receive(unchanged("2026-10-28T20:00:30Z", [warning])), true);
    assert.deepEqual(store.events.items, [warning]);
    assert.equal(store.events.offset, 30000);
    assert.ok(notified > 0);
    // An unchanged answer ahead of this tab's snapshot is not applied, but its flags still are.
    notified = 0;
    assert.equal(await store.receive(unchanged("2026-10-28T20:05:10Z", [active], "5")), false);
    assert.deepEqual(store.events.items, [active]);
    assert.equal(notified, 1);
    assert.equal(store.data!.snapshot.version, "1");
    // An older answer (by server time) arriving late cannot bring back the warning.
    await store.receive(unchanged("2026-10-28T20:04:00Z", [warning]));
    assert.deepEqual(store.events.items, [active]);
    // Same flags again: no re-render. The path live-session uses for answers it does not apply notes flags only.
    notified = 0;
    store.noteEvents(unchanged("2026-10-28T20:05:40Z", [active], "5"));
    assert.equal(notified, 0);
    store.noteEvents(unchanged("2026-10-28T20:20:05Z", undefined, "9"));
    assert.deepEqual(store.events.items, []);
    assert.equal(notified, 1);
    assert.equal(store.data!.snapshot.version, "1");
    // A changed poll whose prices are stale (an older version) is rejected, but its flags are current.
    assert.equal(await store.receive({ ...market("0"), server_time: "2026-10-28T20:21:00Z", events: [warning] }), false);
    assert.deepEqual(store.events.items, [warning]);
    assert.equal(store.data!.snapshot.player.cash, "5000");
    store.stop();
});
