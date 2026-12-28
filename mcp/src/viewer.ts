#!/usr/bin/env node
// A page on this computer only, showing what Claude is thinking and doing as it plays XTAL.
//   npm run view      then open the link it prints
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { parseEnv } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { DEFAULT_MODEL, runTurn, type AgentEvent } from './agent.ts';
import { Xtal, fromEnv } from './xtal.ts';

const PORT = Number(process.env.VIEWER_PORT) || 4545;
const HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
const page = new URL('../viewer.html', import.meta.url);
// New on every start and printed only in this terminal. The page reads it from the part of its address after #,
// which the browser never sends on its own, so fetching the page does not reveal it.
const TOKEN = randomBytes(24).toString('base64url');

function hasToken(request: IncomingMessage): boolean {
  const sent = Buffer.from(String(request.headers['x-viewer-token'] ?? ''));
  return sent.length === TOKEN.length && timingSafeEqual(sent, Buffer.from(TOKEN));
}

/** Read on every message, so a key typed into mcp/.env works without a restart. Real environment variables win. */
function settings(): NodeJS.ProcessEnv {
  let file: NodeJS.ProcessEnv = {};
  try {
    file = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8')) as NodeJS.ProcessEnv;
  } catch {
    // no mcp/.env yet
  }
  const set = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value));
  return { ...file, ...set };
}

let messages: Anthropic.Beta.BetaMessageParam[] = [];
let game: { key: string; xtal: Xtal } | undefined;
let busy = false;

function xtalFor(env: NodeJS.ProcessEnv): Xtal {
  const key = JSON.stringify([env.XTAL_URL, env.XTAL_USERNAME, env.XTAL_PASSWORD]);
  if (game?.key !== key) game = { key, xtal: fromEnv(env) };
  return game.xtal;
}

function explain(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return 'The API key was refused. Check ANTHROPIC_API_KEY in mcp/.env.';
  if (error instanceof Anthropic.APIError) return `Claude API error ${error.status ?? ''}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

async function body(request: IncomingMessage): Promise<any> {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 20_000) throw new Error('Message too long.');
  }
  return JSON.parse(text);
}

async function chat(request: IncomingMessage, response: ServerResponse) {
  const { message, allowTrades } = await body(request);
  if (typeof message !== 'string' || !message.trim()) return response.writeHead(400).end();
  if (busy) return response.writeHead(409).end('Claude is still working on the last message.');
  const env = settings();
  busy = true;
  const stop = new AbortController();
  response.on('close', () => stop.abort()); // the Stop button, or the tab closing
  response.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
  const emit = (event: AgentEvent | { type: 'error'; text: string }) => void (response.writableEnded || response.destroyed || response.write(`${JSON.stringify(event)}\n`));
  try {
    if (!env.ANTHROPIC_API_KEY) throw new Error('Add ANTHROPIC_API_KEY to mcp/.env, then send your message again.');
    await runTurn({
      client: new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL || undefined }),
      model: env.CLAUDE_MODEL || DEFAULT_MODEL,
      xtal: () => xtalFor(env),
      messages,
      message: message.trim(),
      allowTrades: allowTrades === true,
      signal: stop.signal,
      emit,
    });
  } catch (error) {
    emit({ type: 'error', text: explain(error) });
  } finally {
    busy = false;
    response.end();
  }
}

createServer((request, response) => {
  void (async () => {
    // A request here spends API credit and can trade. Host and Origin keep other websites out of your browser;
    // the token keeps out other programs and accounts on this computer.
    const host = request.headers.host ?? '';
    if (!HOSTS.includes(host)) return response.writeHead(403).end();
    if (request.method === 'GET' && request.url === '/') {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      });
      return response.end(readFileSync(page));
    }
    if (request.method !== 'POST') return response.writeHead(404).end();
    if (request.headers.origin !== `http://${host}` || !request.headers['content-type']?.startsWith('application/json')) return response.writeHead(403).end();
    if (!hasToken(request)) return response.writeHead(401).end('Open the link printed where the viewer is running (it ends in # and a code).');
    if (request.url === '/chat') return chat(request, response);
    if (request.url === '/reset') {
      if (busy) return response.writeHead(409).end();
      messages = [];
      return response.writeHead(204).end();
    }
    return response.writeHead(404).end();
  })().catch((error) => {
    console.error(explain(error));
    if (!response.headersSent) response.writeHead(400);
    response.end();
  });
})
  .on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EADDRINUSE') throw error;
    console.error(`Port ${PORT} is in use, probably by a viewer that is already running. Stop it with Ctrl-C in its terminal, or start this one with VIEWER_PORT=${PORT + 1} npm run view`);
    process.exitCode = 1;
  })
  .listen(PORT, '127.0.0.1', () => console.log(`Claude viewer: http://127.0.0.1:${PORT}/#${TOKEN}`));
