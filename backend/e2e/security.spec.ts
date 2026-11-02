// Security regression through the real app and the real Data API, with real player sessions (never the service role
// as a player). LOCAL stack only.
import { expect, test } from '@playwright/test';
import { local } from '../tests/helpers.ts';
import { BASE, apiTrade, closeAll, joinPlayer, q, q1, seedWorld, tickerId, waitForTradeSpacing, type Player } from './support.ts';

test.describe.configure({ mode: 'serial' });
test.afterAll(closeAll);

let A: Player, B: Player;

// The Supabase session token of a player, taken from that player's own cookies (what the app itself uses).
async function accessToken(p: Player): Promise<string> {
  const cookies = (await p.ctx.cookies()).filter((c) => /auth-token/.test(c.name)).sort((a, b) => a.name.localeCompare(b.name));
  const raw = decodeURIComponent(cookies.map((c) => c.value).join(''));
  const json = raw.startsWith('base64-') ? Buffer.from(raw.slice(7), 'base64url').toString() : raw;
  return JSON.parse(json).access_token as string;
}

test('setup: two players, one with a position', async ({ browser }) => {
  await seedWorld({ engine: false });
  A = await joinPlayer(browser, 'qa_sec_a');
  B = await joinPlayer(browser, 'qa_sec_b');
  expect((await apiTrade(B.page, await tickerId('MOON'), 'buy', '1500')).status()).toBe(200);
});

test('signed-out callers cannot use any app route (401), and private routes are never cached', async ({ browser }) => {
  const anon = await browser.newContext({ baseURL: BASE });
  const req = anon.request;
  const moon = await tickerId('MOON');
  const gets = ['/api/xtal/snapshot', '/api/xtal/market', '/api/xtal/trades', '/api/xtal/leaderboard', '/api/xtal/profile', `/api/xtal/ticks?ticker=${moon}`, `/api/xtal/chart?ticker=${moon}&minutes=60`];
  for (const g of gets) expect((await req.get(g)).status(), g).toBe(401);
  for (const [path, body] of [['/api/xtal/trade', { tickerId: moon, side: 'buy', amount: '1000' }], ['/api/xtal/quote', { tickerId: moon, side: 'buy', amount: '1000' }]] as const) {
    expect((await req.post(path, { data: body, headers: { origin: BASE } })).status(), path).toBe(401);
  }
  // signed-in responses are not cacheable
  const r = await A.page.request.get('/api/xtal/snapshot');
  expect(r.headers()['cache-control']).toMatch(/no-store/);
  await anon.close();
});

test('Player A cannot read or change Player B through the app routes', async () => {
  const bId = (await q1(`select user_id::text id from public.profiles where username = 'qa_sec_b'`)).id;
  for (const path of ['/api/xtal/trades', '/api/xtal/snapshot', '/api/xtal/profile', '/api/xtal/market']) {
    for (const probe of [`?user_id=${bId}`, `?userId=${bId}`, `?user=qa_sec_b`]) {
      const body = JSON.stringify(await (await A.page.request.get(path + probe)).json());
      expect(body, `${path}${probe}`).not.toContain(bId);
      expect(body, `${path}${probe}`).not.toContain('qa_sec_b');
    }
  }
  const mine = await (await A.page.request.get('/api/xtal/trades')).json();
  expect(JSON.stringify(mine)).not.toContain('"buy"');                                  // A has no trades yet; B's are invisible
  const snap = await (await A.page.request.get('/api/xtal/snapshot')).json();
  expect(snap.snapshot.holdings).toEqual([]);
  // an injected user id in a trade body is ignored: the actor is always the signed-in player
  const before = await q1(`select cash::text c from public.wallets w join public.profiles p on p.user_id = w.user_id where p.username = 'qa_sec_b'`);
  await waitForTradeSpacing('qa_sec_a').catch(() => {});
  const r = await A.page.request.post('/api/xtal/trade', { data: { tickerId: await tickerId('PIXL'), side: 'buy', amount: '1000', userId: bId, user_id: bId }, headers: { origin: BASE } });
  expect(r.status()).toBe(200);
  const trade = await q1(`select p.username from public.ledger l join public.profiles p on p.user_id = l.user_id where l.type = 'buy' order by l.id desc limit 1`);
  expect(trade.username).toBe('qa_sec_a');
  expect((await q1(`select cash::text c from public.wallets w join public.profiles p on p.user_id = w.user_id where p.username = 'qa_sec_b'`)).c).toBe(before.c);
});

test('the leaderboard exposes rank, name, return and trade count only: no wealth, ids or emails', async () => {
  await q('select xtal_private.refresh_leaderboard()');
  for (const sort of ['return', 'trades']) {
    const body = await (await A.page.request.get(`/api/xtal/leaderboard?sort=${sort}`)).json();
    const keys = new Set(body.leaderboard.flatMap((r: any) => Object.keys(r)));
    expect([...keys].sort()).toEqual(['is_you', 'pct_return_bps', 'rank', 'trades', 'username']);
    expect(JSON.stringify(body)).not.toMatch(/@|user_id|cash|net_worth/);
  }
  expect((await A.page.request.get('/api/xtal/leaderboard?sort=wealth')).status()).toBe(400);
});

test('with a real player token, the Data API refuses table writes and other players\' rows (RLS and grants hold)', async () => {
  const { API_URL, ANON_KEY } = local();
  const token = await accessToken(A);
  const h = { apikey: ANON_KEY, Authorization: `Bearer ${token}`, 'content-type': 'application/json', Prefer: 'return=representation' };
  const aId = (await q1(`select user_id::text id from public.profiles where username = 'qa_sec_a'`)).id;
  const bId = (await q1(`select user_id::text id from public.profiles where username = 'qa_sec_b'`)).id;
  const snapshotBefore = JSON.stringify(await q(`select (select md5(string_agg(w::text, '|' order by w.user_id)) from public.wallets w) w, (select md5(string_agg(p::text, '|' order by p.ticker_id)) from public.pools p) p, (select count(*) from public.ledger) l`));
  const wallets = await (await fetch(`${API_URL}/rest/v1/wallets?select=user_id,cash`, { headers: h })).json();
  expect(wallets.map((w: any) => w.user_id), 'only A\'s own wallet is visible').toEqual([aId]);
  const other = await (await fetch(`${API_URL}/rest/v1/wallets?user_id=eq.${bId}&select=cash`, { headers: h })).json();
  expect(other).toEqual([]);
  for (const t of ['pools', 'profiles', 'invite_codes', 'config']) {
    const r = await fetch(`${API_URL}/rest/v1/${t}?select=*`, { headers: h });
    expect(r.status, `read ${t}`).toBeGreaterThanOrEqual(400);
  }
  const writes: [string, string, unknown][] = [
    ['PATCH', `wallets?user_id=eq.${aId}`, { cash: 999999999 }],
    ['PATCH', `wallets?user_id=eq.${bId}`, { cash: 0 }],
    ['POST', 'ledger', { type: 'grant', user_id: aId, cash_delta: 1000000 }],
    ['DELETE', 'ledger?id=gt.0', undefined],
    ['PATCH', 'pools?ticker_id=gt.0', { cash: 1 }],
    ['PATCH', `profiles?user_id=eq.${aId}`, { username: 'hacked' }],
    ['PATCH', 'config?key=eq.TRADING_HALTED', { value: 1 }],
    ['POST', 'rpc/server_weekly_reset', {}],
    ['POST', 'rpc/server_join_attempt', { p_ip_hash: 'a'.repeat(64) }],
  ];
  for (const [method, path, body] of writes) {
    const r = await fetch(`${API_URL}/rest/v1/${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    expect(r.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
  }
  const snapshotAfter = JSON.stringify(await q(`select (select md5(string_agg(w::text, '|' order by w.user_id)) from public.wallets w) w, (select md5(string_agg(p::text, '|' order by p.ticker_id)) from public.pools p) p, (select count(*) from public.ledger) l`));
  expect(snapshotAfter, 'nothing changed').toBe(snapshotBefore);
});

test('no privileged credential or server secret appears in anything the browser downloads; cookies are HttpOnly', async () => {
  const { SERVICE_ROLE_KEY } = local();
  const env = process.env;
  expect(env.JOIN_IP_HMAC_SECRET, 'set the local browser server JOIN_IP_HMAC_SECRET for this scan').toBeTruthy();
  expect(env.CRON_SECRET, 'set the local browser server CRON_SECRET for this scan').toBeTruthy();
  const secrets = [...new Set([SERVICE_ROLE_KEY, env.SUPABASE_SECRET_KEY, env.JOIN_IP_HMAC_SECRET, env.CRON_SECRET].filter((v): v is string => !!v))];
  const pages = ['/', '/sign-in', '/join', '/profile', '/settings', '/rules'];
  const files = new Set<string>();
  const seen: string[] = [];
  for (const p of pages) {
    await A.page.goto(p);
    const html = await A.page.content();
    seen.push(html);
    for (const m of html.matchAll(/\/_next\/static\/[^"'\s)]+/g)) files.add(m[0]);
  }
  for (const f of files) seen.push(await (await A.page.request.get(f)).text());
  for (const body of seen) for (const s of secrets) expect(body.includes(s), 'a secret appears in downloaded content').toBe(false);
  expect(files.size).toBeGreaterThan(5);
  const cookies = await A.ctx.cookies();
  const session = cookies.filter((c) => /auth-token|xtal_b/.test(c.name));
  expect(session.length).toBeGreaterThan(0);
  for (const c of session) { expect(c.httpOnly, c.name).toBe(true); expect(c.sameSite, c.name).toMatch(/Lax|Strict/); }
  const join = await A.page.request.get('/join');
  expect(join.headers()['referrer-policy']).toBe('no-referrer');
  test.info().annotations.push({ type: 'measured', description: `scanned ${files.size} static files and ${pages.length} pages for ${secrets.length} secrets` });
});

test('no console errors in either session', async () => {
  for (const p of [A, B]) expect(p.watch.errors.filter((e) => !/status of (400|401|403|404|409)/.test(e)), p.name).toEqual([]);
});
