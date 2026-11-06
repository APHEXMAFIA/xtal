// Reference images: a local copy (for thumbnails and re-use) plus a Higgsfield upload (for the API).
// Higgsfield tags uploads as temporary, so before each generation an old public URL is checked and,
// if it has expired, the local copy is uploaded again.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const RECHECK_AFTER_MS = 30 * 60_000;
const PRUNE_AFTER_MS = 14 * 24 * 60 * 60_000;

export class UploadError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** Identify an image by its bytes, never by the name or the type the browser claims. */
export function sniffImage(bytes) {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { contentType: 'image/jpeg', ext: 'jpg' };
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    return { contentType: 'image/png', ext: 'png' };
  }
  if (b.length >= 6 && b.toString('latin1', 0, 4) === 'GIF8') return { contentType: 'image/gif', ext: 'gif' };
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    return { contentType: 'image/webp', ext: 'webp' };
  }
  return null;
}

export class UploadStore {
  #items = new Map();
  #persistChain = Promise.resolve();
  #inflight = new Map(); // id -> promise of an upload to Higgsfield

  constructor({ dataDir, getClient, log = () => {} }) {
    this.dir = path.join(dataDir, 'uploads');
    this.index = path.join(dataDir, 'uploads.json');
    this.getClient = getClient;
    this.log = log;
  }

  async init() {
    await mkdir(this.dir, { recursive: true });
    if (existsSync(this.index)) {
      try {
        const data = JSON.parse(readFileSync(this.index, 'utf8'));
        for (const item of Array.isArray(data?.uploads) ? data.uploads : []) {
          if (isUsable(item) && existsSync(path.join(this.dir, item.file))) this.#items.set(item.id, item);
        }
      } catch (err) {
        this.log(`upload index was unreadable (${err.message}); starting a fresh one`);
      }
    }
    // Files without an index entry are leftovers from a crash mid-write.
    for (const name of await readdir(this.dir).catch(() => [])) {
      const id = name.split('.')[0];
      if (!this.#items.has(id)) await rm(path.join(this.dir, name), { force: true });
    }
    await this.#persist();
  }

  get(id) {
    const item = this.#items.get(id);
    return item ? toPublic(item) : null;
  }

  mediaPath(fileName) {
    for (const item of this.#items.values()) if (item.file === fileName) return path.join(this.dir, fileName);
    return null;
  }

  /** Store an image and upload it to Higgsfield. Returns the public summary. */
  async add(bytes, name) {
    if (!bytes.length) throw new UploadError('That file is empty.', 400);
    if (bytes.length > MAX_UPLOAD_BYTES) throw new UploadError('Images must be under 20 MB.', 413);
    const kind = sniffImage(bytes);
    if (!kind) throw new UploadError('Only JPEG, PNG, WebP and GIF images can be used as references.', 415);
    if (!this.getClient()) throw new UploadError('No Higgsfield API key yet. Add one with the API key button.', 503);

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    let item = [...this.#items.values()].find((i) => i.sha256 === sha256);
    if (!item) {
      const id = randomUUID();
      item = {
        id,
        name: cleanName(name) || `image.${kind.ext}`,
        file: `${id}.${kind.ext}`,
        contentType: kind.contentType,
        bytes: bytes.length,
        sha256,
        createdAt: new Date().toISOString(),
        publicUrl: null,
        uploadedAt: null,
      };
      const tmp = path.join(this.dir, `${id}.tmp`);
      await writeFile(tmp, bytes);
      await rename(tmp, path.join(this.dir, item.file));
      this.#items.set(id, item);
      await this.#persist();
    }
    if (!item.publicUrl) await this.#upload(item);
    return toPublic(item);
  }

  /**
   * Make sure every id is a known upload with a live public URL, re-uploading expired ones.
   * Returns the full records, in the order given.
   */
  async resolve(ids) {
    const items = ids.map((id) => {
      const item = this.#items.get(id);
      if (!item) throw new UploadError('One of the reference images is gone. Remove it and add it again.', 400);
      return item;
    });
    await Promise.all(
      items.map(async (item) => {
        if (!item.publicUrl) return this.#upload(item);
        const age = Date.now() - Date.parse(item.uploadedAt || 0);
        if (age < RECHECK_AFTER_MS) return;
        const alive = await this.getClient()?.checkUrl?.(item.publicUrl);
        if (alive === false) {
          this.log(`reference ${item.id.slice(0, 8)} expired on Higgsfield; uploading it again`);
          await this.#upload(item);
        }
      }),
    );
    return items.map((item) => ({ ...item }));
  }

  /** Remove uploads that no job uses and that haven't been touched for two weeks. */
  async prune(usedIds) {
    let removed = 0;
    for (const item of [...this.#items.values()]) {
      if (usedIds.has(item.id) || Date.now() - Date.parse(item.createdAt) < PRUNE_AFTER_MS) continue;
      this.#items.delete(item.id);
      await rm(path.join(this.dir, item.file), { force: true });
      removed += 1;
    }
    if (removed) await this.#persist();
    return removed;
  }

  async close() {
    await Promise.allSettled([...this.#inflight.values()]);
    await this.#persistChain;
  }

  async #upload(item) {
    if (this.#inflight.has(item.id)) return this.#inflight.get(item.id);
    const work = (async () => {
      const client = this.getClient();
      if (!client) throw new UploadError('No Higgsfield API key yet. Add one with the API key button.', 503);
      const bytes = readFileSync(path.join(this.dir, item.file));
      item.publicUrl = await client.uploadImage(bytes, item.contentType);
      item.uploadedAt = new Date().toISOString();
      this.log(`uploaded ${item.id.slice(0, 8)}  ${item.name} (${Math.max(1, Math.round(item.bytes / 1024))} KB)`);
      await this.#persist();
    })();
    this.#inflight.set(item.id, work);
    try {
      await work;
    } finally {
      this.#inflight.delete(item.id);
    }
  }

  #persist() {
    const snapshot = JSON.stringify({ version: 1, uploads: [...this.#items.values()] }, null, 2);
    this.#persistChain = this.#persistChain
      .then(async () => {
        const tmp = `${this.index}.tmp`;
        await writeFile(tmp, snapshot, { mode: 0o600 });
        await rename(tmp, this.index);
      })
      .catch((err) => this.log(`couldn't write the upload index: ${err.message}`));
    return this.#persistChain;
  }
}

function isUsable(item) {
  return item && typeof item.id === 'string' && /^[0-9a-f-]{36}$/.test(item.id) && typeof item.file === 'string' && /^[0-9a-f-]{36}\.(jpg|png|gif|webp)$/.test(item.file);
}

function cleanName(name) {
  return String(name || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 120);
}

export function toPublic(item) {
  return { id: item.id, name: item.name, url: `/media/uploads/${item.file}`, contentType: item.contentType, bytes: item.bytes };
}
