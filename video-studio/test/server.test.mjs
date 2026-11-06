// End-to-end tests of the HTTP server: demo mode for the job lifecycle, a fake client for real mode.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile, stat, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createStudio } from '../server.mjs';

for (const name of ['HF_KEY', 'HF_CREDENTIALS', 'HF_API_KEY', 'HF_API_SECRET']) delete process.env[name];

const VALID = { prompt: 'a test shot', duration: 3, resolution: '480p', aspect_ratio: '16:9', generate_audio: false, enable_thinking: false };
const tmpDirs = [];

async function tmp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'video-studio-test-'));
  tmpDirs.push(dir);
  return dir;
}

after(async () => {
  for (const dir of tmpDirs) await rm(dir, { recursive: true, force: true });
});

async function start(opts = {}) {
  const dir = opts.dir ?? (await tmp());
  const studio = await createStudio({
    quiet: true,
    pollMs: 40,
    dataDir: path.join(dir, 'data'),
    outputsDir: path.join(dir, 'outputs'),
    envFile: path.join(dir, '.env'),
    ...opts,
  });
  const { url, port } = await studio.listen({ port: 0, portExplicit: true });
  return { studio, url, port, dir };
}

function call(base, method, pathname, { body, headers = {}, raw = false } = {}) {
  return fetch(`${base}${pathname}`, {
    method,
    headers: {
      ...(method !== 'GET' && method !== 'HEAD' ? { 'x-studio': '1' } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
}

async function waitFor(fn, { timeout = 8000, every = 30 } = {}) {
  const until = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, every));
  }
}

async function jobById(base, id) {
  const res = await call(base, 'GET', `/api/jobs/${id}`);
  return res.ok ? (await res.json()).job : null;
}

/** Raw request so the Host / Origin headers can be forged. */
function rawRequest(port, { method = 'GET', path: p = '/api/config', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// ------------------------------------------------------------------ demo mode

let demo;
before(async () => {
  demo = await start({ demo: true, mockSpeed: 40 });
});
after(() => demo.studio.close());

test('serves the app with a strict CSP', async () => {
  const res = await call(demo.url, 'GET', '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(await res.text(), /<title>Video Studio<\/title>/);
  for (const asset of ['/app.js', '/app.css', '/icon.svg']) {
    assert.equal((await call(demo.url, 'GET', asset)).status, 200, asset);
  }
  assert.equal((await call(demo.url, 'GET', '/../server.mjs')).status, 404);
  assert.equal((await call(demo.url, 'GET', '/lib/env.mjs')).status, 404);
});

test('config reports demo mode and the model schema', async () => {
  const config = await (await call(demo.url, 'GET', '/api/config')).json();
  assert.equal(config.demo, true);
  assert.equal(config.ready, true);
  assert.equal(config.model.id, 'alibaba/wan-3.0-prime/text-to-video');
  assert.deepEqual(config.model.fields.aspect_ratio.enum, ['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16']);
});

test('a job runs to completion, is saved to disk, and streams with Range support', async () => {
  const res = await call(demo.url, 'POST', '/api/jobs', { body: VALID });
  assert.equal(res.status, 201);
  const { job } = await res.json();
  assert.equal(job.status, 'queued');
  assert.deepEqual(job.input, VALID);

  const done = await waitFor(async () => {
    const j = await jobById(demo.url, job.id);
    return j?.status === 'completed' && j.saved ? j : null;
  });
  assert.equal(done.videoUrl, `/media/${job.id}.mp4`);
  assert.ok(done.bytes > 50_000);
  assert.ok(existsSync(path.join(demo.dir, 'outputs', `${job.id}.mp4`)));

  const full = await call(demo.url, 'GET', done.videoUrl);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'video/mp4');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.equal((await full.arrayBuffer()).byteLength, done.bytes);

  const part = await call(demo.url, 'GET', done.videoUrl, { headers: { range: 'bytes=0-1023' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 0-1023/${done.bytes}`);
  assert.equal((await part.arrayBuffer()).byteLength, 1024);

  const bad = await call(demo.url, 'GET', done.videoUrl, { headers: { range: `bytes=${done.bytes}-` } });
  assert.equal(bad.status, 416);

  const dl = await call(demo.url, 'GET', done.downloadUrl);
  assert.match(dl.headers.get('content-disposition'), /attachment; filename="wan-a-test-shot-[0-9a-f]{8}\.mp4"/);
  await dl.arrayBuffer();

  const del = await call(demo.url, 'DELETE', `/api/jobs/${job.id}`);
  assert.equal(del.status, 200);
  assert.equal(existsSync(path.join(demo.dir, 'outputs', `${job.id}.mp4`)), false);
  assert.equal((await call(demo.url, 'GET', done.videoUrl)).status, 404);
  assert.equal(await jobById(demo.url, job.id), null);
});

test('failures and content-filter blocks end in the right terminal state', async () => {
  const failed = (await (await call(demo.url, 'POST', '/api/jobs', { body: { ...VALID, prompt: 'x [fail]' } })).json()).job;
  const nsfw = (await (await call(demo.url, 'POST', '/api/jobs', { body: { ...VALID, prompt: 'x [nsfw]' } })).json()).job;
  const f = await waitFor(async () => {
    const j = await jobById(demo.url, failed.id);
    return j?.status === 'failed' ? j : null;
  });
  assert.match(f.error, /Demo failure/);
  const n = await waitFor(async () => {
    const j = await jobById(demo.url, nsfw.id);
    return j?.status === 'nsfw' ? j : null;
  });
  assert.match(n.error, /content filter/);
});

test('a refused submit (no credits) returns a readable 502', async () => {
  const res = await call(demo.url, 'POST', '/api/jobs', { body: { ...VALID, prompt: 'x [credits]' } });
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.upstreamStatus, 402);
  assert.match(body.error, /Not enough Higgsfield credits/);
});

test('active jobs can be canceled but not deleted', async () => {
  const { job } = await (await call(demo.url, 'POST', '/api/jobs', { body: { ...VALID, prompt: 'slow one [slow]', duration: 30 } })).json();
  const del = await call(demo.url, 'DELETE', `/api/jobs/${job.id}`);
  assert.equal(del.status, 409);
  const cancel = await call(demo.url, 'POST', `/api/jobs/${job.id}/cancel`);
  assert.equal(cancel.status, 200);
  assert.equal((await cancel.json()).job.cancelRequested, true);
  await waitFor(async () => (await jobById(demo.url, job.id))?.status === 'canceled');
  assert.equal((await call(demo.url, 'DELETE', `/api/jobs/${job.id}`)).status, 200);
});

test('invalid input is rejected with per-field errors before anything is submitted', async () => {
  const res = await call(demo.url, 'POST', '/api/jobs', { body: { prompt: '', duration: 99, aspect_ratio: 'wide' } });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.ok(body.fields.prompt && body.fields.duration && body.fields.aspect_ratio);

  const notJson = await call(demo.url, 'POST', '/api/jobs', { body: 'prompt=x', raw: true, headers: { 'content-type': 'text/plain' } });
  assert.equal(notJson.status, 415);
  const broken = await call(demo.url, 'POST', '/api/jobs', { body: '{nope', raw: true });
  assert.equal(broken.status, 400);
  const huge = await call(demo.url, 'POST', '/api/jobs', { body: { prompt: 'x'.repeat(70_000) } });
  assert.equal(huge.status, 413);
});

test('unknown routes and ids 404 cleanly', async () => {
  assert.equal((await call(demo.url, 'GET', '/api/nope')).status, 404);
  assert.equal((await call(demo.url, 'GET', '/api/jobs/00000000-0000-0000-0000-000000000000')).status, 404);
  assert.equal((await call(demo.url, 'POST', '/api/jobs/00000000-0000-0000-0000-000000000000/cancel')).status, 404);
  assert.equal((await call(demo.url, 'GET', '/media/00000000-0000-0000-0000-000000000000.mp4')).status, 404);
  assert.equal((await call(demo.url, 'GET', '/media/..%2F..%2Fserver.mjs')).status, 404);
});

test('cross-site and DNS-rebinding requests are refused', async () => {
  const goodHost = `127.0.0.1:${demo.port}`;
  const json = JSON.stringify(VALID);
  const jsonHeaders = { host: goodHost, 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) };

  assert.equal((await rawRequest(demo.port, { headers: { host: 'evil.example' } })).status, 421);
  assert.equal((await rawRequest(demo.port, { headers: { host: `attacker.test:${demo.port}` } })).status, 421);
  assert.equal((await rawRequest(demo.port, { headers: { host: `localhost:${demo.port}` } })).status, 200);
  assert.equal((await rawRequest(demo.port, { headers: { host: goodHost, 'sec-fetch-site': 'cross-site' } })).status, 403);

  // A form or fetch from another site can't add the custom header without a CORS preflight we never answer.
  const noHeader = await rawRequest(demo.port, { method: 'POST', path: '/api/jobs', headers: jsonHeaders, body: json });
  assert.equal(noHeader.status, 403);
  const wrongOrigin = await rawRequest(demo.port, {
    method: 'POST',
    path: '/api/jobs',
    headers: { ...jsonHeaders, 'x-studio': '1', origin: 'https://evil.example' },
    body: json,
  });
  assert.equal(wrongOrigin.status, 403);
  const sameOrigin = await rawRequest(demo.port, {
    method: 'POST',
    path: '/api/jobs',
    headers: { ...jsonHeaders, 'x-studio': '1', origin: `http://${goodHost}` },
    body: json,
  });
  assert.equal(sameOrigin.status, 201);
});

test('the event stream opens with a snapshot', async () => {
  const controller = new AbortController();
  const res = await fetch(`${demo.url}/api/events`, { signal: controller.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = res.body.getReader();
  let text = '';
  while (!text.includes('event: snapshot')) text += new TextDecoder().decode((await reader.read()).value);
  controller.abort();
  const line = text.split('\n').find((l) => l.startsWith('data: {"config"'));
  const snapshot = JSON.parse(line.slice(6));
  assert.equal(snapshot.config.demo, true);
  assert.ok(Array.isArray(snapshot.jobs));
});

test('demo mode refuses to store a key', async () => {
  const res = await call(demo.url, 'PUT', '/api/key', { body: { key: 'a:b' } });
  assert.equal(res.status, 409);
});

// ------------------------------------------------------------------ persistence

test('history and in-flight jobs survive a restart', async () => {
  const dir = await tmp();
  const first = await start({ dir, demo: true, mockSpeed: 40 });
  const { job: done } = await (await call(first.url, 'POST', '/api/jobs', { body: VALID })).json();
  await waitFor(async () => (await jobById(first.url, done.id))?.saved);
  const { job: slow } = await (await call(first.url, 'POST', '/api/jobs', { body: { ...VALID, prompt: 'restart me [slow]' } })).json();
  await first.studio.close();

  const second = await start({ dir, demo: true, mockSpeed: 40 });
  try {
    const kept = await jobById(second.url, done.id);
    assert.equal(kept.status, 'completed');
    assert.equal(kept.saved, true);
    const resumed = await waitFor(async () => {
      const j = await jobById(second.url, slow.id);
      return j?.saved ? j : null;
    });
    assert.equal(resumed.status, 'completed');
    const files = await readdir(path.join(dir, 'outputs'));
    assert.deepEqual(files.filter((f) => f.endsWith('.part')), []);
  } finally {
    await second.studio.close();
  }
});

test('a corrupt history file is set aside instead of crashing', async () => {
  const dir = await tmp();
  const { mkdir, writeFile } = await import('node:fs/promises');
  await mkdir(path.join(dir, 'data'), { recursive: true });
  await writeFile(path.join(dir, 'data', 'jobs.json'), '{ this is not json');
  const s = await start({ dir, demo: true });
  try {
    assert.deepEqual((await (await call(s.url, 'GET', '/api/jobs')).json()).jobs, []);
    const files = await readdir(path.join(dir, 'data'));
    assert.ok(files.some((f) => f.startsWith('jobs.json.corrupt-')));
  } finally {
    await s.studio.close();
  }
});

// ------------------------------------------------------------------ real mode (fake client)

function fakeClientFactory(log) {
  return ({ key }) => ({
    provider: 'higgsfield',
    async submit(modelId, input) {
      log.push({ key, modelId, input });
      return { requestId: `req-${log.length}`, statusUrl: null, cancelUrl: null, status: 'queued', videoUrl: null, error: null };
    },
    async getStatus() {
      return { status: 'in_progress', videoUrl: null, error: null };
    },
    async cancel() {},
    async fetchVideo() {
      throw new Error('not used');
    },
  });
}

test('without a key, generation is refused until one is saved through the API', async () => {
  const log = [];
  const s = await start({ clientFactory: fakeClientFactory(log) });
  try {
    let config = await (await call(s.url, 'GET', '/api/config')).json();
    assert.equal(config.ready, false);
    assert.equal(config.keySource, null);

    const refused = await call(s.url, 'POST', '/api/jobs', { body: VALID });
    assert.equal(refused.status, 503);
    assert.match((await refused.json()).error, /No Higgsfield API key/);

    for (const bad of ['nocolon', 'a:b c', '"a:b"', '']) {
      const res = await call(s.url, 'PUT', '/api/key', { body: { key: bad } });
      assert.equal(res.status, 400, bad);
    }

    const saved = await call(s.url, 'PUT', '/api/key', { body: { key: 'my-id:my-secret' } });
    assert.equal(saved.status, 200);
    config = await saved.json();
    assert.equal(config.ready, true);
    assert.equal(config.keySource, '.env');
    assert.equal(JSON.stringify(config).includes('my-secret'), false, 'key never echoed back');

    const envFile = path.join(s.dir, '.env');
    assert.equal(await readFile(envFile, 'utf8'), 'HF_KEY="my-id:my-secret"\n');
    if (process.platform !== 'win32') assert.equal((await stat(envFile)).mode & 0o777, 0o600);

    const created = await call(s.url, 'POST', '/api/jobs', { body: VALID });
    assert.equal(created.status, 201);
    assert.equal(log[0].key, 'my-id:my-secret');
    assert.equal(log[0].modelId, 'alibaba/wan-3.0-prime/text-to-video');
    assert.deepEqual(log[0].input, VALID);

    const removed = await call(s.url, 'DELETE', '/api/key');
    assert.equal((await removed.json()).ready, false);
    assert.equal(await readFile(envFile, 'utf8'), '');
  } finally {
    await s.studio.close();
  }
});

test('a key in the .env file is picked up at startup', async () => {
  const dir = await tmp();
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path.join(dir, '.env'), '# mine\nHF_KEY="file-id:file-secret"\n');
  const log = [];
  const s = await start({ dir, clientFactory: fakeClientFactory(log) });
  try {
    const config = await (await call(s.url, 'GET', '/api/config')).json();
    assert.equal(config.ready, true);
    assert.equal(config.keySource, '.env');
    await call(s.url, 'POST', '/api/jobs', { body: VALID });
    assert.equal(log[0].key, 'file-id:file-secret');
  } finally {
    await s.studio.close();
  }
});
