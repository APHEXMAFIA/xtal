import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
function sql(query: string) {
  if (process.env.XTAL_QUEUE_TEST_DB !== 'xtal-provision-fix') throw Error('owned disposable database required');
  try { return execFileSync('docker', ['exec', '-i', 'supabase_db_xtal-provision-fix', 'psql', '-U', 'postgres', '-d', 'postgres', '-Atq', '-v', 'ON_ERROR_STOP=1'], { input: query, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch { throw Error('Isolated fixture SQL failed; no credential details logged'); }
}
let maintenance = '';
const id = randomUUID();
const name = 'queueqa_' + id.slice(0,8);
const password = 'synthetic_queue_test_only';
const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'";
const claims = (uid: string, session: string) => `select set_config('request.jwt.claims', ${quote(JSON.stringify({ sub: uid, role: 'authenticated', session_id: session }))}, true);`;
test.beforeAll(() => {
  maintenance = sql("select coalesce(string_agg(jobname || ':' || schedule || ':' || active::text, ',' order by jobname),'') from cron.job where jobname <> 'xtal_launch_queue_admit';");
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const code = Array.from({ length:8 }, () => alphabet[randomInt(32)]).join('');
  const meta = JSON.stringify({ username:name, invite_code:code });
  sql(`begin;
    select xtal_private.admin_set_trading_halted(false);
    update public.seasons set starts_at=now()-interval '1 hour',ends_at=now()+interval '1 day' where status='open';
    update xtal_private.engine_config set engine_enabled=false;
    insert into public.invite_codes(code,batch) values(${quote(code)},'synthetic_no_queue');
    insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,raw_user_meta_data,raw_app_meta_data,created_at,updated_at,confirmation_token,recovery_token,email_change,email_change_token_new,email_change_token_current,reauthentication_token,phone_change,phone_change_token)
    values(${quote(id)},'00000000-0000-0000-0000-000000000000','authenticated','authenticated',${quote(name+'@xtal.local')},extensions.crypt(${quote(password)},extensions.gen_salt('bf')),now(),${quote(meta)}::jsonb,'{"provider":"email","providers":["email"]}',now(),now(),'','','','','','','','');
    insert into auth.identities(id,user_id,provider_id,identity_data,provider,created_at,updated_at)
    values(gen_random_uuid(),${quote(id)},${quote(id)},jsonb_build_object('sub',${quote(id)},'email',${quote(name+'@xtal.local')},'email_verified',true),'email',now(),now()); commit;`);
});
test('new enrollment is immediate and existing players do not require a queue row', async ({ page }) => {
  expect(sql(`select admitted_at is not null from xtal_private.launch_queue where user_id=${quote(id)};`)).toBe('t');
  sql(`delete from xtal_private.launch_queue where user_id=${quote(id)};`);
  let queueRequests=0;
  page.on('request', r => { if(r.url().includes('/api/xtal/queue')) queueRequests++; });
  await page.goto('/sign-in');
  await page.locator('input[name=username]').fill(name);
  await page.locator('input[name=password]').fill(password);
  await page.getByRole('button', { name:'Sign in', exact:true }).click();
  await expect(page.getByRole('heading', { name:'Market', exact:true })).toBeVisible();
  await expect(page.locator('.ticker-card')).toHaveCount(4);
  for(const width of [390,768,1440]) {
    await page.setViewportSize({width,height:900});
    await page.goto('/?view=portfolio');
    await expect(page.getByRole('heading',{name:'Portfolio',exact:true})).toBeVisible();
    await expect(page.getByText('You’re in the queue.')).toHaveCount(0);
  }
  expect(queueRequests).toBe(0);
  expect(sql(`select count(*) from xtal_private.launch_queue where user_id=${quote(id)};`)).toBe('0');
  const response=await page.request.post('/api/xtal/queue',{headers:{origin:'http://127.0.0.1:3502'},data:{}});
  expect(response.status()).toBe(200);
  expect((await response.json()).queue.admitted).toBe(true);
  expect(sql(`select admitted_at is not null from xtal_private.launch_queue where user_id=${quote(id)};`)).toBe('t');
});
test('anonymous and stale sessions remain denied; queue scheduling alone is retired', async ({ request }) => {
  expect((await request.get('/api/xtal/snapshot')).status()).toBe(401);
  const denied=sql(`begin; set local role authenticated; ${claims(id,randomUUID())} select public.market_access_allowed(); rollback;`).split('\n').at(-1);
  expect(denied).toBe('f');
  expect(sql(`select count(*) from cron.job where jobname='xtal_launch_queue_admit';`)).toBe('0');
  expect(sql("select coalesce(string_agg(jobname || ':' || schedule || ':' || active::text, ',' order by jobname),'') from cron.job where jobname <> 'xtal_launch_queue_admit';")).toBe(maintenance);
  expect(sql('select xtal_private.check_invariants();')).toBe('[]');
});
