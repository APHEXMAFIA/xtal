// Shared HTTP helpers for XTAL API routes (wire contract v1, see docs/backend-contract.md).
import { timingSafeEqual } from 'node:crypto';

export const CONTRACT_VERSION = 1;

// Business rejections from the database. Each maps to a stable public code.
const BUSINESS_CODES = new Set([
  'INVALID_AMOUNT', 'INVALID_SIDE', 'BELOW_MINIMUM', 'ABOVE_MAXIMUM', 'ZERO_OUTPUT',
  'INSUFFICIENT_CASH', 'INSUFFICIENT_HOLDINGS', 'TICKER_UNAVAILABLE', 'SEASON_CLOSED',
  'TRADING_HALTED', 'MARKET_CLOSED', 'NOT_A_PLAYER', 'RATE_LIMITED', 'SLIPPAGE', 'INVALID_RANGE', 'INVALID_SORT', 'ACCOUNT_SUSPENDED',
  'TICKER_PAUSED', 'SELL_COOLDOWN', 'INVALID_REQUEST_ID', 'REQUEST_ID_REUSED', 'REQUEST_ABANDONED',
  'INVALID_REQUEST', 'PLAYER_UNAVAILABLE', 'UNBLOCK_FIRST', 'LIMIT_REACHED',
  'NOT_ELIGIBLE', 'ALREADY_CLAIMED', 'COMEBACK_OFF',
]);

// SQLSTATE of xtal_private.raise_code: a deliberate rejection. Raising aborts the RPC's transaction, so nothing committed.
export const REJECTED_SQLSTATE = 'XT400';

const NO_STORE = { 'Cache-Control': 'no-store' };

export function ok(body: Record<string, unknown>, status = 200): Response {
  return Response.json({ v: CONTRACT_VERSION, ...body }, { status, headers: NO_STORE });
}

export function fail(status: number, code: string): Response {
  return Response.json({ v: CONTRACT_VERSION, error: { code } }, { status, headers: NO_STORE });
}

export const unauthenticated = () => fail(401, 'SESSION_EXPIRED');
export const unavailable = () => fail(503, 'UNAVAILABLE');

// PostgREST rejects a missing, malformed or expired JWT with these codes.
const JWT_REJECTED = new Set(['PGRST301', 'PGRST302', 'PGRST303']);

// A known business rejection as status and public code, or null when the message is anything else.
export function businessRejection(error: { message?: string } | null | undefined): { status: number; code: string } | null {
  const code = error?.message ?? '';
  if (!BUSINESS_CODES.has(code)) return null;
  return { status: code === 'NOT_A_PLAYER' || code === 'ACCOUNT_SUSPENDED' ? 403 : 409, code };
}

// Maps a database/PostgREST error to a public response without leaking internals.
export function fromDbError(error: { message?: string; code?: string } | null | undefined): Response {
  const code = error?.message ?? '';
  if (code === 'NOT_AUTHENTICATED' || JWT_REJECTED.has(error?.code ?? '')) return unauthenticated();
  const known = businessRejection(error);
  return known ? fail(known.status, known.code) : unavailable();
}

// /trade only. Business rejections and auth failures are definite (nothing executed). A raise_code rejection
// with a code this list does not know yet is still definite: 409 TRADE_REJECTED, never OUTCOME_UNKNOWN.
// Anything else (timeouts, connection loss, unexpected database errors) may have committed: OUTCOME_UNKNOWN.
export function tradeFailure(error: { message?: string; code?: string } | null | undefined): Response {
  const mapped = fromDbError(error);
  if (mapped.status !== 503) return mapped;
  if (error?.code === REJECTED_SQLSTATE) return fail(409, 'TRADE_REJECTED');
  return fail(503, 'OUTCOME_UNKNOWN');
}

// Positive integer, at most 19 digits and within signed 64-bit range. Kept as a string end to end.
const MAX_INT64 = BigInt('9223372036854775807');
export function parsePositiveInt(value: unknown): string | null {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value)) return null;
  return BigInt(value) <= MAX_INT64 ? value : null;
}

// A caller-chosen request identity: a UUID, lower-cased so one id has one spelling.
export function parseRequestId(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
}

export async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return null;
  // Limit bytes while reading; checking only after request.text() buffers an unbounded body.
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// Cookie-authenticated POSTs must come from this site (defense in depth beyond SameSite=Lax).
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return request.headers.get('sec-fetch-site') === 'same-origin';
  // request.url is normalized by Next (e.g. to localhost); the Host header is what the client used.
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  try {
    return host !== null && new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// get_leaderboard returns rank as bigint, which PostgREST sends as a JSON number.
// The contract (docs/backend-contract.md) promises integers as strings, like every other count.
export function standings(rows: unknown): unknown {
  return Array.isArray(rows) ? rows.map((r) => ({ ...r, rank: String(r.rank) })) : rows;
}
