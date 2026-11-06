// Job history + background polling. The server owns polling (not the browser), so closing the
// tab never loses a generation: results are downloaded into outputs/ the moment they finish.

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, renameSync } from 'node:fs';
import { mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';

const TERMINAL = new Set(['completed', 'failed', 'nsfw', 'canceled']);
export const isTerminal = (status) => TERMINAL.has(status);

const MAX_VIDEO_BYTES = 4 * 1024 ** 3;
const SAVE_RETRY_BASE_MS = 4000;
const SAVE_RETRY_MAX_MS = 5 * 60_000;

const EXT_BY_TYPE = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };

// Data folders locked by studios running in this process (tests start several).
const HELD_LOCKS = new Set();

export class JobError extends Error {
  constructor(message, status, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}

export class JobManager extends EventEmitter {
  #jobs = new Map();
  #pollTimers = new Map();
  #saveTimers = new Map();
  #downloads = new Map(); // job id -> AbortController
  #polling = new Set();
  #creating = new Set(); // in-flight create() promises, awaited on close
  #persistTimer = null;
  #persistChain = Promise.resolve();
  #lockFile = null;
  #closed = false;
  // Idempotency keys of submits whose outcome is unknown, by exact request. Pressing Generate again
  // with the same settings reuses the key, so Higgsfield returns the original job instead of charging twice.
  #pendingKeys = new Map();

  /**
   * @param {object} opts
   * @param {string} opts.dataDir      where jobs.json lives
   * @param {string} opts.outputsDir   where finished videos are saved
   * @param {() => object|null} opts.getClient  current upstream client (null when no key)
   * @param {(url: string, init: {signal: AbortSignal}) => Promise<Response>} [opts.fetchVideo]
   *        downloads a finished video; must work without a key
   * @param {string} opts.modelId
   * @param {number} [opts.pollMs]     base polling interval
   * @param {(msg: string) => void} [opts.log]
   */
  constructor({ dataDir, outputsDir, getClient, fetchVideo, modelId, pollMs = 3000, log = () => {} }) {
    super();
    this.dataDir = dataDir;
    this.outputsDir = outputsDir;
    this.getClient = getClient;
    this.fetchVideo = fetchVideo ?? ((url, init) => this.#client().fetchVideo(url, init));
    this.modelId = modelId;
    this.pollMs = pollMs;
    this.log = log;
    this.file = path.join(dataDir, 'jobs.json');
  }

  async init() {
    await mkdir(this.dataDir, { recursive: true });
    await mkdir(this.outputsDir, { recursive: true });
    await this.#acquireLock();
    for (const job of this.#load()) this.#jobs.set(job.id, job);
    await this.#removeStaleParts();

    let stagger = 0;
    for (const job of this.#jobs.values()) {
      if (job.file && !existsSync(path.join(this.outputsDir, job.file))) job.file = null;
      if (!isTerminal(job.status)) {
        this.#schedule(job, 500 + stagger);
        stagger += 250;
      } else if (job.status === 'completed' && !job.file && job.remoteVideoUrl && !isExpired(job)) {
        this.#saveVideo(job);
      }
    }
    this.#persistSoon();
  }

  /** Record where this instance is listening, so a second launch can point the user at it. */
  async setLockInfo(info) {
    if (!this.#lockFile) return;
    await writeFile(this.#lockFile, JSON.stringify({ pid: process.pid, ...info }), { mode: 0o600 }).catch(() => {});
  }

  list() {
    return [...this.#jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(toPublic);
  }

  get(id) {
    const job = this.#jobs.get(id);
    return job ? toPublic(job) : null;
  }

  /**
   * Submit a generation.
   * @param {object} input  exactly what Higgsfield receives
   * @param {{ mode?: string, modelId?: string, references?: object[], estimateUsd?: number|null }} [meta]
   */
  create(input, meta = {}) {
    if (this.#closed) return Promise.reject(new JobError('Video Studio is shutting down.', 503));
    const work = this.#create(input, meta);
    this.#creating.add(work);
    const done = () => this.#creating.delete(work);
    work.then(done, done);
    return work;
  }

  async #create(input, { mode = 'text', modelId = this.modelId, references = [], estimateUsd = null } = {}) {
    const client = this.#client();
    // One key per intended generation: retries after a dropped connection can't double-charge.
    const intent = `${modelId}\n${JSON.stringify(input)}`;
    const pending = this.#pendingKeys.get(intent);
    const idempotencyKey = pending && Date.now() - pending.at < 60 * 60_000 ? pending.key : randomUUID();
    let submitted;
    try {
      submitted = await client.submit(modelId, input, { idempotencyKey });
    } catch (err) {
      if (err?.code === 'unknown_outcome') this.#pendingKeys.set(intent, { key: idempotencyKey, at: pending?.at ?? Date.now() });
      else this.#pendingKeys.delete(intent);
      throw err;
    }
    this.#pendingKeys.delete(intent);
    const existing = [...this.#jobs.values()].find((j) => j.requestId === submitted.requestId);
    if (existing) return toPublic(existing); // Higgsfield replayed a request we already track
    const now = new Date().toISOString();
    const job = {
      id: randomUUID(),
      requestId: submitted.requestId,
      idempotencyKey,
      provider: client.provider,
      mode,
      model: modelId,
      input,
      references,
      estimateUsd,
      expiresAt: null,
      polls: 0,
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
    if (job.status === 'in_progress') {
      throw new JobError("Higgsfield can't cancel a video once it has started rendering. It'll finish on its own.", 409);
    }
    await this.#client().cancel(job);
    if (!this.#jobs.has(id)) throw new JobError('That generation no longer exists.', 404);
    if (isTerminal(job.status)) return toPublic(job);
    job.cancelRequested = true;
    this.log(`cancel   ${short(job)}  requested`);
    this.#touch(job);
    this.#schedule(job, 400);
    return toPublic(job);
  }

  /**
   * Delete a job and its file. A job that's still running is only removed with `force`
   * (for one Higgsfield never resolves); it's cancelled upstream on a best-effort basis.
   */
  async remove(id, { force = false } = {}) {
    const job = this.#require(id);
    const active = !isTerminal(job.status);
    if (active && !force) {
      throw new JobError('This video is still generating. Cancel it first, or wait for it to finish.', 409);
    }
    this.#stopWork(id);
    this.#jobs.delete(id);
    if (active) this.getClient()?.cancel(job).catch(() => {});
    if (job.file) await rm(path.join(this.outputsDir, job.file), { force: true });
    await rm(path.join(this.outputsDir, `${job.id}.part`), { force: true });
    this.log(`deleted  ${short(job)}${active ? '  (was still running; stopped tracking it)' : ''}`);
    this.emit('remove', id);
    this.#persistSoon();
  }

  /** Try saving a finished video again right now (after a failure, or when the network is back). */
  retrySave(id) {
    const job = this.#require(id);
    if (job.status !== 'completed' || job.file || !job.remoteVideoUrl) return toPublic(job);
    clearTimeout(this.#saveTimers.get(id));
    this.#saveTimers.delete(id);
    this.#saveVideo(job);
    return toPublic(job);
  }

  /** Called when the key changes: anything that failed for lack of one gets another go. */
  retryAllSaves() {
    for (const job of this.#jobs.values()) {
      if (job.status === 'completed' && !job.file && job.remoteVideoUrl && !isExpired(job) && !this.#downloads.has(job.id)) this.retrySave(job.id);
    }
    for (const job of this.#jobs.values()) {
      if (!isTerminal(job.status) && job.pollFailures > 0) this.#schedule(job, 200);
    }
  }

  /** The saved file vanished from outputs/ (deleted or moved by hand): forget it and re-download if we can. */
  markFileMissing(id) {
    const job = this.#jobs.get(id);
    if (!job?.file) return;
    this.log(`missing  ${short(job)}  ${job.file} is gone from outputs/; re-downloading if the link still works`);
    job.file = null;
    job.bytes = null;
    job.saveError = 'The saved file was removed from outputs/.';
    this.#touch(job);
    this.#saveVideo(job);
  }

  /** Upload ids any job still refers to (so they're never pruned). */
  usedUploadIds() {
    const ids = new Set();
    for (const job of this.#jobs.values()) for (const ref of job.references ?? []) ids.add(ref.id);
    return ids;
  }

  /** Resolve with the absolute path of a saved video, only if a job owns that exact file. */
  mediaPath(fileName) {
    for (const job of this.#jobs.values()) {
      if (job.file === fileName) return { path: path.join(this.outputsDir, fileName), job: toPublic(job) };
    }
    return null;
  }

  async close() {
    if (this.#closed) return this.#persistChain;
    this.#closed = true;
    // A submit that's already on its way was paid for: wait for it so it lands in the history.
    await Promise.allSettled([...this.#creating]);
    for (const id of [...this.#pollTimers.keys(), ...this.#saveTimers.keys(), ...this.#downloads.keys()]) this.#stopWork(id);
    clearTimeout(this.#persistTimer);
    this.#persistTimer = null;
    await this.#persistNow();
    await this.#releaseLock();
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

  #stopWork(id) {
    clearTimeout(this.#pollTimers.get(id));
    this.#pollTimers.delete(id);
    clearTimeout(this.#saveTimers.get(id));
    this.#saveTimers.delete(id);
    this.#downloads.get(id)?.abort();
    this.#downloads.delete(id);
  }

  #schedule(job, delayMs) {
    if (this.#closed) return;
    clearTimeout(this.#pollTimers.get(job.id));
    const timer = setTimeout(() => this.#poll(job.id), delayMs);
    timer.unref?.();
    this.#pollTimers.set(job.id, timer);
  }

  // Higgsfield's polling guidance: start around 2 s, back off by 1.5x to 10 s, add jitter.
  #nextDelay(job) {
    if (job.pollFailures > 0) return Math.min(60_000, this.pollMs * 2 ** Math.min(job.pollFailures, 5));
    const base = Math.min(this.pollMs * 1.5 ** Math.min(job.polls ?? 0, 12), this.pollMs * 5);
    return Math.round(base + Math.random() * Math.min(500, this.pollMs / 4));
  }

  async #poll(id) {
    const job = this.#jobs.get(id);
    if (!job || isTerminal(job.status) || this.#polling.has(id) || this.#closed) return;
    this.#polling.add(id);
    const before = signature(job);
    try {
      const client = this.getClient();
      if (!client) throw new JobError("No API key, so this job can't be checked. Add the key to resume.", 503);
      const result = await client.getStatus(job);
      job.polls = (job.polls ?? 0) + 1;
      job.pollFailures = 0;
      job.notFound = 0;
      job.pollError = null;
      if (this.#jobs.has(id)) this.#apply(job, result);
    } catch (err) {
      job.pollFailures += 1;
      job.pollError = err?.message || 'Status check failed.';
      if (err?.status === 404) {
        // Usually a different account's key: the job is still running (and paid for) on the original
        // one. Keep checking, slowly, instead of declaring it failed.
        job.notFound += 1;
        job.pollError = "Higgsfield can't find this job with the current API key (404). If you switched accounts, switch back and it resumes. Delete it if it's really gone.";
      } else if (err?.status === 401 || err?.status === 403) {
        job.pollError = 'Higgsfield rejected the API key while checking this job. Fix the key and it will resume.';
      }
    } finally {
      this.#polling.delete(id);
      if (this.#jobs.has(id)) {
        // Only broadcast and persist real changes, not every "still rendering" poll.
        if (signature(job) !== before) this.#touch(job);
        if (!isTerminal(job.status)) this.#schedule(job, this.#nextDelay(job));
      }
    }
  }

  #apply(job, result) {
    const { status } = result;
    if (result.expiresAt) job.expiresAt = result.expiresAt;
    if (status === job.status && status !== 'completed') return;
    if (status === 'queued' || status === 'in_progress') {
      if (status === 'in_progress' && !job.startedAt) job.startedAt = new Date().toISOString();
      if (status !== job.status) this.log(`${status === 'queued' ? 'queued  ' : 'rendering'} ${short(job)}`);
      job.status = status;
      return;
    }
    if (status === 'completed') {
      if (!result.videoUrl) {
        job.localFailure = true; // our verdict, not Higgsfield's: it may still be charged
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
    clearTimeout(this.#pollTimers.get(job.id));
    this.#pollTimers.delete(job.id);
    if (changed) this.log(`${status.padEnd(9)} ${short(job)}${error ? `  ${error}` : ''}`);
  }

  async #saveVideo(job, attempt = 1) {
    if (this.#closed || !this.#jobs.has(job.id) || job.file || !job.remoteVideoUrl || this.#downloads.has(job.id)) return;
    this.#saveTimers.delete(job.id);
    const controller = new AbortController();
    this.#downloads.set(job.id, controller);
    job.saveError = null;
    this.#touch(job);
    const tmp = path.join(this.outputsDir, `${job.id}.part`);
    try {
      const res = await this.fetchVideo(job.remoteVideoUrl, { signal: controller.signal });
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
      await pipeline(Readable.fromWeb(res.body), limiter, createWriteStream(tmp), { signal: controller.signal });
      if (!this.#jobs.has(job.id) || controller.signal.aborted) {
        await rm(tmp, { force: true });
        return;
      }
      const file = `${job.id}.${ext}`;
      await rename(tmp, path.join(this.outputsDir, file));
      job.file = file;
      job.bytes = bytes;
      job.saveError = null;
      this.log(`saved    ${short(job)}  ${file} (${(bytes / 1024 / 1024).toFixed(1)} MB)`);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {});
      if (controller.signal.aborted || !this.#jobs.has(job.id) || this.#closed) return;
      if (isExpired(job)) {
        job.saveError = `Higgsfield deleted this video on ${new Date(job.expiresAt).toLocaleString()}, before it could be saved.`;
        this.log(`expired  ${short(job)}  Higgsfield's copy is gone; nothing left to download`);
        return;
      }
      job.saveError = `Couldn't save the video locally: ${err?.message || err}`;
      // Keep trying with backoff: the CDN link may expire, the local copy is what matters.
      const delay = Math.min(SAVE_RETRY_BASE_MS * 2 ** (attempt - 1), SAVE_RETRY_MAX_MS);
      if (attempt === 1 || attempt % 5 === 0) this.log(`save failed ${short(job)}  ${job.saveError} (retrying in ${Math.round(delay / 1000)}s)`);
      const retry = setTimeout(() => this.#saveVideo(job, attempt + 1), delay);
      retry.unref?.();
      this.#saveTimers.set(job.id, retry);
    } finally {
      if (this.#downloads.get(job.id) === controller) this.#downloads.delete(job.id);
      if (this.#jobs.has(job.id)) this.#touch(job);
    }
  }

  #touch(job) {
    if (!this.#jobs.has(job.id)) return;
    job.updatedAt = new Date().toISOString();
    job.saving = this.#downloads.has(job.id);
    this.emit('update', toPublic(job));
    this.#persistSoon();
  }

  #persistSoon() {
    if (this.#closed) {
      this.#persistNow();
      return;
    }
    if (this.#persistTimer) return;
    this.#persistTimer = setTimeout(() => {
      this.#persistTimer = null;
      this.#persistNow();
    }, 150);
    this.#persistTimer.unref?.();
  }

  #persistNow() {
    const snapshot = JSON.stringify({ version: 1, jobs: [...this.#jobs.values()].map(stripVolatile) }, null, 2);
    this.#persistChain = this.#persistChain
      .then(async () => {
        const tmp = `${this.file}.tmp`;
        await writeFile(tmp, snapshot, { mode: 0o600 });
        await rename(tmp, this.file);
      })
      .catch((err) => this.log(`couldn't write history: ${err.message}`));
    return this.#persistChain;
  }

  #load() {
    if (!existsSync(this.file)) return [];
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'));
      const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
      return jobs.filter(isUsableRecord).map((job) => ({ pollFailures: 0, notFound: 0, ...job, saving: false }));
    } catch (err) {
      this.recovered = true; // history was reset; callers shouldn't prune anything based on it
      const backup = `${this.file}.corrupt-${Date.now()}`;
      try {
        renameSync(this.file, backup);
      } catch {}
      this.log(`history file was unreadable (${err.message}); moved it to ${path.basename(backup)} and started fresh`);
      return [];
    }
  }

  async #removeStaleParts() {
    for (const name of await readdir(this.outputsDir).catch(() => [])) {
      if (/^[0-9a-f-]{36}\.part$/.test(name)) await rm(path.join(this.outputsDir, name), { force: true });
    }
  }

  // One studio per data folder: two would overwrite each other's history.
  async #acquireLock() {
    const file = path.join(this.dataDir, 'studio.lock');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const handle = await open(file, 'wx', 0o600);
        await handle.writeFile(JSON.stringify({ pid: process.pid }));
        await handle.close();
        this.#lockFile = file;
        HELD_LOCKS.add(file);
        return;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        let holder = null;
        try {
          holder = JSON.parse(readFileSync(file, 'utf8'));
        } catch {}
        const live = HELD_LOCKS.has(file) || (holder?.pid && holder.pid !== process.pid && isAlive(holder.pid));
        if (live) {
          throw new JobError(
            `Video Studio is already running with this data folder${holder?.url ? ` at ${holder.url}` : ''} (pid ${holder?.pid ?? process.pid}). Use that one, or stop it first. If it really isn't running, delete ${file}.`,
            409,
            { code: 'ELOCKED', holder },
          );
        }
        await rm(file, { force: true }); // left behind by a crash
      }
    }
    throw new JobError(`Couldn't lock ${this.dataDir}.`, 500);
  }

  async #releaseLock() {
    if (!this.#lockFile) return;
    HELD_LOCKS.delete(this.#lockFile);
    await rm(this.#lockFile, { force: true }).catch(() => {});
    this.#lockFile = null;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function isExpired(job) {
  return Boolean(job.expiresAt) && Date.parse(job.expiresAt) <= Date.now();
}

function signature(job) {
  return JSON.stringify([job.status, job.error, job.pollError, job.startedAt, job.remoteVideoUrl, job.cancelRequested, job.finishedAt, job.expiresAt]);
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
  const remote =
    typeof job.remoteVideoUrl === 'string' && job.remoteVideoUrl.startsWith('https://') && !isExpired(job) ? job.remoteVideoUrl : null;
  return {
    id: job.id,
    requestId: job.requestId,
    provider: job.provider,
    mode: job.mode ?? 'text',
    model: job.model,
    input: job.input,
    references: (job.references ?? []).map(({ id, name, url }) => ({ id, name, url })),
    estimateUsd: job.estimateUsd ?? null,
    expiresAt: job.expiresAt ?? null,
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
    localFailure: Boolean(job.localFailure),
    expired: isExpired(job),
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
