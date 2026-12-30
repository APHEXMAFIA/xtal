import { authenticateAgent, agentDbError, agentError, agentOk } from '@/lib/server/agent';
import { secretClient } from '@/lib/server/supabase';

export async function GET(req: Request) {
  const agent = await authenticateAgent(req);
  if (!agent) return agentError(401, 'INVALID_API_KEY', 'Provide Authorization: Bearer xtal_...');

  const { data, error } = await secretClient().rpc('server_agent_wallet', { p_user_id: agent.user_id });
  if (error || !data) return agentDbError(error, 500, 'UNAVAILABLE');
  const snap = data as { server_time?: string; version?: string; season?: unknown; rules?: unknown; tickers?: unknown[] };
  return agentOk({
    ok: true,
    server_time: snap.server_time,
    version: snap.version,
    season: snap.season,
    rules: snap.rules,
    tickers: snap.tickers ?? [],
  });
}
