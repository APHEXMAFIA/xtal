import { NextResponse } from 'next/server';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function GET() {
  const db = await userClient();
  if (!(await currentUserId(db))) return NextResponse.json({ ok: false, code: 'NOT_AUTHENTICATED' }, { status: 401 });
  const { data, error } = await db.rpc('agent_list_keys');
  if (error) return NextResponse.json({ ok: false, code: 'UNAVAILABLE' }, { status: 500 });
  return NextResponse.json({ ok: true, keys: data ?? [] }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request) {
  const db = await userClient();
  if (!(await currentUserId(db))) return NextResponse.json({ ok: false, code: 'NOT_AUTHENTICATED' }, { status: 401 });
  let body: { label?: unknown; can_trade?: unknown; max_trade_cash?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, code: 'INVALID_JSON' }, { status: 400 });
  }
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  const canTrade = Boolean(body.can_trade);
  const maxCash =
    body.max_trade_cash === null || body.max_trade_cash === undefined || body.max_trade_cash === ''
      ? null
      : /^\d+$/.test(String(body.max_trade_cash))
        ? String(body.max_trade_cash)
        : undefined;
  if (!label || label.length > 40 || maxCash === undefined) {
    return NextResponse.json({ ok: false, code: 'INVALID_INPUT' }, { status: 400 });
  }
  const { data, error } = await db.rpc('agent_create_key', {
    p_label: label,
    p_can_trade: canTrade,
    p_max_trade_cash: maxCash,
  });
  if (error) return NextResponse.json({ ok: false, code: error.message }, { status: 400 });
  return NextResponse.json({ ok: true, key: data }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function DELETE(req: Request) {
  const db = await userClient();
  if (!(await currentUserId(db))) return NextResponse.json({ ok: false, code: 'NOT_AUTHENTICATED' }, { status: 401 });
  const id = new URL(req.url).searchParams.get('id') ?? '';
  if (!/^\d+$/.test(id)) return NextResponse.json({ ok: false, code: 'INVALID_INPUT' }, { status: 400 });
  const { data, error } = await db.rpc('agent_revoke_key', { p_key_id: id });
  if (error) return NextResponse.json({ ok: false, code: 'UNAVAILABLE' }, { status: 500 });
  return NextResponse.json({ ok: true, revoked: Boolean(data) }, { headers: { 'Cache-Control': 'no-store' } });
}
