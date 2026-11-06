#!/usr/bin/env node
// Video Studio: a local web UI for Higgsfield's Wan 3.0 Prime video model (text or reference images).
// Zero dependencies. Run `npm start` (or `node server.mjs`) and open the printed URL.

import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { MODES, MODEL_NAME, IMAGE_TYPES, LIST_PRICE_PER_SECOND, listPrice, modeFor, normalizeInput } from './lib/model.mjs';
import { createHiggsfieldClient, fetchRemoteVideo, UpstreamError } from './lib/higgsfield.mjs';
import { createMockClient } from './lib/mock.mjs';
import { JobManager, JobError } from './lib/jobs.mjs';
import { UploadStore, UploadError, MAX_UPLOAD_BYTES } from './lib/uploads.mjs';
import { baseHeaders, sendJson, sendError, sendFile, readJson, readRaw, BodyError } from './lib/http.mjs';
import { readDotenvFile, resolveKeyWithSource, saveKeyToDotenv, isValidKeyFormat, cleanKey } from './lib/env.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const DEFAULT_PORT = 5150;
const HEARTBEAT_MS = 20_000;

const STATIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/app.css', 'app.css'],
  ['/app.js', 'app.js'],
  ['/icon.svg', 'icon.svg'],
]);

/**
 * Build (but don't start) the studio. Every path and toggle can be overridden for tests.
 */
export async function createStudio(options = {}) {
  const demo = options.demo ?? false;
  const envFile = options.envFile ?? path.join(ROOT, '.env');
  const dataDir = options.dataDir ?? path.join(ROOT, 'data', demo ? 'demo' : '');
  const outputsDir = options.outputsDir ?? path.join(ROOT, 'outputs', demo ? 'demo' : '');
  const quiet = options.quiet ?? false;
  const log = (msg) => {
    if (!quiet) console.log(`  ${new Date().toLocaleTimeString('en-GB')}  ${msg}`);
  };

  // ---- credentials / upstream client
  const resolved = options.key ? { key: options.key, source: 'option' } : resolveKeyWithSource(process.env, readDotenvFile(envFile));
  let key = resolved.key;
  let keySource = resolved.source;
  const mockClient = demo
    ? createMockClient({ videoFile: path.join(ROOT, 'assets', 'demo.mp4'), speed: options.mockSpeed ?? 1 })
    : null;
  const makeClient = () => (key ? (options.clientFactory ?? createHiggsfieldClient)({ key }) : null);
  let client = demo ? mockClient : makeClient();

  const manager = new JobManager({
    dataDir,
    outputsDir,
    getClient: () => client,
    // Downloading a finished video needs no key, so it keeps working even if the key is removed.
    fetchVideo: (url, init) => (client ? client.fetchVideo(url, init) : fetchRemoteVideo(url, init)),
    modelId: MODES.text.id,
    pollMs: options.pollMs ?? 2000,
    log,
  });
  await manager.init();

  const uploads = new UploadStore({ dataDir, getClient: () => client, log });
  await uploads.init();
  // Never prune against a history that was just reset because jobs.json was unreadable.
  if (!manager.recovered) uploads.prune(manager.usedUploadIds()).catch(() => {});

  // ---- price estimates: Higgsfield's estimate endpoint (your account's price), else list price
  const estimates = new Map();
  async function estimateFor(mode, input) {
    const list = { usd: listPrice(input), discountPct: 0, source: 'list' };
    if (!client?.estimate) return list;
    const cacheKey = `${mode.key}|${input.resolution}|${input.duration}`;
    const hit = estimates.get(cacheKey);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
    let value = list;
    let ttl = 10 * 60_000;
    try {
      const result = await client.estimate(mode.id, { prompt: 'estimate', duration: input.duration, resolution: input.resolution });
      if (result.usd !== null) value = { usd: result.usd, discountPct: result.discountPct, source: result.source };
    } catch {
      ttl = 30_000; // an error (bad key, network) shouldn't pin the list price for long
    }
    if (value.source === 'list') value = { ...value, accountDiscountPct: knownDiscount() };
    estimates.set(cacheKey, { at: Date.now(), ttl, value });
    return value;
  }

  // The discount Higgsfield reported on any account estimate (Text mode), to mention next to list prices.
  function knownDiscount() {
    for (const { value } of estimates.values()) if (value.source === 'account' && value.discountPct) return value.discountPct;
    return 0;
  }

  // ---- live updates (Server-Sent Events)
  const streams = new Set();
  const broadcast = (event, data) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of streams) res.write(frame);
  };
  manager.on('update', (job) => broadcast('job', job));
  manager.on('remove', (id) => broadcast('remove', { id }));
  const heartbeat = setInterval(() => {
    for (const res of streams) res.write(': keep-alive\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const publicConfig = () => ({
    model: { name: MODEL_NAME, modes: MODES },
    listPricePerSecond: LIST_PRICE_PER_SECOND,
    imageTypes: IMAGE_TYPES,
    maxUploadBytes: MAX_UPLOAD_BYTES,
    demo,
    ready: Boolean(client),
    keySource: demo ? null : keySource,
    outputsDir,
  });

  // ---- request guard: localhost only, no cross-site writes, no DNS rebinding
  let allowedHosts = new Set();
  // Programmatic only (not a CLI flag): extra Host values to accept, e.g. a reverse proxy you run.
  // '*' accepts any host and turns off DNS-rebinding protection; the custom-header CSRF check stays.
  const extraHosts = options.allowedHosts === '*' ? [] : (options.allowedHosts ?? []).map((h) => String(h).toLowerCase());
  const anyHost = options.allowedHosts === '*';
  const hostOk = (h) => anyHost || allowedHosts.has(h);
  const rejectedHosts = new Set();
  let closing = false;
  const guard = (req, res) => {
    if (closing) {
      res.setHeader('Connection', 'close');
      sendError(res, 503, 'Video Studio is shutting down.');
      return false;
    }
    const host = String(req.headers.host || '').toLowerCase();
    if (!hostOk(host)) {
      if (!rejectedHosts.has(host) && rejectedHosts.size < 20) {
        rejectedHosts.add(host);
        log(`refused a request for Host "${host}" (only localhost is allowed)`);
      }
      sendError(res, 421, 'Video Studio only answers on localhost.');
      return false;
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      sendError(res, 403, 'Cross-site requests are not allowed.');
      return false;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      if (req.headers['x-studio'] !== '1' || (origin && !hostOk(origin.replace(/^https?:\/\//, '').toLowerCase()))) {
        sendError(res, 403, 'Request blocked: it did not come from the Video Studio page.');
        return false;
      }
    }
    return true;
  };

  // ---- routes
  async function handle(req, res) {
    baseHeaders(res);
    if (!guard(req, res)) return;
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;
    const method = req.method;

    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/config' && method === 'GET') return sendJson(res, 200, publicConfig());

      if (pathname === '/api/jobs' && method === 'GET') return sendJson(res, 200, { jobs: manager.list() });

      if (pathname === '/api/jobs' && method === 'POST') {
        const body = await readJson(req);
        const parsed = normalizeInput(body, body?.mode ?? 'text');
        if (!parsed.ok) {
          const first = Object.values(parsed.errors)[0];
          return sendError(res, 400, first, { fields: parsed.errors });
        }
        const { mode, input } = parsed;
        let references = [];
        if (mode.key === 'reference') {
          const items = await uploads.resolve(parsed.references);
          input.image_urls = items.map((item) => item.publicUrl);
          references = items.map((item) => ({ id: item.id, name: item.name, url: `/media/uploads/${item.file}` }));
        }
        // The price is a label, so never let a slow estimate hold up the submit.
        const estimate = await Promise.race([
          estimateFor(mode, input),
          new Promise((resolve) => setTimeout(() => resolve({ usd: listPrice(input) }), 1500).unref()),
        ]);
        const job = await manager.create(input, { mode: mode.key, modelId: mode.id, references, estimateUsd: estimate.usd });
        return sendJson(res, 201, { job });
      }

      if (pathname === '/api/estimate' && method === 'POST') {
        const body = await readJson(req, 4096);
        const mode = modeFor(body?.mode ?? 'text');
        const duration = Number(body?.duration);
        if (!mode || !Number.isInteger(duration) || duration < 2 || duration > 30 || !Object.hasOwn(LIST_PRICE_PER_SECOND, String(body?.resolution))) {
          return sendError(res, 400, 'Send mode, duration (2-30) and resolution.');
        }
        return sendJson(res, 200, await estimateFor(mode, { duration, resolution: body.resolution }));
      }

      if (pathname === '/api/uploads' && method === 'POST') {
        const bytes = await readRaw(req, MAX_UPLOAD_BYTES);
        let name = '';
        try {
          name = decodeURIComponent(String(req.headers['x-filename'] || ''));
        } catch {}
        return sendJson(res, 201, { upload: await uploads.add(bytes, name) });
      }

      const uploadMatch = /^\/api\/uploads\/([0-9a-f-]{36})$/.exec(pathname);
      if (uploadMatch && method === 'GET') {
        const upload = uploads.get(uploadMatch[1]);
        return upload ? sendJson(res, 200, { upload }) : sendError(res, 404, 'That image is no longer stored.');
      }

      const jobMatch = /^\/api\/jobs\/([0-9a-f-]{36})(\/cancel)?$/.exec(pathname);
      if (jobMatch) {
        const [, id, cancel] = jobMatch;
        if (cancel && method === 'POST') return sendJson(res, 200, { job: await manager.cancel(id) });
        if (!cancel && method === 'GET') {
          const job = manager.get(id);
          return job ? sendJson(res, 200, { job }) : sendError(res, 404, 'Not found.');
        }
        if (!cancel && method === 'DELETE') {
          await manager.remove(id, { force: url.searchParams.get('force') === '1' });
          return sendJson(res, 200, { ok: true });
        }
        return sendError(res, 405, 'Method not allowed.');
      }

      const saveMatch = /^\/api\/jobs\/([0-9a-f-]{36})\/save$/.exec(pathname);
      if (saveMatch && method === 'POST') return sendJson(res, 200, { job: manager.retrySave(saveMatch[1]) });

      if (pathname === '/api/key' && (method === 'PUT' || method === 'DELETE')) {
        if (demo) return sendError(res, 409, 'Demo mode never uses a key. Restart with `npm start` to use Higgsfield.');
        if (method === 'PUT') {
          const body = await readJson(req, 4096);
          const next = cleanKey(body.key);
          if (!isValidKeyFormat(next)) {
            return sendError(res, 400, 'That doesn\'t look like a Higgsfield key. It should be KEY_ID:KEY_SECRET.');
          }
          saveKeyToDotenv(envFile, next);
          key = next;
          keySource = '.env';
          log('API key saved to .env');
        } else {
          saveKeyToDotenv(envFile, null);
          ({ key, source: keySource } = resolveKeyWithSource(process.env, readDotenvFile(envFile)));
          log(key ? 'API key removed from .env (an environment variable still provides one)' : 'API key removed');
        }
        client = makeClient();
        estimates.clear(); // prices belong to the account behind the key
        manager.retryAllSaves();
        const config = publicConfig();
        broadcast('config', config);
        return sendJson(res, 200, config);
      }

      if (pathname === '/api/events' && method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write('retry: 2000\n\n');
        res.write(`event: snapshot\ndata: ${JSON.stringify({ config: publicConfig(), jobs: manager.list() })}\n\n`);
        streams.add(res);
        req.on('close', () => streams.delete(res));
        return;
      }

      return sendError(res, 404, 'Unknown endpoint.');
    }

    if (method !== 'GET' && method !== 'HEAD') return sendError(res, 405, 'Method not allowed.');

    const uploadMedia = /^\/media\/uploads\/([0-9a-f-]{36}\.(?:jpg|png|gif|webp))$/.exec(pathname);
    if (uploadMedia) {
      const file = uploads.mediaPath(uploadMedia[1]);
      if (!file) return sendError(res, 404, 'That image is no longer stored.');
      return sendFile(req, res, file, { cacheControl: 'private, max-age=31536000, immutable' });
    }

    const media = /^\/media\/([0-9a-f-]{36}\.(?:mp4|webm|mov))$/.exec(pathname);
    if (media) {
      const found = manager.mediaPath(media[1]);
      if (!found) return sendError(res, 404, 'That video is no longer on disk.');
      if (!existsSync(found.path)) {
        manager.markFileMissing(found.job.id);
        return sendError(res, 404, 'That video is no longer on disk.');
      }
      const downloadName = url.searchParams.has('download') ? friendlyName(found.job, media[1]) : null;
      return sendFile(req, res, found.path, { cacheControl: 'private, max-age=31536000, immutable', downloadName });
    }

    const staticFile = STATIC_FILES.get(pathname);
    if (staticFile) {
      return sendFile(req, res, path.join(PUBLIC_DIR, staticFile), { html: staticFile.endsWith('.html') });
    }
    if (pathname === '/favicon.ico') return sendFile(req, res, path.join(PUBLIC_DIR, 'icon.svg'));
    return sendError(res, 404, 'Not found.');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.destroy();
      if (err instanceof UploadError) return sendError(res, err.status, err.message, err.missing ? { missing: err.missing } : {});
      if (err instanceof BodyError || err instanceof JobError) return sendError(res, err.status, err.message);
      if (err instanceof UpstreamError) {
        log(`upstream error: ${err.message}`);
        return sendError(res, 502, err.message, { upstreamStatus: err.status || null });
      }
      log(`unexpected error: ${err?.stack || err}`);
      return sendError(res, 500, 'Something broke inside Video Studio. Check the terminal for details.');
    });
  });
  server.keepAliveTimeout = 65_000;

  async function listen({ port = DEFAULT_PORT, portExplicit = false, host = '127.0.0.1' } = {}) {
    let attempt = port;
    for (let tries = 0; ; tries += 1) {
      try {
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(attempt, host, () => {
            server.off('error', reject);
            resolve();
          });
        });
        break;
      } catch (err) {
        if (err.code !== 'EADDRINUSE' || portExplicit || tries >= 20) throw err;
        attempt += 1;
      }
    }
    const actual = server.address().port;
    allowedHosts = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`, `[::1]:${actual}`, ...extraHosts]);
    const url = `http://127.0.0.1:${actual}`;
    await manager.setLockInfo({ url });
    return { port: actual, url };
  }

  async function close() {
    if (closing) return;
    closing = true; // new requests get 503 + Connection: close from here on
    clearInterval(heartbeat);
    for (const res of streams) res.end();
    streams.clear();
    const stopped = server.listening ? new Promise((resolve) => server.close(() => resolve())) : Promise.resolve();
    await manager.close(); // waits for submits already in flight, then writes the history
    await uploads.close();
    // Paused videos and keep-alive sockets would otherwise hold the process open indefinitely.
    server.closeAllConnections();
    await stopped;
  }

  return { server, manager, listen, close, config: publicConfig, get keySource() { return keySource; } };
}

function friendlyName(job, file) {
  const ext = path.extname(file);
  const slug = String(job.input.prompt || 'video')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return `wan-${slug || 'video'}-${job.id.slice(0, 8)}${ext}`;
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '""', url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {}
}

function parseArgs(argv) {
  const args = { open: false, demo: false, port: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--open') args.open = true;
    else if (arg === '--demo') args.demo = true;
    else if (arg === '--port') args.port = Number(argv[++i]);
    else if (arg.startsWith('--port=')) args.port = Number(arg.slice(7));
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const fileEnv = readDotenvFile(path.join(ROOT, '.env'));
  const demo = args.demo || ['1', 'true', 'yes'].includes(String(process.env.HF_MOCK || fileEnv.HF_MOCK || '').toLowerCase());
  const envPort = process.env.PORT || fileEnv.PORT;
  const port = args.port || (envPort ? Number(envPort) : DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`  Invalid port: ${args.port ?? envPort}`);
    process.exit(1);
  }

  let studio;
  try {
    studio = await createStudio({ demo, mockSpeed: Number(process.env.HF_MOCK_SPEED) || 1 });
  } catch (err) {
    if (err.code !== 'ELOCKED') throw err;
    console.error(`\n  ${err.message}\n`);
    if (args.open && err.holder?.url) openBrowser(err.holder.url);
    process.exit(err.holder?.url ? 0 : 1);
  }
  let address;
  try {
    address = await studio.listen({ port, portExplicit: Boolean(args.port || envPort) });
  } catch (err) {
    console.error(`\n  Couldn't start on port ${port}: ${err.code || err.message}. Set PORT to a free port.\n`);
    await studio.close();
    process.exit(1);
  }

  const config = studio.config();
  const dim = (s) => (process.stdout.isTTY ? `\x1b[2m${s}\x1b[0m` : s);
  const bold = (s) => (process.stdout.isTTY ? `\x1b[1m${s}\x1b[0m` : s);
  const accent = (s) => (process.stdout.isTTY ? `\x1b[38;5;209m${s}\x1b[0m` : s);
  console.log(`\n  ${bold('Video Studio')} ${dim(`· ${MODEL_NAME} · text or reference images`)}${demo ? accent('  [demo mode]') : ''}`);
  console.log(`  ${accent('➜')}  ${bold(address.url)}`);
  if (demo) console.log(dim('  Demo mode: nothing is sent to Higgsfield and no credits are used.'));
  else if (config.ready) console.log(dim(`  API key: loaded from ${studio.keySource}`));
  else console.log(`  ${accent('!')}  No API key yet. Open the app and click "API key", or put HF_KEY in video-studio/.env`);
  console.log(dim(`  Videos save to ${config.outputsDir}`));
  console.log(dim('  Ctrl+C to stop.\n'));

  if (args.open) openBrowser(address.url);

  let stopping = false;
  const stop = async () => {
    if (stopping) return process.exit(0);
    stopping = true;
    console.log(dim('\n  Stopping… (jobs still generating will resume next time you start)'));
    await studio.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    // Compare real paths: started through a symlink, argv[1] and import.meta.url differ.
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
