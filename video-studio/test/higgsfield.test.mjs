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

before(async () => {
  server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body });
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
    if (req.method === 'GET' && req.url === '/requests/req-1/status') {
      return send(200, { status: 'completed', request_id: 'req-1', video: { url: 'https://cdn.example/v.mp4' } });
    }
    if (req.method === 'POST' && req.url === '/requests/req-1/cancel') {
      return send(400, { detail: 'Request is already processing' });
    }
    send(404, { detail: 'not found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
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
    assert.match(err.message, /already processing/);
    return true;
  });
});

test('submit errors are explained by status code', async () => {
  const client = createHiggsfieldClient({ key: KEY, base });
  const cases = [
    [401, { detail: 'Invalid credentials' }, /rejected your API key/],
    [402, { detail: 'Insufficient balance' }, /Not enough Higgsfield credits/],
    [422, { detail: [{ loc: ['body', 'duration'], msg: 'too long' }] }, /rejected the request: duration: too long/],
    [429, { detail: 'slow down' }, /rate limiting/],
    [503, { detail: 'down' }, /having trouble/],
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
