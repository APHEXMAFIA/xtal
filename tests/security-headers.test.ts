import test from 'node:test';
import assert from 'node:assert/strict';
import config from '../next.config';

type Header = { key: string; value: string };
const val = (h: Header[], k: string) => h.find((x) => x.key === k)?.value;

test('every page and API route refuses framing and sniffing', async () => {
  for (const r of await config.headers!()) {
    assert.equal(val(r.headers, 'X-Frame-Options'), 'DENY');
    assert.equal(val(r.headers, 'X-Content-Type-Options'), 'nosniff');
    assert.match(val(r.headers, 'Content-Security-Policy')!, /frame-ancestors 'none'/);
    assert.ok(val(r.headers, 'Permissions-Policy'));
  }
});

test('/join and /link/prism never leak their URLs (invite code, Prism code) as a referrer; other pages send origin only', async () => {
  const rules = await config.headers!();
  assert.equal(val(rules.find((r) => r.source === '/join')!.headers, 'Referrer-Policy'), 'no-referrer');
  assert.equal(val(rules.find((r) => r.source === '/link/prism')!.headers, 'Referrer-Policy'), 'no-referrer');
  const rest = rules.find((r) => r.source.startsWith('/(('))!;
  assert.equal(val(rest.headers, 'Referrer-Policy'), 'strict-origin-when-cross-origin');
  // the catch-all must not match them, or two Referrer-Policy values would collide
  const re = new RegExp(`^${rest.source}$`);
  assert.equal(re.test('/join'), false);
  assert.equal(re.test('/link/prism'), false);
  assert.equal(re.test('/link/prism/start'), true);
  assert.equal(re.test('/'), true);
  assert.equal(re.test('/api/xtal/trade'), true);
});
