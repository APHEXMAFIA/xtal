import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';

const script = new URL('../scripts/backup.sh', import.meta.url).pathname;
test('backup selects all schemas in one dump and rejects lookalike hosts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtal-backup-unit-'));
  try {
    const bin = join(dir, 'bin'); mkdirSync(bin);
    writeFileSync(join(bin, 'pg_dump'), '#!/bin/sh\nprintf "%s\\n" "$@" > "$XTAL_TEST_ARGS"\nprintf "COPY auth.users \\nCOPY public.ledger \\n"\n', { mode: 0o755 });
    const argsFile = join(dir, 'args');
    const run = (url: string, out = 'out') => spawnSync('bash', [script, join(dir, out)], {
      encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XTAL_DATABASE_URL: url, XTAL_TEST_ARGS: argsFile },
    });
    for (const url of [
      'postgresql://localhost.attacker.invalid:55422/postgres',
      'postgresql://attacker.invalid/postgres?host=localhost',
      'postgresql://127.0.0.1:5432/postgres',
      'https://127.0.0.1:55422/postgres',
      'postgresql://postgres.someoneelse@aws-0-us-east-2.pooler.supabase.com:5432/postgres',
      'postgresql://postgres.nabjcpynsvmafijknawd@aws-0-us-east-2.pooler.supabase.com:6543/postgres',
      'postgresql://postgres.nabjcpynsvmafijknawd@aws-0-us-east-2.pooler.supabase.com.attacker.invalid:5432/postgres',
      'postgresql://postgres@db.nabjcpynsvmafijknawd.supabase.co.attacker.invalid:5432/postgres',
    ]) assert.notEqual(run(url).status, 0, url);
    // The project's own session pooler is accepted (a password in the URL skips the prompt).
    assert.equal(run('postgresql://postgres.nabjcpynsvmafijknawd:x@aws-1-us-east-2.pooler.supabase.com:5432/postgres', 'pooler').status, 0);
    const result = run('postgresql://127.0.0.1:55422/postgres');
    assert.equal(result.status, 0, result.stderr);
    const args = readFileSync(argsFile, 'utf8');
    for (const selector of ['auth.users', 'auth.identities', 'public.*', 'xtal_private.*']) assert.ok(args.includes(selector));
    const filename = result.stdout.match(/wrote (.+\.sql\.gz) /)?.[1];
    assert.ok(filename);
    assert.match(gunzipSync(readFileSync(filename)).toString(), /COPY public\.ledger/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
