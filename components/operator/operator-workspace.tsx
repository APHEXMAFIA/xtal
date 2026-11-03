"use client";

import { useMemo, useState } from "react";

/**
 * Presentation only. Never mount with real data until the server has independently
 * verified the operator, MFA assurance, session validity, and access policy.
 * Values must be sanitized, authoritative DTOs from the approved backend contract.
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
export type OperatorSnapshot = {
  observedAt: string;
  players: readonly OperatorPlayer[];
  engine: string;
  trading: string;
  admission: string;
  jobs: string;
  invariants: string;
  backup: string;
};

export function OperatorWorkspace({ snapshot, embedded = false }: { snapshot: OperatorSnapshot; embedded?: boolean }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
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
  // In the staff panel only trading and the engine are live readings; the others are placeholders from before the
  // queue was removed, so they are left out there.
  ].slice(0, embedded ? 2 : undefined);
  return (
    <Shell embedded={embedded}>
      {!embedded && <header className="operator-header">
        <div><p className="operator-eyebrow">XTAL · OPERATOR</p><h1>Operations</h1>
          <p>Read-only view of player and system status.</p></div>
        <span className="operator-status">Read only</span>
      </header>}
      <p className="operator-time">Data observed: <time dateTime={snapshot.observedAt}>{new Date(snapshot.observedAt).toLocaleString()}</time></p>
      <section className="operator-section" aria-labelledby="operator-system-title">
        <div className="operator-section-title"><div><p className="operator-eyebrow">OVERVIEW</p><h2 id="operator-system-title">System status</h2></div></div>
        <dl className="operator-status-grid">{system.map(([label, value]) => <div key={label} className="operator-card"><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </section>
      <section className="operator-section" aria-labelledby="operator-players-title">
        <div className="operator-section-title"><div><p className="operator-eyebrow">ACCOUNTS</p><h2 id="operator-players-title">Players</h2></div><span>{players.length} shown</span></div>
        <div className="operator-filters"><label className="operator-search">Filter this page<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search usernames" autoComplete="off" /></label>
          <label className="operator-search">Status<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All statuses</option>{statuses.map((item) => <option key={item} value={item}>{item}</option>)}</select></label></div>
        {players.length ? <div className="operator-table-wrap"><table className="operator-table"><caption className="operator-sr-only">Player accounts and current season values</caption>
          <thead><tr><th scope="col">Player</th><th scope="col">Status</th><th scope="col">Cash</th><th scope="col">Portfolio value</th><th scope="col">Rank</th><th scope="col">Return</th></tr></thead>
          <tbody>{players.map((p) => <tr key={p.username}><th scope="row"><button type="button" className="operator-player-link" aria-expanded={selected === p.username} onClick={() => setSelected(selected === p.username ? null : p.username)}>{p.username}</button></th><td>{p.status}</td><td>{p.cash ?? "Unavailable"}</td><td>{p.netWorth ?? "Unavailable"}</td><td>{p.rank ?? "—"}</td><td>{p.seasonReturn ?? "Unavailable"}</td></tr>)}</tbody>
        </table></div> : <p className="operator-empty">No players match this search.</p>}
      </section>
      {player && <section className="operator-section operator-detail" aria-labelledby="operator-player-title">
        <p className="operator-eyebrow">PLAYER DETAILS</p><h2 id="operator-player-title">{player.username}</h2>
        <dl className="operator-status-grid"><div className="operator-card"><dt>Account</dt><dd>{player.status}</dd></div>{!embedded && <div className="operator-card"><dt>Queue and admission</dt><dd>{player.queue}</dd></div>}<div className="operator-card"><dt>Portfolio value</dt><dd>{player.netWorth ?? "Unavailable"}</dd></div></dl>
        <h3>Holdings</h3>{player.holdings.length ? <ul>{player.holdings.map((h) => <li key={h.ticker}>{h.ticker}: {h.quantity} · {h.value ?? "Value unavailable"}</li>)}</ul> : <p>No holdings reported.</p>}
        <h3>Recent trades</h3>{player.trades.length ? <ul>{player.trades.map((t) => <li key={t.receipt}>#{t.receipt} · {t.ticker} · {t.side} · <time dateTime={t.time}>{t.time}</time></li>)}</ul> : <p>No trades reported.</p>}
      </section>}
      {!embedded && <section className="operator-section" aria-labelledby="operator-actions-title">
        <p className="operator-eyebrow">CONTROLS</p><h2 id="operator-actions-title">Actions unavailable</h2>
        <p>Changes to accounts, balances, markets, invitations, and seasons are not available here yet.</p>
      </section>}
    </Shell>
  );
}
// Inside the staff panel the workspace is a section of its page, not a page of its own.
function Shell({ embedded, children }: { embedded: boolean; children: React.ReactNode }) {
  return embedded ? <div className="operator-embedded">{children}</div> : <main className="operator-shell">{children}</main>;
}
