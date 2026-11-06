// End-to-end tests of the HTTP server: demo mode for the job lifecycle, a fake client for real mode.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile, stat, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createStudio } from '../server.mjs';
import { UpstreamError } from '../lib/higgsfield.mjs';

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
  assert.equal(config.model.modes.text.id, 'alibaba/wan-3.0-prime/text-to-video');
  assert.equal(config.model.modes.reference.id, 'alibaba/wan-3.0-prime/reference-to-video');
  assert.deepEqual(config.model.modes.text.fields.aspect_ratio.enum, ['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16']);
  assert.equal(config.model.modes.reference.fields.image_urls.max, 10);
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
  assert.equal(body.upstreamStatus, 403);
  assert.match(body.error, /balance is too low/);
});

test('queued jobs can be canceled but not deleted; rendering ones can be neither', async () => {
  const s = await start({ demo: true, mockSpeed: 1, pollMs: 40 }); // [slow] stays queued ~6 s here
  try {
    const { job } = await (await call(s.url, 'POST', '/api/jobs', { body: { ...VALID, prompt: 'slow one [slow]', duration: 30 } })).json();
    assert.equal((await call(s.url, 'DELETE', `/api/jobs/${job.id}`)).status, 409);
    const cancel = await call(s.url, 'POST', `/api/jobs/${job.id}/cancel`);
    assert.equal(cancel.status, 200);
    assert.equal((await cancel.json()).job.cancelRequested, true);
    await waitFor(async () => (await jobById(s.url, job.id))?.status === 'canceled');
    assert.equal((await call(s.url, 'DELETE', `/api/jobs/${job.id}`)).status, 200);
  } finally {
    await s.studio.close();
  }
  // Once rendering, Higgsfield refuses cancellation; the studio says so up front.
  const r = await start({ demo: true, mockSpeed: 40 });
  try {
    const { job } = await (await call(r.url, 'POST', '/api/jobs', { body: { ...VALID, prompt: 'rendering [slow]', duration: 30 } })).json();
    await waitFor(async () => (await jobById(r.url, job.id))?.status === 'in_progress');
    const refused = await call(r.url, 'POST', `/api/jobs/${job.id}/cancel`);
    assert.equal(refused.status, 409);
    assert.match((await refused.json()).error, /once it has started rendering/);
  } finally {
    await r.studio.close();
  }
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

// ------------------------------------------------------------------ regressions from review

test('a second studio on the same data folder is refused instead of overwriting history', async () => {
  const dir = await tmp();
  const first = await start({ dir, demo: true });
  try {
    await assert.rejects(start({ dir, demo: true }), (err) => {
      assert.equal(err.code, 'ELOCKED');
      assert.match(err.message, new RegExp(`already running with this data folder at ${first.url.replace(/\./g, '\\.')}`));
      return true;
    });
  } finally {
    await first.studio.close();
  }
  const again = await start({ dir, demo: true }); // lock released on close
  await again.studio.close();
});

test('a stale lock left by a crashed process is ignored', async () => {
  const dir = await tmp();
  const { mkdir, writeFile } = await import('node:fs/promises');
  await mkdir(path.join(dir, 'data'), { recursive: true });
  await writeFile(path.join(dir, 'data', 'studio.lock'), JSON.stringify({ pid: 2 ** 22 + 12345 }));
  const s = await start({ dir, demo: true });
  await s.studio.close();
});

test('a running job can be force-deleted, but only explicitly', async () => {
  const { job } = await (await call(demo.url, 'POST', '/api/jobs', { body: { ...VALID, prompt: 'stuck [slow]', duration: 30 } })).json();
  assert.equal((await call(demo.url, 'DELETE', `/api/jobs/${job.id}`)).status, 409);
  assert.equal((await call(demo.url, 'DELETE', `/api/jobs/${job.id}?force=1`)).status, 200);
  assert.equal(await jobById(demo.url, job.id), null);
});

function flakyVideoClient({ failures, log = [] }) {
  let fetches = 0;
  return {
    get fetches() {
      return fetches;
    },
    factory: () => ({
      provider: 'higgsfield',
      async submit(_m, input) {
        log.push(input);
        return { requestId: `r${log.length}`, statusUrl: null, cancelUrl: null, status: 'queued', videoUrl: null, error: null };
      },
      async getStatus() {
        return { status: 'completed', videoUrl: 'https://cdn.example/v.mp4', error: null };
      },
      async cancel() {},
      async fetchVideo() {
        fetches += 1;
        if (fetches <= failures) return new Response('nope', { status: 503 });
        return new Response(new Uint8Array(2048), { headers: { 'content-type': 'video/mp4' } });
      },
    }),
  };
}

test('a failed save can be retried on demand, and keeps its error until then', async () => {
  const flaky = flakyVideoClient({ failures: 1 });
  const s = await start({ key: 'k:s', clientFactory: flaky.factory });
  try {
    const { job } = await (await call(s.url, 'POST', '/api/jobs', { body: VALID })).json();
    const failed = await waitFor(async () => {
      const j = await jobById(s.url, job.id);
      return j?.saveError && !j.saving ? j : null;
    });
    assert.equal(failed.saved, false);
    assert.equal(failed.videoUrl, 'https://cdn.example/v.mp4', 'plays from the CDN meanwhile');
    assert.match(failed.saveError, /HTTP 503/);
    const retry = await call(s.url, 'POST', `/api/jobs/${job.id}/save`);
    assert.equal(retry.status, 200);
    const saved = await waitFor(async () => {
      const j = await jobById(s.url, job.id);
      return j?.saved ? j : null;
    });
    assert.equal(saved.saveError, null);
    assert.equal(saved.bytes, 2048);
  } finally {
    await s.studio.close();
  }
});

test('deleting a job while its save is waiting to retry leaves no ghost behind', async () => {
  const flaky = flakyVideoClient({ failures: 99 });
  const s = await start({ key: 'k:s', clientFactory: flaky.factory });
  try {
    const { job } = await (await call(s.url, 'POST', '/api/jobs', { body: VALID })).json();
    await waitFor(async () => (await jobById(s.url, job.id))?.saveError);
    const fetchesAtDelete = flaky.fetches;
    const ghosts = [];
    s.studio.manager.on('update', (j) => j.id === job.id && ghosts.push(j));
    assert.equal((await call(s.url, 'DELETE', `/api/jobs/${job.id}`)).status, 200);
    await new Promise((r) => setTimeout(r, 4500)); // past the first retry delay
    assert.deepEqual(ghosts, []);
    assert.equal(flaky.fetches, fetchesAtDelete);
  } finally {
    await s.studio.close();
  }
});

test('removing the key strips every variable name it could be stored under', async () => {
  const { writeFile } = await import('node:fs/promises');
  for (const content of ['HF_CREDENTIALS="kid:ksecret"\n', 'HF_API_KEY=kid\nHF_API_SECRET=ksecret\n', 'HF_KEY="kid:ksecret"\nHF_CREDENTIALS="old:key"\n']) {
    const dir = await tmp();
    await writeFile(path.join(dir, '.env'), `PORT=7000\n${content}`);
    const s = await start({ dir, clientFactory: fakeClientFactory([]) });
    try {
      assert.equal((await (await call(s.url, 'GET', '/api/config')).json()).keySource, '.env');
      const res = await (await call(s.url, 'DELETE', '/api/key')).json();
      assert.equal(res.ready, false);
      assert.equal(await readFile(path.join(dir, '.env'), 'utf8'), 'PORT=7000\n');
    } finally {
      await s.studio.close();
    }
  }
});

test('an unrelated HF_API_KEY in the environment does not mask a key from .env', async () => {
  const { writeFile } = await import('node:fs/promises');
  const dir = await tmp();
  await writeFile(path.join(dir, '.env'), 'HF_KEY="kid:ksecret"\n');
  process.env.HF_API_KEY = 'hf_huggingface_token';
  try {
    const s = await start({ dir, clientFactory: fakeClientFactory([]) });
    assert.equal((await (await call(s.url, 'GET', '/api/config')).json()).keySource, '.env');
    await s.studio.close();
  } finally {
    delete process.env.HF_API_KEY;
  }
});

test('a key with invisible or non-ASCII characters is cleaned or refused, never stored broken', async () => {
  const s = await start({ clientFactory: fakeClientFactory([]) });
  try {
    const cleaned = await call(s.url, 'PUT', '/api/key', { body: { key: 'kid:ksecret​' } });
    assert.equal(cleaned.status, 200);
    assert.equal(await readFile(path.join(s.dir, '.env'), 'utf8'), 'HF_KEY="kid:ksecret"\n');
    for (const bad of ['kid:ksecr’t', 'kid:k\u0000s', 'kéy:secret']) {
      assert.equal((await call(s.url, 'PUT', '/api/key', { body: { key: bad } })).status, 400, JSON.stringify(bad));
    }
  } finally {
    await s.studio.close();
  }
});

test('shutdown waits for a submit already in flight and records it, then refuses new work', async () => {
  const dir = await tmp();
  let release;
  const gate = new Promise((r) => (release = r));
  const factory = () => ({
    provider: 'higgsfield',
    async submit() {
      await gate;
      return { requestId: 'paid-1', statusUrl: null, cancelUrl: null, status: 'queued', videoUrl: null, error: null };
    },
    async getStatus() {
      return { status: 'in_progress', videoUrl: null, error: null };
    },
    async cancel() {},
    async fetchVideo() {},
  });
  const s = await start({ dir, key: 'k:s', clientFactory: factory });
  const pending = call(s.url, 'POST', '/api/jobs', { body: VALID });
  await new Promise((r) => setTimeout(r, 100));
  const closing = s.studio.close();
  setTimeout(release, 200);
  const res = await pending;
  assert.equal(res.status, 201);
  await closing;
  const saved = JSON.parse(await readFile(path.join(dir, 'data', 'jobs.json'), 'utf8'));
  assert.deepEqual(saved.jobs.map((j) => j.requestId), ['paid-1']);
  await assert.rejects(s.studio.manager.create(VALID), /shutting down/);
});

test('shutdown is quick even while a browser holds a video stream open', async () => {
  const s = await start({ demo: true, mockSpeed: 40 });
  const { job } = await (await call(s.url, 'POST', '/api/jobs', { body: VALID })).json();
  const done = await waitFor(async () => {
    const j = await jobById(s.url, job.id);
    return j?.saved ? j : null;
  });
  // Ask for the file and never read it, like a paused <video>.
  await new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: s.port, path: done.videoUrl, headers: { range: 'bytes=0-' } }, (res) => {
      res.pause();
      resolve();
    });
    req.on('error', () => {});
  });
  const started = Date.now();
  await s.studio.close();
  assert.ok(Date.now() - started < 2000, `close took ${Date.now() - started} ms`);
});

test('the CLI starts when launched through a symlinked folder', { skip: process.platform === 'win32' }, async () => {
  const { symlink } = await import('node:fs/promises');
  const { spawn } = await import('node:child_process');
  const dir = await tmp();
  const link = path.join(dir, 'linked-studio');
  await symlink(fileURLToPath(new URL('..', import.meta.url)), link, 'dir');
  const child = spawn(process.execPath, [path.join(link, 'server.mjs'), '--demo', '--port', '0'], {
    env: { ...process.env, HF_MOCK: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (out += c));
  try {
    // Either the banner, or (if you have a demo studio open right now) the "already running" notice:
    // both prove main() ran instead of silently exiting.
    await waitFor(() => /http:\/\/127\.0\.0\.1:\d+|already running/.test(out), { timeout: 8000 });
    assert.match(out, /Video Studio/);
  } finally {
    // It may already have exited (the "already running" path); waiting for 'exit' then would hang.
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGINT');
      await exited;
    }
  }
});

test('a saved file deleted by hand is noticed and fetched again', async () => {
  const s = await start({ demo: true, mockSpeed: 40 });
  try {
    const { job } = await (await call(s.url, 'POST', '/api/jobs', { body: VALID })).json();
    const done = await waitFor(async () => {
      const j = await jobById(s.url, job.id);
      return j?.saved ? j : null;
    });
    await rm(path.join(s.dir, 'outputs', `${job.id}.mp4`));
    assert.equal((await call(s.url, 'GET', done.videoUrl)).status, 404);
    const healed = await waitFor(async () => {
      const j = await jobById(s.url, job.id);
      return j?.saved && existsSync(path.join(s.dir, 'outputs', `${job.id}.mp4`)) ? j : null;
    });
    assert.equal(healed.saveError, null);
    assert.equal((await call(s.url, 'GET', healed.videoUrl)).status, 200);
  } finally {
    await s.studio.close();
  }
});

test('extra hosts can be allowed programmatically for a trusted proxy, without dropping the CSRF header check', async () => {
  const s = await start({ demo: true, allowedHosts: ['studio.internal'] });
  try {
    assert.equal((await rawRequest(s.port, { headers: { host: 'studio.internal' } })).status, 200);
    assert.equal((await rawRequest(s.port, { headers: { host: 'other.internal' } })).status, 421);
    const json = JSON.stringify(VALID);
    const headers = { host: 'studio.internal', 'content-type': 'application/json', 'content-length': Buffer.byteLength(json), origin: 'https://studio.internal' };
    assert.equal((await rawRequest(s.port, { method: 'POST', path: '/api/jobs', headers, body: json })).status, 403);
    assert.equal((await rawRequest(s.port, { method: 'POST', path: '/api/jobs', headers: { ...headers, 'x-studio': '1' }, body: json })).status, 201);
  } finally {
    await s.studio.close();
  }
});

// ------------------------------------------------------------------ reference images

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function upload(base, bytes, { type = 'image/png', name = 'ref.png' } = {}) {
  return fetch(`${base}/api/uploads`, {
    method: 'POST',
    headers: { 'x-studio': '1', 'content-type': type, 'x-filename': encodeURIComponent(name) },
    body: bytes,
  });
}

test('reference images upload once, are served locally, and are checked by their bytes', async () => {
  const res = await upload(demo.url, PNG, { name: 'my photo.png' });
  assert.equal(res.status, 201);
  const { upload: up } = await res.json();
  assert.equal(up.name, 'my photo.png');
  assert.equal(up.contentType, 'image/png');
  const img = await call(demo.url, 'GET', up.url);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await img.arrayBuffer()).equals(PNG), true);

  const again = await (await upload(demo.url, PNG, { name: 'same bytes.png' })).json();
  assert.equal(again.upload.id, up.id, 'identical bytes reuse the existing upload');

  assert.equal((await upload(demo.url, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { type: 'image/png' })).status, 415);
  assert.equal((await upload(demo.url, Buffer.alloc(0))).status, 400);
  assert.equal((await upload(demo.url, Buffer.alloc(20 * 1024 * 1024 + 1, 1))).status, 413);
  const noHeader = await fetch(`${demo.url}/api/uploads`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: PNG });
  assert.equal(noHeader.status, 403, 'uploads need the same CSRF header as everything else');
});

test('a reference job sends the uploaded image URLs to reference-to-video', async () => {
  const log = [];
  const uploadsSeen = [];
  const factory = () => ({
    ...fakeClientFactory(log)({ key: 'k:s' }),
    async uploadImage(bytes, type) {
      uploadsSeen.push({ size: bytes.length, type });
      return `https://cdn.example/ref-${uploadsSeen.length}.png`;
    },
    async checkUrl() {
      return true;
    },
    async estimate() {
      return { usd: 1.19, discountPct: 15, source: 'account' };
    },
  });
  const modelsSeen = [];
  const recording = (opts) => {
    const c = factory(opts);
    const submit = c.submit;
    c.submit = (modelId, input, extra) => {
      modelsSeen.push({ modelId, extra });
      return submit(modelId, input, extra);
    };
    return c;
  };
  const s = await start({ key: 'k:s', clientFactory: recording });
  try {
    const { upload: up } = await (await upload(s.url, PNG)).json();
    assert.equal(uploadsSeen.length, 1);

    const missing = await call(s.url, 'POST', '/api/jobs', { body: { ...VALID, mode: 'reference' } });
    assert.equal(missing.status, 400);
    assert.match((await missing.json()).error, /at least one reference image/);
    const unknown = await call(s.url, 'POST', '/api/jobs', { body: { ...VALID, mode: 'reference', references: ['00000000-0000-0000-0000-000000000000'] } });
    assert.equal(unknown.status, 400);
    const tooMany = await call(s.url, 'POST', '/api/jobs', {
      body: { ...VALID, mode: 'reference', references: Array.from({ length: 11 }, (_, i) => `00000000-0000-0000-0000-0000000000${String(i).padStart(2, '0')}`) },
    });
    assert.equal(tooMany.status, 400);

    const res = await call(s.url, 'POST', '/api/jobs', { body: { ...VALID, mode: 'reference', references: [up.id], prompt_extend: true } });
    assert.equal(res.status, 201);
    const { job } = await res.json();
    assert.equal(job.mode, 'reference');
    assert.equal(job.model, 'alibaba/wan-3.0-prime/reference-to-video');
    assert.deepEqual(job.references, [{ id: up.id, name: up.name, url: up.url }]);
    assert.equal(job.estimateUsd, 1.19);
    const sent = log.at(-1).input;
    assert.deepEqual(sent.image_urls, ['https://cdn.example/ref-1.png']);
    assert.equal(sent.prompt_extend, true);
    assert.equal('references' in sent, false, 'upload ids never reach Higgsfield');
    assert.equal(modelsSeen.at(-1).modelId, 'alibaba/wan-3.0-prime/reference-to-video');
    assert.match(modelsSeen.at(-1).extra.idempotencyKey, /^[0-9a-f-]{36}$/);

    // Text mode never sends reference-only fields.
    await call(s.url, 'POST', '/api/jobs', { body: { ...VALID, references: [up.id], prompt_extend: true } });
    assert.equal('image_urls' in log.at(-1).input, false);
    assert.equal('prompt_extend' in log.at(-1).input, false);
  } finally {
    await s.studio.close();
  }
});

test('an expired Higgsfield copy of a reference is uploaded again before generating', async () => {
  const dir = await tmp();
  let uploadsDone = 0;
  const factory = () => ({
    ...fakeClientFactory([])({ key: 'k:s' }),
    async uploadImage() {
      uploadsDone += 1;
      return `https://cdn.example/ref-${uploadsDone}.png`;
    },
    async checkUrl(url) {
      return url !== 'https://cdn.example/ref-1.png'; // the first copy has expired
    },
  });
  let s = await start({ dir, key: 'k:s', clientFactory: factory });
  const { upload: up } = await (await upload(s.url, PNG)).json();
  await s.studio.close();
  const indexFile = path.join(dir, 'data', 'uploads.json');
  const index = JSON.parse(await readFile(indexFile, 'utf8'));
  index.uploads[0].uploadedAt = '2020-01-01T00:00:00.000Z';
  const { writeFile } = await import('node:fs/promises');
  await writeFile(indexFile, JSON.stringify(index));
  s = await start({ dir, key: 'k:s', clientFactory: factory });
  try {
    const res = await call(s.url, 'POST', '/api/jobs', { body: { ...VALID, mode: 'reference', references: [up.id] } });
    assert.equal(res.status, 201);
    assert.equal(uploadsDone, 2);
  } finally {
    await s.studio.close();
  }
});

test('the estimate endpoint prices a generation without submitting it', async () => {
  const res = await call(demo.url, 'POST', '/api/estimate', { body: { mode: 'reference', duration: 5, resolution: '1080p' } });
  assert.equal(res.status, 200);
  const est = await res.json();
  assert.equal(est.usd, 1.4);
  assert.equal((await call(demo.url, 'POST', '/api/estimate', { body: { mode: 'text', duration: 99, resolution: '1080p' } })).status, 400);
});

test('demo mode runs a reference job end to end', async () => {
  const { upload: up } = await (await upload(demo.url, PNG)).json();
  const { job } = await (await call(demo.url, 'POST', '/api/jobs', { body: { ...VALID, mode: 'reference', references: [up.id] } })).json();
  const done = await waitFor(async () => {
    const j = await jobById(demo.url, job.id);
    return j?.saved ? j : null;
  });
  assert.equal(done.mode, 'reference');
  assert.equal(done.references.length, 1);
});

// ------------------------------------------------------------------ second review regressions

test('after an unknown outcome, the same request reuses its Idempotency-Key and is not tracked twice', async () => {
  const keys = [];
  let calls = 0;
  const factory = () => ({
    ...fakeClientFactory([])({ key: 'k:s' }),
    async submit(_m, _input, { idempotencyKey }) {
      keys.push(idempotencyKey);
      calls += 1;
      if (calls === 1) throw new UpstreamError('lost', { code: 'unknown_outcome' });
      return { requestId: 'req-same', statusUrl: null, cancelUrl: null, status: 'queued', videoUrl: null, error: null };
    },
  });
  const s = await start({ key: 'k:s', clientFactory: factory });
  try {
    assert.equal((await call(s.url, 'POST', '/api/jobs', { body: VALID })).status, 502);
    const second = await call(s.url, 'POST', '/api/jobs', { body: VALID });
    assert.equal(second.status, 201);
    assert.equal(keys[0], keys[1], 'same key for the same request');
    // Higgsfield replays the same request_id: still only one job.
    const third = await call(s.url, 'POST', '/api/jobs', { body: { ...VALID, prompt: 'different' } });
    assert.notEqual(keys[2], keys[0], 'a different request gets a fresh key');
    assert.equal((await third.json()).job.id, (await second.json()).job.id, 'a replayed request_id maps to the existing job');
    assert.equal((await (await call(s.url, 'GET', '/api/jobs')).json()).jobs.length, 1);
  } finally {
    await s.studio.close();
  }
});

test('a 404 while polling keeps the job alive (e.g. after switching accounts) instead of failing it', async () => {
  let status = 404;
  const factory = () => ({
    ...fakeClientFactory([])({ key: 'k:s' }),
    async getStatus() {
      if (status === 404) throw new UpstreamError('Not found', { status: 404 });
      return { status: 'in_progress', videoUrl: null, error: null };
    },
  });
  const s = await start({ key: 'k:s', clientFactory: factory, pollMs: 20 });
  try {
    const { job } = await (await call(s.url, 'POST', '/api/jobs', { body: VALID })).json();
    await new Promise((r) => setTimeout(r, 1500));
    const during = await jobById(s.url, job.id);
    assert.equal(during.status, 'queued');
    assert.match(during.pollError, /can't find this job with the current API key/);
    status = 200;
    const after = await waitFor(async () => {
      const j = await jobById(s.url, job.id);
      return j.status === 'in_progress' ? j : null;
    }, { timeout: 70_000 });
    assert.equal(after.pollError, null);
  } finally {
    await s.studio.close();
  }
});

test('a video Higgsfield already deleted is not retried forever, and its dead link is not offered', async () => {
  let fetches = 0;
  const factory = () => ({
    ...fakeClientFactory([])({ key: 'k:s' }),
    async getStatus() {
      return { status: 'completed', videoUrl: 'https://cdn.example/gone.mp4', error: null, expiresAt: '2020-01-01T00:00:00Z' };
    },
    async fetchVideo() {
      fetches += 1;
      return new Response('gone', { status: 403 });
    },
  });
  const s = await start({ key: 'k:s', clientFactory: factory });
  try {
    const { job } = await (await call(s.url, 'POST', '/api/jobs', { body: VALID })).json();
    const done = await waitFor(async () => {
      const j = await jobById(s.url, job.id);
      return j.saveError && !j.saving ? j : null;
    });
    assert.match(done.saveError, /deleted this video/);
    assert.equal(done.expired, true);
    assert.equal(done.videoUrl, null);
    await new Promise((r) => setTimeout(r, 4500));
    assert.equal(fetches, 1, 'no retries after expiry');
  } finally {
    await s.studio.close();
  }
});

test('an unreadable upload index is set aside and rebuilt from the image files, not wiped', async () => {
  const dir = await tmp();
  const { writeFile } = await import('node:fs/promises');
  let s = await start({ dir, demo: true, mockSpeed: 40 });
  const { upload: up } = await (await upload(s.url, PNG)).json();
  await s.studio.close();
  await writeFile(path.join(dir, 'data', 'uploads.json'), '');
  s = await start({ dir, demo: true, mockSpeed: 40 });
  try {
    const files = await readdir(path.join(dir, 'data'));
    assert.ok(files.some((f) => f.startsWith('uploads.json.corrupt-')));
    assert.equal((await call(s.url, 'GET', up.url)).status, 200, 'the image survived');
    const res = await call(s.url, 'POST', '/api/jobs', { body: { ...VALID, mode: 'reference', references: [up.id] } });
    assert.equal(res.status, 201, 'and is usable again');
  } finally {
    await s.studio.close();
  }
});

test('identical images uploaded at the same time become one upload', async () => {
  const s = await start({ demo: true, mockSpeed: 1 });
  try {
    const [a, b] = await Promise.all([upload(s.url, PNG, { name: 'a.png' }), upload(s.url, PNG, { name: 'b.png' })]);
    assert.equal((await a.json()).upload.id, (await b.json()).upload.id);
  } finally {
    await s.studio.close();
  }
});

test('a missing reference is named in the error, by position and id', async () => {
  const { upload: up } = await (await upload(demo.url, PNG)).json();
  const ghost = '11111111-2222-3333-4444-555555555555';
  const res = await call(demo.url, 'POST', '/api/jobs', { body: { ...VALID, mode: 'reference', references: [up.id, ghost] } });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /Reference image 2 is no longer stored/);
  assert.deepEqual(body.missing, [ghost]);
});

test('odd mode or resolution values are rejected, not crashed on', async () => {
  for (const mode of ['__proto__', 'constructor', 'toString']) {
    assert.equal((await call(demo.url, 'POST', '/api/jobs', { body: { ...VALID, mode } })).status, 400, mode);
    assert.equal((await call(demo.url, 'POST', '/api/estimate', { body: { mode, duration: 5, resolution: '1080p' } })).status, 400, mode);
  }
  assert.equal((await call(demo.url, 'POST', '/api/estimate', { body: { mode: 'text', duration: 5, resolution: '__proto__' } })).status, 400);
});

test('changing the key drops cached prices from the previous account', async () => {
  let price = 1.0;
  const factory = () => ({
    ...fakeClientFactory([])({ key: 'k:s' }),
    async estimate() {
      return { usd: price, discountPct: 0, source: 'account' };
    },
  });
  const s = await start({ clientFactory: factory });
  try {
    await call(s.url, 'PUT', '/api/key', { body: { key: 'one:account' } });
    const first = await (await call(s.url, 'POST', '/api/estimate', { body: { mode: 'text', duration: 5, resolution: '1080p' } })).json();
    assert.equal(first.usd, 1.0);
    price = 0.5;
    await call(s.url, 'PUT', '/api/key', { body: { key: 'two:account' } });
    const second = await (await call(s.url, 'POST', '/api/estimate', { body: { mode: 'text', duration: 5, resolution: '1080p' } })).json();
    assert.equal(second.usd, 0.5);
  } finally {
    await s.studio.close();
  }
});
