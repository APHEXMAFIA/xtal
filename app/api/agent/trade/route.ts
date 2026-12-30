import { authenticateAgent, agentError, agentOk, agentOutcomeUnknown, agentTradeError, agentTradeRefused } from '@/lib/server/agent';
import { secretClient } from '@/lib/server/supabase';

export async function POST(req: Request) {
  const agent = await authenticateAgent(req);
  if (!agent) return agentError(401, 'INVALID_API_KEY', 'Provide Authorization: Bearer xtal_...');
  if (!agent.can_trade) return agentError(403, 'READ_ONLY_KEY', 'This API key does not have trading permission.');

  let body: { ticker_id?: unknown; side?: unknown; amount?: unknown; min_out?: unknown };
  try {
    body = await req.json();
  } catch {
    return agentError(400, 'INVALID_JSON');
  }
  const tickerId = String(body.ticker_id ?? '');
  const side = String(body.side ?? '');
  const amount = String(body.amount ?? '');
  const minOut = body.min_out === undefined || body.min_out === null ? '0' : String(body.min_out);
  if (!/^\d+$/.test(tickerId) || (side !== 'buy' && side !== 'sell') || !/^\d+$/.test(amount) || !/^\d+$/.test(minOut)) {
    return agentError(400, 'INVALID_INPUT', 'Expected integer ticker_id, side ("buy"|"sell"), amount, and optional min_out.');
  }

  const db = secretClient();
  let result;
  try {
    result = await db.rpc('server_agent_trade', {
      p_user_id: agent.user_id,
      p_ticker_id: tickerId,
      p_side: side,
      p_amount: amount,
      p_min_out: minOut,
      p_max_trade_cash: agent.max_trade_cash,
    });
  } catch {
    return agentOutcomeUnknown();
  }
  const { data, error } = result;
  if (error) return agentTradeError(error);
  if (!data) return agentOutcomeUnknown();
  if (data.ok === false) return agentTradeRefused(data);
  return agentOk({ ok: true, result: data });
}
