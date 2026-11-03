// GET /link/prism — Prism's return address (?code=&state= or ?error=&state=). The state must match the
// HttpOnly cookie set by /link/prism/start and a pending link of the same signed-in account. The code is
// swapped for the link key here, on the server; the key is stored encrypted and never sent to the browser.
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { LINK_STATE_COOKIE, exchangeCode, open, prismConfig, sameText, seal, sha256hex, unlinkKey } from '@/lib/server/prism';
import { currentUserId, secretClient, userClient } from '@/lib/server/supabase';

export async function GET(request: Request) {
  const cfg = prismConfig();
  const back = (result: string) => {
    const res = NextResponse.redirect(new URL(`/settings?prism=${result}`, cfg?.redirectUri ?? request.url), 303);
    res.cookies.set(LINK_STATE_COOKIE, '', { httpOnly: true, sameSite: 'lax', path: '/link/prism', maxAge: 0 });
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('Referrer-Policy', 'no-referrer');
    return res;
  };
  if (!cfg) return back('unavailable');
  const query = new URL(request.url).searchParams;
  const state = query.get('state') ?? '';
  const expected = (await cookies()).get(LINK_STATE_COOKIE)?.value ?? '';
  if (!state || !expected || !sameText(state, expected)) return back('error');
  const uid = await currentUserId(await userClient());
  if (!uid) return back('signed_out');
  const admin = secretClient();
  const { data: verifierEnc, error } = await admin.rpc('server_prism_finish', { p_user_id: uid, p_state_hash: sha256hex(state) });
  if (error) return back('error');
  if (typeof verifierEnc !== 'string') return back('expired');

  const refused = query.get('error');
  if (refused === 'access_denied') return back('cancelled');
  if (refused === 'already_linked') return back('prism_already_linked');
  const code = query.get('code');
  if (refused || !code || code.length > 512) return back('error');

  let exchanged = null;
  try {
    exchanged = await exchangeCode(cfg, code, open(verifierEnc, cfg.encKey));
  } catch {
    exchanged = null;
  }
  if (!exchanged) return back('error');
  const saved = await admin.rpc('server_prism_save', {
    p_user_id: uid, p_link_id: exchanged.linkId, p_username: exchanged.username, p_key_enc: seal(exchanged.key, cfg.encKey),
  });
  if (saved.error || saved.data !== 'LINKED') {
    // Never leave a link on Prism that XTAL does not hold.
    if (!(await unlinkKey(cfg, exchanged.key))) await admin.rpc('server_prism_queue_add', { p_key_enc: seal(exchanged.key, cfg.encKey) });
    return back(saved.data === 'ALREADY_LINKED' ? 'already_linked_here' : 'error');
  }
  return back('linked');
}
