// Wan 3.0 Prime text-to-video, as documented by Higgsfield. The server validates every
// request against this before it spends credits, and the UI builds its controls from it.

export const MODEL = Object.freeze({
  id: 'alibaba/wan-3.0-prime/text-to-video',
  name: 'Wan 3.0 Prime',
  kind: 'Text to video',
  fields: Object.freeze({
    prompt: { type: 'string', maxLength: 8000 },
    duration: { type: 'integer', min: 2, max: 30, default: 5 },
    resolution: { enum: ['480p', '720p', '1080p'], default: '1080p' },
    aspect_ratio: { enum: ['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16'], default: 'adaptive' },
    generate_audio: { type: 'boolean', default: true },
    enable_thinking: { type: 'boolean', default: false },
    seed: { type: 'integer', min: 0, max: 2147483647, optional: true },
  }),
});

const F = MODEL.fields;

/**
 * Turn an untrusted request body into exactly the input Higgsfield documents.
 * Unknown keys are dropped; wrong types are rejected rather than coerced, so a UI bug
 * can never silently turn "30" seconds into something else.
 * @returns {{ ok: true, input: object } | { ok: false, errors: Record<string, string> }}
 */
export function normalizeInput(raw) {
  const errors = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: { body: 'Expected a JSON object.' } };
  }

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

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, input };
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
