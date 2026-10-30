"use client";
import { useState } from "react";
import { useLiveMarket } from "./live-session";
import { observationPoints } from "@/lib/chart-display";
import { InteractiveChart } from "./interactive-chart";
export function PortfolioChart() {
  const session = useLiveMarket()!,
    [metric, setMetric] = useState("value");
  const rows = session.portfolioHistory ?? [];
  const values = rows.map((row) => ({
    at: row.at,
    atoms: metric === "value" ? row.atoms : row.cash,
  }));
  const points =
    values.length > 1
      ? observationPoints(
          values,
          2,
          Date.parse(values[0].at),
          Date.parse(values.at(-1)!.at),
        )
      : [];
  return (
    <section className="portfolio-chart-panel" aria-label="Portfolio history">
      <div className="portfolio-chart-heading">
        <h2>{metric === "value" ? "Portfolio value" : "Available cash"}</h2>
        <label>
          <span className="sr-only">Portfolio chart metric</span>
          <select
            aria-label="Portfolio chart metric"
            value={metric}
            onChange={(e) => setMetric(e.target.value)}
          >
            <option value="value">Portfolio value</option>
            <option value="cash">Available cash</option>
          </select>
        </label>
      </div>
      {points.length > 1 ? (
        <InteractiveChart
          points={points}
          label={`Explore ${metric === "value" ? "portfolio value" : "available cash"} history`}
        />
      ) : (
        <div className="portfolio-chart-empty">
          <strong>History starts here</strong>
          <p>Your graph appears after the next balance update.</p>
        </div>
      )}
      <div className="portfolio-history-note">
        <p className="context-note">
          Recorded on this device from your observed balances. This history can remain
          after sign-out. Clearing removes saved history; new observations may be
          recorded while you are signed in. Earlier history and other devices are not included.
          {session.valuationEstimated ? " Values between snapshots include on-device estimates from the latest pools." : ""}
        </p>
        {session.clearPortfolioHistory && (
          <button
            type="button"
            className="text-button"
            onClick={session.clearPortfolioHistory}
          >
            Clear local history
          </button>
        )}
      </div>
      {session.portfolioWarning && (
        <p role="status" className="context-note">
          {session.portfolioWarning}
        </p>
      )}
    </section>
  );
}
