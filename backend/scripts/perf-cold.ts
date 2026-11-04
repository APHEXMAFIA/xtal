// Perf (docs/PERF.md): first call on a brand-new connection vs warm calls (plpgsql compile + plan caches are per connection).
import pg from 'pg';
import { local } from '../tests/helpers.ts';
const url = local().DB_URL.replace(/\/postgres$/, `/${process.env.PERF_DB ?? 'postgres'}`);
const fns: [string, string, (c: any) => Promise<unknown[]>][] = [
  ['get_market', 'select public.get_market($1)', async (c) => [String((await c.query('select version from xtal_private.market_state')).rows[0].version)]],
  ['player_notices', 'select public.player_notices()', async () => []],
  ['get_snapshot', 'select public.get_snapshot()', async () => []],
  ['get_chart(60)', 'select public.get_chart($1, 60)', async (c) => [(await c.query('select ticker_id::text t from public.pools order by 1 limit 1')).rows[0].t]],
];
for (const [name, sql, args] of fns) {
  const cold: number[] = [], warm: number[] = [];
  for (let k = 0; k < 8; k++) {
    const c = new pg.Client({ connectionString: url }); await c.connect();
    const s = (await c.query(`select s.user_id::text u, s.id::text sid from auth.sessions s join public.profiles p using (user_id) order by random() limit 1`)).rows[0];
    for (let i = 0; i < 6; i++) {
      const a = await args(c);
      await c.query('begin');
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: s.u, role: 'authenticated', session_id: s.sid })]);
      await c.query('set local role authenticated');
      const t = process.hrtime.bigint(); await c.query(sql, a); const ms = Number(process.hrtime.bigint() - t) / 1e6;
      await c.query('commit');
      (i === 0 ? cold : warm).push(ms);
    }
    await c.end();
  }
  const avg = (x: number[]) => (x.reduce((p, q) => p + q, 0) / x.length).toFixed(2);
  console.log(`${name.padEnd(16)} first call on a new connection ${avg(cold)} ms (max ${Math.max(...cold).toFixed(1)}), warm ${avg(warm)} ms`);
}
