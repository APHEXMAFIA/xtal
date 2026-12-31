import type { SnapshotResponse, WireChartPoint } from "./wire";

/** The market as this browser tab last saw it, in memory only, so moving between pages draws at once while the
 *  fresh copy loads. It holds one account's cash and coins, so signing in, joining or out forgets it, a full page
 *  load empties it, and no order may be placed from it. */
export type Remembered = { data: SnapshotResponse; charts: Record<string, WireChartPoint[]>; at: number };
export const REMEMBER_MS = 60000;
let remembered: Remembered | null = null;

export function rememberMarket(data: SnapshotResponse, charts: Record<string, WireChartPoint[]>, now = Date.now()) {
  remembered = { data, charts, at: now };
}
export function recallMarket(now = Date.now()) {
  return remembered && now - remembered.at < REMEMBER_MS ? remembered : null;
}
export function forgetMarket() {
  remembered = null;
}
