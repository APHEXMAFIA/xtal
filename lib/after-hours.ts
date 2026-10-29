// After hours: the quiet overnight market, 10 PM to 7 AM Los Angeles time (the engine's defaults,
// docs/ENGINE_OPS.md). The server's `regime` field in /market is the source of truth; this clock check only
// fills the gap before the first response arrives, so the page doesn't flash light first.
export const AFTER_HOURS_START = 22;
export const AFTER_HOURS_END = 7;

export function laHour(at: Date): number {
  const part = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "numeric",
    hourCycle: "h23",
  })
    .formatToParts(at)
    .find((p) => p.type === "hour");
  return Number(part?.value ?? 12);
}

export function isAfterHoursLA(at: Date = new Date()): boolean {
  const h = laHour(at);
  return h >= AFTER_HOURS_START || h < AFTER_HOURS_END;
}

// `quiet` means nobody has been looking for a few minutes: it says nothing about the time of day, so the
// previous answer stands.
export function afterHoursFromRegime(regime: string | undefined, previous: boolean): boolean {
  if (regime === "after_hours") return true;
  if (regime === "active") return false;
  return previous;
}
