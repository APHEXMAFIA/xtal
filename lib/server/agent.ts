// Server-only helper for authenticating LLM/agent API keys via Authorization: Bearer xtal_...
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { REJECTED_SQLSTATE, businessRejection } from './http';
import { secretClient } from './supabase';

export type AgentIdentity = {
  id: string;
  user_id: string;
  label: string;
  can_trade: boolean;
  max_trade_cash: string | null;
};

export async function authenticateAgent(req: Request): Promise<AgentIdentity | null> {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(xtal_[a-f0-9]{48})$/i.exec(header.trim());
  if (!match) return null;

  const hashHex = '\\x' + createHash('sha256').update(match[1], 'utf8').digest('hex');
  const db = secretClient();
  const { data, error } = await db.rpc('server_agent_auth', { p_key_hash: hashHex });
  if (error || !data) return null;
  return data as AgentIdentity;
}

export function agentError(status: number, code: string, message?: string) {
  return NextResponse.json(
    message ? { ok: false, code, message } : { ok: false, code },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

type DbError = { message?: string; code?: string } | null | undefined;

// Known business codes pass through; anything else becomes the fallback, so raw database text never reaches the client.
export function agentDbError(error: DbError, fallbackStatus: number, fallbackCode: string) {
  const known = businessRejection(error);
  return known ? agentError(known.status, known.code) : agentError(fallbackStatus, fallbackCode);
}

// The trade may or may not have executed: the caller must check its trades before ordering again.
export const agentOutcomeUnknown = () => agentError(503, 'OUTCOME_UNKNOWN');

// /trade only. Same split as tradeFailure in http.ts: a deliberate rejection is definite (nothing executed),
// anything else (timeout, connection loss, unexpected database error) may have committed.
export function agentTradeError(error: DbError) {
  return error?.code === REJECTED_SQLSTATE ? agentDbError(error, 409, 'TRADE_REJECTED') : agentDbError(error, 503, 'OUTCOME_UNKNOWN');
}

// server_agent_trade refuses some orders by returning {ok:false, code} instead of raising. Nothing executed.
export function agentTradeRefused(refusal: { code?: unknown; max_trade_cash?: unknown }) {
  if (refusal.code === 'ABOVE_KEY_LIMIT') {
    return NextResponse.json(
      { ok: false, code: 'ABOVE_KEY_LIMIT', max_trade_cash: refusal.max_trade_cash },
      { status: 409, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return agentDbError({ message: String(refusal.code) }, 409, 'TRADE_REJECTED');
}

export function agentOk(body: unknown) {
  return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
}
