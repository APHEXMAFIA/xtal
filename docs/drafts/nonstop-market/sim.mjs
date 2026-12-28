// Drive the real engine SQL over simulated days on PGlite and print what a player would see.
//   node sim.mjs run <today|new> <secret> <days> [name] ['{"config":override}']   -> out/<name>-<secret>.json
//   node sim.mjs report <name> [<name> ...]
// "today" = base-commit database with the live settings (15 s steps). "new" = the same database after apply.sql.
// The market is stepped directly (engine_step), so "today" is its best case: somebody watching all the time.
import fs from 'node:fs';
import { setup, secretSql, setSql } from '../tune/lib.mjs';
const here = new URL('.', import.meta.url).pathname;

async function run(mode, secret, days, name, override) {
  const { db, q, season, ids, s0 } = await setup();
  await db.exec(setSql({ swing_anchor_since_step: s0, swing_event_since_step: s0 }));
  if (mode === 'new') {
    await db.exec('select xtal_private.admin_schedule_jobs(true)');
    await db.exec(fs.readFileSync(here + 'apply.sql', 'utf8'));
  }
  if (override) await db.exec(setSql(JSON.parse(override)));
  await db.exec(secretSql(season, secret));
  const cfg = (await q('select * from xtal_private.engine_config'))[0];
  const step = cfg.step_seconds;
  const a = Date.parse('2026-12-28T15:00:00Z') / 1000 / step;            // Monday 07:00 Los Angeles
  const N = Math.round(86400 / step * days);
  const chunk = 360;
  const t0 = Date.now();
  for (let x = a, i = 0; x < a + N; x += chunk, i++) {
    await db.exec(`select pg_temp.run(${season},${x},${Math.min(a + N, x + chunk) - 1},array[${ids}]::bigint[])`);
    await db.exec('delete from xtal_private.price_ticks');
    await db.exec('vacuum public.pools'); await db.exec('vacuum xtal_private.market_state');
    await db.exec('vacuum xtal_private.price_ticks');
    if (mode === 'new') await db.exec('vacuum xtal_private.engine_flow');
  }
  const ms = Date.now() - t0;
  const rows = (await db.query('select s,t,cash,rot,ah from samp order by s,t')).rows;
  const pools = await q('select ticker_id,cash,coins,rot_limit,rot_up_limit,seed_cash,seed_coins from public.pools order by ticker_id');
  const inv = (await q('select xtal_private.check_invariants() v'))[0].v;
  const errors = (await q('select count(*)::int n from xtal_private.engine_errors'))[0].n;

  // one row per 5 seconds of wall clock, per coin
  const rep = step / 5;
  const by = ids.map(() => ({ p: [], ah: [], pin: 0, n: 0, lo: Infinity, hi: 0 }));
  for (const r of rows) {
    const i = ids.indexOf(Number(r.t)), P = pools[i], c = by[i];
    const price = Number(r.cash) / Number(P.coins) * 1e4;                  // XT per coin, as displayed
    for (let k = 0; k < rep; k++) { c.p.push(price); c.ah.push(r.ah); }
    const rot = Number(r.rot);
    if (rot <= -Number(P.rot_limit) + Number(r.cash) * 0.04 || rot >= Number(P.rot_up_limit) - Number(r.cash) * 0.04) c.pin++;
    c.n++;
    const mult = price / (Number(P.seed_cash) / Number(P.seed_coins) * 1e4);
    c.lo = Math.min(c.lo, mult); c.hi = Math.max(c.hi, mult);
  }
  const out = { name, secret, days, mode, step, ms, inv, errors, coins: [] };
  for (const c of by) {
    const p = c.p, n = p.length;
    const cnt = { day: [0, 0, 0], night: [0, 0, 0] };                       // intervals, changed, changed at 2 decimals
    for (let j = 1; j < n; j++) {
      const k = cnt[c.ah[j] ? 'night' : 'day']; k[0]++;
      if (p[j] !== p[j - 1]) k[1]++;
      if (p[j].toFixed(2) !== p[j - 1].toFixed(2)) k[2]++;
    }
    // what a watching browser shows: it asks every poll_ms + ~0.5 s jitter + ~0.3 s round trip
    const see = { day: [0, 0, 0], night: [0, 0, 0] };                       // seconds, visible changes (2 dp), (exact)
    let t = 0, last = p[0];
    while (true) {
      const ah = c.ah[Math.floor(t / 5)];
      const period = (mode === 'today' && !override ? (ah ? cfg.poll_after_hours_ms : cfg.poll_normal_ms)
        : (ah ? cfg.poll_after_hours_ms : cfg.poll_normal_ms)) / 1000 + 0.8;
      t += period;
      if (t >= n * 5) break;
      const v = p[Math.floor(t / 5)], k = see[ah ? 'night' : 'day'];
      k[0] += period;
      if (v.toFixed(2) !== last.toFixed(2)) k[1]++;
      if (v !== last) k[2]++;
      last = v;
    }
    const moves = {};
    for (const [label, h, stride] of [['5s', 1, 1], ['1m', 12, 3], ['5m', 60, 12], ['1h', 720, 60]]) {
      moves[label] = { day: [], night: [] };
      for (let j = 0; j + h < n; j += stride) moves[label][c.ah[j] ? 'night' : 'day'].push(Math.abs(p[j + h] / p[j] - 1));
    }
    const range = [];
    for (let d = 0; d + 17280 <= n; d += 17280) {
      let lo = Infinity, hi = 0;
      for (let j = d; j < d + 17280; j++) { if (p[j] < lo) lo = p[j]; if (p[j] > hi) hi = p[j]; }
      range.push(hi / lo - 1);
    }
    // price-pause triggers: 25% against the price 300 s earlier, then 180 s pause and a fresh window
    let pauses = 0, near = 0, max5m = 0, blind = -1, blind15 = -1;
    for (let j = 60; j < n; j++) {
      const m = Math.abs(p[j] / p[j - 60] - 1);
      if (m > max5m) max5m = m;
      if (m >= 0.25 && j > blind) { pauses++; blind = j + 96; }
      if (m >= 0.15 && j > blind15) { near++; blind15 = j + 96; }
    }
    out.coins.push({ cnt, see, moves, range, pauses, near, max5m, pin: c.pin / c.n, lo: c.lo, hi: c.hi });
  }
  fs.mkdirSync(here + 'out', { recursive: true });
  fs.writeFileSync(`${here}out/${name}-${secret}.json`, JSON.stringify(out));
  console.log(name, secret, 'sim ms/step', (ms / N).toFixed(1), 'invariant violations', inv.length, 'engine errors', errors);
}

function report(names) {
  const q = (a, p) => { const b = Float64Array.from(a).sort(); return b[Math.min(b.length - 1, Math.floor(p * b.length))]; };
  const sum = a => a.reduce((s, x) => s + x, 0);
  const pc = (x, d = 2) => (100 * x).toFixed(d);
  for (const name of names) {
    const R = fs.readdirSync(here + 'out').filter(f => f.startsWith(name + '-') && f.endsWith('.json'))
      .map(f => JSON.parse(fs.readFileSync(here + 'out/' + f)));
    if (!R.length) { console.log(name, 'no results'); continue; }
    const C = R.flatMap(r => r.coins);
    const coinDays = sum(R.map(r => r.days * r.coins.length)), days = sum(R.map(r => r.days));
    console.log(`\n== ${name}: ${R.length} runs, ${days} simulated days, step ${R[0].step}s, invariant violations ${sum(R.map(r => r.inv.length))}, engine errors ${sum(R.map(r => r.errors))}`);
    for (const k of ['day', 'night']) {
      const cnt = [0, 1, 2].map(i => sum(C.map(c => c.cnt[k][i])));
      const see = [0, 1, 2].map(i => sum(C.map(c => c.see[k][i])));
      console.log(` ${k.padEnd(5)} 5 s intervals with a price change: ${pc(cnt[1] / cnt[0], 1)}% (at 2 decimals ${pc(cnt[2] / cnt[0], 1)}%) | watcher sees a new number every ${(see[0] / see[1]).toFixed(1)} s at 2 decimals, ${(see[0] / see[2]).toFixed(1)} s at 4`);
    }
    for (const h of ['5s', '1m', '5m', '1h']) {
      const line = ['day', 'night'].map(k => {
        const a = C.flatMap(c => c.moves[h][k]);
        return `${k} med ${pc(q(a, .5))} p90 ${pc(q(a, .9))} p99 ${pc(q(a, .99))} max ${pc(q(a, 1), 1)}`;
      });
      console.log(` move % over ${h.padEnd(2)}: ${line.join(' | ')}`);
    }
    const range = C.flatMap(c => c.range);
    console.log(` daily range % (high/low per coin per day): med ${pc(q(range, .5), 1)} mean ${pc(sum(range) / range.length, 1)} p10 ${pc(q(range, .1), 1)} p90 ${pc(q(range, .9), 1)} max ${pc(q(range, 1), 1)}`);
    console.log(` pause triggers per day, all coins: ${(sum(C.map(c => c.pauses)) / coinDays * 4).toFixed(2)} (5-min moves of 15%+: ${(sum(C.map(c => c.near)) / coinDays * 4).toFixed(2)}; largest 5-min move ${pc(Math.max(...C.map(c => c.max5m)), 1)}%)`);
    console.log(` time at band limit: ${pc(sum(C.map(c => c.pin)) / C.length, 1)}% | price vs season start: lowest ${Math.min(...C.map(c => c.lo)).toFixed(2)}x highest ${Math.max(...C.map(c => c.hi)).toFixed(2)}x`);
  }
}

const [, , cmd, ...args] = process.argv;
if (cmd === 'run') await run(args[0], args[1], Number(args[2]), args[3] ?? args[0], args[4]);
else if (cmd === 'report') report(args);
else console.log('usage: see the top of this file');
