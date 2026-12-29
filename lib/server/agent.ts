// Server-only helper for authenticating LLM/agent API keys via Authorization: Bearer xtal_...
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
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

export function agentOk(body: unknown) {
  return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
}
