// Demo mode: behaves like the Higgsfield queue without spending credits or touching the network.
// State is derived from the job's own timestamps, so it survives server restarts.
//
// Prompt tags let you exercise every path in the UI:
//   [fail]    the generation fails
//   [nsfw]    the content filter blocks it
//   [credits] the submit is refused with 402, like an empty account
//   [slow]    takes ~4x longer

import { createReadStream, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { UpstreamError, explainSubmitError } from './higgsfield.mjs';
import { listPrice } from './model.mjs';

export function createMockClient({ videoFile, speed = 1, now = () => Date.now() }) {
  const canceled = new Set();
  const factor = 1 / Math.max(0.05, speed);

  return {
    provider: 'mock',

    async submit(_modelId, input) {
      // (demo) Higgsfield would get an Idempotency-Key here; nothing is charged either way.
      await delay(250 * factor);
      if (input.prompt.includes('[credits]')) {
        throw new UpstreamError(explainSubmitError(403, '(demo)'), { status: 403 });
      }
      return { requestId: randomUUID(), statusUrl: null, cancelUrl: null, status: 'queued', videoUrl: null, error: null };
    },

    async getStatus(job) {
      if (canceled.has(job.requestId)) return { status: 'canceled', videoUrl: null, error: null };
      const slow = job.input.prompt.includes('[slow]') ? 4 : 1;
      const elapsed = now() - Date.parse(job.createdAt);
      const queuedFor = 1500 * factor * slow;
      const renderFor = (2500 + job.input.duration * 300) * factor * slow;
      if (elapsed < queuedFor) return { status: 'queued', videoUrl: null, error: null };
      if (elapsed < queuedFor + renderFor) return { status: 'in_progress', videoUrl: null, error: null };
      if (job.input.prompt.includes('[fail]')) {
        return { status: 'failed', videoUrl: null, error: 'Demo failure: the model could not render this prompt.' };
      }
      if (job.input.prompt.includes('[nsfw]')) return { status: 'nsfw', videoUrl: null, error: null };
      return { status: 'completed', videoUrl: `mock://demo/${job.requestId}.mp4`, error: null };
    },

    async cancel(job) {
      if ((await this.getStatus(job)).status !== 'queued') {
        throw new UpstreamError("Higgsfield can't cancel it any more: it has already started rendering.", { status: 400 });
      }
      canceled.add(job.requestId);
    },

    async estimate(_modelId, input) {
      return { usd: listPrice(input), discountPct: 0, source: 'account' };
    },

    async uploadImage() {
      await delay(150 * factor);
      return `https://demo.invalid/uploads/${randomUUID()}`;
    },

    async checkUrl() {
      return true;
    },

    async fetchVideo(_url, { signal } = {}) {
      const { size } = statSync(videoFile);
      return new Response(Readable.toWeb(createReadStream(videoFile, { signal })), {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': String(size) },
      });
    },
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
