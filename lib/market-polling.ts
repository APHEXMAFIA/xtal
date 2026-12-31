import type { WireMarket } from "./wire";
export type Clock = {
    now: () => number;
    set: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clear: (id: ReturnType<typeof setTimeout>) => void;
};
export const browserClock: Clock = { now: Date.now, set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) };
export const IDLE_MS = 300000;
export const retryDelay = (failures: number) => [5000, 10000, 20000, 60000][Math.min(3, Math.max(0, failures - 1))];
/** One request at a time. Timer is scheduled after completion, using the server cadence. */
export class MarketPolling {
    private timer?: ReturnType<typeof setTimeout>;
    private idleTimer?: ReturnType<typeof setTimeout>;
    private request?: AbortController;
    private stopped = false;
    private hidden = false;
    private focused = true;
    private leader = false;
    private lastInput: number;
    private failures = 0;
    private interval = 15000;
    private again = false;
    private startedAt?: number;
    paused = false;
    constructor(private options: {
        clock?: Clock;
        random?: () => number;
        poll: (signal: AbortSignal) => Promise<WireMarket>;
        result: (value: WireMarket) => void;
        error: (error: unknown) => void;
        pause: (paused: boolean) => void;
    }) {
        this.lastInput = this.clock.now();
        this.armIdle();
    }
    private get clock() { return this.options.clock ?? browserClock; }
    private clear() {
        if (this.timer !== undefined)
            this.clock.clear(this.timer);
        this.timer = undefined;
    }
    private armIdle() {
        if (this.idleTimer !== undefined)
            this.clock.clear(this.idleTimer);
        this.idleTimer = this.clock.set(() => {
            this.paused = true;
            this.clear();
            this.request?.abort();
            this.options.pause(true);
        }, Math.max(0, IDLE_MS - (this.clock.now() - this.lastInput)));
    }
    activity() {
        const resume = this.paused;
        this.lastInput = this.clock.now();
        this.paused = false;
        this.armIdle();
        if (resume) {
            this.options.pause(false);
            this.immediate();
        }
    }
    visibility(hidden: boolean) {
        const returned = this.hidden && !hidden;
        this.hidden = hidden;
        if (hidden) {
            this.clear();
            this.request?.abort();
        }
        else if (returned) {
            this.activity();
            this.immediate();
        }
    }
    focus(focused: boolean) {
        this.focused = focused;
        if (!this.request && this.eligible())
            this.schedule();
    }
    setLeader(leader: boolean) {
        if (this.leader === leader)
            return;
        this.leader = leader;
        if (leader)
            this.immediate();
        else {
            this.clear();
            this.request?.abort();
        }
    }
    private eligible() { return !this.stopped && this.leader && !this.hidden && !this.paused; }
    private schedule() {
        this.clear();
        if (!this.eligible())
            return;
        const delay = this.failures ? (this.focused ? retryDelay(this.failures) : Math.max(retryDelay(this.failures), this.interval) * 2) : this.interval * (this.focused ? 1 : 2);
        // The cadence runs from when the last request started, so each price step is picked up once and evenly.
        const elapsed = this.failures || this.startedAt === undefined ? 0 : Math.min(delay / 2, this.clock.now() - this.startedAt);
        this.timer = this.clock.set(() => void this.run(), delay - elapsed + Math.floor((this.options.random ?? Math.random)() * 250));
    }
    immediate() {
        this.clear();
        if (!this.eligible())
            return;
        if (this.request) {
            this.again = true;
            return;
        }
        void this.run();
    }
    private async run() {
        if (!this.eligible() || this.request)
            return;
        if (this.clock.now() - this.lastInput >= IDLE_MS) {
            this.paused = true;
            this.options.pause(true);
            return;
        }
        const request = new AbortController();
        this.request = request;
        this.startedAt = this.clock.now();
        try {
            const result = await this.options.poll(request.signal);
            if (request.signal.aborted || !this.eligible())
                return;
            this.interval = result.poll_ms ?? 15000;
            this.failures = 0;
            this.options.result(result);
        }
        catch (e) {
            if (!request.signal.aborted && this.eligible()) {
                this.failures++;
                this.options.error(e);
            }
        }
        finally {
            if (this.request === request)
                this.request = undefined;
            if (this.again && this.eligible()) {
                this.again = false;
                this.immediate();
            }
            else {
                this.again = false;
                this.schedule();
            }
        }
    }
    stop() {
        this.stopped = true;
        this.clear();
        this.request?.abort();
        if (this.idleTimer !== undefined)
            this.clock.clear(this.idleTimer);
    }
}
export type TabChannel = {
    postMessage: (value: unknown) => void;
    onmessage: ((event: MessageEvent) => any) | null;
    close: () => void;
};
/** BroadcastChannel election with short liveness leases; inactive tabs relinquish immediately. */
export class MarketTabs {
    private peers = new Map<string, {
        at: number;
        eligible: boolean;
    }>();
    private timer?: ReturnType<typeof setTimeout>;
    private settling?: ReturnType<typeof setTimeout>;
    private readyAt = 0;
    private eligible = false;
    private leader = false;
    private stopped = false;
    constructor(private options: {
        id: string;
        scope: string;
        channel: TabChannel | null;
        clock?: Clock;
        leader: (value: boolean) => void;
        market: (value: unknown) => void;
        request: (since?: string) => void;
        cursor?: () => string;
    }) {
        if (options.channel)
            options.channel.onmessage = e => this.receive(e.data);
    }
    private get clock() { return this.options.clock ?? browserClock; }
    private post(type: string, extra: Record<string, unknown> = {}) { this.options.channel?.postMessage({ type, from: this.options.id, scope: this.options.scope, ...extra }); }
    setEligible(value: boolean) {
        if (value && !this.eligible)
            this.readyAt = this.clock.now() + 120;
        this.eligible = value;
        this.post("presence", { eligible: value });
        if (this.timer === undefined)
            this.heartbeat();
        if (this.settling !== undefined)
            this.clock.clear(this.settling);
        if (!value)
            this.elect();
        else
            this.settling = this.clock.set(() => this.elect(), 120);
    }
    private heartbeat() {
        if (this.stopped)
            return;
        this.post("presence", { eligible: this.eligible });
        this.elect();
        this.timer = this.clock.set(() => this.heartbeat(), 1000);
    }
    private elect() {
        if (this.eligible && this.clock.now() < this.readyAt)
            return;
        const candidates = this.eligible ? [this.options.id] : [];
        for (const [id, p] of this.peers)
            if (p.eligible && this.clock.now() - p.at < 3000)
                candidates.push(id);
        const next = this.eligible && candidates.sort()[0] === this.options.id;
        if (next !== this.leader) {
            this.leader = next;
            this.options.leader(next);
        }
    }
    private receive(m: any) {
        if (!m || m.scope !== this.options.scope || m.from === this.options.id || typeof m.from !== "string")
            return;
        if (m.type === "presence") {
            const fresh = !this.peers.has(m.from);
            this.peers.set(m.from, { at: this.clock.now(), eligible: m.eligible === true });
            if (fresh)
                this.post("presence", { eligible: this.eligible });
            this.elect();
        }
        else if (m.type === "bye") {
            this.peers.delete(m.from);
            this.elect();
        }
        else if (m.type === "market" && this.eligible)
            this.options.market(m.market);
        else if (m.type === "request" && this.leader && typeof m.since === "string" && /^\d{1,19}$/.test(m.since))
            this.options.request(m.since);
    }
    publish(market: WireMarket) {
        if (this.leader)
            this.post("market", { market });
    }
    request() {
        if (this.leader)
            this.options.request(this.options.cursor?.());
        else
            this.post("request", { since: this.options.cursor?.() ?? "0" });
    }
    stop() {
        this.stopped = true;
        this.post("bye");
        if (this.timer !== undefined)
            this.clock.clear(this.timer);
        if (this.settling !== undefined)
            this.clock.clear(this.settling);
        this.options.channel?.close();
        this.options.leader(false);
    }
}
