/** Layout only until Claude documents the signed-in, privacy-safe global read contract. */
export function GlobalTrades() {
  return <div className="global-trades-layout">
    <section className="activity-panel" aria-labelledby="recent-trades-title">
      <h2 id="recent-trades-title">Recent trades</h2>
      <p className="activity-description">Player, ticker and time. Trade amounts stay private.</p>
      <p className="activity-unavailable" role="status">Live activity isn’t available yet.</p>
    </section>
    <section className="activity-panel daily-traders" aria-labelledby="daily-traders-title">
      <h2 id="daily-traders-title">Most trades today</h2>
      <p className="activity-description">Top 5 · resets at midnight Pacific</p>
      <p className="activity-unavailable" role="status">Daily rankings aren’t available yet.</p>
    </section>
  </div>;
}
