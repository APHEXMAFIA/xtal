// POST /link/prism/start (form button in Settings) — begins linking a Prism account: records the
// encrypted PKCE verifier under the hash of a fresh state, keeps the state in a short-lived HttpOnly
// cookie, and sends the player to Prism's Allow page. Same-site form posts only.
import { NextResponse } from 'next/server';
import { sameOrigin } from '@/lib/server/http';
import { LINK_STATE_COOKIE, authorizeUrl, newLinkSecrets, prismConfig, seal, sha256hex } from '@/lib/server/prism';
import { currentUserId, secretClient, userClient } from '@/lib/server/supabase';

export async function POST(request: Request) {
  const cfg = prismConfig();
  const to = (path: string) => {
    const res = NextResponse.redirect(new URL(path, cfg?.redirectUri ?? request.url), 303);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  };
  if (!sameOrigin(request)) return new Response(null, { status: 403 });
  if (!cfg) return to('/settings?prism=unavailable');
  const uid = await currentUserId(await userClient());
  if (!uid) return to('/sign-in?next=/settings');
  const { state, verifier, challenge } = newLinkSecrets();
  const { data, error } = await secretClient().rpc('server_prism_start', {
    p_user_id: uid, p_state_hash: sha256hex(state), p_verifier_enc: seal(verifier, cfg.encKey),
  });
  if (error) return to(`/settings?prism=${error.message === 'RATE_LIMITED' ? 'rate_limited' : 'error'}`);
  if (data === 'ALREADY_LINKED') return to('/settings?prism=already_linked_here');
  if (data !== 'STARTED') return to('/settings?prism=unavailable');
  const res = NextResponse.redirect(authorizeUrl(cfg, state, challenge), 303);
  res.headers.set('Cache-Control', 'no-store');
  res.cookies.set(LINK_STATE_COOKIE, state, {
    httpOnly: true, sameSite: 'lax', secure: cfg.redirectUri.startsWith('https:'), path: '/link/prism', maxAge: 600,
  });
  return res;
}
