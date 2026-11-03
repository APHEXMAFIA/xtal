// Seeds two synthetic players on a DISPOSABLE stack through the real join route, for a browser check of
// Friends and the cash ranking. Same guards as the tests. Password comes from a local file, never printed.
//   XTAL_APP_URL=http://127.0.0.1:3620 XTAL_DISPOSABLE_DB=<id> XTAL_SUPABASE_WORKDIR=<dir> npx tsx scripts/seed-social-ui.ts <password file>
import { readFileSync } from 'node:fs';
import { addCode, admit, closeAll, connect, freshSeason } from '../tests/helpers.ts';

const APP = process.env.XTAL_APP_URL ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(APP)) throw new Error('XTAL_APP_URL must be a local address');
const password = readFileSync(process.argv[2], 'utf8').trim();
const c = await connect();
await freshSeason(c, 2);
for (const [i, username] of ['social_alpha', 'social_bravo'].entries()) {
  const r = await fetch(APP + '/api/xtal/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: APP, 'x-forwarded-for': `10.7.0.${i + 1}` },
    body: JSON.stringify({ username, password, code: await addCode(c) }),
  });
  if (r.status !== 200) throw new Error(`join ${username}: ${r.status}`);
  await admit(c, (await c.query('select user_id from public.profiles where username = $1', [username])).rows[0].user_id);
}
await c.query(`update public.wallets set cash = 4200 where user_id = (select user_id from public.profiles where username = 'social_bravo')`);
console.log('seeded social_alpha, social_bravo');
await closeAll();
