// POST /api/xtal/sign-out
import { ok, sameOrigin, fail } from '@/lib/server/http';
import { userClient } from '@/lib/server/supabase';

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const client = await userClient();
  await client.auth.signOut({ scope: 'local' });
  return ok({ signedOut: true });
}
