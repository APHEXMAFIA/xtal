// GET /api/xtal/leaderboard/cash — current season ranked by available cash (wallet cash, hundredths of an XT).
// Owner-approved exception for this ranking only; no other financial field is shared. Ties share a rank.
import { fromDbError, ok, unauthenticated } from '@/lib/server/http';
import { hasSession, userClient } from '@/lib/server/supabase';

type Row = { season_id: string; rank: number | string; username: string; cash_atoms: string; is_you: boolean };

export async function GET() {
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_cash_leaderboard');
  if (error) return fromDbError(error);
  const rows = (data ?? []) as Row[];
  return ok({
    seasonId: rows[0]?.season_id ?? null,
    leaderboard: rows.map((r) => ({ rank: String(r.rank), username: r.username, cashAtoms: r.cash_atoms, isYou: r.is_you })),
  });
}
