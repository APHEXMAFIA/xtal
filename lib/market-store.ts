import { liveApi } from "./wire-api";
import type { SnapshotResponse, WireMarket, WireChartPoint } from "./wire";
import { acceptSnapshot, acceptChart, applyMarket, appendTicks, chartKey, trimPoints } from "./market-state";
import { NO_EVENTS, sameEvents, type MarketEvents } from "./move-alerts";
type Api = Pick<typeof liveApi, "snapshot" | "market" | "chart">;
export class MarketStore {
    data: SnapshotResponse | null = null;
    estimated = false;
    charts: Record<string, WireChartPoint[]> = {};
    errors: Record<string, string> = {};
    /** Big-move flags from the newest poll. Replaced (new identity) only when they or the clock offset change. */
    events: MarketEvents = NO_EVENTS;
    private eventsAt = -Infinity;
    private watched = new Map<string, number>();
    private requests = new Map<string, AbortController>();
    private snapshotJob: Promise<SnapshotResponse> | null = null;
    private lastRank = 0;
    private marketCursor: string | null = null;
    private chartVersions: Record<string, string> = {};
    private repairVersions: Record<string, string> = {};
    private highestVersion() { return Object.values(this.chartVersions).reduce((v, n) => BigInt(n) > BigInt(v) ? n : v, this.data?.snapshot.version ?? "0"); }
    private stopped = false;
    constructor(private notify: () => void, private api: Api = liveApi, private now: () => number = Date.now, private failure?: (error: unknown) => void, private requestMarket?: () => void) { }
    async snapshot() {
        if (this.snapshotJob)
            return this.snapshotJob;
        const controller = new AbortController();
        this.requests.set("snapshot", controller);
        const job = this.api.snapshot(controller.signal).then(next => {
            if (this.stopped || controller.signal.aborted)
                return next;
            const prior = this.data;
            // Another account's copy is never kept, however new it looks.
            const other = !!prior && prior.snapshot.player?.username !== next.snapshot.player?.username;
            this.data = other ? next : prior && BigInt(next.snapshot.version) < BigInt(this.highestVersion()) ? prior : acceptSnapshot(prior, next);
            this.lastRank = this.now();
            if (this.data === next) {
                if (this.marketCursor === null || prior?.snapshot.season?.id !== next.snapshot.season?.id)
                    this.marketCursor = next.snapshot.version;
                this.estimated = false;
                if (prior?.snapshot.season?.id !== next.snapshot.season?.id) {
                    this.charts = {};
                    this.chartVersions = {};
                    this.repairVersions = {};
                    this.errors = {};
                    for (const [key, c] of this.requests)
                        if (key !== "snapshot")
                            c.abort();
                }
            }
            this.notify();
            return this.data;
        }).finally(() => {
            if (this.snapshotJob === job)
                this.snapshotJob = null;
            this.requests.delete("snapshot");
        });
        this.snapshotJob = job;
        return job;
    }
    /** A snapshot requested after this call (an earlier one still in flight may predate it). For balance changes
     *  that do not move the market version, such as comeback cash, which polls would never report. */
    async reload() {
        await this.snapshotJob?.catch(() => { });
        return this.snapshot();
    }
    cursor() { return this.marketCursor ?? this.data?.snapshot.version ?? "0"; }
    async poll(signal: AbortSignal, requestedSince?: string) {
        if (!this.data)
            await this.snapshot();
        if (signal.aborted)
            throw new Error("Aborted");
        const cursor = this.cursor();
        const since = requestedSince && BigInt(requestedSince) < BigInt(cursor) ? requestedSince : cursor;
        const market = await this.api.market(since, signal);
        return market;
    }
    /** Every poll, changed or not, carries the current big-move flags: keep the newest by server time, even when
     *  its prices are stale or cannot be applied. Returns true when what is shown changes. */
    private takeEvents(market: WireMarket) {
        const local = this.now();
        const serverTime = market.server_time ? Date.parse(market.server_time) : NaN;
        const at = Number.isFinite(serverTime) ? serverTime : local + this.events.offset;
        if (at < this.eventsAt)
            return false;
        this.eventsAt = at;
        const items = market.events ?? [];
        const offset = Number.isFinite(serverTime) ? serverTime - local : this.events.offset;
        // Network delay moves the offset a little on every poll; only a real clock jump is worth a re-render.
        if (sameEvents(this.events.items, items) && Math.abs(offset - this.events.offset) < 5000)
            return false;
        this.events = { items, offset };
        return true;
    }
    /** For answers the caller does not hand to receive() (an unchanged poll ahead of this tab's snapshot). */
    noteEvents(market: WireMarket) {
        if (!this.stopped && this.takeEvents(market))
            this.notify();
    }
    async receive(market: WireMarket) {
        if (this.stopped)
            return false;
        const eventsChanged = this.takeEvents(market);
        if (!this.data || BigInt(market.version) < BigInt(this.highestVersion())) {
            if (eventsChanged)
                this.notify();
            return false;
        }
        const prior = this.data;
        // Unchanged responses carry no pools/me/ticks and cannot repair a follower's gap.
        if (!market.changed && BigInt(market.version) > BigInt(prior.snapshot.version)) {
            if (eventsChanged)
                this.notify();
            return false;
        }
        const seasonChanged = market.season?.id !== prior.snapshot.season?.id || market.season?.status !== prior.snapshot.season?.status;
        if (seasonChanged) {
            await this.snapshot();
            this.reloadCharts();
            return true;
        }
        const next = applyMarket(prior, market);
        this.marketCursor = market.version;
        this.data = next;
        if (market.changed)
            this.estimated = true;
        const now = Date.parse(next.snapshot.server_time);
        for (const key of this.watched.keys()) {
            const [id, minutes] = key.split(":");
            if (market.ticks_truncated) {
                void this.chart(id, Number(minutes), true).catch(() => { });
            }
            else
                this.charts = { ...this.charts, [key]: appendTicks(this.charts[key] ?? [], market.ticks ?? [], id, Number(minutes), now) };
            const ticker = next.snapshot.tickers.find(t => t.id === id);
            const last = this.charts[key]?.at(-1);
            // Recover a missing delta without inventing a historical point or refetching financial snapshots.
            if (!market.ticks_truncated && ticker && last &&
                BigInt(last.price_e8) !== BigInt(ticker.price_e8) && this.repairVersions[key] !== market.version) {
                this.repairVersions[key] = market.version;
                void this.chart(id, Number(minutes), true).catch(() => {});
            }
        }
        this.notify();
        return true;
    }
    async rankIfDue() {
        if (this.now() - this.lastRank >= 180000)
            await this.snapshot();
    }
    watch(id: string, minutes: number) {
        const key = chartKey(id, minutes), count = this.watched.get(key) ?? 0;
        this.watched.set(key, count + 1);
        void this.chart(id, minutes, count === 0).catch(() => { });
        return () => {
            const count = (this.watched.get(key) ?? 1) - 1;
            if (count > 0)
                this.watched.set(key, count);
            else {
                this.watched.delete(key);
                this.requests.get(key)?.abort();
                this.requests.delete(key);
            }
        };
    }
    private reloadCharts() {
        for (const key of this.watched.keys()) {
            const [id, minutes] = key.split(":");
            void this.chart(id, Number(minutes), true).catch(() => { });
        }
    }
    async chart(id: string, minutes: number, force = false) {
        const key = chartKey(id, minutes);
        if (this.requests.has(key) || (!force && this.charts[key]?.length))
            return;
        const controller = new AbortController();
        this.requests.set(key, controller);
        const season = this.data?.snapshot.season?.id;
        try {
            let response = await this.api.chart(id, minutes, controller.signal);
            if (!acceptChart(this.highestVersion(), response))
                response = await this.api.chart(id, minutes, controller.signal);
            if (controller.signal.aborted || this.stopped || season !== this.data?.snapshot.season?.id)
                return;
            // Fast ticks can advance market_state.version during the retry; keep the response
            // without regressing the watermark and merge any newer points already in memory.
            if (this.charts[key]?.length && !acceptChart(this.chartVersions[key] ?? "0", response))
                return;
            if (!this.chartVersions[key] || BigInt(response.market_version) > BigInt(this.chartVersions[key]))
                this.chartVersions[key] = response.market_version;
            const newer = (this.charts[key] ?? []).filter(p => BigInt(p.version) > BigInt(response.market_version));
            // Preserve catch-up flags already received through /market when a range reload overlaps them.
            const flags = new Set((this.charts[key] ?? []).filter(p => p.catchup).map(p => p.version));
            this.charts = { ...this.charts, [key]: trimPoints([...response.points.map(p => ({ ...p, catchup: p.catchup === true || flags.has(p.version) })), ...newer], minutes, Date.parse(this.data?.snapshot.server_time ?? response.to)) };
            this.errors = { ...this.errors, [key]: "" };
            this.notify();
            if (this.data) {
                const snapshotTime = Date.parse(this.data.snapshot.server_time);
                const chartFrom = Date.parse(response.from);
                const firstTime = Date.parse(response.points[0]?.t ?? "");
                // The chart may be generated after the snapshot at the same version.
                // Its held-price anchor then starts after the snapshot's range boundary.
                // Ask the existing leader for a fresh server time instead of waiting
                // for the regular cadence or inventing an earlier reference.
                const newerWindow = Number.isFinite(firstTime) && firstTime === chartFrom &&
                    chartFrom > snapshotTime - minutes * 60000;
                if (BigInt(response.market_version) > BigInt(this.data.snapshot.version) || newerWindow)
                    this.requestMarket?.();
            }
        }
        catch (e) {
            if (!controller.signal.aborted && !this.stopped) {
                this.errors = { ...this.errors, [key]: "Price history unavailable" };
                this.notify();
                if (e && typeof e === "object" && "code" in e && e.code === "SESSION_EXPIRED")
                    this.failure?.(e);
            }
            throw e;
        }
        finally {
            if (this.requests.get(key) === controller)
                this.requests.delete(key);
        }
    }
    stop() {
        this.stopped = true;
        for (const c of this.requests.values())
            c.abort();
        this.requests.clear();
    }
}
