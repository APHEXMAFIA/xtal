import assert from 'node:assert/strict';
import test from 'node:test';

// Cron and operator routes must fail closed before they touch the database.
// Env is set before the dynamic import: ESM imports are hoisted, so a static import would
// run before these assignments.
test('cron routes reject a missing or wrong bearer; beta operator routes reject an empty body', async () => {
  process.env.CRON_SECRET = 'cron-test-secret';
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= 'http://127.0.0.1:9';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??= 'dummy';
  process.env.SUPABASE_SECRET_KEY ??= 'dummy';
  process.env.JOIN_IP_HMAC_SECRET ??= 'dummy';

  const [{ GET: weekly }, { GET: invariant }, { GET: cleanup }, { POST: betaAdd }, { POST: bootstrap }] = await Promise.all([
    import('../app/api/cron/weekly-reset/route'),
    import('../app/api/cron/invariant-check/route'),
    import('../app/api/cron/beta-cleanup/route'),
    import('../app/api/xtal/beta-add/route'),
    import('../app/api/xtal/beta-bootstrap/route'),
  ]);

  const none = new Request('http://127.0.0.1/api/cron/weekly-reset');
  const wrong = new Request('http://127.0.0.1/api/cron/weekly-reset', { headers: { authorization: 'Bearer wrong' } });
  assert.equal((await weekly(none)).status, 401);
  assert.equal((await weekly(wrong)).status, 401);
  assert.equal((await invariant(none)).status, 401);
  assert.equal((await cleanup(none)).status, 401);

  const empty = () => new Request('http://127.0.0.1/api/xtal/beta-add', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal((await betaAdd(empty())).status, 400);
  assert.equal((await bootstrap(empty())).status, 400);
});
