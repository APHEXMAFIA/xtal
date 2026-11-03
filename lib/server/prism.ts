// Prism account link, server side only (contract: docs/PRISM_LINK.md). Never import from client components.
// The link key and the PKCE verifier are encrypted here before they reach the database.
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type PrismConfig = {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  encKey: Buffer;
};

// The feature is off (hidden) unless every value is configured.
export function prismConfig(): PrismConfig | null {
  const { PRISM_BASE_URL, PRISM_CLIENT_ID, PRISM_CLIENT_SECRET, PRISM_REDIRECT_URI, PRISM_KEY_ENCRYPTION_KEY } = process.env;
  if (!PRISM_BASE_URL || !PRISM_CLIENT_ID || !PRISM_CLIENT_SECRET || !PRISM_REDIRECT_URI || !PRISM_KEY_ENCRYPTION_KEY) return null;
  const encKey = Buffer.from(PRISM_KEY_ENCRYPTION_KEY, 'base64url');
  if (encKey.length !== 32) return null;
  return { baseUrl: PRISM_BASE_URL.replace(/\/+$/, ''), clientId: PRISM_CLIENT_ID, clientSecret: PRISM_CLIENT_SECRET, redirectUri: PRISM_REDIRECT_URI, encKey };
}

const b64u = (b: Buffer) => b.toString('base64url');
export const sha256hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

// AES-256-GCM, "v1." + base64url(iv | ciphertext | tag).
export function seal(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return 'v1.' + b64u(Buffer.concat([iv, ct, c.getAuthTag()]));
}
export function open(sealed: string, key: Buffer): string {
  if (!sealed.startsWith('v1.')) throw new Error('unknown key format');
  const raw = Buffer.from(sealed.slice(3), 'base64url');
  const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(raw.length - 16));
  return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8');
}

// state and PKCE (RFC 7636, S256). Both 32 random bytes.
export function newLinkSecrets() {
  const state = b64u(randomBytes(32));
  const verifier = b64u(randomBytes(32));
  const challenge = b64u(createHash('sha256').update(verifier, 'ascii').digest());
  return { state, verifier, challenge };
}

export function authorizeUrl(cfg: PrismConfig, state: string, challenge: string): string {
  const q = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: cfg.redirectUri, state, code_challenge: challenge, code_challenge_method: 'S256' });
  return `${cfg.baseUrl}/link?${q}`;
}

export function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const KEY = /^plk_[A-Za-z0-9_-]{43}$/;
const LINK_ID = /^lnk_[A-Za-z0-9_-]{8,64}$/;
const validUsername = (u: unknown): u is string => typeof u === 'string' && u.length >= 1 && u.length <= 64 && !/[\u0000-\u001f\u007f]/.test(u);

async function call(cfg: PrismConfig, init: RequestInit & { key?: string }): Promise<Response> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (init.body) headers['content-type'] = 'application/json';
  if (init.key) headers.authorization = `Bearer ${init.key}`;
  return fetch(`${cfg.baseUrl}/api/link`, { ...init, headers, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
}

export type Exchange = { key: string; linkId: string; username: string };

// Swaps the one-time code for the link key. null on any refusal or malformed answer.
export async function exchangeCode(cfg: PrismConfig, code: string, verifier: string): Promise<Exchange | null> {
  const res = await call(cfg, {
    method: 'POST',
    body: JSON.stringify({ action: 'token', client_id: cfg.clientId, client_secret: cfg.clientSecret, code, code_verifier: verifier, redirect_uri: cfg.redirectUri }),
  });
  if (res.status !== 200) return null;
  const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!j || typeof j.key !== 'string' || !KEY.test(j.key) || typeof j.linkId !== 'string' || !LINK_ID.test(j.linkId) || !validUsername(j.username)) return null;
  return { key: j.key, linkId: j.linkId, username: j.username };
}

// 'active' with the current username, 'gone' on 401 (unlinked, banned or deleted on Prism), or 'unknown'.
export async function checkKey(cfg: PrismConfig, key: string): Promise<{ state: 'active'; linkId: string; username: string } | { state: 'gone' | 'unknown' }> {
  try {
    const res = await call(cfg, { method: 'GET', key });
    if (res.status === 401) return { state: 'gone' };
    if (res.status !== 200) return { state: 'unknown' };
    const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!j || typeof j.linkId !== 'string' || !validUsername(j.username)) return { state: 'unknown' };
    return { state: 'active', linkId: j.linkId, username: j.username };
  } catch {
    return { state: 'unknown' };
  }
}

// true when Prism confirms the link is gone (200, also when it was already gone, or 401 for a dead key).
export async function unlinkKey(cfg: PrismConfig, key: string): Promise<boolean> {
  try {
    const res = await call(cfg, { method: 'POST', key, body: JSON.stringify({ action: 'unlink' }) });
    return res.status === 200 || res.status === 401;
  } catch {
    return false;
  }
}

export const LINK_STATE_COOKIE = 'xtal_prism_state';
