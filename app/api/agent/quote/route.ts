import { authenticateAgent, agentDbError, agentError, agentOk } from '@/lib/server/agent';
import { secretClient } from '@/lib/server/supabase';

export async function POST(req: Request) {
  const agent = await authenticateAgent(req);
  if (!agent) return agentError(401, 'INVALID_API_KEY', 'Provide Authorization: Bearer xtal_...');

  let body: { ticker_id?: unknown; side?: unknown; amount?: unknown };
  try {
    body = await req.json();
  } catch {
    return agentError(400, 'INVALID_JSON');
  }
  const tickerId = String(body.ticker_id ?? '');
  const side = String(body.side ?? '');
  const amount = String(body.amount ?? '');
  if (!/^\d+$/.test(tickerId) || (side !== 'buy' && side !== 'sell') || !/^\d+$/.test(amount)) {
    return agentError(400, 'INVALID_INPUT', 'Expected integer ticker_id, side ("buy"|"sell"), and integer amount.');
  }

  const { data, error } = await secretClient().rpc('server_agent_quote', {
    p_user_id: agent.user_id,
    p_ticker_id: tickerId,
    p_side: side,
    p_amount: amount,
  });
  if (error) return agentDbError(error, 400, 'QUOTE_FAILED');
  return agentOk({ ok: true, quote: data });
}
