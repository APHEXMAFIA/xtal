// November 2 is Pacific Standard Time (UTC-8).
export const LAUNCH_INSTANT = "2026-11-02T15:00:00.000Z";
// Sunday, November 1 at 6 PM Pacific, after the daylight-saving change.
export const BETA_END_INSTANT = "2026-11-02T02:00:00.000Z";

export function countdownParts(now: number, launchAt: number) {
  const remaining = Math.max(0, Math.ceil((launchAt - now) / 1000));
  return {
    days: Math.floor(remaining / 86400),
    hours: Math.floor((remaining % 86400) / 3600),
    minutes: Math.floor((remaining % 3600) / 60),
    seconds: remaining % 60,
  };
}
