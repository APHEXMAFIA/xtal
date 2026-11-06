// Reference images: a local copy (for thumbnails and re-use) plus a Higgsfield upload (for the API).
// Higgsfield tags uploads as temporary, so before each generation an old public URL is checked and,
// if it has expired, the local copy is uploaded again.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const RECHECK_AFTER_MS = 30 * 60_000;
const PRUNE_AFTER_MS = 14 * 24 * 60 * 60_000;

export class UploadError extends Error {
  constructor(message, status, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}

const FILE_PATTERN = /^([0-9a-f-]{36})\.(jpg|png|gif|webp)$/;
const TYPE_BY_EXT = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };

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
  #adding = new Map(); // sha256 -> promise of add(), so identical concurrent uploads share one record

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
        // Never throw images away because the index broke: set it aside and rebuild from the files.
        const backup = `${this.index}.corrupt-${Date.now()}`;
        try {
          renameSync(this.index, backup);
        } catch {}
        this.log(`upload index was unreadable (${err.message}); moved it to ${path.basename(backup)} and rebuilt it from the image files`);
      }
    }
    for (const name of await readdir(this.dir).catch(() => [])) {
      const full = path.join(this.dir, name);
      if (name.endsWith('.tmp')) {
        await rm(full, { force: true }); // a write cut off by a crash
        continue;
      }
      const match = FILE_PATTERN.exec(name);
      if (!match || this.#items.has(match[1])) continue; // not ours, or already indexed
      await this.#adopt(match[1], name, full).catch(() => {});
    }
    await this.#persist();
  }

  /** Re-index an image file that has no index entry (lost index); it's re-uploaded on next use. */
  async #adopt(id, file, full) {
    const info = await stat(full);
    if (!info.isFile()) return;
    const bytes = await readFile(full);
    const kind = sniffImage(bytes);
    if (!kind) return;
    this.#items.set(id, {
      id,
      name: file,
      file,
      contentType: kind.contentType ?? TYPE_BY_EXT[path.extname(file).slice(1)],
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      createdAt: info.mtime.toISOString(),
      lastUsedAt: info.mtime.toISOString(),
      publicUrl: null,
      uploadedAt: null,
    });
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
    // Two identical files picked together must end up as one record, not two.
    if (this.#adding.has(sha256)) return this.#adding.get(sha256);
    const work = this.#addNew(bytes, name, kind, sha256);
    this.#adding.set(sha256, work);
    try {
      return await work;
    } finally {
      this.#adding.delete(sha256);
    }
  }

  async #addNew(bytes, name, kind, sha256) {
    let item = [...this.#items.values()].find((i) => i.sha256 === sha256);
    if (item) {
      item.lastUsedAt = new Date().toISOString();
    } else {
      const id = randomUUID();
      item = {
        id,
        name: cleanName(name) || `image.${kind.ext}`,
        file: `${id}.${kind.ext}`,
        contentType: kind.contentType,
        bytes: bytes.length,
        sha256,
        createdAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString(),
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
    else await this.#persist();
    return toPublic(item);
  }

  /**
   * Make sure every id is a known upload with a live public URL, re-uploading expired ones.
   * Returns the full records, in the order given.
   */
  async resolve(ids) {
    const missing = ids.map((id, i) => (this.#items.has(id) ? null : { id, position: i + 1 })).filter(Boolean);
    if (missing.length) {
      const which = missing.map((m) => m.position).join(', ');
      throw new UploadError(
        `Reference image${missing.length === 1 ? '' : 's'} ${which} ${missing.length === 1 ? 'is' : 'are'} no longer stored. Remove ${missing.length === 1 ? 'it' : 'them'} and add ${missing.length === 1 ? 'it' : 'them'} again.`,
        400,
        { missing: missing.map((m) => m.id) },
      );
    }
    const items = ids.map((id) => this.#items.get(id));
    const now = new Date().toISOString();
    for (const item of items) item.lastUsedAt = now;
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
    await this.#persist();
    return items.map((item) => ({ ...item }));
  }

  /** Remove uploads that no job uses and that nobody has added or used for two weeks. */
  async prune(usedIds) {
    let removed = 0;
    for (const item of [...this.#items.values()]) {
      const lastUsed = Date.parse(item.lastUsedAt || item.createdAt);
      if (usedIds.has(item.id) || Date.now() - lastUsed < PRUNE_AFTER_MS) continue;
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
