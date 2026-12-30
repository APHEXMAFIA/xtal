import { authenticateAgent, agentDbError, agentError, agentOk } from '@/lib/server/agent';
import { secretClient } from '@/lib/server/supabase';

export async function GET(req: Request) {
  const agent = await authenticateAgent(req);
  if (!agent) return agentError(401, 'INVALID_API_KEY', 'Provide Authorization: Bearer xtal_...');

  const { data, error } = await secretClient().rpc('server_agent_wallet', { p_user_id: agent.user_id });
  if (error) return agentDbError(error, 500, 'UNAVAILABLE');
  return agentOk({ ok: true, key_label: agent.label, can_trade: agent.can_trade, max_trade_cash: agent.max_trade_cash, wallet: data });
}
