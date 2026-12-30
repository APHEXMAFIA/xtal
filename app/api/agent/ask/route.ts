// Ready-made questions for the M5Stack. GET lists them. POST {"question":"<id>"} asks Claude one about the key owner's
// own wallet and the market. Read-only: nothing here can trade.
// Each answer costs money, so the database counts questions per player and for everyone, and a refusal there, or any
// failure to count, means Claude is not asked.
import Anthropic from '@anthropic-ai/sdk';
import { authenticateAgent, agentDbError, agentError, agentOk } from '@/lib/server/agent';
import { DEVICE_QUESTIONS } from '@/lib/device-questions';
import { answer, type DeviceWallet } from '@/lib/server/device';
import { readSiteStatus } from '@/lib/server/site-pause';
import { siteUnavailable } from '@/lib/site-pause';
import { secretClient } from '@/lib/server/supabase';

const NO_KEY = () => agentError(401, 'INVALID_API_KEY', 'Provide Authorization: Bearer xtal_...');

export async function GET(req: Request) {
  if (!(await authenticateAgent(req))) return NO_KEY();
  return agentOk({ ok: true, questions: DEVICE_QUESTIONS.map(({ id, text }) => ({ id, text })) });
}

export async function POST(req: Request) {
  const agent = await authenticateAgent(req);
  if (!agent) return NO_KEY();

  const body = (await req.json().catch(() => null)) as { question?: unknown } | null;
  const question = DEVICE_QUESTIONS.find((q) => q.id === body?.question);
  if (!question) return agentError(400, 'UNKNOWN_QUESTION');
  if (!process.env.ANTHROPIC_API_KEY || siteUnavailable(await readSiteStatus())) return agentError(503, 'UNAVAILABLE');

  const db = secretClient();
  const { data, error } = await db.rpc('server_agent_wallet', { p_user_id: agent.user_id });
  if (error || !data) return agentDbError(error, 503, 'UNAVAILABLE');
  const wallet = data as DeviceWallet;
  if (!wallet.player?.in_season) return agentError(409, 'NOT_ELIGIBLE');

  const limit = await db.rpc('server_device_question', { p_user_id: agent.user_id });
  if (limit.error || typeof limit.data?.ok !== 'boolean') return agentError(503, 'UNAVAILABLE');
  if (!limit.data.ok) return agentError(429, 'DAILY_LIMIT');

  // One try, well inside the 20 seconds the device waits.
  const claude = new Anthropic({ timeout: 14_000, maxRetries: 0 });
  const text = await answer(claude.messages, question, wallet).catch((e: unknown) => {
    // Status and type only, so nothing secret or personal reaches the log.
    console.error('device question:', e instanceof Anthropic.APIError ? `${e.status} ${e.type}` : e instanceof Error ? e.name : 'unknown');
    return null;
  });
  return text ? agentOk({ ok: true, answer: text, left: limit.data.left }) : agentError(502, 'NO_ANSWER');
}
