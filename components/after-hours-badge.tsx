"use client";
import { useLiveMarket } from "./live-session";

// "After hours" chip with a crescent moon, shown in the top bar while the market is in its quiet overnight mode.
export function AfterHoursBadge() {
  const on = useLiveMarket()?.afterHours;
  if (!on) return null;
  return (
    <span
      className="after-hours-badge"
      title="Quiet overnight market, 10 PM to 7 AM Pacific. Trading stays open."
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
      After hours
    </span>
  );
}
