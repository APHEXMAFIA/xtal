import { authenticateAgent, agentDbError, agentError, agentOk } from '@/lib/server/agent';
import { secretClient } from '@/lib/server/supabase';

export async function GET(req: Request) {
  const agent = await authenticateAgent(req);
  if (!agent) return agentError(401, 'INVALID_API_KEY', 'Provide Authorization: Bearer xtal_...');

  const url = new URL(req.url);
  const rawLimit = Number(url.searchParams.get('limit') ?? '50');
  const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 50;
  const season = url.searchParams.get('season');

  const { data, error } = await secretClient().rpc('server_agent_trades', {
    p_user_id: agent.user_id,
    p_season_id: season && /^\d+$/.test(season) ? season : null,
    p_limit: limit,
  });
  if (error) return agentDbError(error, 500, 'UNAVAILABLE');
  return agentOk({ ok: true, trades: data ?? [] });
}
