"use client";
// Owner and moderator panels. Every button calls /api/operator/<operation>; the database decides what each role may
// see or change (docs/STAFF_PANELS.md). Data is hidden while the tab is in the background and re-read on return.
import { useCallback, useEffect, useRef, useState } from "react";
import { formatAmount } from "@/lib/format";
import { OperatorWorkspace, type OperatorSnapshot } from "./operator-workspace";

export type StaffRole = "owner" | "moderator";
type Online = { username: string; lastSeen: string };
type Banner = { id: string; message: string; style: string } | null;
export type Overview = {
  role: StaffRole; observedAt: string; onlineNow: number; online: Online[]; players: number;
  tradesToday: number; tradingPaused: boolean; seasonEndsAt: string | null; banner: Banner;
};
type Trade = { at: string; username: string; symbol: string; side: string; cash: string; coins: string; receipt: string };
type Coin = { symbol: string; name: string; startPrice: string; price: string; paused: boolean;
  glide: { targetPrice: string; glideUntil: string; holdUntil: string; oneTime?: boolean } | null };
type Call = (operation: string, body?: Record<string, unknown>) => Promise<{ ok: boolean; status: number; data: any }>;

const xt = (atoms: string, scale = 2) => formatAmount({ atoms, scale, unit: "" });
const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
};
const failure = (status: number, data: any) =>
  status === 409 ? "Enter your authenticator code first." :
  status === 400 ? `Not accepted: ${String(data?.error?.code ?? "check the fields").toLowerCase().replace(/_/g, " ")}.` :
  status === 403 ? "Your session ended. Sign in again." : "XTAL could not be reached. Nothing was changed.";

export function StaffPanel({ initial, call, players, onLocked }: {
  initial: Overview; call: Call; players: React.ReactNode; onLocked: () => void;
}) {
  const role = initial.role;
  const tabs = role === "owner"
    ? (["Overview", "Live trades", "Banner", "Pop-ups", "Market", "Players"] as const)
    : (["Overview", "Trades", "Banner"] as const);
  const [tab, setTab] = useState<string>("Overview");
  const [overview, setOverview] = useState<Overview>(initial);
  const [hidden, setHidden] = useState(false);
  const [message, setMessage] = useState("");

  const run = useCallback(async (operation: string, body: Record<string, unknown> = {}) => {
    const r = await call(operation, body);
    if (r.status === 403) onLocked();
    return r;
  }, [call, onLocked]);
  const refreshOverview = useCallback(async () => {
    const r = await run("overview");
    if (r.ok) setOverview(r.data.result as Overview);
  }, [run]);

  useEffect(() => {
    const visibility = () => {
      setHidden(document.hidden);
      if (!document.hidden) void refreshOverview();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, [refreshOverview]);

  return (
    <main className="operator-shell staff-panel">
      <header className="operator-header">
        <div>
          <p className="operator-eyebrow">XTAL · {role === "owner" ? "OWNER" : "MODERATOR"}</p>
          <h1>{role === "owner" ? "Operations" : "Moderation"}</h1>
          <p>{role === "owner" ? "Everything you can see and change. Every action is logged." : "Banner and read-only totals. Every action is logged."}</p>
        </div>
        <button type="button" className="staff-signout" onClick={() => void run("sign-out").then(onLocked)}>Sign out</button>
      </header>
      <nav className="staff-tabs" aria-label="Panel sections">
        {tabs.map((t) => (
          <button key={t} type="button" aria-current={tab === t ? "page" : undefined} onClick={() => { setTab(t); setMessage(""); }}>{t}</button>
        ))}
      </nav>
      <p className="staff-status" role="status" aria-live="polite">{message}</p>
      {hidden ? (
        <p className="operator-empty">Hidden while this tab is in the background.</p>
      ) : tab === "Overview" ? (
        <OverviewTab overview={overview} refresh={refreshOverview} />
      ) : tab === "Live trades" || tab === "Trades" ? (
        <TradesTab run={run} role={role} />
      ) : tab === "Banner" ? (
        <BannerTab run={run} banner={overview.banner} done={(m) => { setMessage(m); void refreshOverview(); }} />
      ) : tab === "Pop-ups" ? (
        <NoticeTab run={run} done={setMessage} />
      ) : tab === "Market" ? (
        <MarketTab run={run} done={setMessage} />
      ) : (
        players
      )}
    </main>
  );
}

function OverviewTab({ overview, refresh }: { overview: Overview; refresh: () => Promise<void> }) {
  const cards: [string, string][] = [
    ["Online now", String(overview.onlineNow)],
    ["Players this season", String(overview.players)],
    ["Trades today", String(overview.tradesToday)],
    ["Trading", overview.tradingPaused ? "Paused" : "Open"],
  ];
  return (
    <section className="operator-section" aria-labelledby="staff-overview-title">
      <div className="operator-section-title">
        <div><p className="operator-eyebrow">NOW</p><h2 id="staff-overview-title">Overview</h2></div>
        <button type="button" onClick={() => void refresh()}>Refresh</button>
      </div>
      <dl className="operator-status-grid">
        {cards.map(([k, v]) => <div key={k} className="operator-card"><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <h3>On XTAL in the last 5 minutes</h3>
      {overview.online.length ? (
        <ul className="staff-list">{overview.online.map((o) => <li key={o.username}><strong>{o.username}</strong> <span>{ago(o.lastSeen)}</span></li>)}</ul>
      ) : <p className="operator-empty">Nobody right now.</p>}
      <h3>Banner</h3>
      <p>{overview.banner ? overview.banner.message : "No banner is showing."}</p>
    </section>
  );
}

function TradesTab({ run, role }: { run: (op: string, b?: Record<string, unknown>) => Promise<{ ok: boolean; status: number; data: any }>; role: StaffRole }) {
  const [trades, setTrades] = useState<Trade[] | null>(null);
  const [live, setLive] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const r = await run("trades", { limit: 50 });
    if (r.ok) { setTrades(r.data.result.trades as Trade[]); setError(""); } else setError(failure(r.status, r.data));
  }, [run]);
  useEffect(() => {
    void load();
    if (!live) return;
    const t = setInterval(() => { if (!document.hidden) void load(); }, 10_000);
    return () => clearInterval(t);
  }, [load, live]);
  return (
    <section className="operator-section" aria-labelledby="staff-trades-title">
      <div className="operator-section-title">
        <div><p className="operator-eyebrow">{role === "owner" ? "REAL TIME" : "5 MINUTES LATE"}</p><h2 id="staff-trades-title">Trades</h2></div>
        <label className="staff-toggle"><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> Update every 10 seconds</label>
      </div>
      {role === "moderator" && <p>Trades show here five minutes after they happen.</p>}
      {error && <p role="alert">{error}</p>}
      {trades === null ? <p className="operator-empty">Loading…</p> : trades.length === 0 ? <p className="operator-empty">No trades yet.</p> : (
        <div className="operator-table-wrap"><table className="operator-table">
          <caption className="operator-sr-only">Most recent trades, newest first</caption>
          <thead><tr><th scope="col">Time</th><th scope="col">Player</th><th scope="col">Coin</th><th scope="col">Side</th><th scope="col">XT</th><th scope="col">Coins</th></tr></thead>
          <tbody>{trades.map((t) => (
            <tr key={t.receipt}><td><time dateTime={t.at}>{new Date(t.at).toLocaleTimeString()}</time></td><th scope="row">{t.username}</th>
              <td>{t.symbol}</td><td>{t.side === "buy" ? "Buy" : "Sell"}</td><td>{xt(t.cash)}</td><td>{xt(t.coins, 6)}</td></tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
  );
}

function BannerTab({ run, banner, done }: { run: (op: string, b?: Record<string, unknown>) => Promise<{ ok: boolean; status: number; data: any }>; banner: Banner; done: (m: string) => void }) {
  const [text, setText] = useState("");
  const [style, setStyle] = useState("info");
  const [hours, setHours] = useState("");
  const [busy, setBusy] = useState(false);
  async function post(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await run("banner", { message: text.trim(), style, hours: hours ? Number(hours) : null });
    setBusy(false);
    if (r.ok) { setText(""); done("Banner posted. Players see it within a minute."); } else done(failure(r.status, r.data));
  }
  async function clear() {
    setBusy(true);
    const r = await run("banner-clear");
    setBusy(false);
    done(r.ok ? "Banner cleared." : failure(r.status, r.data));
  }
  return (
    <section className="operator-section" aria-labelledby="staff-banner-title">
      <p className="operator-eyebrow">EVERYONE SEES THIS</p><h2 id="staff-banner-title">Banner</h2>
      <p>Now showing: {banner ? <strong>{banner.message}</strong> : "nothing"}</p>
      <form className="staff-form" onSubmit={post}>
        <label>Message<textarea value={text} maxLength={200} required onChange={(e) => setText(e.target.value)} /></label>
        <span className="staff-hint">{text.length}/200. Plain text only. Never ask players for passwords or codes.</span>
        <label>Look<select value={style} onChange={(e) => setStyle(e.target.value)}><option value="info">Normal</option><option value="warning">Warning</option><option value="success">Good news</option></select></label>
        <label>Show for<select value={hours} onChange={(e) => setHours(e.target.value)}><option value="">Until cleared</option><option value="1">1 hour</option><option value="6">6 hours</option><option value="24">1 day</option><option value="72">3 days</option></select></label>
        <div className="staff-actions"><button className="button" disabled={busy || !text.trim()}>Post banner</button>
          <button type="button" className="button secondary-button" disabled={busy || !banner} onClick={() => void clear()}>Clear banner</button></div>
      </form>
    </section>
  );
}

function NoticeTab({ run, done }: { run: (op: string, b?: Record<string, unknown>) => Promise<{ ok: boolean; status: number; data: any }>; done: (m: string) => void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [who, setWho] = useState("");
  const [busy, setBusy] = useState(false);
  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await run("notify", { title: title.trim(), body: body.trim(), username: who.trim().replace(/^@/, "").toLowerCase() || null });
    setBusy(false);
    if (r.ok) { setTitle(""); setBody(""); done(`Pop-up sent to ${r.data.result.to}.`); } else done(failure(r.status, r.data));
  }
  return (
    <section className="operator-section" aria-labelledby="staff-notice-title">
      <p className="operator-eyebrow">POPS UP ONCE</p><h2 id="staff-notice-title">Pop-up notification</h2>
      <form className="staff-form" onSubmit={send}>
        <label>Title<input value={title} maxLength={80} required onChange={(e) => setTitle(e.target.value)} /></label>
        <label>Message<textarea value={body} maxLength={280} required onChange={(e) => setBody(e.target.value)} /></label>
        <label>To one player (leave empty for everyone)<input value={who} maxLength={21} placeholder="username" onChange={(e) => setWho(e.target.value)} /></label>
        <div className="staff-actions"><button className="button" disabled={busy || !title.trim() || !body.trim()}>{who.trim() ? `Send to @${who.trim().replace(/^@/, "")}` : "Send to everyone"}</button></div>
      </form>
    </section>
  );
}

function MarketTab({ run, done }: { run: (op: string, b?: Record<string, unknown>) => Promise<{ ok: boolean; status: number; data: any }>; done: (m: string) => void }) {
  const [market, setMarket] = useState<{ coins: Coin[]; tradingPaused: boolean } | null>(null);
  const [symbol, setSymbol] = useState("");
  const [target, setTarget] = useState("");
  const [glide, setGlide] = useState("24");
  const [hold, setHold] = useState("24");
  const [announce, setAnnounce] = useState(true);
  const [note, setNote] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const loaded = useRef(false);
  const load = useCallback(async () => {
    const r = await run("market");
    if (r.ok) setMarket(r.data.result);
  }, [run]);
  useEffect(() => { if (!loaded.current) { loaded.current = true; void load(); } }, [load]);
  const coin = market?.coins.find((c) => c.symbol === symbol);
  useEffect(() => {
    if (!coin) return;
    setTarget((Number(coin.startPrice) / 100).toFixed(2));
    setNote(`${coin.symbol} is returning to its normal price over the next ${glide} hours.`);
  }, [coin?.symbol]); // eslint-disable-line react-hooks/exhaustive-deps

  // Market actions need an authenticator code entered in the last five minutes.
  async function withCode(operation: string, body: Record<string, unknown>, okText: string) {
    if (!/^\d{6}$/.test(code)) { done("Enter the 6-digit code from your authenticator app."); return; }
    setBusy(true);
    const v = await run("reverify", { code });
    setCode("");
    if (!v.ok) { setBusy(false); done(v.status === 400 ? "That code didn't work. Wait for the next one." : failure(v.status, v.data)); return; }
    const r = await run(operation, body);
    setBusy(false);
    done(r.ok ? okText : failure(r.status, r.data));
    void load();
  }
  const cents = Math.round(Number(target) * 100);
  return (
    <section className="operator-section" aria-labelledby="staff-market-title">
      <div className="operator-section-title"><div><p className="operator-eyebrow">COINS</p><h2 id="staff-market-title">Market</h2></div>
        <button type="button" onClick={() => void load()}>Refresh</button></div>
      {!market ? <p className="operator-empty">Loading…</p> : (
        <>
          <div className="operator-table-wrap"><table className="operator-table">
            <caption className="operator-sr-only">Coins against their start price</caption>
            <thead><tr><th scope="col">Coin</th><th scope="col">Price</th><th scope="col">Start</th><th scope="col">vs start</th><th scope="col">Glide</th></tr></thead>
            <tbody>{market.coins.map((c) => {
              const pct = (Number(c.price) / Number(c.startPrice) - 1) * 100;
              return <tr key={c.symbol}><th scope="row">{c.symbol}</th><td>{xt(c.price)}</td><td>{xt(c.startPrice)}</td>
                <td className={pct >= 0 ? "up" : "down"}>{pct >= 0 ? "+" : ""}{pct.toFixed(1)}%</td>
                <td>{c.glide ? `${c.glide.oneTime ? "One-time event " : ""}to ${xt(c.glide.targetPrice)} by ${new Date(c.glide.glideUntil).toLocaleString()}` : "—"}</td></tr>;
            })}</tbody>
          </table></div>
          <label className="staff-code">Authenticator code (needed for the actions below)<input inputMode="numeric" autoComplete="one-time-code" value={code} maxLength={6} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></label>
          <form className="staff-form" onSubmit={(e) => { e.preventDefault(); if (!coin || !(cents > 0)) return;
            void withCode("glide", { symbol: coin.symbol, targetPrice: String(cents), glideHours: Number(glide), holdHours: Number(hold), announce: announce ? note.trim() : null },
              `${coin.symbol} will glide to ${target} XT over ${glide} hours.`); }}>
            <h3>Glide a coin back to a price</h3>
            <p className="staff-hint">The engine walks it there with normal small moves, up or down; other coins absorb the difference. No random spikes or crashes for that coin while it glides.</p>
            <label>Coin<select value={symbol} onChange={(e) => setSymbol(e.target.value)} required><option value="">Choose…</option>{market.coins.map((c) => <option key={c.symbol} value={c.symbol}>{c.symbol}</option>)}</select></label>
            <label>Target price (XT)<input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} required /></label>
            <label>Over (hours)<input inputMode="numeric" value={glide} onChange={(e) => setGlide(e.target.value.replace(/\D/g, ""))} required /></label>
            <label>Then hold for (hours)<input inputMode="numeric" value={hold} onChange={(e) => setHold(e.target.value.replace(/\D/g, ""))} required /></label>
            <label className="staff-toggle"><input type="checkbox" checked={announce} onChange={(e) => setAnnounce(e.target.checked)} /> Announce it in the banner</label>
            {announce && <label>Announcement<textarea value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></label>}
            <div className="staff-actions">
              <button className="button" disabled={busy || !coin || coin.glide?.oneTime}>Start glide</button>
              <button type="button" className="button secondary-button" disabled={busy || !coin?.glide}
                onClick={() => coin && void withCode("glide-stop", { symbol: coin.symbol }, `${coin.symbol} adjustment stopped.`)}>Stop glide</button>
            </div>
          </form>
          <div className="staff-form">
            <h3>Trading</h3>
            <p>Trading is <strong>{market.tradingPaused ? "paused" : "open"}</strong>. Pausing shows players the paused screen; resuming refuses while the books don't balance.</p>
            <div className="staff-actions">
              <button type="button" className="button secondary-button" disabled={busy}
                onClick={() => void withCode("trading", { paused: !market.tradingPaused }, market.tradingPaused ? "Trading resumed." : "Trading paused.")}>
                {market.tradingPaused ? "Resume trading" : "Pause trading"}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

export type { OperatorSnapshot };
export { OperatorWorkspace };
