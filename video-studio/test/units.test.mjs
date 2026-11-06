import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeInput } from '../lib/model.mjs';
import { parseDotenv, upsertDotenv, isValidKeyFormat, resolveKey } from '../lib/env.mjs';
import { parseRange } from '../lib/http.mjs';
import { isHiggsfieldUrl, extractErrorMessage, normalizeStatus } from '../lib/higgsfield.mjs';

test('normalizeInput fills documented defaults', () => {
  const r = normalizeInput({ prompt: '  a cat  ' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.input, {
    prompt: 'a cat',
    duration: 5,
    resolution: '1080p',
    aspect_ratio: 'adaptive',
    generate_audio: true,
    enable_thinking: false,
  });
});

test('normalizeInput keeps every valid field and drops unknown keys', () => {
  const r = normalizeInput({
    prompt: 'x',
    duration: 30,
    resolution: '480p',
    aspect_ratio: '9:16',
    generate_audio: false,
    enable_thinking: true,
    seed: 0,
    webhook: 'https://evil.example',
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.input, {
    prompt: 'x',
    duration: 30,
    resolution: '480p',
    aspect_ratio: '9:16',
    generate_audio: false,
    enable_thinking: true,
    seed: 0,
  });
});

test('normalizeInput rejects out-of-range and mistyped values', () => {
  const cases = [
    [{ prompt: '' }, 'prompt'],
    [{ prompt: '   ' }, 'prompt'],
    [{ prompt: 'x'.repeat(8001) }, 'prompt'],
    [{ prompt: 'x', duration: 1 }, 'duration'],
    [{ prompt: 'x', duration: 31 }, 'duration'],
    [{ prompt: 'x', duration: 5.5 }, 'duration'],
    [{ prompt: 'x', duration: '5' }, 'duration'],
    [{ prompt: 'x', resolution: '4k' }, 'resolution'],
    [{ prompt: 'x', aspect_ratio: '21:9' }, 'aspect_ratio'],
    [{ prompt: 'x', generate_audio: 'yes' }, 'generate_audio'],
    [{ prompt: 'x', seed: -1 }, 'seed'],
    [{ prompt: 'x', seed: 2147483648 }, 'seed'],
    [{ prompt: 'x', seed: '42' }, 'seed'],
  ];
  for (const [body, field] of cases) {
    const r = normalizeInput(body);
    assert.equal(r.ok, false, JSON.stringify(body));
    assert.ok(r.errors[field], `${field} error for ${JSON.stringify(body).slice(0, 60)}`);
  }
  assert.equal(normalizeInput(null).ok, false);
  assert.equal(normalizeInput([]).ok, false);
});

test('normalizeInput treats an empty or null seed as random', () => {
  assert.equal('seed' in normalizeInput({ prompt: 'x', seed: null }).input, false);
  assert.equal('seed' in normalizeInput({ prompt: 'x', seed: '' }).input, false);
  assert.equal(normalizeInput({ prompt: 'x', seed: 2147483647 }).input.seed, 2147483647);
});

test('parseDotenv handles quotes, export and comments', () => {
  const env = parseDotenv(`
# comment
export HF_KEY="abc:def"
PORT=6000 # inline comment
SINGLE='a b'
EMPTY=
`);
  assert.deepEqual(env, { HF_KEY: 'abc:def', PORT: '6000', SINGLE: 'a b', EMPTY: '' });
});

test('upsertDotenv replaces, appends and removes without touching other lines', () => {
  const start = '# keep me\nPORT=6000\nHF_KEY="old:key"\n';
  assert.equal(upsertDotenv(start, 'HF_KEY', 'new:key'), '# keep me\nPORT=6000\nHF_KEY="new:key"\n');
  assert.equal(upsertDotenv('PORT=1\n', 'HF_KEY', 'a:b'), 'PORT=1\nHF_KEY="a:b"\n');
  assert.equal(upsertDotenv(start, 'HF_KEY', null), '# keep me\nPORT=6000\n');
  assert.equal(upsertDotenv('', 'HF_KEY', 'a:b'), 'HF_KEY="a:b"\n');
  assert.equal(upsertDotenv('HF_KEY="a:b"\n', 'HF_KEY', null), '');
});

test('key format check refuses things that would break the header or .env', () => {
  assert.equal(isValidKeyFormat('3f2a-11:s3cr3t/+=_.~'), true);
  for (const bad of ['', 'nocolon', ':secret', 'id:', 'id:sec ret', 'id:"x', "id:'x", 'id:a\\b', 'i d:x', 'a\n:b']) {
    assert.equal(isValidKeyFormat(bad), false, JSON.stringify(bad));
  }
});

test('resolveKey prefers the process environment, then .env, and joins split keys', () => {
  assert.equal(resolveKey({ HF_KEY: 'env:1' }, { HF_KEY: 'file:2' }), 'env:1');
  assert.equal(resolveKey({}, { HF_KEY: 'file:2' }), 'file:2');
  assert.equal(resolveKey({ HF_CREDENTIALS: 'c:3' }, {}), 'c:3');
  assert.equal(resolveKey({ HF_API_KEY: 'id', HF_API_SECRET: 'sec' }, {}), 'id:sec');
  assert.equal(resolveKey({}, {}), '');
});

test('parseRange covers the forms browsers send', () => {
  assert.equal(parseRange(undefined, 100), null);
  assert.deepEqual(parseRange('bytes=0-', 100), { start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=10-19', 100), { start: 10, end: 19 });
  assert.deepEqual(parseRange('bytes=90-500', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-500', 100), { start: 0, end: 99 });
  for (const bad of ['bytes=100-', 'bytes=20-10', 'bytes=-', 'bytes=-0', 'items=0-1', 'bytes=0-1,5-6']) {
    assert.equal(parseRange(bad, 100), 'invalid', bad);
  }
});

test('only https higgsfield.ai URLs may receive the key', () => {
  assert.equal(isHiggsfieldUrl('https://api.higgsfield.ai/requests/1/status'), true);
  assert.equal(isHiggsfieldUrl('https://platform.higgsfield.ai/x'), true);
  assert.equal(isHiggsfieldUrl('https://higgsfield.ai/x'), true);
  assert.equal(isHiggsfieldUrl('http://api.higgsfield.ai/x'), false);
  assert.equal(isHiggsfieldUrl('https://api.higgsfield.ai.evil.com/x'), false);
  assert.equal(isHiggsfieldUrl('https://evilhiggsfield.ai/x'), false);
  assert.equal(isHiggsfieldUrl('not a url'), false);
  assert.equal(isHiggsfieldUrl(undefined), false);
});

test('error bodies become readable messages', () => {
  assert.equal(extractErrorMessage({ detail: 'Not enough credits' }, 'x'), 'Not enough credits');
  assert.equal(
    extractErrorMessage({ detail: [{ loc: ['body', 'duration'], msg: 'must be <= 30' }] }, 'x'),
    'duration: must be <= 30',
  );
  assert.equal(extractErrorMessage({ error: { message: 'nope' } }, 'x'), 'nope');
  assert.equal(extractErrorMessage('plain text', 'x'), 'plain text');
  assert.equal(extractErrorMessage(null, 'fallback'), 'fallback');
});

test('normalizeStatus maps the documented shapes', () => {
  assert.deepEqual(normalizeStatus({ status: 'completed', video: { url: 'https://cdn/x.mp4' }, expires_at: '2026-11-13T00:00:00Z' }), {
    status: 'completed',
    videoUrl: 'https://cdn/x.mp4',
    error: null,
    expiresAt: '2026-11-13T00:00:00Z',
    rawStatus: 'completed',
  });
  assert.equal(normalizeStatus({ status: 'failed', error: 'boom' }).error, 'boom');
  assert.equal(normalizeStatus({ status: 'nsfw' }).status, 'nsfw');
  assert.equal(normalizeStatus({ status: 'something_new' }).status, 'in_progress');
});
