"use client";

import { useMemo, useState } from "react";
import { formatAmount } from "@/lib/format";
import { confirmationReady, reviewRequest, type OperatorActionName, type OperatorReview } from "@/lib/operator-actions";

/**
 * Presentation only. The server checks the operator again before any change,
 * and a review response is not applied until the operator confirms it.
 */
export type OperatorPlayer = {
  username: string;
  status: string;
  cash: string | null;
  netWorth: string | null;
  rank: string | null;
  seasonReturn: string | null;
  queue: string;
  holdings: readonly { ticker: string; quantity: string; value: string | null }[];
  trades: readonly { receipt: string; ticker: string; side: string; time: string }[];
};
export type OperatorAlert = { id: string; kind: string; createdAt: string; open: boolean; detail: string };
export type OperatorSnapshot = {
  observedAt: string;
  players: readonly OperatorPlayer[];
  engine: string;
  trading: string;
  admission: string;
  jobs: string;
  invariants: string;
  backup: string;
  alerts: readonly OperatorAlert[];
  invites: { unused: string; revoked: string; used: string };
  announcement?: { message: string; style: string; expiresAt: string | null } | null;
};
export type OperatorPending = {
  operationId: string;
  action: string;
  reason: string;
  payload: Record<string, string | number>;
  preview: Record<string, string | string[]>;
  expiresAt: string;
};

const CASH_KEYS = new Set(["amount", "from_cash", "to_cash", "from_cash_after", "to_cash_after"]);
const LABELS: Record<string, string> = {
  trading: "Trading after confirmation", username: "Player", status: "Status", code_hint: "Invite",
  count: "Invites", batch: "Batch", id: "Alert", kind: "Kind", detail: "Summary", from: "From", to: "To",
  amount: "Amount", from_cash: "From cash now", to_cash: "To cash now", from_cash_after: "From cash after",
  to_cash_after: "To cash after", checks: "Accounting checks", message: "Message", style: "Style",
  expires_at: "Expiry",
};

function showValue(key: string, value: string | string[]): string {
  if (Array.isArray(value)) return value.join(", ");
  if (CASH_KEYS.has(key) && /^-?\d+$/.test(value)) return `${formatAmount({ atoms: value, scale: 2, unit: "" })} XT`;
  return value;
}

export function OperatorWorkspace({
  snapshot, pending, notice, codes, busy, onReview, onConfirm, onDismiss,
}: {
  snapshot: OperatorSnapshot;
  pending: OperatorPending | null;
  notice: string;
  codes: readonly string[];
  busy: boolean;
  onReview: (request: OperatorReview) => void;
  onConfirm: (pending: OperatorPending) => void;
  onDismiss: () => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [tradingReason, setTradingReason] = useState("");
  const [playerReason, setPlayerReason] = useState("");
  const [fromPlayer, setFromPlayer] = useState("");
  const [toPlayer, setToPlayer] = useState("");
  const [amount, setAmount] = useState("");
  const [adjustReason, setAdjustReason] = useState("");
  const [batch, setBatch] = useState("");
  const [count, setCount] = useState("1");
  const [inviteReason, setInviteReason] = useState("");
  const [code, setCode] = useState("");
  const [revokeReason, setRevokeReason] = useState("");
  const [alertReason, setAlertReason] = useState("");
  const [bannerMessage, setBannerMessage] = useState("");
  const [bannerStyle, setBannerStyle] = useState("info");
  const [bannerExpiry, setBannerExpiry] = useState("");
  const [bannerReason, setBannerReason] = useState("");
  const statuses = useMemo(() => [...new Set(snapshot.players.map((p) => p.status))].sort(), [snapshot.players]);
  const players = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return snapshot.players.filter((p) => (!term || p.username.toLocaleLowerCase().includes(term)) && (!status || p.status === status));
  }, [query, status, snapshot.players]);
  const player = players.find((item) => item.username === selected);
  const system = [
    ["Trading", snapshot.trading], ["Market engine", snapshot.engine],
    ["Admission", snapshot.admission], ["Scheduled jobs", snapshot.jobs],
    ["Accounting checks", snapshot.invariants], ["Backup", snapshot.backup],
  ];
  function review(action: OperatorActionName, fields: Record<string, string>, reason: string) {
    const request = reviewRequest(action, fields, reason);
    if (!request) {
      setFormError("Add a reason of at least 3 characters and check the values.");
      return;
    }
    setFormError("");
    onReview(request);
  }
  return (
    <main className="operator-shell">
      <header className="operator-header">
        <div><p className="operator-eyebrow">XTAL · OPERATOR</p><h1>Operations</h1>
          <p>Fake-money controls for the owner. Every change asks for a reason, then a second confirmation.</p></div>
        <span className="operator-status">Confirmation required</span>
      </header>
      <p className="operator-time">Data observed: <time dateTime={snapshot.observedAt}>{snapshot.observedAt}</time></p>
      {notice ? <p role="status" aria-live="polite">{notice}</p> : null}
      {codes.length ? <section className="operator-section" aria-labelledby="operator-codes-title"><h2 id="operator-codes-title">New invite codes</h2><p>Copy these before you leave this page. They are not stored in the browser.</p><ul>{codes.map((item) => <li key={item}>{item}</li>)}</ul></section> : null}
      <section className="operator-section" aria-labelledby="operator-system-title">
        <div className="operator-section-title"><div><p className="operator-eyebrow">OVERVIEW</p><h2 id="operator-system-title">System status</h2></div></div>
        <dl className="operator-status-grid">{system.map(([label, value]) => <div key={label} className="operator-card"><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        <div className="operator-controls">
          <label className="operator-search">Reason for a trading change<textarea value={tradingReason} onChange={(event) => setTradingReason(event.target.value)} maxLength={200} rows={2} /></label>
          <button type="button" disabled={busy || pending !== null} onClick={() => review("pause_trading", {}, tradingReason)}>Review pause</button>
          <button type="button" disabled={busy || pending !== null} onClick={() => review("resume_trading", {}, tradingReason)}>Review resume</button>
          <p>Resume is refused while the accounting checks are not clear. Pausing only stops new trades.</p>
        </div>
      </section>
      <section className="operator-section" aria-labelledby="operator-banner-title">
        <p className="operator-eyebrow">PLAYERS</p><h2 id="operator-banner-title">Announcement</h2>
        <p>Players see this at the top of the app until it expires or you clear it. They can hide it on their own device. Leave expiry empty to keep it up. A time must be at least 20 minutes from now and within 90 days.</p>
        {snapshot.announcement ? <p>Showing now: {snapshot.announcement.style} · {snapshot.announcement.message}{snapshot.announcement.expiresAt ? ` · until ${snapshot.announcement.expiresAt}` : ""}</p> : <p>No announcement is showing.</p>}
        <div className="operator-controls">
          <label className="operator-search">Message<textarea value={bannerMessage} onChange={(event) => setBannerMessage(event.target.value)} maxLength={160} rows={3} /></label>
          <label className="operator-search">Style<select value={bannerStyle} onChange={(event) => setBannerStyle(event.target.value)}><option value="info">Info</option><option value="warning">Warning</option><option value="success">Success</option></select></label>
          <label className="operator-search">Expiry<input type="datetime-local" value={bannerExpiry} onChange={(event) => setBannerExpiry(event.target.value)} /></label>
          <label className="operator-search">Reason<textarea value={bannerReason} onChange={(event) => setBannerReason(event.target.value)} maxLength={200} rows={2} /></label>
          <button type="button" disabled={busy || pending !== null} onClick={() => {
            let expiresAt = "";
            if (bannerExpiry) {
              const at = new Date(bannerExpiry);
              if (Number.isNaN(at.getTime())) {
                setFormError("Choose an expiry at least 20 minutes from now, or leave it empty.");
                return;
              }
              expiresAt = at.toISOString();
            }
            review("set_announcement", { message: bannerMessage, style: bannerStyle, expiresAt }, bannerReason);
          }}>Review announcement</button>
          <button type="button" disabled={busy || pending !== null} onClick={() => review("clear_announcement", {}, bannerReason)}>Review clear</button>
        </div>
      </section>
      <section className="operator-section" aria-labelledby="operator-players-title">
        <div className="operator-section-title"><div><p className="operator-eyebrow">ACCOUNTS</p><h2 id="operator-players-title">Players</h2></div><span>{players.length} shown</span></div>
        <div className="operator-filters"><label className="operator-search">Filter this page<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search usernames" autoComplete="off" /></label>
          <label className="operator-search">Status<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All statuses</option>{statuses.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
          <label className="operator-search">Reason for suspend or unsuspend<textarea value={playerReason} onChange={(event) => setPlayerReason(event.target.value)} maxLength={200} rows={2} /></label></div>
        {players.length ? <div className="operator-table-wrap"><table className="operator-table"><caption className="operator-sr-only">Player accounts and current season values</caption>
          <thead><tr><th scope="col">Player</th><th scope="col">Status</th><th scope="col">Cash</th><th scope="col">Portfolio value</th><th scope="col">Rank</th><th scope="col">Return</th><th scope="col">Access</th></tr></thead>
          <tbody>{players.map((p) => <tr key={p.username}><th scope="row"><button type="button" className="operator-player-link" aria-expanded={selected === p.username} onClick={() => setSelected(selected === p.username ? null : p.username)}>{p.username}</button></th><td>{p.status}</td><td>{p.cash ?? "Unavailable"}</td><td>{p.netWorth ?? "Unavailable"}</td><td>{p.rank ?? "—"}</td><td>{p.seasonReturn ?? "Unavailable"}</td><td>{p.status === "suspended" ? <button type="button" disabled={busy || pending !== null} aria-label={`Review unsuspend ${p.username}`} onClick={() => review("unsuspend_player", { username: p.username }, playerReason)}>Review unsuspend</button> : <button type="button" disabled={busy || pending !== null} aria-label={`Review suspend ${p.username}`} onClick={() => review("suspend_player", { username: p.username }, playerReason)}>Review suspend</button>}</td></tr>)}</tbody>
        </table></div> : <p className="operator-empty">No players match this search.</p>}
      </section>
      {player && <section className="operator-section operator-detail" aria-labelledby="operator-player-title">
        <p className="operator-eyebrow">PLAYER DETAILS</p><h2 id="operator-player-title">{player.username}</h2>
        <dl className="operator-status-grid"><div className="operator-card"><dt>Account</dt><dd>{player.status}</dd></div><div className="operator-card"><dt>Queue and admission</dt><dd>{player.queue}</dd></div><div className="operator-card"><dt>Portfolio value</dt><dd>{player.netWorth ?? "Unavailable"}</dd></div></dl>
        <h3>Holdings</h3>{player.holdings.length ? <ul>{player.holdings.map((h) => <li key={h.ticker}>{h.ticker}: {h.quantity} · {h.value ?? "Value unavailable"}</li>)}</ul> : <p>No holdings reported.</p>}
        <h3>Recent trades</h3>{player.trades.length ? <ul>{player.trades.map((t) => <li key={t.receipt}>#{t.receipt} · {t.ticker} · {t.side} · <time dateTime={t.time}>{t.time}</time></li>)}</ul> : <p>No trades reported.</p>}
        <div className="operator-controls">
          <label className="operator-search">Reason<textarea value={playerReason} onChange={(event) => setPlayerReason(event.target.value)} maxLength={200} rows={2} /></label>
          {player.status === "suspended"
            ? <button type="button" disabled={busy || pending !== null} onClick={() => review("unsuspend_player", { username: player.username }, playerReason)}>Review unsuspend</button>
            : <button type="button" disabled={busy || pending !== null} onClick={() => review("suspend_player", { username: player.username }, playerReason)}>Review suspend</button>}
        </div>
      </section>}
      <section className="operator-section" aria-labelledby="operator-balance-title">
        <p className="operator-eyebrow">CASH</p><h2 id="operator-balance-title">Move cash</h2>
        <p>This moves existing game cash from one player to another and writes both sides in the ledger. It cannot create cash.</p>
        <div className="operator-controls">
          <label className="operator-search">From player<input value={fromPlayer} onChange={(event) => setFromPlayer(event.target.value)} autoComplete="off" maxLength={20} /></label>
          <label className="operator-search">To player<input value={toPlayer} onChange={(event) => setToPlayer(event.target.value)} autoComplete="off" maxLength={20} /></label>
          <label className="operator-search">Cash atoms<input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="numeric" autoComplete="off" />
            <span>100 atoms is 1.00 XT. Use the integer amount, not a decimal.</span></label>
          <label className="operator-search">Reason<textarea value={adjustReason} onChange={(event) => setAdjustReason(event.target.value)} maxLength={200} rows={2} /></label>
          <button type="button" disabled={busy || pending !== null} onClick={() => review("adjust_balance", { from: fromPlayer, to: toPlayer, amount }, adjustReason)}>Review transfer</button>
        </div>
      </section>
      <section className="operator-section" aria-labelledby="operator-invites-title">
        <p className="operator-eyebrow">INVITES</p><h2 id="operator-invites-title">Invites</h2>
        <dl className="operator-status-grid"><div className="operator-card"><dt>Unused</dt><dd>{snapshot.invites.unused}</dd></div><div className="operator-card"><dt>Revoked</dt><dd>{snapshot.invites.revoked}</dd></div><div className="operator-card"><dt>Used</dt><dd>{snapshot.invites.used}</dd></div></dl>
        <div className="operator-controls">
          <label className="operator-search">New batch name<input value={batch} onChange={(event) => setBatch(event.target.value)} autoComplete="off" maxLength={40} /></label>
          <label className="operator-search">How many<input value={count} onChange={(event) => setCount(event.target.value)} inputMode="numeric" /></label>
          <label className="operator-search">Reason<textarea value={inviteReason} onChange={(event) => setInviteReason(event.target.value)} maxLength={200} rows={2} /></label>
          <button type="button" disabled={busy || pending !== null} onClick={() => review("generate_invites", { batch, count }, inviteReason)}>Review new invites</button>
          <label className="operator-search">Unused code to revoke<input value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} autoComplete="off" maxLength={8} spellCheck={false} /></label>
          <label className="operator-search">Reason for revoke<textarea value={revokeReason} onChange={(event) => setRevokeReason(event.target.value)} maxLength={200} rows={2} /></label>
          <button type="button" disabled={busy || pending !== null} onClick={() => review("revoke_invite", { code }, revokeReason)}>Review revoke</button>
        </div>
      </section>
      <section className="operator-section" aria-labelledby="operator-alerts-title">
        <p className="operator-eyebrow">ALERTS</p><h2 id="operator-alerts-title">Alerts</h2>
        {snapshot.alerts.length ? <ul className="operator-alert-list">{snapshot.alerts.map((alert) => <li key={alert.id}><p><strong>{alert.kind}</strong> · <time dateTime={alert.createdAt}>{alert.createdAt}</time></p><p>{alert.detail}</p>{alert.open ? <button type="button" disabled={busy || pending !== null} onClick={() => review("acknowledge_alert", { id: alert.id }, alertReason)}>Review acknowledge</button> : <p>Acknowledged</p>}</li>)}</ul> : <p>No alerts reported.</p>}
        <label className="operator-search">Reason for acknowledging<textarea value={alertReason} onChange={(event) => setAlertReason(event.target.value)} maxLength={200} rows={2} /></label>
      </section>
      {formError ? <p role="status">{formError}</p> : null}
      {pending ? <ConfirmAction pending={pending} busy={busy} onConfirm={onConfirm} onDismiss={onDismiss} /> : null}
    </main>
  );
}

function ConfirmAction({ pending, busy, onConfirm, onDismiss }: { pending: OperatorPending; busy: boolean; onConfirm: (pending: OperatorPending) => void; onDismiss: () => void }) {
  const [phrase, setPhrase] = useState("");
  const ready = confirmationReady(phrase);
  return (
    <section className="operator-section operator-dialog" role="dialog" aria-modal="true" aria-labelledby="operator-confirm-title">
      <p className="operator-eyebrow">CONFIRM</p>
      <h2 id="operator-confirm-title">Confirm {pending.action.replaceAll("_", " ")}</h2>
      <p>Reason: {pending.reason}</p>
      <dl className="operator-status-grid">{Object.entries(pending.preview).map(([key, value]) => <div key={key} className="operator-card"><dt>{LABELS[key] ?? key}</dt><dd>{showValue(key, value)}</dd></div>)}</dl>
      <p>Expires <time dateTime={pending.expiresAt}>{pending.expiresAt}</time>. Nothing has changed yet.</p>
      <label className="operator-search">Type CONFIRM to apply this action<input value={phrase} onChange={(event) => setPhrase(event.target.value)} autoComplete="off" spellCheck={false} onKeyDown={(event) => { if (event.key === "Enter" && ready && !busy) { event.preventDefault(); onConfirm(pending); } }} /></label>
      <div className="operator-controls">
        <button type="button" disabled={!ready || busy} onClick={() => onConfirm(pending)}>Confirm action</button>
        <button type="button" disabled={busy} onClick={onDismiss}>Cancel</button>
      </div>
    </section>
  );
}
