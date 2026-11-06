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

/** Write HF_KEY into the .env file (owner-only permissions), or remove it with key === null. */
export function saveKeyToDotenv(file, key) {
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const after = upsertDotenv(before, 'HF_KEY', key);
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, after, { mode: 0o600 });
  renameSync(tmp, file);
}

// Higgsfield issues KEY_ID:KEY_SECRET. Quotes, backslashes and whitespace would break the
// .env line or the Authorization header, so they're refused outright.
const KEY_PATTERN = /^[^\s"'\\:]+:[^\s"'\\]+$/;

export function isValidKeyFormat(key) {
  return typeof key === 'string' && key.length <= 512 && KEY_PATTERN.test(key);
}

/** Pick the credential from the process environment first, then the .env file. */
export function resolveKey(processEnv, fileEnv) {
  for (const source of [processEnv, fileEnv]) {
    const direct = source.HF_KEY || source.HF_CREDENTIALS;
    if (direct && direct.trim()) return direct.trim();
    if (source.HF_API_KEY && source.HF_API_SECRET) {
      return `${source.HF_API_KEY.trim()}:${source.HF_API_SECRET.trim()}`;
    }
  }
  return '';
}
