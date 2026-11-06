import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';

/** Minimal .env parser: KEY=value, optional `export`, quotes, and # comments. */
export function parseDotenv(text) {
  const out = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2];
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      const end = value.indexOf(quote, 1);
      value = end === -1 ? value.slice(1) : value.slice(1, end);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    out[m[1]] = value;
  }
  return out;
}

/** Set (or with value === null, remove) one variable in .env text, keeping everything else. */
export function upsertDotenv(text, name, value) {
  const lines = text ? String(text).split(/\r?\n/) : [];
  const matcher = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
  const kept = lines.filter((line) => !matcher.test(line));
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
  if (value !== null) kept.push(`${name}="${value}"`);
  return kept.length ? `${kept.join('\n')}\n` : '';
}

export function readDotenvFile(file) {
  if (!existsSync(file)) return {};
  try {
    return parseDotenv(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

// Every variable resolveKey() reads, so saving or removing a key never leaves an old one behind.
export const KEY_VARIABLES = ['HF_KEY', 'HF_CREDENTIALS', 'HF_API_KEY', 'HF_API_SECRET'];

/** Write HF_KEY into the .env file (owner-only permissions), or remove the key with key === null. */
export function saveKeyToDotenv(file, key) {
  let text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  for (const name of KEY_VARIABLES) text = upsertDotenv(text, name, null);
  if (key !== null) text = upsertDotenv(text, 'HF_KEY', key);
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

// Higgsfield issues KEY_ID:KEY_SECRET. Only printable ASCII can go in an HTTP header, and quotes or
// backslashes would break the .env line, so anything else is refused outright.
const KEY_PATTERN = /^[!#-&(-9;-\[\]-~]+:[!#-&(-\[\]-~]+$/;

/** Strip what copy-paste from a web console tends to drag along (whitespace, zero-width marks). */
export function cleanKey(raw) {
  return typeof raw === 'string' ? raw.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').trim() : '';
}

export function isValidKeyFormat(key) {
  return typeof key === 'string' && key.length <= 512 && KEY_PATTERN.test(key);
}

function keyFrom(source) {
  const direct = cleanKey(source.HF_KEY) || cleanKey(source.HF_CREDENTIALS);
  if (direct) return direct;
  const id = cleanKey(source.HF_API_KEY);
  const secret = cleanKey(source.HF_API_SECRET);
  return id && secret ? `${id}:${secret}` : '';
}

/** The credential and where it came from: the process environment wins over the .env file. */
export function resolveKeyWithSource(processEnv, fileEnv) {
  const fromEnv = keyFrom(processEnv);
  if (fromEnv) return { key: fromEnv, source: 'environment' };
  const fromFile = keyFrom(fileEnv);
  if (fromFile) return { key: fromFile, source: '.env' };
  return { key: '', source: null };
}

export function resolveKey(processEnv, fileEnv) {
  return resolveKeyWithSource(processEnv, fileEnv).key;
}
