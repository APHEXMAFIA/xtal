// Video Studio client. Talks only to the local server; the server talks to Higgsfield.

const STORAGE_KEY = 'video-studio:composer:v1';
const MAX_SEED = 2147483647;
const PROMPT_LIMIT = 8000;

const STARTERS = [
  {
    label: 'Night market',
    prompt:
      'Slow dolly shot through a neon-lit night market in the rain, steam rising from food stalls, reflections on wet pavement, shallow depth of field, cinematic.',
  },
  {
    label: 'Snow fox',
    prompt:
      'A red fox trotting across a snowy ridge at golden hour, low-angle tracking shot, breath visible in the cold air, soft backlight.',
  },
  {
    label: 'Ink bloom',
    prompt: 'Macro shot of ink blooming in clear water, swirling ribbons of indigo and gold, slow motion, black background.',
  },
  {
    label: 'Volcanic coast',
    prompt:
      'Aerial drone shot gliding over turquoise waves crashing on black volcanic rocks at sunrise, mist in the air, epic scale.',
  },
];

const ASPECTS = {
  adaptive: { label: 'Auto', w: 20, h: 20 },
  '16:9': { label: '16:9', w: 26, h: 14.6 },
  '4:3': { label: '4:3', w: 22, h: 16.5 },
  '1:1': { label: '1:1', w: 18, h: 18 },
  '3:4': { label: '3:4', w: 16.5, h: 22 },
  '9:16': { label: '9:16', w: 13.5, h: 24 },
};

const RESOLUTION_NOTES = { '480p': 'fastest', '720p': 'balanced', '1080p': 'best' };

const STATUS = {
  queued: { label: 'Queued', tone: 'idle' },
  in_progress: { label: 'Generating', tone: 'busy' },
  completed: { label: 'Ready', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
  nsfw: { label: 'Blocked', tone: 'bad' },
  canceled: { label: 'Canceled', tone: 'idle' },
};

const MAX_REFS = 10;
const UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const ACTIVE = new Set(['queued', 'in_progress']);
const TERMINAL = new Set(['completed', 'failed', 'nsfw', 'canceled']);

const $ = (selector, root = document) => root.querySelector(selector);

const els = {
  form: $('#composer'),
  prompt: $('#prompt'),
  promptCount: $('#prompt-count'),
  starters: $('#starters'),
  duration: $('#duration'),
  durationOut: $('#duration-out'),
  ratios: $('#ratios'),
  resolutions: $('#resolutions'),
  seed: $('#seed'),
  seedRoll: $('#seed-roll'),
  seedClear: $('#seed-clear'),
  summary: $('#summary'),
  refsField: $('#refs-field'),
  refsList: $('#refs'),
  refsCount: $('#refs-count'),
  dropzone: $('#dropzone'),
  fileInput: $('#file-input'),
  extendToggle: $('#extend-toggle'),
  generatePrice: $('#generate-price'),
  viewerRefs: $('#viewer-refs'),
  generate: $('#generate'),
  generateLabel: $('#generate-label'),
  formError: $('#form-error'),
  submitKbd: $('#submit-kbd'),
  gallery: $('#gallery'),
  galleryStats: $('#gallery-stats'),
  empty: $('#empty'),
  demoNote: $('#demo-note'),
  demoBadge: $('#demo-badge'),
  brandModel: $('#brand-model'),
  conn: $('#conn'),
  keyButton: $('#key-button'),
  keyButtonLabel: $('#key-button-label'),
  cardTemplate: $('#card-template'),
  viewer: $('#viewer'),
  viewerVideo: $('#viewer-video'),
  viewerPlaceholder: $('#viewer-placeholder'),
  viewerPhTitle: $('#viewer-ph-title'),
  viewerPhSub: $('#viewer-ph-sub'),
  viewerPill: $('#viewer-pill'),
  viewerPrompt: $('#viewer-prompt'),
  viewerError: $('#viewer-error'),
  viewerSpecs: $('#viewer-specs'),
  viewerDownload: $('#viewer-download'),
  viewerReuse: $('#viewer-reuse'),
  viewerAgain: $('#viewer-again'),
  viewerCopy: $('#viewer-copy'),
  viewerCancel: $('#viewer-cancel'),
  viewerDelete: $('#viewer-delete'),
  confirm: $('#confirm'),
  confirmTitle: $('#confirm-title'),
  confirmBody: $('#confirm-body'),
  confirmDelete: $('#confirm button[value="delete"]'),
  viewerSave: $('#viewer-save'),
  keyDialog: $('#key-dialog'),
  keyForm: $('#key-form'),
  keyInput: $('#key-input'),
  keyError: $('#key-error'),
  keyStatus: $('#key-status'),
  keyRemove: $('#key-remove'),
  keyCancel: $('#key-cancel'),
  keySave: $('#key-save'),
  toasts: $('#toasts'),
};

const state = {
  config: null,
  jobs: new Map(),
  cards: new Map(),
  viewerId: null,
  inFlight: new Set(), // JSON of payloads being submitted; blocks accidental double-submits only
  promptedForKey: false,
  refs: [], // { key, id?, name, url?, preview?, status: 'uploading'|'ready'|'error', error? }
  estimates: new Map(),
};

// ------------------------------------------------------------------ utilities

async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { 'x-studio': '1', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error("Can't reach the Video Studio server. Is it still running in your terminal?"), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data.error || `Request failed (${res.status}).`), { status: res.status, data });
  }
  return data;
}

function formatClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

function formatAgo(iso) {
  const diff = Date.now() - Date.parse(iso);
  if (diff < 45_000) return 'just now';
  const min = Math.round(diff / 60_000);
  if (min < 60) return `${min}m ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function settingsLine(input) {
  return [
    `${input.duration}s`,
    input.resolution,
    ASPECTS[input.aspect_ratio]?.label ?? input.aspect_ratio,
    input.generate_audio ? 'Sound' : 'Silent',
  ].join(' · ');
}

function isTyping(target) {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

function storageGet() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  } catch {
    return null;
  }
}

function storageSet(value) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {}
}

// ------------------------------------------------------------------ toasts

function raiseToasts() {
  const box = els.toasts;
  if (typeof box.showPopover !== 'function') return;
  // Everything outside the topmost modal is inert, so the toast stack has to live inside it to stay
  // clickable and audible. Re-entering the top layer also paints it above that modal.
  const host = [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.body;
  const wasOpen = box.matches(':popover-open');
  if (box.parentElement === host && wasOpen) {
    box.hidePopover();
    box.showPopover();
    return;
  }
  if (wasOpen) box.hidePopover();
  host.append(box);
  if (box.children.length || wasOpen) box.showPopover();
}

function toast(message, { tone = 'info', timeout = 4500, action = null } = {}) {
  for (const existing of els.toasts.children) {
    if (existing.dataset.message === message && existing.dataset.leaving === undefined) existing.remove();
  }
  const el = document.createElement('div');
  el.dataset.message = message;
  el.className = 'toast';
  el.dataset.tone = tone;
  const text = document.createElement('span');
  text.className = 'toast-text';
  text.textContent = message;
  el.append(text);
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      action.run();
      dismiss();
    });
    el.append(btn);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Dismiss');
  close.innerHTML = '<svg class="i" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 6l8 8m0-8l-8 8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
  close.addEventListener('click', () => dismiss());
  el.append(close);

  while (els.toasts.children.length >= 4) els.toasts.firstElementChild.remove();
  els.toasts.append(el);
  if (typeof els.toasts.showPopover === 'function' && !els.toasts.matches(':popover-open')) els.toasts.showPopover();
  if (document.querySelector('dialog:modal') && els.toasts.parentElement === document.body) raiseToasts();

  let timer = setTimeout(dismiss, timeout);
  el.addEventListener('pointerenter', () => clearTimeout(timer));
  el.addEventListener('pointerleave', () => {
    clearTimeout(timer);
    timer = setTimeout(dismiss, 2000);
  });

  function dismiss() {
    clearTimeout(timer);
    if (!el.isConnected || el.dataset.leaving) return;
    el.dataset.leaving = '';
    setTimeout(() => el.remove(), 220);
  }
}

// ------------------------------------------------------------------ composer

function buildComposer() {
  els.submitKbd.textContent = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl';

  for (const starter of STARTERS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'starter';
    btn.textContent = starter.label;
    btn.title = starter.prompt;
    btn.addEventListener('click', () => {
      els.prompt.value = starter.prompt;
      els.prompt.focus();
      onComposerChange();
    });
    els.starters.append(btn);
  }

  for (const [value, spec] of Object.entries(ASPECTS)) {
    const label = document.createElement('label');
    label.className = 'choice';
    label.innerHTML = `
      <input type="radio" name="aspect_ratio" value="${value}">
      <span class="ratio-tile">
        <span class="ratio-shape"${value === 'adaptive' ? ' data-auto' : ''}><span></span></span>
        <span>${spec.label}</span>
      </span>`;
    // Sized through CSSOM: the page's CSP forbids inline style attributes.
    const shape = label.querySelector('.ratio-shape span');
    shape.style.width = `${spec.w}px`;
    shape.style.height = `${spec.h}px`;
    label.querySelector('input').setAttribute('aria-label', value === 'adaptive' ? 'Auto (model decides)' : `Aspect ratio ${spec.label}`);
    els.ratios.append(label);
  }

  for (const value of ['480p', '720p', '1080p']) {
    const label = document.createElement('label');
    label.className = 'choice';
    label.innerHTML = `
      <input type="radio" name="resolution" value="${value}">
      <span class="seg"><span>${value}<small>${RESOLUTION_NOTES[value]}</small></span></span>`;
    els.resolutions.append(label);
  }
}

function currentMode() {
  return els.form.elements.mode.value === 'reference' ? 'reference' : 'text';
}

function readComposer() {
  const f = els.form.elements;
  const seedRaw = els.seed.value.trim();
  return {
    mode: currentMode(),
    references: state.refs.filter((r) => r.status === 'ready').map(({ id, name, url }) => ({ id, name, url })),
    prompt_extend: f.prompt_extend.checked,
    prompt: els.prompt.value,
    duration: Number(els.duration.value),
    resolution: f.resolution.value || '1080p',
    aspect_ratio: f.aspect_ratio.value || 'adaptive',
    generate_audio: f.generate_audio.checked,
    enable_thinking: f.enable_thinking.checked,
    seed: seedRaw === '' ? null : seedRaw,
  };
}

function writeComposer(values) {
  const fields = state.config?.model?.modes?.text?.fields;
  const f = els.form.elements;
  if (values.mode === 'text' || values.mode === 'reference') f.mode.value = values.mode;
  if (Array.isArray(values.references)) {
    for (const ref of state.refs) if (ref.preview) URL.revokeObjectURL(ref.preview);
    state.refs = values.references
      .filter((r) => r && typeof r.id === 'string' && typeof r.url === 'string')
      .slice(0, MAX_REFS)
      .map((r) => ({ key: r.id, id: r.id, name: r.name || 'image', url: r.url, status: 'ready' }));
    renderRefs();
  }
  if (typeof values.prompt_extend === 'boolean') f.prompt_extend.checked = values.prompt_extend;
  if (typeof values.prompt === 'string') els.prompt.value = values.prompt;
  const duration = Number(values.duration);
  if (Number.isInteger(duration) && duration >= 2 && duration <= 30) els.duration.value = String(duration);
  const resolutions = fields?.resolution.enum ?? ['480p', '720p', '1080p'];
  if (resolutions.includes(values.resolution)) f.resolution.value = values.resolution;
  if (values.aspect_ratio in ASPECTS) f.aspect_ratio.value = values.aspect_ratio;
  if (typeof values.generate_audio === 'boolean') f.generate_audio.checked = values.generate_audio;
  if (typeof values.enable_thinking === 'boolean') f.enable_thinking.checked = values.enable_thinking;
  if ('seed' in values) els.seed.value = values.seed === null || values.seed === undefined ? '' : String(values.seed);
  onComposerChange();
}

function applyDefaults() {
  const f = els.form.elements;
  f.resolution.value = '1080p';
  f.aspect_ratio.value = 'adaptive';
  const saved = storageGet();
  if (saved) writeComposer(saved);
  else onComposerChange();
}

let saveTimer = null;
function onComposerChange() {
  const v = readComposer();
  const length = v.prompt.trim().length;
  els.promptCount.textContent = length.toLocaleString();
  els.promptCount.dataset.near = String(length > PROMPT_LIMIT * 0.9);
  els.starters.hidden = v.prompt.trim().length > 0;

  els.durationOut.textContent = `${v.duration}s`;
  const pct = ((v.duration - 2) / 28) * 100;
  els.duration.style.setProperty('--fill', `${pct}%`);

  const seedOk = v.seed === null || isValidSeed(v.seed);
  els.seed.setAttribute('aria-invalid', String(!seedOk));

  const reference = v.mode === 'reference';
  els.refsField.hidden = !reference;
  els.extendToggle.hidden = !reference;

  const parts = [settingsLine(v)];
  if (reference) parts.unshift(`${v.references.length} ref${v.references.length === 1 ? '' : 's'}`);
  if (v.enable_thinking) parts.push('Deep thinking');
  if (reference && v.prompt_extend) parts.push('Expanded prompt');
  if (v.seed !== null && seedOk) parts.push(`Seed ${v.seed}`);
  els.summary.textContent = parts.join(' · ');

  if (els.formError.textContent) els.formError.textContent = '';
  updateGenerateButton();
  refreshEstimate(v);

  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => storageSet(readComposer()), 250);
}

// ------------------------------------------------------------------ price estimate

let estimateTimer = null;
function estimateKey(v) {
  return `${v.mode}|${v.resolution}|${v.duration}`;
}

function refreshEstimate(v = readComposer()) {
  renderPrice();
  if (!state.config?.ready || state.estimates.has(estimateKey(v))) return;
  clearTimeout(estimateTimer);
  estimateTimer = setTimeout(async () => {
    const key = estimateKey(v);
    try {
      const est = await api('POST', '/api/estimate', { mode: v.mode, duration: v.duration, resolution: v.resolution });
      state.estimates.set(key, est);
    } catch {
      return;
    }
    renderPrice();
  }, 250);
}

function formatUsd(usd) {
  return usd < 10 ? `$${usd.toFixed(2)}` : `$${usd.toFixed(0)}`;
}

function renderPrice() {
  const est = state.config?.ready ? state.estimates.get(estimateKey(readComposer())) : null;
  if (!est || typeof est.usd !== 'number') {
    els.generatePrice.textContent = '';
    els.generate.removeAttribute('title');
    return;
  }
  if (state.config.demo) {
    els.generatePrice.textContent = 'free in demo';
    els.generate.title = `Would cost about ${formatUsd(est.usd)} on Higgsfield (list price).`;
    return;
  }
  els.generatePrice.textContent = `≈ ${formatUsd(est.usd)}`;
  els.generate.title =
    est.source === 'account'
      ? `Higgsfield's estimate for your account${est.discountPct ? `, after your ${est.discountPct}% discount` : ''}.`
      : `List price for this length and resolution (Higgsfield doesn't estimate this mode).${
          est.accountDiscountPct ? ` Your ${est.accountDiscountPct}% account discount probably applies too.` : ' Any account discount lowers it.'
        }`;
}

// ------------------------------------------------------------------ reference images

function renderRefs() {
  const list = els.refsList;
  list.replaceChildren(
    ...state.refs.map((ref, index) => {
      const li = document.createElement('li');
      li.className = 'ref';
      li.dataset.status = ref.status;
      const img = document.createElement('img');
      img.alt = '';
      img.src = ref.preview || ref.url;
      img.decoding = 'async';
      const badge = document.createElement('span');
      badge.className = 'ref-index';
      badge.textContent = String(index + 1);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ref-remove';
      remove.setAttribute('aria-label', `Remove reference ${index + 1} (${ref.name})`);
      remove.innerHTML = '<svg class="i" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 6l8 8m0-8l-8 8" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';
      remove.addEventListener('click', () => removeRef(ref.key, index));
      li.append(img, badge, remove);
      if (ref.status !== 'ready') {
        const overlay = document.createElement('span');
        overlay.className = 'ref-state';
        if (ref.status === 'uploading') {
          overlay.innerHTML = '<span class="spinner" aria-hidden="true"></span>';
          overlay.append(Object.assign(document.createElement('span'), { className: 'visually-hidden', textContent: 'Uploading' }));
        } else {
          // A failed tile is a retry button (the original file is kept in memory).
          const retry = document.createElement('button');
          retry.type = 'button';
          retry.className = 'ref-retry';
          retry.textContent = ref.file ? 'Retry' : 'Failed';
          retry.disabled = !ref.file;
          retry.setAttribute('aria-label', `${ref.file ? 'Retry uploading' : 'Upload failed for'} reference ${index + 1} (${ref.name}): ${ref.error || ''}`);
          retry.addEventListener('click', () => retryRef(ref));
          overlay.append(retry);
        }
        li.append(overlay);
      }
      li.title = ref.status === 'error' ? `${ref.name}: ${ref.error}` : ref.name;
      return li;
    }),
  );
  const count = state.refs.length;
  const uploading = state.refs.filter((r) => r.status === 'uploading').length;
  const failed = state.refs.filter((r) => r.status === 'error').length;
  els.refsCount.textContent = [uploading && `${uploading} uploading`, failed && `${failed} failed`, `${count} / ${MAX_REFS}`].filter(Boolean).join(' · ');
  const dropzoneHadFocus = document.activeElement === els.dropzone;
  els.dropzone.hidden = count >= MAX_REFS;
  if (dropzoneHadFocus && els.dropzone.hidden) [...els.refsList.querySelectorAll('.ref-remove')].at(-1)?.focus();
}

function removeRef(key, index) {
  const ref = state.refs.find((r) => r.key === key);
  if (ref?.preview) URL.revokeObjectURL(ref.preview);
  state.refs = state.refs.filter((r) => r.key !== key);
  renderRefs();
  onComposerChange();
  // Keep keyboard focus in the list rather than dropping it to <body>.
  const buttons = els.refsList.querySelectorAll('.ref-remove');
  (buttons[Math.min(index, buttons.length - 1)] ?? els.dropzone).focus();
}

async function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith('image/') || /\.(heic|heif|avif)$/i.test(f.name));
  if (!files.length) {
    toast('Only images can be used as references.', { tone: 'bad' });
    return;
  }
  if (currentMode() !== 'reference') {
    els.form.elements.mode.value = 'reference';
    onComposerChange();
  }
  const room = MAX_REFS - state.refs.length;
  if (room <= 0) {
    toast(`You already have ${MAX_REFS} reference images, the most Higgsfield accepts.`, { tone: 'bad' });
    return;
  }
  if (files.length > room) toast(`Only ${room} more image${room === 1 ? '' : 's'} fit; Higgsfield takes ${MAX_REFS} at most.`, { tone: 'bad' });
  const batch = files.slice(0, room);
  await Promise.all(batch.map(uploadFile));
  const ready = state.refs.filter((r) => r.status === 'ready').length;
  const okCount = batch.length - state.refs.filter((r) => r.status === 'error' && batch.includes(r.file)).length;
  if (okCount > 0) toast(`${okCount} reference image${okCount === 1 ? '' : 's'} added (${ready} of ${MAX_REFS}).`, { tone: 'ok', timeout: 3000 });
}

async function uploadFile(file) {
  const name = file.name || 'pasted image';
  // Adding a file again replaces its failed tile instead of leaving that tile behind.
  const failed = state.refs.find((r) => r.status === 'error' && r.name === name);
  const ref = failed ?? { key: crypto.randomUUID(), name, status: 'uploading' };
  if (ref.preview) URL.revokeObjectURL(ref.preview);
  Object.assign(ref, { file, preview: URL.createObjectURL(file), status: 'uploading', error: null });
  if (!failed) state.refs.push(ref);
  renderRefs();
  onComposerChange();
  return sendRef(ref);
}

function retryRef(ref) {
  if (!ref.file || ref.status === 'uploading') return;
  ref.status = 'uploading';
  ref.error = null;
  renderRefs();
  onComposerChange();
  sendRef(ref);
}

async function sendRef(ref) {
  const file = ref.file;
  try {
    const blob = await prepareImage(file);
    const res = await fetch('/api/uploads', {
      method: 'POST',
      headers: { 'x-studio': '1', 'content-type': blob.type, 'x-filename': encodeURIComponent(ref.name) },
      body: blob,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Upload failed (${res.status}).`);
    if (!state.refs.includes(ref)) return; // removed while uploading
    const duplicate = state.refs.find((r) => r !== ref && r.id === data.upload.id);
    if (duplicate) {
      URL.revokeObjectURL(ref.preview);
      state.refs = state.refs.filter((r) => r !== ref);
      toast(`"${ref.name}" is already in the references.`, {});
    } else {
      Object.assign(ref, { id: data.upload.id, url: data.upload.url, name: data.upload.name, status: 'ready', file: null });
    }
  } catch (err) {
    if (!state.refs.includes(ref)) return;
    ref.status = 'error';
    ref.error = err.message || "Couldn't upload this image.";
    toast(`${ref.name}: ${ref.error}`, { tone: 'bad', timeout: 8000 });
    if (/API key/.test(ref.error)) openKeyDialog();
  }
  renderRefs();
  onComposerChange();
}

/** After a key is added, images that failed for lack of one go up on their own. */
function retryFailedRefs() {
  for (const ref of state.refs) if (ref.status === 'error' && ref.file) retryRef(ref);
}

/**
 * Higgsfield takes JPEG, PNG, WebP and GIF. Anything else the browser can decode (HEIC photos
 * from an iPhone in Safari, AVIF...) is re-encoded as JPEG; oversized images are shrunk.
 */
async function prepareImage(file) {
  if (UPLOAD_TYPES.includes(file.type) && file.size <= MAX_UPLOAD_BYTES) return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This browser can't read that image type. Export it as JPEG or PNG and try again.");
  }
  const scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const encode = (type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  // WebP keeps transparency (cut-out subjects stay cut out). Browsers that can't encode WebP
  // hand back PNG instead, which is fine too if it fits.
  let blob = await encode('image/webp', 0.92);
  if (!blob || !['image/webp', 'image/png'].includes(blob.type) || blob.size > MAX_UPLOAD_BYTES) {
    // JPEG has no alpha: paint transparent areas white rather than letting them turn black.
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    blob = await encode('image/jpeg', 0.92);
  }
  bitmap.close?.();
  if (!blob) throw new Error("Couldn't convert that image. Export it as JPEG or PNG and try again.");
  if (blob.size > MAX_UPLOAD_BYTES) throw new Error('That image is too large, even after shrinking it (20 MB max).');
  return blob;
}

/** Drop references the server no longer has (e.g. restored from a much older session). */
async function verifyStoredRefs() {
  const ready = state.refs.filter((r) => r.status === 'ready' && r.id);
  if (!ready.length) return;
  const results = await Promise.all(ready.map((r) => fetch(`/api/uploads/${r.id}`).then((res) => res.status !== 404, () => true)));
  markRefsGone(ready.filter((_, i) => !results[i]).map((r) => r.id));
}

/** Flag references the server no longer has, so the user sees exactly which ones to replace. */
function markRefsGone(ids) {
  const gone = state.refs.filter((r) => r.id && ids.includes(r.id));
  if (!gone.length) return;
  for (const ref of gone) Object.assign(ref, { status: 'error', error: 'No longer stored. Remove it and add the image again.' });
  renderRefs();
  onComposerChange();
  const positions = gone.map((r) => state.refs.indexOf(r) + 1).join(', ');
  toast(`Reference image${gone.length === 1 ? '' : 's'} ${positions} ${gone.length === 1 ? 'is' : 'are'} no longer stored. Remove ${gone.length === 1 ? 'it' : 'them'} and add ${gone.length === 1 ? 'it' : 'them'} again.`, { tone: 'bad', timeout: 8000 });
}

function isValidSeed(raw) {
  return /^\d{1,10}$/.test(String(raw)) && Number(raw) <= MAX_SEED;
}

function updateGenerateButton() {
  const ready = Boolean(state.config?.ready);
  const btn = els.generate;
  renderPrice();
  const sending = state.inFlight.size > 0;
  btn.setAttribute('aria-busy', String(sending));
  if (!state.config) {
    btn.dataset.mode = 'loading';
    btn.disabled = true;
    els.generateLabel.textContent = 'Connecting…';
    return;
  }
  if (!ready) {
    btn.dataset.mode = 'setup';
    btn.disabled = false;
    els.generateLabel.textContent = 'Add your API key to generate';
    return;
  }
  btn.dataset.mode = 'generate';
  btn.disabled = false;
  const uploading = state.refs.some((r) => r.status === 'uploading');
  els.generateLabel.textContent = sending ? 'Sending…' : uploading ? 'Uploading images…' : 'Generate';
}

async function submit() {
  if (!state.config) return;
  if (!state.config.ready) {
    openKeyDialog();
    return;
  }
  const v = readComposer();
  if (!v.prompt.trim()) {
    els.formError.textContent = 'Write a prompt first.';
    els.prompt.focus();
    return;
  }
  if (v.seed !== null && !isValidSeed(v.seed)) {
    els.formError.textContent = `Seed must be a whole number from 0 to ${MAX_SEED.toLocaleString()}.`;
    els.seed.focus();
    return;
  }
  if (v.mode === 'reference') {
    if (state.refs.some((r) => r.status === 'uploading')) {
      els.formError.textContent = 'Wait for the images to finish uploading.';
      return;
    }
    if (state.refs.some((r) => r.status === 'error')) {
      els.formError.textContent = 'Some images are marked Failed. Retry them, or remove them with ×.';
      return;
    }
    if (!v.references.length) {
      els.formError.textContent = 'Add at least one reference image, or switch to Text.';
      els.dropzone.focus();
      return;
    }
  }
  await queueJob(payloadFrom(v));
}

/** The body /api/jobs expects, from composer values or a past job. */
function payloadFrom(v) {
  const body = {
    mode: v.mode,
    prompt: v.prompt.trim(),
    duration: v.duration,
    resolution: v.resolution,
    aspect_ratio: v.aspect_ratio,
    generate_audio: v.generate_audio,
    enable_thinking: v.enable_thinking,
    seed: v.seed === null || v.seed === undefined ? null : Number(v.seed),
  };
  if (v.mode === 'reference') {
    body.references = v.references.map((r) => r.id);
    body.prompt_extend = Boolean(v.prompt_extend);
  }
  return body;
}

function valuesFromJob(job) {
  const { image_urls, ...input } = job.input;
  const reference = job.mode === 'reference';
  return {
    ...input,
    mode: reference ? 'reference' : 'text',
    // Loading a Text job's settings leaves the reference set you've been building alone.
    references: reference ? job.references ?? [] : undefined,
    seed: input.seed ?? null,
    prompt_extend: reference ? input.prompt_extend ?? false : undefined,
  };
}

async function queueJob(input, { fromViewer = false } = {}) {
  const fingerprint = JSON.stringify(input);
  if (state.inFlight.has(fingerprint)) return null; // a double-click, not a second request
  state.inFlight.add(fingerprint);
  updateGenerateButton();
  try {
    const { job } = await api('POST', '/api/jobs', input);
    upsertJob(job, { fresh: true });
    toast(fromViewer ? 'Queued again with the same settings.' : 'Queued. It renders in the background, so keep going.', {
      tone: 'busy',
      action: fromViewer ? null : { label: 'Show', run: () => revealCard(job.id) },
    });
    return job;
  } catch (err) {
    if (Array.isArray(err.data?.missing)) markRefsGone(err.data.missing);
    if (fromViewer) toast(err.message, { tone: 'bad', timeout: 8000 });
    else els.formError.textContent = err.message;
    if (err.status === 503) openKeyDialog();
    return null;
  } finally {
    state.inFlight.delete(fingerprint);
    updateGenerateButton();
  }
}

function revealCard(id) {
  const card = state.cards.get(id);
  if (!card) return;
  card.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  $('.card-open', card).focus({ preventScroll: true });
}

// ------------------------------------------------------------------ gallery

function upsertJob(job, { fresh = false } = {}) {
  const prev = state.jobs.get(job.id);
  if (prev && prev.updatedAt > job.updatedAt) return;
  state.jobs.set(job.id, job);

  let card = state.cards.get(job.id);
  if (!card) {
    card = createCard(job);
    state.cards.set(job.id, card);
    insertCard(card, job);
    if (fresh) {
      card.dataset.fresh = '';
      setTimeout(() => delete card.dataset.fresh, 600);
    }
  }
  updateCard(card, job);
  if (prev && prev.status !== job.status) announceTransition(job);
  if (state.viewerId === job.id) renderViewer();
  renderStats();
}

function removeJob(id, { restoreFocus = false } = {}) {
  if (!state.jobs.has(id) && !state.cards.has(id)) return; // the SSE event already handled it
  state.jobs.delete(id);
  const card = state.cards.get(id);
  const neighbour = card?.nextElementSibling ?? card?.previousElementSibling ?? null;
  if (card) {
    thumbObserver.unobserve(card);
    card.remove();
  }
  state.cards.delete(id);
  const viewerWasOnIt = state.viewerId === id;
  if (viewerWasOnIt) els.viewer.close();
  // The dialog would hand focus back to the card we just removed; give it somewhere real to go.
  if (restoreFocus || viewerWasOnIt) {
    const target = neighbour?.querySelector('.card-open') ?? els.prompt;
    target.focus({ preventScroll: !neighbour });
  }
  renderStats();
}

function replaceJobs(jobs) {
  const incoming = new Set(jobs.map((j) => j.id));
  for (const id of [...state.jobs.keys()]) if (!incoming.has(id)) removeJob(id);
  for (const job of jobs) {
    const prev = state.jobs.get(job.id);
    // A snapshot after reconnecting is authoritative, even if a stale event slipped in first.
    if (prev && prev.updatedAt > job.updatedAt) state.jobs.delete(job.id);
    upsertJob(job);
  }
  renderStats();
}

function insertCard(card, job) {
  for (const sibling of els.gallery.children) {
    const other = state.jobs.get(sibling.dataset.id);
    if (other && other.createdAt < job.createdAt) {
      els.gallery.insertBefore(card, sibling);
      return;
    }
  }
  els.gallery.append(card);
}

function createCard(job) {
  const card = els.cardTemplate.content.firstElementChild.cloneNode(true);
  card.dataset.id = job.id;
  const open = $('.card-open', card);
  const video = $('.thumb', card);
  const cancel = $('.card-cancel', card);

  open.addEventListener('click', () => openViewer(job.id));
  cancel.addEventListener('click', () => cancelJob(job.id));

  video.addEventListener('loadeddata', () => {
    video.dataset.ready = '';
    updateCard(card, state.jobs.get(job.id));
  });
  video.addEventListener('error', () => {
    if (!video.getAttribute('src')) return;
    delete video.dataset.ready;
    card.dataset.thumbError = '';
    updateCard(card, state.jobs.get(job.id));
  });

  const play = () => {
    if (video.dataset.ready === undefined) return;
    video.play().catch(() => {});
  };
  const stop = () => video.pause();
  card.addEventListener('pointerenter', play);
  card.addEventListener('pointerleave', stop);
  open.addEventListener('focus', play);
  open.addEventListener('blur', stop);

  thumbObserver.observe(card);
  return card;
}

const thumbObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.dataset.visible = '';
      const job = state.jobs.get(entry.target.dataset.id);
      if (job) loadThumb(entry.target, job);
    }
  },
  { rootMargin: '400px 0px' },
);

function loadThumb(card, job) {
  if (card.dataset.visible === undefined) return;
  const video = $('.thumb', card);
  const want = job.status === 'completed' && job.videoUrl ? job.videoUrl : null;
  if (video.dataset.src === (want ?? '')) return;
  // Don't yank a remote stream mid-preview just because the local copy landed.
  if (want && video.dataset.src && !video.paused) return;
  video.dataset.src = want ?? '';
  delete video.dataset.ready;
  delete card.dataset.thumbError;
  if (want) {
    video.preload = 'metadata';
    // #t nudges Safari into painting the first frame without playing.
    video.src = `${want}${want.includes('#') ? '' : '#t=0.05'}`;
  } else {
    video.removeAttribute('src');
    video.load();
  }
}

function updateCard(card, job) {
  if (!job) return;
  const status = STATUS[job.status] ?? STATUS.in_progress;
  card.dataset.status = job.status;

  const open = $('.card-open', card);
  open.setAttribute('aria-label', `${status.label}: ${job.input.prompt.slice(0, 140)}`);

  const pill = $('.pill', card);
  pill.dataset.tone = status.tone;
  $('.pill-text', pill).textContent = job.cancelRequested && ACTIVE.has(job.status) ? 'Canceling' : status.label;

  $('.tag-duration', card).textContent = `${job.input.duration}s`;
  $('.card-prompt', card).textContent = job.input.prompt;
  const refCount = job.references?.length ?? 0;
  $('.card-meta', card).textContent = `${job.mode === 'reference' ? `${refCount} ref${refCount === 1 ? '' : 's'} · ` : ''}${job.input.resolution} · ${
    ASPECTS[job.input.aspect_ratio]?.label ?? job.input.aspect_ratio
  } · ${job.input.generate_audio ? 'Sound' : 'Silent'} · ${formatAgo(job.createdAt)}`;

  const title = $('.fx-title', card);
  const sub = $('.fx-sub', card);
  const fx =
    job.status === 'completed' && card.dataset.thumbError !== undefined
      ? { title: 'Preview unavailable', sub: missingVideoText(job), mono: false }
      : describeState(job);
  title.textContent = fx.title;
  sub.textContent = fx.sub;
  sub.toggleAttribute('data-mono', fx.mono);

  const saveTag = $('.tag-save', card);
  if (job.status === 'completed' && !job.saved && (job.saving || job.saveError)) {
    saveTag.hidden = false;
    saveTag.textContent = job.saving ? 'Saving…' : 'Not saved locally';
    saveTag.dataset.tone = job.saving ? '' : 'bad';
    saveTag.title = job.saveError || '';
  } else {
    saveTag.hidden = true;
  }

  const cancel = $('.card-cancel', card);
  // Cancel disappears once rendering starts; don't strand keyboard focus on it.
  if (document.activeElement === cancel && job.status !== 'queued') open.focus({ preventScroll: true });
  cancel.disabled = job.cancelRequested;
  cancel.textContent = job.cancelRequested ? 'Canceling…' : 'Cancel';
  cancel.setAttribute('aria-label', `Cancel: ${job.input.prompt.slice(0, 80)}`);

  loadThumb(card, job);
}

function describeState(job) {
  const now = Date.now();
  switch (job.status) {
    case 'queued':
      return {
        title: job.cancelRequested ? 'Canceling…' : 'Queued',
        sub: job.pollError || `Waiting for a slot · ${formatClock(now - Date.parse(job.createdAt))}`,
        mono: !job.pollError,
      };
    case 'in_progress':
      return {
        title: 'Generating',
        sub: job.pollError || formatClock(now - Date.parse(job.createdAt)),
        mono: !job.pollError,
      };
    case 'completed':
      if (job.videoUrl) return { title: 'Loading preview…', sub: '', mono: false };
      return { title: job.saving ? 'Saving video…' : 'Video unavailable', sub: job.saveError || '', mono: false };
    case 'failed':
      return { title: 'Failed', sub: `${job.error || 'Higgsfield reported a failure.'}${job.localFailure ? '' : ' Not charged.'}`, mono: false };
    case 'nsfw':
      return { title: 'Blocked by content filter', sub: 'Not charged. Rephrase the prompt (or swap a reference) and try again.', mono: false };
    case 'canceled':
      return { title: 'Canceled', sub: 'No video was produced.', mono: false };
    default:
      return { title: job.status, sub: '', mono: false };
  }
}

function announceTransition(job) {
  if (job.status === 'completed') {
    toast('Video ready.', { tone: 'ok', action: { label: 'Open', run: () => openViewer(job.id) } });
  } else if (job.status === 'failed') {
    toast(`Generation failed: ${job.error || 'unknown error'}`, { tone: 'bad', timeout: 9000 });
  } else if (job.status === 'nsfw') {
    toast("Higgsfield's content filter blocked a generation.", { tone: 'bad', timeout: 8000 });
  } else if (job.status === 'canceled') {
    toast('Generation canceled.', {});
  }
}

function renderStats() {
  const jobs = [...state.jobs.values()];
  const ready = jobs.filter((j) => j.status === 'completed').length;
  const active = jobs.filter((j) => ACTIVE.has(j.status)).length;
  const failed = jobs.filter((j) => j.status === 'failed' || j.status === 'nsfw').length;
  const parts = [];
  if (active) parts.push(`<b>${active}</b> rendering`);
  if (ready) parts.push(`<b>${ready}</b> ready`);
  if (failed) parts.push(`<b>${failed}</b> failed`);
  els.galleryStats.innerHTML = parts.join(' · ');
  els.empty.hidden = jobs.length > 0 || !state.config;
  document.title = active ? `(${active}) Video Studio` : 'Video Studio';
}

// Elapsed timers and relative times.
setInterval(() => {
  for (const job of state.jobs.values()) {
    if (!ACTIVE.has(job.status)) continue;
    const card = state.cards.get(job.id);
    if (card) {
      const fx = describeState(job);
      $('.fx-sub', card).textContent = fx.sub;
    }
  }
  if (state.viewerId && ACTIVE.has(state.jobs.get(state.viewerId)?.status)) renderViewerPlaceholder(state.jobs.get(state.viewerId));
}, 1000);

setInterval(() => {
  for (const job of state.jobs.values()) {
    const card = state.cards.get(job.id);
    if (card) updateCard(card, job);
  }
}, 30_000);

// ------------------------------------------------------------------ actions

async function cancelJob(id) {
  const job = state.jobs.get(id);
  if (!job || !ACTIVE.has(job.status)) return;
  try {
    const { job: updated } = await api('POST', `/api/jobs/${id}/cancel`);
    upsertJob(updated);
  } catch (err) {
    toast(err.message, { tone: 'bad', timeout: 8000 });
  }
}

let pendingDelete = null;
function askDelete(id) {
  pendingDelete = id;
  const running = ACTIVE.has(state.jobs.get(id)?.status);
  els.confirmTitle.textContent = running ? 'Stop tracking this job?' : 'Delete this video?';
  els.confirmBody.textContent = running
    ? "It's still generating on Higgsfield. Deleting it here stops tracking it, but Higgsfield may still finish it and charge you. Cancel it first if you can."
    : "It's removed from your history and the saved file is deleted from disk. This can't be undone.";
  els.confirmDelete.textContent = running ? 'Delete anyway' : 'Delete';
  els.confirm.returnValue = '';
  els.confirm.showModal();
  raiseToasts();
}

els.confirm.addEventListener('close', async () => {
  const choice = els.confirm.returnValue;
  els.confirm.returnValue = '';
  const id = pendingDelete;
  pendingDelete = null;
  if (choice !== 'delete' || !id) return;
  try {
    const job = state.jobs.get(id);
    const force = job && ACTIVE.has(job.status) ? '?force=1' : '';
    await api('DELETE', `/api/jobs/${id}${force}`);
    removeJob(id, { restoreFocus: true });
    toast('Deleted.', {});
  } catch (err) {
    toast(err.message, { tone: 'bad', timeout: 8000 });
  }
});

// ------------------------------------------------------------------ viewer

function openViewer(id) {
  if (!state.jobs.has(id)) return;
  state.viewerId = id;
  renderViewer({ autoplay: true });
  if (!els.viewer.open) els.viewer.showModal();
  raiseToasts();
}

function renderViewer({ autoplay = false } = {}) {
  const job = state.jobs.get(state.viewerId);
  if (!job) return;
  const status = STATUS[job.status] ?? STATUS.in_progress;

  els.viewerPill.dataset.tone = status.tone;
  $('.pill-text', els.viewerPill).textContent = job.cancelRequested && ACTIVE.has(job.status) ? 'Canceling' : status.label;
  els.viewerPrompt.textContent = job.input.prompt;
  const refs = job.references ?? [];
  els.viewerRefs.hidden = !refs.length;
  els.viewerRefs.replaceChildren(
    ...refs.map((ref, i) => {
      const li = document.createElement('li');
      const img = document.createElement('img');
      img.src = ref.url;
      img.alt = `Reference ${i + 1}: ${ref.name}`;
      img.loading = 'lazy';
      li.append(img);
      return li;
    }),
  );

  const errorText = job.error || (job.status === 'completed' && !job.saved && !job.saving ? job.saveError : null) || job.pollError;
  els.viewerError.hidden = !errorText;
  els.viewerError.textContent = errorText || '';

  const video = els.viewerVideo;
  const playable = job.status === 'completed' && job.videoUrl;
  if (playable) {
    if (video.dataset.jobId !== job.id || !video.getAttribute('src')) {
      video.dataset.jobId = job.id;
      delete video.dataset.error;
      video.src = job.videoUrl;
      if (autoplay) video.play().catch(() => {});
    }
    const broken = video.dataset.error !== undefined;
    video.hidden = broken;
    els.viewerPlaceholder.hidden = !broken;
    if (broken) {
      els.viewerPlaceholder.dataset.status = 'failed';
      els.viewerPhTitle.textContent = 'Video unavailable';
      els.viewerPhSub.textContent = missingVideoText(job);
      els.viewerPhSub.removeAttribute('data-mono');
    }
  } else {
    if (video.getAttribute('src')) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    delete video.dataset.jobId;
    video.hidden = true;
    els.viewerPlaceholder.hidden = false;
    renderViewerPlaceholder(job);
  }

  renderSpecs(job);

  const active = ACTIVE.has(job.status);
  const hadFocus = document.activeElement;
  const broken = playable && video.dataset.error !== undefined;
  els.viewerDownload.hidden = !playable || broken;
  if (playable) {
    els.viewerDownload.href = job.downloadUrl || job.videoUrl;
    const remote = !job.saved;
    els.viewerDownload.toggleAttribute('download', !remote);
    if (remote) {
      els.viewerDownload.target = '_blank';
      els.viewerDownload.rel = 'noreferrer';
    } else {
      els.viewerDownload.removeAttribute('target');
      els.viewerDownload.removeAttribute('rel');
    }
  }
  els.viewerAgain.textContent = job.status === 'completed' ? 'Generate again' : 'Try again';
  els.viewerAgain.hidden = active;
  // Higgsfield can only cancel a job while it's still queued.
  els.viewerCancel.hidden = job.status !== 'queued';
  els.viewerCancel.disabled = job.cancelRequested;
  els.viewerCancel.textContent = job.cancelRequested ? 'Canceling…' : 'Cancel job';
  els.viewerSave.hidden = !(job.status === 'completed' && !job.saved && !job.saving && job.saveError && !job.expired);
  // Delete stays available for a job stuck in a running state; the confirm spells out the risk.
  els.viewerDelete.hidden = false;
  if (hadFocus instanceof HTMLElement && hadFocus.closest('.viewer-actions') && (hadFocus.hidden || hadFocus.disabled)) {
    [els.viewerCancel, els.viewerAgain, els.viewerReuse, els.viewerCopy].find((b) => !b.hidden && !b.disabled)?.focus();
  }
}

function renderViewerPlaceholder(job) {
  els.viewerPlaceholder.dataset.status = job.status;
  const fx = describeState(job);
  els.viewerPhTitle.textContent = fx.title;
  els.viewerPhSub.textContent = fx.sub;
  els.viewerPhSub.toggleAttribute('data-mono', fx.mono);
}

function renderSpecs(job) {
  const i = job.input;
  const rows = [
    ['Mode', job.mode === 'reference' ? `Reference · ${job.references?.length ?? 0} image${job.references?.length === 1 ? '' : 's'}` : 'Text'],
    ['Duration', `${i.duration} seconds`],
    ['Resolution', i.resolution],
    ['Aspect ratio', i.aspect_ratio === 'adaptive' ? 'Auto' : i.aspect_ratio],
    ['Sound', i.generate_audio ? 'On' : 'Off'],
    ['Deep thinking', i.enable_thinking ? 'On' : 'Off'],
    ['Seed', i.seed ?? 'Random'],
    ...(job.mode === 'reference' ? [['Prompt expansion', i.prompt_extend ? 'On' : 'Off']] : []),
    ...(typeof job.estimateUsd === 'number'
      ? [['Estimated cost', (job.status === 'failed' && !job.localFailure) || job.status === 'nsfw' || job.status === 'canceled' ? 'Not charged' : `≈ ${formatUsd(job.estimateUsd)}`]]
      : []),
    ['Created', new Date(job.createdAt).toLocaleString()],
  ];
  if (job.finishedAt) rows.push(['Render time', formatClock(Date.parse(job.finishedAt) - Date.parse(job.createdAt))]);
  if (job.bytes) rows.push(['File size', formatBytes(job.bytes)]);
  if (job.status === 'completed') rows.push(['Saved locally', job.saved ? 'Yes' : job.saving ? 'Saving…' : 'No']);
  if (job.status === 'completed' && !job.saved && job.expiresAt) {
    rows.push([job.expired ? 'Deleted by Higgsfield' : 'Higgsfield deletes it', new Date(job.expiresAt).toLocaleString()]);
  }
  rows.push(['Request ID', job.requestId, true]);

  els.viewerSpecs.replaceChildren(
    ...rows.flatMap(([k, v, mono]) => {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = String(v);
      if (mono) dd.dataset.mono = '';
      return [dt, dd];
    }),
  );
}

els.viewerVideo.addEventListener('error', () => {
  if (!els.viewerVideo.getAttribute('src')) return;
  els.viewerVideo.dataset.error = '';
  if (state.viewerId) renderViewer();
});

els.viewer.addEventListener('close', () => {
  const video = els.viewerVideo;
  video.pause();
  video.removeAttribute('src');
  delete video.dataset.jobId;
  delete video.dataset.error;
  video.load();
  state.viewerId = null;
  raiseToasts();
});

for (const dialog of [els.confirm, els.keyDialog]) dialog.addEventListener('close', () => raiseToasts());

function missingVideoText(job) {
  if (job.saved) return 'The saved file is missing from video-studio/outputs.';
  return job.saveError ? `${job.saveError} The Higgsfield link may have expired.` : 'The Higgsfield link may have expired.';
}

els.viewerSave.addEventListener('click', async () => {
  const id = state.viewerId;
  if (!id) return;
  try {
    const { job } = await api('POST', `/api/jobs/${id}/save`);
    upsertJob(job);
    toast('Trying to save it again…', { tone: 'busy' });
  } catch (err) {
    toast(err.message, { tone: 'bad', timeout: 8000 });
  }
});

// Light dismiss for browsers without <dialog closedby> (Safari): require press and release outside.
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  els.viewer.addEventListener('pointerdown', (e) => {
    pressedOutside = !els.toasts.contains(e.target) && outside(e, els.viewer);
  });
  els.viewer.addEventListener('pointerup', (e) => {
    if (pressedOutside && outside(e, els.viewer)) els.viewer.close();
    pressedOutside = false;
  });
}

els.viewerReuse.addEventListener('click', () => {
  const job = state.jobs.get(state.viewerId);
  if (!job) return;
  writeComposer(valuesFromJob(job));
  els.viewer.close();
  els.prompt.focus();
  els.prompt.setSelectionRange(els.prompt.value.length, els.prompt.value.length);
  toast(job.input.seed === undefined ? 'Settings loaded. The seed was random, so expect a new take.' : 'Settings loaded, seed included.', {});
});

els.viewerAgain.addEventListener('click', async () => {
  const job = state.jobs.get(state.viewerId);
  if (!job) return;
  els.viewerAgain.disabled = true;
  const created = await queueJob(payloadFrom(valuesFromJob(job)), { fromViewer: true });
  els.viewerAgain.disabled = false;
  if (created) openViewer(created.id);
});

els.viewerCopy.addEventListener('click', async () => {
  const job = state.jobs.get(state.viewerId);
  if (!job) return;
  try {
    await navigator.clipboard.writeText(job.input.prompt);
    toast('Prompt copied.', { tone: 'ok' });
  } catch {
    toast("Couldn't access the clipboard. Select the prompt text and copy it manually.", { tone: 'bad' });
  }
});

els.viewerCancel.addEventListener('click', () => {
  if (state.viewerId) cancelJob(state.viewerId);
});

els.viewerDelete.addEventListener('click', () => {
  if (state.viewerId) askDelete(state.viewerId);
});

// ------------------------------------------------------------------ API key

function openKeyDialog() {
  els.keyError.textContent = '';
  els.keyInput.value = '';
  els.keyInput.removeAttribute('aria-invalid');
  const source = state.config?.keySource;
  els.keyStatus.textContent =
    source === '.env'
      ? 'A key is active (saved in video-studio/.env). Saving replaces it.'
      : source === 'environment'
        ? 'A key is active from an environment variable (HF_KEY, HF_CREDENTIALS or HF_API_KEY + HF_API_SECRET). A key saved here works until the server restarts, then that variable wins again. Remove it from your shell to switch for good.'
        : '';
  els.keyRemove.hidden = source !== '.env';
  if (!els.keyDialog.open) els.keyDialog.showModal();
  els.keyInput.focus();
  raiseToasts();
}

els.keyButton.addEventListener('click', () => {
  if (state.config?.demo) {
    toast('Demo mode never uses a key. Stop the server and run `npm start` to use Higgsfield.', { timeout: 7000 });
    return;
  }
  openKeyDialog();
});

els.keyCancel.addEventListener('click', () => els.keyDialog.close());

els.keyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const key = els.keyInput.value.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').trim();
  if (!/^[!#-&(-9;-\[\]-~]+:[!#-&(-\[\]-~]+$/.test(key)) {
    els.keyError.textContent = 'Paste the whole key: KEY_ID:KEY_SECRET, with the colon.';
    els.keyInput.setAttribute('aria-invalid', 'true');
    els.keyInput.focus();
    return;
  }
  els.keySave.disabled = true;
  try {
    const config = await api('PUT', '/api/key', { key });
    applyConfig(config);
    els.keyInput.value = '';
    els.keyDialog.close();
    toast('Key saved. You can generate now.', { tone: 'ok' });
    els.prompt.focus();
  } catch (err) {
    els.keyError.textContent = err.message;
  } finally {
    els.keySave.disabled = false;
  }
});

els.keyRemove.addEventListener('click', async () => {
  try {
    const config = await api('DELETE', '/api/key');
    applyConfig(config);
    els.keyDialog.close();
    toast(config.ready ? 'Removed from .env, but an environment variable still provides a key.' : 'Key removed from this computer.', {});
  } catch (err) {
    els.keyError.textContent = err.message;
  }
});

// ------------------------------------------------------------------ config + live connection

function applyConfig(config) {
  const wasReady = state.config?.ready;
  state.config = config;
  state.estimates.clear(); // a new key can mean a different account and price
  if (config.ready) verifyStoredRefs(); // the server may have restarted with other uploads
  if (config.ready && !wasReady) retryFailedRefs();
  refreshEstimate();
  els.demoBadge.hidden = !config.demo;
  els.demoNote.hidden = !config.demo;
  els.brandModel.textContent = config.model?.name ?? 'Wan 3.0 Prime';
  els.keyButtonLabel.textContent = config.demo ? 'Demo' : config.ready ? 'API key' : 'Add API key';
  els.keyButton.classList.toggle('btn-primary', !config.demo && !config.ready);
  updateGenerateButton();
  renderStats();
}

function setConnection(mode) {
  els.conn.dataset.state = mode;
  $('.conn-label', els.conn).textContent = {
    live: 'Live',
    connecting: 'Connecting',
    reconnecting: 'Reconnecting…',
    down: 'Server offline',
  }[mode];
}

let source = null;
let downTimer = null;
function connect() {
  source?.close();
  source = new EventSource('/api/events');
  source.addEventListener('snapshot', (e) => {
    const { config, jobs } = JSON.parse(e.data);
    clearTimeout(downTimer);
    downTimer = null;
    setConnection('live');
    applyConfig(config);
    replaceJobs(jobs);
    if (!config.ready && !config.demo && !state.promptedForKey && jobs.length === 0) {
      state.promptedForKey = true;
      openKeyDialog();
    }
  });
  source.addEventListener('job', (e) => upsertJob(JSON.parse(e.data)));
  source.addEventListener('remove', (e) => removeJob(JSON.parse(e.data).id));
  source.addEventListener('config', (e) => applyConfig(JSON.parse(e.data)));
  source.addEventListener('error', () => {
    if (source.readyState === EventSource.CLOSED) {
      setConnection('down');
      setTimeout(connect, 3000);
      return;
    }
    if (els.conn.dataset.state !== 'down') setConnection('reconnecting');
    // Each failed retry fires 'error' again; arm the timer once so 'offline' can actually show.
    if (!downTimer) {
      downTimer = setTimeout(() => {
        downTimer = null;
        if (source.readyState !== EventSource.OPEN) setConnection('down');
      }, 6000);
    }
  });
}

// ------------------------------------------------------------------ wiring

els.form.addEventListener('input', onComposerChange);
els.form.addEventListener('change', onComposerChange);
els.form.addEventListener('submit', (event) => {
  event.preventDefault();
  submit();
});

els.form.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  if (event.metaKey || event.ctrlKey) {
    event.preventDefault();
    if (!event.repeat) submit(); // a held key must not queue a paid job per auto-repeat
    return;
  }
  // Plain Enter on a field would trigger implicit form submission and spend credits. Only the
  // Generate button and Ctrl/Cmd+Enter submit; on a switch, Enter toggles it like Space does.
  if (event.target instanceof HTMLInputElement) {
    event.preventDefault();
    if (event.target.type === 'checkbox' && !event.repeat) event.target.click();
  }
});

els.dropzone.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', () => {
  if (els.fileInput.files?.length) addFiles(els.fileInput.files);
  els.fileInput.value = '';
});

// Dropping images anywhere on the composer adds them (and switches to Reference mode).
let dragDepth = 0;
const hasFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
els.form.addEventListener('dragenter', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth += 1;
  els.form.dataset.dragging = '';
});
els.form.addEventListener('dragover', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
els.form.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) delete els.form.dataset.dragging;
});
els.form.addEventListener('drop', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  delete els.form.dataset.dragging;
  addFiles(event.dataTransfer.files);
});
// Dropping a file elsewhere on the page shouldn't navigate away from the app.
window.addEventListener('dragover', (event) => hasFiles(event) && event.preventDefault());
window.addEventListener('drop', (event) => hasFiles(event) && event.preventDefault());

document.addEventListener('paste', (event) => {
  if (document.querySelector('dialog[open]')) return;
  // Office, Numbers and Keynote put a picture of the selection next to the text. When pasting into
  // a text field, the text is what was meant.
  if (isTyping(event.target) && event.clipboardData?.getData('text/plain').trim()) return;
  const images = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
  if (!images.length) return;
  event.preventDefault();
  if (currentMode() !== 'reference') toast('Switched to Reference mode for the pasted image.', {});
  addFiles(images);
});

els.seed.addEventListener('input', () => {
  const digits = els.seed.value.replace(/\D+/g, '');
  if (digits !== els.seed.value) els.seed.value = digits;
});

els.seedRoll.addEventListener('click', () => {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  els.seed.value = String(buf[0] % (MAX_SEED + 1));
  onComposerChange();
});

els.seedClear.addEventListener('click', () => {
  els.seed.value = '';
  onComposerChange();
});

document.addEventListener('keydown', (event) => {
  if (event.key === '/' && !isTyping(event.target) && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    els.prompt.focus();
  }
});

buildComposer();
applyDefaults();
updateGenerateButton();
connect();
