// Real-backend candidate test: minimum-size LOSI full exit through the actual five-minute cooldown.
import {test,expect} from '@playwright/test';
import {addCode,afterOpening,closeAll,connect,invariants,wipe} from '../tests/helpers';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const base=process.env.XTAL_E2E_URL??'http://127.0.0.1:3482';
if(!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw Error('loopback app required');
const evidenceDir=join(tmpdir(),'xtal-remediation-browser-evidence');
mkdirSync(evidenceDir,{recursive:true,mode:0o700});
const password='synthetic-audit-password-only';
test.setTimeout(420000);
test.use({actionTimeout:15000});
test('two real players: queue, admission, LOSI buy, five-minute cooldown, exact sell, portfolio, ranking, signout',async({browser})=>{
 const db=await connect();
 const contexts=[];
 const admissionJobs=(await db.query(`select jobname,schedule,command from cron.job where jobname='xtal_launch_queue_admit'`)).rows;
 try {
  await wipe(db);await afterOpening(db);
  await db.query(`select cron.unschedule(jobname) from cron.job where jobname='xtal_launch_queue_admit'`);
  const values={START_BALANCE:5000,FEE_BPS:100,MAX_TRADE_PCT_BPS:500,MIN_TRADE:100,POOL_SEED_CASH:150000,TRADING_HALTED:0,JOIN_RATE_LIMIT:60,JOIN_RATE_WINDOW_SECONDS:900,TRADE_MIN_INTERVAL_MS:2000,SELL_COOLDOWN_SECONDS:300,PRICE_BAND_BPS:2500,PRICE_BAND_WINDOW_SECONDS:300,PRICE_BAND_PAUSE_SECONDS:180};
  await db.query(`update public.config c set value=o.value::bigint from jsonb_each_text($1::jsonb) o(key,value) where c.key=o.key`,[JSON.stringify(values)]);
  await db.query(`select setval(pg_get_serial_sequence('public.seasons','id'),1,true);select setval(pg_get_serial_sequence('public.tickers','id'),4,true)`);
  for(const [symbol,name,price] of [['XTAL','XTAL Coin',2400],['ROGUE','Rogue Coin',400],['APHEX','Aphex Coin',1500],['LOSI','LOSI Coin',5200]]) {
   const r=await db.query(`insert into public.tickers(symbol,name,start_price,approved,approved_at) values($1,$2,$3,true,now()) returning id`,[symbol,name,price]);expect(r.rows[0].id).toBeDefined();
  }
  await db.query(`select xtal_private.admin_start_first_season(now()+interval '4 days');update xtal_private.engine_config set engine_enabled=false`);
  const pages=[];
  for(const [index,name] of ['audit_alpha','audit_bravo'].entries()){
   const ctx=await browser.newContext({viewport:{width:index?768:390,height:900},baseURL:base});contexts.push(ctx);
   const page=await ctx.newPage();pages.push(page);
   await page.goto(`/join#c=${await addCode(db)}`);
   await page.locator('input[name=username]').fill(name);await page.locator('input[name=password]').fill(password);
   await page.getByRole('button',{name:/join|create/i}).first().click();
   await expect(page.getByText('You’re in the queue.')).toBeVisible();
   await page.reload();await expect(page.getByText('You’re in the queue.')).toBeVisible();
  }
  const alpha=pages[0],bravo=pages[1];
  const errors:string[]=[];alpha.on('pageerror',e=>errors.push(e.message));
  expect((await db.query(`select count(*)::int n from xtal_private.launch_queue where admitted_at is null`)).rows[0].n).toBe(2);
  await alpha.request.post('/api/xtal/sign-out',{headers:{origin:base},data:{}});
  await alpha.goto('/sign-in');await alpha.locator('input[name=username]').fill('audit_alpha');await alpha.locator('input[name=password]').fill(password);await alpha.getByRole('button',{name:/sign in/i}).first().click();
  await expect(alpha.getByText('You’re in the queue.')).toBeVisible();
  expect((await db.query(`select xtal_private.admit_launch_batch() n`)).rows[0].n).toBe(2);
  for(const page of pages){await page.reload();await expect(page.getByRole('heading',{name:'Market',exact:true})).toBeVisible();await expect(page.locator('.ticker-card')).toHaveCount(4);}
  for(const width of [390,768,1440]){await alpha.setViewportSize({width,height:900});expect(await alpha.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);}
  await alpha.locator('.ticker-card').filter({hasText:'LOSI'}).click();
  const dialog=alpha.locator('dialog[open]');
  await dialog.getByLabel('Cash to spend',{exact:true}).fill('1');await dialog.locator('.trade-button').click();
  await expect(dialog.locator('.quote')).toContainText('0.02');
  await alpha.screenshot({path:join(evidenceDir,'losi-quantity.png')});
  await expect(dialog.locator('.trade-button')).toHaveText('Confirm buy');
  let submissions=0;alpha.on('request',r=>{if(r.url().endsWith('/api/xtal/trade')&&r.method()==='POST')submissions++;});
  await Promise.all([dialog.locator('.trade-button').click(),dialog.locator('.trade-button').click()]);
  await expect(dialog.locator('.quote')).toContainText('Receipt #');expect(submissions).toBe(1);
  const buyAt=Date.now();
  const id=(await db.query(`select user_id from public.profiles where username='audit_alpha'`)).rows[0].user_id;
  const held=(await db.query(`select coins::text from public.holdings where user_id=$1 and coins>0`,[id])).rows[0].coins;
  await dialog.getByRole('button',{name:'Sell',exact:true}).click();await dialog.getByRole('button',{name:/Use all LOSI/}).click();
  await expect(dialog.locator('.trade-button')).toBeDisabled();await expect(dialog).toContainText(/wait|sell after|cooldown/i);
  expect(submissions).toBe(1);
  const privateResult=await bravo.request.get('/api/xtal/trades');expect(privateResult.status()).toBe(200);expect((await privateResult.json()).trades).toEqual([]);
  console.log('Real UI buy complete; waiting out the actual 300-second sell cooldown.');
  await alpha.waitForTimeout(Math.max(0,buyAt+301000-Date.now()));
  // A pointer interaction inside the modal resumes polling; the background resume
  // button is intentionally outside the modal's interactive subtree.
  await dialog.getByLabel('Coins to sell',{exact:true}).click();
  await expect(dialog.locator('.trade-button')).toBeEnabled();
  const exactInput=await dialog.getByLabel('Coins to sell',{exact:true}).inputValue();
  const [whole,fraction='']=exactInput.split('.');expect(BigInt(whole+fraction.padEnd(6,'0')).toString()).toBe(held);
  const request=alpha.waitForRequest(r=>r.url().endsWith('/api/xtal/trade')&&r.method()==='POST');
  await dialog.locator('.trade-button').click();await expect(dialog.locator('.trade-button')).toHaveText('Confirm sell');await dialog.locator('.trade-button').click();
  expect((await request).postDataJSON().amount).toBe(held);
  await expect(dialog.locator('.quote')).toContainText('Receipt #');expect(submissions).toBe(2);
  expect((await db.query(`select count(*)::int n from public.holdings where user_id=$1 and coins>0`,[id])).rows[0].n).toBe(0);
  expect(await invariants(db)).toEqual([]);
  await dialog.getByRole('button',{name:/close/i}).first().click();
  await alpha.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Portfolio',exact:true}).click();
  await expect(alpha.getByRole('heading',{name:'Portfolio',exact:true})).toBeVisible();
  await alpha.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Leaderboard',exact:true}).click();
  await expect(alpha.getByRole('heading',{name:'Leaderboard',exact:true})).toBeVisible();
  const seasonLabel=await alpha.locator('#leaderboard-season').textContent();
  await alpha.request.post('/api/xtal/sign-out',{headers:{origin:base},data:{}});
  await alpha.goto('/sign-in');await alpha.locator('input[name=username]').fill('audit_alpha');await alpha.locator('input[name=password]').fill(password);await alpha.getByRole('button',{name:/sign in/i}).first().click();await expect(alpha.getByRole('heading',{name:'Market',exact:true})).toBeVisible();
  expect(errors).toEqual([]);
  writeFileSync(join(evidenceDir,'real-ui.json'),JSON.stringify({buySellSubmissions:submissions,heldAtoms:held,seasonLabel,consoleErrors:errors,actualCooldownSeconds:300,viewports:[390,768,1440],engine:false},null,2));
 } finally {for(const ctx of contexts)await ctx.close();
  for(const j of admissionJobs) await db.query(`select cron.schedule($1,$2,$3)`,[j.jobname,j.schedule,j.command]);
  await closeAll();}
});
