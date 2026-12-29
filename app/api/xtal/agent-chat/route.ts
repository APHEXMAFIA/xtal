import { NextResponse } from 'next/server';
import { currentUserId, userClient } from '@/lib/server/supabase';
import { handleAgentChat } from '@/lib/server/agent-chat';

export async function POST(req: Request) {
  const db = await userClient();
  if (!(await currentUserId(db))) {
    return NextResponse.json({ ok: false, code: 'NOT_AUTHENTICATED' }, { status: 401 });
  }

  let body: { messages?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, code: 'INVALID_JSON' }, { status: 400 });
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return NextResponse.json({ ok: false, code: 'INVALID_MESSAGES' }, { status: 400 });
  }

  const messages = body.messages
    .filter(
      (m): m is { role: 'user' | 'assistant'; content: string } =>
        Boolean(m) &&
        typeof m === 'object' &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.content === 'string' &&
        m.content.trim().length > 0 &&
        m.content.length <= 2000,
    )
    .slice(-12);

  if (!messages.length) {
    return NextResponse.json({ ok: false, code: 'INVALID_MESSAGES' }, { status: 400 });
  }

  try {
    const result = await handleAgentChat(db, messages);
    return NextResponse.json({ ok: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return NextResponse.json(
      { ok: false, code: 'AGENT_ERROR', message: e instanceof Error ? e.message : 'Request failed' },
      { status: 500 },
    );
  }
}
