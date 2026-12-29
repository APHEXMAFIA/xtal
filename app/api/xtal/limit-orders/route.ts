import { NextResponse } from 'next/server';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function GET(req: Request) {
  const db = await userClient();
  if (!(await currentUserId(db))) return NextResponse.json({ ok: false, code: 'NOT_AUTHENTICATED' }, { status: 401 });
  const ticker = new URL(req.url).searchParams.get('ticker');
  const { data, error } = await db.rpc('get_my_limit_orders', {
    p_ticker_id: ticker && /^\d+$/.test(ticker) ? ticker : null,
  });
  if (error) return NextResponse.json({ ok: false, code: 'UNAVAILABLE' }, { status: 500 });
  return NextResponse.json({ ok: true, orders: data ?? [] }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request) {
  const db = await userClient();
  if (!(await currentUserId(db))) return NextResponse.json({ ok: false, code: 'NOT_AUTHENTICATED' }, { status: 401 });
  let body: { ticker_id?: unknown; kind?: unknown; target_price_e8?: unknown; amount?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, code: 'INVALID_JSON' }, { status: 400 });
  }
  const tickerId = String(body.ticker_id ?? '');
  const kind = String(body.kind ?? '');
  const priceE8 = String(body.target_price_e8 ?? '');
  const amount = String(body.amount ?? '');
  if (
    !/^\d+$/.test(tickerId) ||
    !['limit_buy', 'take_profit', 'stop_loss'].includes(kind) ||
    !/^\d+$/.test(priceE8) ||
    !/^\d+$/.test(amount)
  ) {
    return NextResponse.json({ ok: false, code: 'INVALID_INPUT' }, { status: 400 });
  }
  const { data, error } = await db.rpc('place_limit_order', {
    p_ticker_id: tickerId,
    p_kind: kind,
    p_target_price_e8: priceE8,
    p_amount: amount,
  });
  if (error) return NextResponse.json({ ok: false, code: error.message }, { status: 400 });
  return NextResponse.json({ ok: true, order: data }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function DELETE(req: Request) {
  const db = await userClient();
  if (!(await currentUserId(db))) return NextResponse.json({ ok: false, code: 'NOT_AUTHENTICATED' }, { status: 401 });
  const id = new URL(req.url).searchParams.get('id') ?? '';
  if (!/^\d+$/.test(id)) return NextResponse.json({ ok: false, code: 'INVALID_INPUT' }, { status: 400 });
  const { data, error } = await db.rpc('cancel_limit_order', { p_order_id: id });
  if (error) return NextResponse.json({ ok: false, code: 'UNAVAILABLE' }, { status: 500 });
  return NextResponse.json({ ok: true, cancelled: Boolean(data) }, { headers: { 'Cache-Control': 'no-store' } });
}
