// Job history + background polling. The server owns polling (not the browser), so closing the
// tab never loses a generation: results are downloaded into outputs/ the moment they finish.

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, renameSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';

const TERMINAL = new Set(['completed', 'failed', 'nsfw', 'canceled']);
export const isTerminal = (status) => TERMINAL.has(status);

const MAX_VIDEO_BYTES = 4 * 1024 ** 3;
const SAVE_ATTEMPTS = 4;
const NOT_FOUND_LIMIT = 8;

const EXT_BY_TYPE = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };

export class JobError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export class JobManager extends EventEmitter {
  #jobs = new Map();
  #timers = new Map();
  #polling = new Set();
  #saving = new Set();
  #persistTimer = null;
  #persistChain = Promise.resolve();
  #closed = false;

  /**
   * @param {object} opts
   * @param {string} opts.dataDir      where jobs.json lives
   * @param {string} opts.outputsDir   where finished videos are saved
   * @param {() => object|null} opts.getClient  current upstream client (null when no key)
   * @param {string} opts.modelId
   * @param {number} [opts.pollMs]     base polling interval
   * @param {(msg: string) => void} [opts.log]
   */
  constructor({ dataDir, outputsDir, getClient, modelId, pollMs = 3000, log = () => {} }) {
    super();
    this.dataDir = dataDir;
    this.outputsDir = outputsDir;
    this.getClient = getClient;
    this.modelId = modelId;
    this.pollMs = pollMs;
    this.log = log;
    this.file = path.join(dataDir, 'jobs.json');
  }

  async init() {
    await mkdir(this.dataDir, { recursive: true });
    await mkdir(this.outputsDir, { recursive: true });
    for (const job of this.#load()) this.#jobs.set(job.id, job);

    let stagger = 0;
    for (const job of this.#jobs.values()) {
      if (job.file && !existsSync(path.join(this.outputsDir, job.file))) job.file = null;
      if (!isTerminal(job.status)) {
        this.#schedule(job, 500 + stagger);
        stagger += 250;
      } else if (job.status === 'completed' && !job.file && job.remoteVideoUrl) {
        this.#saveVideo(job);
      }
    }
    this.#persistSoon();
  }

  list() {
    return [...this.#jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(toPublic);
  }

  get(id) {
    const job = this.#jobs.get(id);
    return job ? toPublic(job) : null;
  }

  async create(input) {
    const client = this.#client();
    const submitted = await client.submit(this.modelId, input);
    const now = new Date().toISOString();
    const job = {
      id: randomUUID(),
      requestId: submitted.requestId,
      provider: client.provider,
      model: this.modelId,
      input,
      status: 'queued',
      error: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      statusUrl: submitted.statusUrl,
      cancelUrl: submitted.cancelUrl,
      remoteVideoUrl: null,
      file: null,
      bytes: null,
      saveError: null,
      pollError: null,
      pollFailures: 0,
      notFound: 0,
      cancelRequested: false,
    };
    this.#jobs.set(job.id, job);
    this.log(`queued   ${short(job)}  ${input.duration}s · ${input.resolution} · ${input.aspect_ratio}`);
    this.#apply(job, submitted);
    this.#touch(job);
    if (!isTerminal(job.status)) this.#schedule(job, this.pollMs);
    return toPublic(job);
  }

  async cancel(id) {
    const job = this.#require(id);
    if (isTerminal(job.status)) return toPublic(job);
    await this.#client().cancel(job);
    job.cancelRequested = true;
    this.log(`cancel   ${short(job)}  requested`);
    this.#touch(job);
    this.#schedule(job, 400);
    return toPublic(job);
  }

  async remove(id) {
    const job = this.#require(id);
    if (!isTerminal(job.status)) {
      throw new JobError('This video is still generating. Cancel it first, or wait for it to finish.', 409);
    }
    clearTimeout(this.#timers.get(id));
    this.#timers.delete(id);
    this.#jobs.delete(id);
    if (job.file) await rm(path.join(this.outputsDir, job.file), { force: true });
    await rm(path.join(this.outputsDir, `${job.id}.part`), { force: true });
    this.log(`deleted  ${short(job)}`);
    this.emit('remove', id);
    this.#persistSoon();
  }

  /** Resolve with the absolute path of a saved video, only if a job owns that exact file. */
  mediaPath(fileName) {
    for (const job of this.#jobs.values()) {
      if (job.file === fileName) return { path: path.join(this.outputsDir, fileName), job: toPublic(job) };
    }
    return null;
  }

  async close() {
    this.#closed = true;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    clearTimeout(this.#persistTimer);
    await this.#persistNow();
  }

  // ---------------------------------------------------------------- internals

  #client() {
    const client = this.getClient();
    if (!client) throw new JobError('No Higgsfield API key yet. Add one with the API key button.', 503);
    return client;
  }

  #require(id) {
    const job = this.#jobs.get(id);
    if (!job) throw new JobError('That generation no longer exists.', 404);
    return job;
  }

  #schedule(job, delayMs) {
    if (this.#closed) return;
    clearTimeout(this.#timers.get(job.id));
    const timer = setTimeout(() => this.#poll(job.id), delayMs);
    timer.unref?.();
    this.#timers.set(job.id, timer);
  }

  #nextDelay(job) {
    if (job.pollFailures > 0) return Math.min(60_000, this.pollMs * 2 ** Math.min(job.pollFailures, 5));
    const age = Date.now() - Date.parse(job.createdAt);
    if (age < 2 * 60_000) return this.pollMs;
    if (age < 15 * 60_000) return this.pollMs * 2;
    return Math.max(this.pollMs * 5, 15_000);
  }

  async #poll(id) {
    const job = this.#jobs.get(id);
    if (!job || isTerminal(job.status) || this.#polling.has(id)) return;
    this.#polling.add(id);
    try {
      const client = this.getClient();
      if (!client) throw new JobError('No API key, so this job can\'t be checked. Add the key to resume.', 503);
      const result = await client.getStatus(job);
      job.pollFailures = 0;
      job.notFound = 0;
      job.pollError = null;
      this.#apply(job, result);
    } catch (err) {
      job.pollFailures += 1;
      job.pollError = err?.message || 'Status check failed.';
      if (err?.status === 404) {
        job.notFound += 1;
        if (job.notFound >= NOT_FOUND_LIMIT) {
          this.#finish(job, 'failed', 'Higgsfield no longer recognises this request (404).');
        }
      } else if (err?.status === 401 || err?.status === 403) {
        job.pollError = 'Higgsfield rejected the API key while checking this job. Fix the key and it will resume.';
      }
    } finally {
      this.#polling.delete(id);
      if (this.#jobs.has(id)) {
        this.#touch(job);
        if (!isTerminal(job.status)) this.#schedule(job, this.#nextDelay(job));
      }
    }
  }

  #apply(job, result) {
    const { status } = result;
    if (status === job.status && status !== 'completed') return;
    if (status === 'queued' || status === 'in_progress') {
      if (status === 'in_progress' && !job.startedAt) job.startedAt = new Date().toISOString();
      if (status !== job.status) this.log(`${status === 'queued' ? 'queued  ' : 'rendering'} ${short(job)}`);
      job.status = status;
      return;
    }
    if (status === 'completed') {
      if (!result.videoUrl) {
        this.#finish(job, 'failed', 'Higgsfield marked the job complete but sent no video URL.');
        return;
      }
      job.remoteVideoUrl = result.videoUrl;
      this.#finish(job, 'completed', null);
      this.#saveVideo(job);
      return;
    }
    if (status === 'failed') {
      this.#finish(job, 'failed', result.error || 'Higgsfield reported that the generation failed.');
      return;
    }
    if (status === 'nsfw') {
      this.#finish(job, 'nsfw', "Blocked by Higgsfield's content filter. Rephrase the prompt and try again.");
      return;
    }
    if (status === 'canceled') this.#finish(job, 'canceled', null);
  }

  #finish(job, status, error) {
    const changed = job.status !== status;
    job.status = status;
    job.error = error;
    job.pollError = null;
    job.finishedAt ??= new Date().toISOString();
    clearTimeout(this.#timers.get(job.id));
    this.#timers.delete(job.id);
    if (changed) this.log(`${status.padEnd(9)} ${short(job)}${error ? `  ${error}` : ''}`);
  }

  async #saveVideo(job, attempt = 1) {
    if (job.file || !job.remoteVideoUrl || this.#saving.has(job.id) || this.#closed) return;
    this.#saving.add(job.id);
    job.saveError = null;
    this.#touch(job);
    const tmp = path.join(this.outputsDir, `${job.id}.part`);
    try {
      const res = await this.#client().fetchVideo(job.remoteVideoUrl);
      if (!res.ok || !res.body) throw new Error(`download failed with HTTP ${res.status}`);
      const declared = Number(res.headers.get('content-length'));
      if (declared > MAX_VIDEO_BYTES) throw new Error('the video is larger than 4 GB');
      const ext = extensionFor(res.headers.get('content-type'), job.remoteVideoUrl);
      let bytes = 0;
      const limiter = new Transform({
        transform(chunk, _enc, done) {
          bytes += chunk.length;
          done(bytes > MAX_VIDEO_BYTES ? new Error('the video is larger than 4 GB') : null, chunk);
        },
      });
      await mkdir(this.outputsDir, { recursive: true });
      await pipeline(Readable.fromWeb(res.body), limiter, createWriteStream(tmp));
      if (!this.#jobs.has(job.id)) {
        await rm(tmp, { force: true });
        return;
      }
      const file = `${job.id}.${ext}`;
      await rename(tmp, path.join(this.outputsDir, file));
      job.file = file;
      job.bytes = bytes;
      this.log(`saved    ${short(job)}  ${file} (${(bytes / 1024 / 1024).toFixed(1)} MB)`);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {});
      job.saveError = `Couldn't save the video locally: ${err?.message || err}`;
      if (attempt < SAVE_ATTEMPTS && !this.#closed) {
        const retry = setTimeout(() => this.#saveVideo(job, attempt + 1), 4000 * attempt);
        retry.unref?.();
      } else {
        this.log(`save failed ${short(job)}  ${job.saveError}`);
      }
    } finally {
      this.#saving.delete(job.id);
      if (this.#jobs.has(job.id)) this.#touch(job);
    }
  }

  #touch(job) {
    job.updatedAt = new Date().toISOString();
    job.saving = this.#saving.has(job.id);
    this.emit('update', toPublic(job));
    this.#persistSoon();
  }

  #persistSoon() {
    if (this.#persistTimer) return;
    this.#persistTimer = setTimeout(() => {
      this.#persistTimer = null;
      this.#persistNow();
    }, 150);
    this.#persistTimer.unref?.();
  }

  #persistNow() {
    const snapshot = JSON.stringify({ version: 1, jobs: [...this.#jobs.values()].map(stripVolatile) }, null, 2);
    this.#persistChain = this.#persistChain.then(async () => {
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, snapshot, { mode: 0o600 });
      await rename(tmp, this.file);
    }).catch((err) => this.log(`couldn't write history: ${err.message}`));
    return this.#persistChain;
  }

  #load() {
    if (!existsSync(this.file)) return [];
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'));
      const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
      return jobs.filter(isUsableRecord).map((job) => ({ pollFailures: 0, notFound: 0, ...job, saving: false }));
    } catch (err) {
      const backup = `${this.file}.corrupt-${Date.now()}`;
      try {
        renameSync(this.file, backup);
      } catch {}
      this.log(`history file was unreadable (${err.message}); moved it to ${path.basename(backup)} and started fresh`);
      return [];
    }
  }
}

function isUsableRecord(job) {
  return (
    job &&
    typeof job.id === 'string' &&
    /^[0-9a-f-]{36}$/.test(job.id) &&
    typeof job.requestId === 'string' &&
    typeof job.createdAt === 'string' &&
    typeof job.status === 'string' &&
    job.input &&
    typeof job.input.prompt === 'string'
  );
}

function stripVolatile(job) {
  const { saving, ...rest } = job;
  return rest;
}

function toPublic(job) {
  const local = job.file ? `/media/${job.file}` : null;
  const remote = typeof job.remoteVideoUrl === 'string' && job.remoteVideoUrl.startsWith('https://') ? job.remoteVideoUrl : null;
  return {
    id: job.id,
    requestId: job.requestId,
    provider: job.provider,
    model: job.model,
    input: job.input,
    status: job.status,
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    videoUrl: local || remote,
    downloadUrl: local ? `${local}?download=1` : remote,
    saved: Boolean(local),
    saving: Boolean(job.saving),
    saveError: job.saveError,
    pollError: job.pollError,
    cancelRequested: Boolean(job.cancelRequested),
    bytes: job.bytes ?? null,
  };
}

function extensionFor(contentType, url) {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (EXT_BY_TYPE[type]) return EXT_BY_TYPE[type];
  const fromUrl = /\.(mp4|webm|mov)(?:$|[?#])/i.exec(url || '');
  return fromUrl ? fromUrl[1].toLowerCase() : 'mp4';
}

function short(job) {
  return job.id.slice(0, 8);
}
