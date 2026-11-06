// The real client, pointed at a fake Higgsfield on localhost.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createHiggsfieldClient, UpstreamError } from '../lib/higgsfield.mjs';

const KEY = 'key-id-123:secret-456';
const seen = [];
let base;
let server;
let nextSubmit = null;
let flakyCalls = 0;

before(async () => {
  server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], idem: req.headers['idempotency-key'], body });
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'POST' && req.url === '/alibaba/wan-3.0-prime/text-to-video') {
      if (nextSubmit) {
        const [status, data] = nextSubmit;
        nextSubmit = null;
        return send(status, data);
      }
      return send(200, {
        status: 'queued',
        request_id: 'req-1',
        // A hostile or buggy response must not redirect the key elsewhere.
        status_url: 'https://evil.example/steal',
        cancel_url: 'http://api.higgsfield.ai/insecure',
      });
    }
    if (req.url === '/alibaba/hang-up') return req.socket.destroy(); // received, then the line drops
    if (req.url === '/alibaba/flaky') {
      flakyCalls += 1;
      if (flakyCalls === 1) return send(500, { detail: 'boom' });
      return send(200, { request_id: 'idem-1', status: 'queued' });
    }
    if (req.url === '/alibaba/full') {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '17' });
      return res.end(JSON.stringify({ detail: { code: 'account_queue_full', message: 'Too many queued generations', retryable: true } }));
    }
    if (req.url === '/alibaba/slow' || req.url === '/requests/slow/status') return setTimeout(() => send(200, { request_id: 'late', status: 'queued' }), 400);
    if (req.method === 'GET' && req.url === '/requests/req-1/status') {
      return send(200, { status: 'completed', request_id: 'req-1', video: { url: 'https://cdn.example/v.mp4' } });
    }
    if (req.method === 'POST' && req.url === '/requests/req-1/cancel') {
      return send(400, { detail: 'Request is already processing' });
    }
    send(404, { detail: 'not found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref(); // Node 20.6/20.7 only run root after() hooks once the loop is empty
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('submit sends the documented body and auth header, and ignores non-Higgsfield URLs', async () => {
  const client = createHiggsfieldClient({ key: KEY, base });
  const input = { prompt: 'a cat', duration: 5, resolution: '720p', aspect_ratio: '16:9', generate_audio: true, enable_thinking: false };
  const submitted = await client.submit('alibaba/wan-3.0-prime/text-to-video', input);
  const req = seen.at(-1);
  assert.equal(req.method, 'POST');
  assert.equal(req.auth, `Key ${KEY}`);
  assert.equal(req.type, 'application/json');
  assert.deepEqual(JSON.parse(req.body), input);
  assert.equal(submitted.requestId, 'req-1');
  assert.equal(submitted.status, 'queued');
  assert.equal(submitted.statusUrl, null, 'evil status_url discarded');
  assert.equal(submitted.cancelUrl, null, 'http cancel_url discarded');
});

test('status falls back to /requests/{id}/status and parses the video URL', async () => {
  const client = createHiggsfieldClient({ key: KEY, base });
  const status = await client.getStatus({ requestId: 'req-1', statusUrl: null });
  assert.equal(seen.at(-1).url, '/requests/req-1/status');
  assert.equal(seen.at(-1).auth, `Key ${KEY}`);
  assert.equal(status.status, 'completed');
  assert.equal(status.videoUrl, 'https://cdn.example/v.mp4');
});

test('a refused cancel surfaces the API message', async () => {
  const client = createHiggsfieldClient({ key: KEY, base });
  await assert.rejects(client.cancel({ requestId: 'req-1' }), (err) => {
    assert.ok(err instanceof UpstreamError);
    assert.equal(err.status, 400);
    assert.match(err.message, /already started rendering/);
    return true;
  });
});

test('submit errors are explained by status code', async () => {
  const client = createHiggsfieldClient({ key: KEY, base });
  const cases = [
    [401, { detail: 'Invalid credentials' }, /rejected your API key/],
    [403, { detail: 'Insufficient balance' }, /balance is too low, or the API key is disabled or expired. Insufficient balance/],
    [422, { detail: [{ loc: ['body', 'duration'], msg: 'too long' }] }, /rejected the request: duration: too long/],
    [429, { detail: { code: 'account_queue_full', message: 'Too many queued generations', retry_after_seconds: 30 } }, /queue is full. Wait 30 seconds.*Nothing was charged/],
    [423, { detail: 'blocked' }, /temporarily blocked/],
    [503, { detail: 'admission_control_unavailable' }, /not accepting jobs right now.*Nothing was charged/],
    [500, { detail: 'boom' }, /may already be queued.*same settings/], // a 5xx is ambiguous per Higgsfield's docs
  ];
  for (const [status, body, pattern] of cases) {
    nextSubmit = [status, body];
    await assert.rejects(client.submit('alibaba/wan-3.0-prime/text-to-video', { prompt: 'x' }), (err) => {
      assert.equal(err.status, status);
      assert.match(err.message, pattern);
      return true;
    });
  }
});

test('a submit response without request_id is an error, not a ghost job', async () => {
  const client = createHiggsfieldClient({ key: KEY, base });
  nextSubmit = [200, { status: 'queued' }];
  await assert.rejects(client.submit('alibaba/wan-3.0-prime/text-to-video', { prompt: 'x' }), /no request_id/);
});

test('network failures are reported as such', async () => {
  const client = createHiggsfieldClient({ key: KEY, base: 'http://127.0.0.1:9' });
  await assert.rejects(client.submit('m', { prompt: 'x' }), (err) => {
    assert.equal(err.code, 'network');
    assert.match(err.message, /Couldn't reach Higgsfield/);
    return true;
  });
});

test('a submit that may have reached Higgsfield is never reported as "couldn\'t reach"', async () => {
  const client = createHiggsfieldClient({ key: KEY, base, submitTimeoutMs: 100 });
  for (const model of ['alibaba/hang-up', 'alibaba/slow']) {
    await assert.rejects(client.submit(model, { prompt: 'x' }), (err) => {
      assert.equal(err.code, 'unknown_outcome', model);
      assert.match(err.message, /may already be queued/);
      assert.match(err.message, /same settings/);
      return true;
    });
  }
  // Status checks are safe to repeat, so they keep the plain message.
  const status = createHiggsfieldClient({ key: KEY, base, timeoutMs: 100 });
  await assert.rejects(status.getStatus({ requestId: 'slow' }), (err) => /Couldn't reach Higgsfield \(timed out\)/.test(err.message));
});

test('the key is scrubbed from any error text', async () => {
  const leaky = createHiggsfieldClient({
    key: KEY,
    base,
    fetchImpl: async () => {
      throw new TypeError(`Headers.append: "Key ${KEY}" is an invalid header value.`);
    },
  });
  await assert.rejects(leaky.getStatus({ requestId: 'x' }), (err) => {
    assert.equal(err.message.includes('secret-456'), false, err.message);
    return true;
  });
  const echo = createHiggsfieldClient({
    key: KEY,
    base,
    fetchImpl: async () => new Response(JSON.stringify({ detail: `bad key ${KEY}` }), { status: 401 }),
  });
  await assert.rejects(echo.submit('m', { prompt: 'x' }), (err) => {
    assert.equal(err.message.includes('secret-456'), false, err.message);
    return true;
  });
});

test('video downloads refuse plain http and never carry the key', async () => {
  const client = createHiggsfieldClient({ key: KEY, base });
  await assert.rejects(client.fetchVideo(`${base}/video.mp4`), /plain HTTP/);
  const calls = [];
  const spy = createHiggsfieldClient({
    key: KEY,
    base,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response('ok');
    },
  });
  await spy.fetchVideo('https://cdn.example/v.mp4');
  assert.equal(calls[0].url, 'https://cdn.example/v.mp4');
  assert.equal(calls[0].init.headers, undefined);
});

test('submits carry an Idempotency-Key and a 5xx is retried with the same key', async () => {
  const client = createHiggsfieldClient({ key: KEY, base, submitRetryDelaysMs: [10, 10, 10] });
  const before = seen.length;
  const submitted = await client.submit('alibaba/flaky', { prompt: 'x' }, { idempotencyKey: 'idem-key-123' });
  const calls = seen.slice(before);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((c) => c.idem), ['idem-key-123', 'idem-key-123']);
  assert.equal(submitted.requestId, 'idem-1');
});

test('a full queue (429) reports the wait and is not retried', async () => {
  const client = createHiggsfieldClient({ key: KEY, base, submitRetryDelaysMs: [10, 10, 10] });
  const before = seen.length;
  await assert.rejects(client.submit('alibaba/full', { prompt: 'x' }, { idempotencyKey: 'k' }), (err) => {
    assert.equal(err.status, 429);
    assert.match(err.message, /Wait 17 seconds/);
    return true;
  });
  assert.equal(seen.length - before, 1);
});

test('uploads use the presigned URL with its headers and never the API key', async () => {
  const calls = [];
  const client = createHiggsfieldClient({
    key: KEY,
    base: 'https://api.higgsfield.ai',
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/files/generate-upload-url')) {
        return Response.json({
          public_url: 'https://cdn.example/in/a.png',
          upload_url: 'https://bucket.s3.amazonaws.com/in/a.png?X-Amz-Signature=abc',
          upload_headers: { 'Content-Type': 'image/png', 'x-amz-tagging': 'retention=temporary' },
        });
      }
      return new Response(null, { status: 200 });
    },
  });
  const bytes = Buffer.from('fake png bytes');
  const publicUrl = await client.uploadImage(bytes, 'image/png');
  assert.equal(publicUrl, 'https://cdn.example/in/a.png');
  assert.deepEqual(JSON.parse(calls[0].init.body), { content_type: 'image/png' });
  assert.equal(calls[0].init.headers.Authorization, `Key ${KEY}`);
  const put = calls[1];
  assert.equal(put.init.method, 'PUT');
  assert.equal(put.url, 'https://bucket.s3.amazonaws.com/in/a.png?X-Amz-Signature=abc');
  assert.deepEqual(put.init.headers, { 'Content-Type': 'image/png', 'x-amz-tagging': 'retention=temporary' });
  assert.equal(put.init.body, bytes);
});

test('estimates read the account price, and fall back when only a description comes back', async () => {
  const responses = [
    { type: 'estimate', credits: '19.040', usd: '1.190', discount: { percentage: '15.00', usd: '0.210' } },
    { type: 'description', pricing_description: 'Priced per total video second.' },
  ];
  const client = createHiggsfieldClient({ key: KEY, base: 'https://api.higgsfield.ai', fetchImpl: async () => Response.json(responses.shift()) });
  assert.deepEqual(await client.estimate('m', { prompt: 'x' }), { usd: 1.19, discountPct: 15, source: 'account' });
  const fallback = await client.estimate('m', { prompt: 'x' });
  assert.equal(fallback.usd, null);
});

test('once any attempt may have landed, running out of retries still reports an unknown outcome', async () => {
  const outcomes = [
    () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    },
    () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    },
    () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    },
  ];
  const client = createHiggsfieldClient({ key: KEY, base: 'https://api.higgsfield.ai', submitRetryDelaysMs: [1, 1], fetchImpl: async () => outcomes.shift()() });
  await assert.rejects(client.submit('m', { prompt: 'x' }, { idempotencyKey: 'k' }), (err) => {
    assert.equal(err.code, 'unknown_outcome');
    assert.match(err.message, /ENOTFOUND/);
    return true;
  });
});
