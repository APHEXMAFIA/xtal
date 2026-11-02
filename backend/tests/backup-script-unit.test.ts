import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, statSync, symlinkSync, realpathSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import {createHash} from 'node:crypto';
const script = new URL('../scripts/backup.sh', import.meta.url).pathname;
test('backup rejects target overrides; protects exports, records checksum, forces verified remote TLS', () => {
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'xtal-backup-unit-'));
 try {
  const bin=join(dir,'bin'); mkdirSync(bin);
  writeFileSync(join(bin,'pg_dump'), '#!/bin/sh\nprintf "%s\\n" "$@" > "$XTAL_TEST_ARGS"\nprintf "%s|%s|%s" "$PGSSLMODE" "$PGSSLROOTCERT" "$PGHOSTADDR" > "$XTAL_TEST_TLS"\nprintf "COPY auth.users \\nCOPY public.ledger \\n"\n', {mode:0o755});
  const argsFile=join(dir,'args'), tlsFile=join(dir,'tls'), ca=join(dir,'ca.crt'); writeFileSync(ca,'synthetic CA fixture');
  const run=(url:string,out='out', extra:Record<string,string>={})=>spawnSync('bash',[script,join(dir,out)],{encoding:'utf8',env:{...process.env,PATH:`${bin}:${process.env.PATH}`,XTAL_DATABASE_URL:url,PGPASSWORD:'synthetic',XTAL_DATABASE_CA:ca,XTAL_TEST_ARGS:argsFile,XTAL_TEST_TLS:tlsFile,PGHOSTADDR:'192.0.2.1',...extra}});
  const local='postgresql://127.0.0.1:55422/postgres';
  const remote='postgresql://postgres.nabjcpynsvmafijknawd@aws-1-us-east-2.pooler.supabase.com:5432/postgres';
  for(const url of [
   'postgresql://localhost.attacker.invalid:55422/postgres',
   'postgresql://attacker.invalid/postgres?host=localhost',
   'postgresql://127.0.0.1:5432/postgres',
   'https://127.0.0.1:55422/postgres',
   'postgresql://postgres.someoneelse@aws-0-us-east-2.pooler.supabase.com:5432/postgres',
   remote.replace(':5432',':6543'), remote.replace('.com:', '.com.attacker.invalid:'),
   remote+'?host=attacker.invalid',remote+'?sslmode=disable',remote+'#ignored',
   remote.replace('@',':synthetic@'),local+'?host=attacker.invalid',
  ]) assert.notEqual(run(url).status,0,'unsafe target must fail');
  assert.notEqual(run(remote,'missing-ca',{XTAL_DATABASE_CA:'/nonexistent/xtal-ca'}).status,0);
  const remoteResult=run(remote,'pooler');assert.equal(remoteResult.status,0,remoteResult.stderr);
  assert.equal(readFileSync(tlsFile,'utf8'),`verify-full|${ca}|`);
  mkdirSync(join(dir,'repo','.git'),{recursive:true});
  assert.notEqual(run(local,'repo/private').status,0);
  symlinkSync(join(dir,'out'),join(dir,'linked'));
  assert.notEqual(run(local,'linked/private').status,0);
  const result=run(local);assert.equal(result.status,0,result.stderr);
  assert.match(readFileSync(tlsFile,'utf8'),/^disable\|/);
  const args=readFileSync(argsFile,'utf8');
  for(const sel of ['auth.users','auth.identities','public.*','xtal_private.*','--exclude-table-data=xtal_private.operator_sessions']) assert.ok(args.includes(sel));
  const filename=result.stdout.match(/wrote (.+\.sql\.gz) /)?.[1];assert.ok(filename);
  const bytes=readFileSync(filename);assert.match(gunzipSync(bytes).toString(),/COPY public\.ledger/);
  const manifest=JSON.parse(readFileSync(join(filename,'..','manifest.json'),'utf8'));
  assert.equal(manifest.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.equal(manifest.environment,'local');assert.equal(manifest.offsite_copy,'NOT VERIFIED');
  assert.equal(statSync(filename).mode&0o777,0o600);assert.equal(statSync(join(filename,'..')).mode&0o777,0o700);
  writeFileSync(join(bin,'pg_dump'),'#!/bin/sh\nprintf "partial"\nexit 1\n',{mode:0o755});
  assert.notEqual(run(local,'failed').status,0);
  assert.deepEqual(readdirSync(join(dir,'failed')),[]);
 } finally {rmSync(dir,{recursive:true,force:true});}
});


test('Docker fallback works on the system Bash without native pg_dump; local mapping and remote CA mount are explicit',()=>{
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'xtal-backup-docker-'));
 try {
  const bin=join(dir,'bin');mkdirSync(bin);
  // Whitelist utilities so an installed native pg_dump cannot bypass this branch.
  for(const name of ['bash','node','mkdir','chmod','date','mktemp','rm','rmdir','grep','gzip','du','cut']) {
   const found=spawnSync('sh',['-c','command -v "$1"','sh',name],{encoding:'utf8'});
   assert.equal(found.status,0,name);symlinkSync(found.stdout.trim(),join(bin,name));
  }
  const argsFile=join(dir,'args'),ca=join(dir,'ca.crt');writeFileSync(ca,'synthetic CA fixture');
  writeFileSync(join(bin,'docker'),'#!/bin/sh\nprintf "%s\\n" "$@" > "$XTAL_TEST_ARGS"\nprintf "COPY auth.users \\nCOPY public.ledger \\n"\n',{mode:0o755});
  const run=(url:string,label:string)=>spawnSync('bash',[script,join(dir,label)],{encoding:'utf8',env:{...process.env,PATH:bin,XTAL_DATABASE_URL:url,PGPASSWORD:'synthetic',XTAL_DATABASE_CA:ca,XTAL_TEST_ARGS:argsFile}});
  const local=run('postgresql://127.0.0.1:55422/postgres','local');assert.equal(local.status,0,local.stderr);
  assert.match(readFileSync(argsFile,'utf8'),/postgresql:\/\/host\.docker\.internal:55422\/postgres/);
  const remote=run('postgresql://postgres.nabjcpynsvmafijknawd@aws-1-us-east-2.pooler.supabase.com:5432/postgres','remote');assert.equal(remote.status,0,remote.stderr);
  const args=readFileSync(argsFile,'utf8');assert.ok(args.includes(ca+':/xtal-ca.crt:ro'));assert.ok(args.includes('PGSSLROOTCERT=/xtal-ca.crt'));
 } finally {rmSync(dir,{recursive:true,force:true});}
});
