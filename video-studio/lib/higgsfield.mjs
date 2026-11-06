// Thin client for Higgsfield's queue API: submit, poll status, cancel, fetch the result.
// The key only ever goes to *.higgsfield.ai over HTTPS; result files are fetched without it.

export const API_BASE = 'https://api.higgsfield.ai';

const KNOWN_STATUSES = new Set(['queued', 'in_progress', 'completed', 'failed', 'nsfw', 'canceled']);

export class UpstreamError extends Error {
  constructor(message, { status = 0, code = '', detail = '' } = {}) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status; // HTTP status from Higgsfield, 0 for network failures
    this.code = code;
    this.detail = detail;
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

/** Pull a readable message out of whatever error body the API sends back. */
export function extractErrorMessage(body, fallback) {
  if (!body) return fallback;
  if (typeof body === 'string') return body.trim().slice(0, 400) || fallback;
  const pick = body.detail ?? body.error ?? body.message ?? body.errors;
  if (typeof pick === 'string') return pick.slice(0, 400);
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
    return parts.join('; ').slice(0, 400) || fallback;
  }
  if (pick && typeof pick === 'object') return (pick.message || JSON.stringify(pick)).slice(0, 400);
  return fallback;
}

/** Human explanation for a failed submit, keyed on the HTTP status. */
export function explainSubmitError(status, message) {
  switch (status) {
    case 401:
    case 403:
      return `Higgsfield rejected your API key (${status}). Check it in the API key dialog. ${message}`.trim();
    case 402:
      return `Not enough Higgsfield credits for this generation. ${message}`.trim();
    case 400:
    case 422:
      return `Higgsfield rejected the request: ${message}`;
    case 429:
      return 'Higgsfield is rate limiting you. Wait a few seconds and try again.';
    case 502:
    case 504:
      // A gateway error can arrive after the job was already queued upstream.
      return `Higgsfield's gateway failed (HTTP ${status}), so it's unclear whether this generation was queued. ${UNKNOWN_OUTCOME_ADVICE}`;
    default:
      if (status >= 500) return `Higgsfield is having trouble right now (HTTP ${status}). Try again shortly.`;
      return `Higgsfield returned HTTP ${status}: ${message}`;
  }
}

const UNKNOWN_OUTCOME_ADVICE = 'Check your Higgsfield history before generating again, or you may pay twice.';

// Failures that can happen after Higgsfield already received the request: retrying could double-charge.
const MAYBE_SENT = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CLOSED']);

export function normalizeStatus(body) {
  const raw = typeof body?.status === 'string' ? body.status.toLowerCase() : '';
  const status = KNOWN_STATUSES.has(raw) ? raw : 'in_progress';
  const videoUrl = typeof body?.video?.url === 'string' ? body.video.url : null;
  const error = typeof body?.error === 'string' ? body.error : null;
  return { status, videoUrl, error, rawStatus: raw };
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

export function createHiggsfieldClient({ key, base = API_BASE, fetchImpl = globalThis.fetch, timeoutMs = 30_000, submitTimeoutMs = 120_000 }) {
  const authHeaders = {
    Authorization: `Key ${key}`,
    Accept: 'application/json',
    'User-Agent': 'video-studio/1.0',
  };
  // Error text can echo request headers back (undici does for invalid ones); never let the key out.
  const redact = (text) => (key ? String(text).split(key).join('[key]') : String(text));

  async function call(method, url, body, { timeout = timeoutMs, submit = false } = {}) {
    if (!isHiggsfieldUrl(url) && !url.startsWith(`${base}/`)) {
      throw new UpstreamError('Refusing to send the API key outside higgsfield.ai.', { code: 'unsafe_url' });
    }
    let res = null;
    let text;
    try {
      res = await fetchImpl(url, {
        method,
        headers: body ? { ...authHeaders, 'Content-Type': 'application/json' } : authHeaders,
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
      if (submit && maybeSent) {
        throw new UpstreamError(`Lost the connection to Higgsfield while submitting (${reason}). The generation may still have been queued. ${UNKNOWN_OUTCOME_ADVICE}`, { code: 'unknown_outcome' });
      }
      throw new UpstreamError(`Couldn't reach Higgsfield (${reason}).`, { code: 'network' });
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
      throw new UpstreamError(message, { status: res.status, detail: message });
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

    async submit(modelId, input) {
      let data;
      try {
        data = await call('POST', `${base}/${modelId}`, input, { timeout: submitTimeoutMs, submit: true });
      } catch (err) {
        if (err instanceof UpstreamError && err.status) {
          err.message = explainSubmitError(err.status, err.detail);
        }
        throw err;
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
      await call('POST', requestUrl(job, 'cancel'));
    },

    fetchVideo(url, { signal } = {}) {
      return fetchRemoteVideo(url, { signal, fetchImpl });
    },
  };
}
