// Frontend seam only; Claude must supply a documented authoritative ranking adapter.
import { exactUsername } from "./social";
export type CashStanding = {
  rank: string;
  username: string;
  cashAtoms: string;
  isYou: boolean;
};
export type CashLeaderboardSource = {
  history?: boolean;
  read: (seasonId: string, signal: AbortSignal) => Promise<CashStanding[]>;
};
export function validateCashRanking(rows: CashStanding[]): CashStanding[] {
  if (!Array.isArray(rows) || rows.length > 100)
    throw Error("Invalid cash ranking");
  const names = new Set<string>();
  return rows.map((row) => {
    if (
      !row ||
      typeof row.rank !== "string" ||
      row.rank.length > 32 ||
      !/^[1-9]\d*$/.test(row.rank) ||
      !exactUsername(row.username) ||
      names.has(row.username) ||
      typeof row.cashAtoms !== "string" ||
      row.cashAtoms.length > 32 ||
      !/^\d+$/.test(row.cashAtoms) ||
      typeof row.isYou !== "boolean"
    )
      throw Error("Invalid cash ranking");
    names.add(row.username);
    return {
      rank: row.rank,
      username: row.username,
      cashAtoms: row.cashAtoms,
      isYou: row.isYou,
    };
  });
}
