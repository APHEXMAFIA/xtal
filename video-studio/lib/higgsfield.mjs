// Thin client for Higgsfield's queue API: submit, poll status, cancel, fetch the result.
// The key only ever goes to *.higgsfield.ai over HTTPS; result files are fetched without it.

export const API_BASE = 'https://api.higgsfield.ai';

const KNOWN_STATUSES = new Set(['queued', 'in_progress', 'completed', 'failed', 'nsfw', 'canceled']);

export class UpstreamError extends Error {
  constructor(message, { status = 0, code = '', detail = '', retryAfter = null } = {}) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status; // HTTP status from Higgsfield, 0 for network failures
    this.code = code;
    this.detail = detail;
    this.retryAfter = retryAfter; // seconds, from a 429's Retry-After
  }
}

/** Only https URLs on higgsfield.ai (or a subdomain) may receive the Authorization header. */
export function isHiggsfieldUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'higgsfield.ai' || url.hostname.endsWith('.higgsfield.ai'));
  } catch {
    return false;
  }
}

function isHttpsUrl(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Pull a readable message out of whatever error body the API sends back. */
export function extractErrorMessage(body, fallback) {
  const tidy = (text) => String(text).replace(/^[\s:]+/, '').slice(0, 400) || fallback;
  if (!body) return fallback;
  if (typeof body === 'string') return tidy(body.trim());
  const pick = body.detail ?? body.error ?? body.message ?? body.errors;
  if (typeof pick === 'string') return tidy(pick);
  if (Array.isArray(pick)) {
    const parts = pick.map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object') {
        const where = Array.isArray(item.loc) ? item.loc.filter((p) => p !== 'body').join('.') : '';
        const msg = item.msg || item.message || JSON.stringify(item);
        return where ? `${where}: ${msg}` : msg;
      }
      return String(item);
    });
    return tidy(parts.join('; '));
  }
  if (pick && typeof pick === 'object') return tidy(pick.message || JSON.stringify(pick));
  return fallback;
}

const UNKNOWN_OUTCOME_ADVICE = 'Check your Higgsfield history before generating again, or you may pay twice.';

/** Human explanation for a failed submit, keyed on the HTTP status (see docs.higgsfield.ai, Errors). */
export function explainSubmitError(status, message, { retryAfter = null } = {}) {
  switch (status) {
    case 401:
      return `Higgsfield rejected your API key (401). Check it in the API key dialog. ${message}`.trim();
    case 402:
    case 403:
      // Higgsfield uses 403 for an empty balance, and for a disabled or expired key.
      return `Higgsfield refused this (${status}): usually your balance is too low, or the API key is disabled or expired. ${message}`.trim();
    case 400:
    case 422:
      return `Higgsfield rejected the request: ${message}`;
    case 423:
      return 'Wan 3.0 Prime is temporarily blocked on Higgsfield. Try again later.';
    case 429:
      return `Your Higgsfield queue is full. Wait${retryAfter ? ` ${retryAfter} seconds` : ' a bit'} for a running video to finish, then try again. Nothing was charged.`;
    case 503:
      return 'Wan 3.0 Prime is not accepting jobs right now (Higgsfield returned 503). Try again in a minute. Nothing was charged.';
    default:
      if (status >= 500) return `Higgsfield is having trouble right now (HTTP ${status}). Try again shortly.`;
      return `Higgsfield returned HTTP ${status}: ${message}`;
  }
}

// Network failures that can happen after Higgsfield already received the request.
const MAYBE_SENT = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CLOSED']);

export function normalizeStatus(body) {
  const raw = typeof body?.status === 'string' ? body.status.toLowerCase() : '';
  const status = KNOWN_STATUSES.has(raw) ? raw : 'in_progress';
  const videoUrl = typeof body?.video?.url === 'string' ? body.video.url : null;
  const error = typeof body?.error === 'string' ? body.error : null;
  const expiresAt = typeof body?.expires_at === 'string' ? body.expires_at : null;
  return { status, videoUrl, error, expiresAt, rawStatus: raw };
}

/** Download a finished video. Result files live on a CDN, so no credentials are sent. */
export async function fetchRemoteVideo(url, { signal, fetchImpl = globalThis.fetch } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Higgsfield returned an invalid video URL.');
  }
  if (parsed.protocol !== 'https:') throw new Error('Refusing to download a video over plain HTTP.');
  const timeout = AbortSignal.timeout(15 * 60_000);
  return fetchImpl(parsed, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
}

export function createHiggsfieldClient({
  key,
  base = API_BASE,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30_000,
  submitTimeoutMs = 120_000,
  submitRetryDelaysMs = [1500, 4000, 10_000],
}) {
  const authHeaders = {
    Authorization: `Key ${key}`,
    Accept: 'application/json',
    'User-Agent': 'video-studio/1.1',
  };
  // Error text can echo request headers back (undici does for invalid ones); never let the key out.
  const redact = (text) => (key ? String(text).split(key).join('[key]') : String(text));

  async function call(method, url, body, { timeout = timeoutMs, headers = {} } = {}) {
    if (!isHiggsfieldUrl(url) && !url.startsWith(`${base}/`)) {
      throw new UpstreamError('Refusing to send the API key outside higgsfield.ai.', { code: 'unsafe_url' });
    }
    let res = null;
    let text;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { ...authHeaders, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout),
        // fetch drops Authorization on cross-origin redirects, so following is safe.
        redirect: 'follow',
      });
      text = await res.text();
    } catch (err) {
      const code = err?.cause?.code || err?.code || '';
      const reason = redact(err?.name === 'TimeoutError' ? 'timed out' : code || err?.cause?.message || err?.message || 'network error');
      const maybeSent = res !== null || MAYBE_SENT.has(code) || err?.name === 'TimeoutError' || err?.name === 'AbortError';
      throw new UpstreamError(`Couldn't reach Higgsfield (${reason}).`, { code: maybeSent ? 'maybe_sent' : 'network' });
    }
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok) {
      const message = redact(extractErrorMessage(data, res.statusText || 'Request failed'));
      const retryAfter = Number(res.headers.get('retry-after')) || Number(data?.detail?.retry_after_seconds) || null;
      throw new UpstreamError(message, { status: res.status, detail: message, retryAfter });
    }
    return data ?? {};
  }

  function requestUrl(job, action) {
    const supplied = action === 'status' ? job.statusUrl : job.cancelUrl;
    if (supplied && isHiggsfieldUrl(supplied)) return supplied;
    return `${base}/requests/${encodeURIComponent(job.requestId)}/${action}`;
  }

  return {
    provider: 'higgsfield',

    /**
     * Submit with an Idempotency-Key. After a timeout, dropped connection or 5xx the same request
     * is retried with the same key, which Higgsfield answers with the original request_id instead
     * of starting (and charging for) a second generation.
     */
    async submit(modelId, input, { idempotencyKey } = {}) {
      const headers = idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {};
      let data;
      // Once any attempt may have reached Higgsfield, the outcome stays unknown until one answers.
      let mayHaveLanded = false;
      for (let attempt = 0; ; attempt += 1) {
        try {
          data = await call('POST', `${base}/${modelId}`, input, { timeout: submitTimeoutMs, headers });
          break;
        } catch (err) {
          if (!(err instanceof UpstreamError)) throw err;
          if (err.code === 'maybe_sent' || [500, 502, 504].includes(err.status)) mayHaveLanded = true;
          const transient = err.code === 'maybe_sent' || err.code === 'network' || err.status >= 500;
          if (transient && idempotencyKey && attempt < submitRetryDelaysMs.length) {
            await new Promise((r) => setTimeout(r, submitRetryDelaysMs[attempt]));
            continue;
          }
          if (mayHaveLanded && (transient || !err.status)) {
            const last = err.status ? `HTTP ${err.status}` : err.message.replace(/^Couldn't reach Higgsfield \((.*)\)\.$/, '$1');
            err.message = `Higgsfield never gave a clear answer to this submit (last error: ${last}), so the generation may already be queued. Press Generate again with exactly the same settings: the studio resends the same request, and Higgsfield returns the original job instead of charging twice (as long as the studio hasn't been restarted in between).`;
            err.code = 'unknown_outcome';
          } else if (err.status) {
            err.message = explainSubmitError(err.status, err.detail, { retryAfter: err.retryAfter });
          }
          throw err;
        }
      }
      const rawId = data?.request_id ?? data?.id;
      const requestId = typeof rawId === 'number' ? String(rawId) : rawId;
      if (!requestId || typeof requestId !== 'string') {
        throw new UpstreamError(`Higgsfield answered but sent no request_id, so this generation can't be tracked. ${UNKNOWN_OUTCOME_ADVICE}`, { code: 'bad_response' });
      }
      return {
        requestId,
        statusUrl: isHiggsfieldUrl(data.status_url) ? data.status_url : null,
        cancelUrl: isHiggsfieldUrl(data.cancel_url) ? data.cancel_url : null,
        ...normalizeStatus({ ...data, status: data.status || 'queued' }),
      };
    },

    async getStatus(job) {
      return normalizeStatus(await call('GET', requestUrl(job, 'status')));
    },

    async cancel(job) {
      try {
        await call('POST', requestUrl(job, 'cancel'));
      } catch (err) {
        if (err instanceof UpstreamError && err.status === 400) {
          err.message = "Higgsfield can't cancel it any more: it has already started rendering.";
        }
        throw err;
      }
    },

    /** Price of a generation before submitting it. Free; Higgsfield doesn't queue anything. */
    async estimate(modelId, input) {
      const data = await call('POST', `${base}/estimate/${modelId}`, input);
      if (data?.type === 'estimate' && data.usd !== undefined && Number.isFinite(Number(data.usd))) {
        return { usd: Number(data.usd), discountPct: Number(data.discount?.percentage) || 0, source: 'account' };
      }
      return { usd: null, description: typeof data?.pricing_description === 'string' ? data.pricing_description : null, source: 'none' };
    },

    /**
     * Put a local image on Higgsfield's storage and return its public URL, as the File uploads docs
     * describe: get a presigned URL, then PUT the bytes with the headers it came with (no API key).
     */
    async uploadImage(bytes, contentType) {
      const meta = await call('POST', `${base}/files/generate-upload-url`, { content_type: contentType });
      if (!isHttpsUrl(meta?.upload_url) || !isHttpsUrl(meta?.public_url)) {
        throw new UpstreamError('Higgsfield returned an unusable upload URL.', { code: 'bad_response' });
      }
      const headers = {};
      for (const [name, value] of Object.entries(meta.upload_headers || {})) {
        if (typeof value === 'string' && name.toLowerCase() !== 'authorization') headers[name] = value;
      }
      if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['Content-Type'] = contentType;
      let res;
      try {
        res = await fetchImpl(meta.upload_url, { method: 'PUT', headers, body: bytes, signal: AbortSignal.timeout(5 * 60_000) });
        await res.arrayBuffer().catch(() => {});
      } catch (err) {
        throw new UpstreamError(`Couldn't upload the image to Higgsfield (${err?.cause?.code || err?.message || 'network error'}).`, { code: 'network' });
      }
      if (!res.ok) throw new UpstreamError(`Higgsfield's storage refused the image upload (HTTP ${res.status}).`, { status: res.status });
      return meta.public_url;
    },

    /** Is an uploaded reference still reachable? true / false, or null when we can't tell. */
    async checkUrl(url) {
      if (!isHttpsUrl(url)) return false;
      try {
        const res = await fetchImpl(url, { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
        return res.ok;
      } catch {
        return null;
      }
    },

    fetchVideo(url, { signal } = {}) {
      return fetchRemoteVideo(url, { signal, fetchImpl });
    },
  };
}
