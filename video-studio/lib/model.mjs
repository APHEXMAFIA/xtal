// Wan 3.0 Prime on Higgsfield, two modes. The server validates every request against these
// before it spends credits, and the UI builds its controls from them.

const BASE_FIELDS = {
  prompt: { type: 'string', maxLength: 8000 },
  duration: { type: 'integer', min: 2, max: 30, default: 5 },
  resolution: { enum: ['480p', '720p', '1080p'], default: '1080p' },
  aspect_ratio: { enum: ['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16'], default: 'adaptive' },
  generate_audio: { type: 'boolean', default: true },
  enable_thinking: { type: 'boolean', default: false },
  seed: { type: 'integer', min: 0, max: 2147483647, optional: true },
};

export const MODES = Object.freeze({
  text: Object.freeze({
    key: 'text',
    id: 'alibaba/wan-3.0-prime/text-to-video',
    label: 'Text',
    kind: 'Text to video',
    fields: Object.freeze({ ...BASE_FIELDS }),
  }),
  reference: Object.freeze({
    key: 'reference',
    id: 'alibaba/wan-3.0-prime/reference-to-video',
    label: 'Reference',
    kind: 'Reference to video',
    fields: Object.freeze({
      ...BASE_FIELDS,
      // Higgsfield takes public URLs; the studio uploads your files and fills these in.
      image_urls: { type: 'references', min: 1, max: 10 },
      prompt_extend: { type: 'boolean', default: false },
    }),
  }),
});

export const MODEL_NAME = 'Wan 3.0 Prime';

// Published list prices per output second (reference-to-video docs; text-to-video estimates
// match them). Your account may get a discount on top.
export const LIST_PRICE_PER_SECOND = Object.freeze({ '480p': 0.068, '720p': 0.14, '1080p': 0.28 });

export const IMAGE_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export function modeFor(key) {
  return typeof key === 'string' && Object.hasOwn(MODES, key) ? MODES[key] : null;
}

export function listPrice(input) {
  const rate = Object.hasOwn(LIST_PRICE_PER_SECOND, input.resolution) ? LIST_PRICE_PER_SECOND[input.resolution] : LIST_PRICE_PER_SECOND['1080p'];
  return Math.round(rate * input.duration * 1000) / 1000;
}

/**
 * Turn an untrusted request body into exactly the input Higgsfield documents for that mode.
 * Unknown keys are dropped; wrong types are rejected rather than coerced. In reference mode the
 * caller gets `references` (upload ids) to resolve into image_urls itself.
 * @returns {{ ok: true, mode: object, input: object, references: string[] } | { ok: false, errors: Record<string, string> }}
 */
export function normalizeInput(raw, modeKey = 'text') {
  const errors = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: { body: 'Expected a JSON object.' } };
  }
  const mode = modeFor(modeKey);
  if (!mode) return { ok: false, errors: { mode: `Unknown mode "${modeKey}".` } };
  const F = mode.fields;

  const input = {};

  if (typeof raw.prompt !== 'string' || !raw.prompt.trim()) {
    errors.prompt = 'Write a prompt first.';
  } else if (raw.prompt.trim().length > F.prompt.maxLength) {
    errors.prompt = `Keep the prompt under ${F.prompt.maxLength.toLocaleString('en-US')} characters.`;
  } else {
    input.prompt = raw.prompt.trim();
  }

  input.duration = intField('duration', raw.duration, F.duration, errors);
  input.resolution = enumField('resolution', raw.resolution, F.resolution, errors);
  input.aspect_ratio = enumField('aspect_ratio', raw.aspect_ratio, F.aspect_ratio, errors);
  input.generate_audio = boolField('generate_audio', raw.generate_audio, F.generate_audio, errors);
  input.enable_thinking = boolField('enable_thinking', raw.enable_thinking, F.enable_thinking, errors);

  if (raw.seed !== undefined && raw.seed !== null && raw.seed !== '') {
    const seed = intField('seed', raw.seed, F.seed, errors);
    if (seed !== undefined) input.seed = seed;
  }

  let references = [];
  if (mode.key === 'reference') {
    input.prompt_extend = boolField('prompt_extend', raw.prompt_extend, F.prompt_extend, errors);
    const spec = F.image_urls;
    const refs = raw.references;
    if (!Array.isArray(refs) || refs.length < spec.min) {
      errors.references = 'Add at least one reference image.';
    } else if (refs.length > spec.max) {
      errors.references = `Use at most ${spec.max} reference images.`;
    } else if (!refs.every((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id))) {
      errors.references = 'Reference images must be uploads from this studio.';
    } else if (new Set(refs).size !== refs.length) {
      errors.references = 'The same image is in the references twice.';
    } else {
      references = refs;
    }
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, mode, input, references };
}

function intField(name, value, spec, errors) {
  if (value === undefined || value === null) return spec.default;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    errors[name] = `${name} must be a whole number.`;
    return undefined;
  }
  if (value < spec.min || value > spec.max) {
    errors[name] = `${name} must be between ${spec.min} and ${spec.max}.`;
    return undefined;
  }
  return value;
}

function enumField(name, value, spec, errors) {
  if (value === undefined || value === null) return spec.default;
  if (!spec.enum.includes(value)) {
    errors[name] = `${name} must be one of ${spec.enum.join(', ')}.`;
    return undefined;
  }
  return value;
}

function boolField(name, value, spec, errors) {
  if (value === undefined || value === null) return spec.default;
  if (typeof value !== 'boolean') {
    errors[name] = `${name} must be true or false.`;
    return undefined;
  }
  return value;
}
