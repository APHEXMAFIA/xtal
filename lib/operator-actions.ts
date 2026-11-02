// Owner controls send intent only. The database decides whether an operator
// may run the action, writes the audit row, and moves fake-money balances.

import { BANNER_EXPIRY_MAX_MS, BANNER_EXPIRY_MIN_MS } from "./notices";

export const OPERATOR_ACTIONS = [
  "pause_trading",
  "resume_trading",
  "suspend_player",
  "unsuspend_player",
  "revoke_invite",
  "generate_invites",
  "acknowledge_alert",
  "adjust_balance",
  "set_announcement",
  "clear_announcement",
] as const;

export type OperatorActionName = (typeof OPERATOR_ACTIONS)[number];

const MAX_INT64 = 9223372036854775807n;
const USERNAME = /^[a-z0-9_]{3,20}$/;
const INVITE = /^[A-HJ-NP-Z2-9]{8}$/;
const BATCH = /^[A-Za-z0-9_-]{1,40}$/;
const AMOUNT = /^[1-9][0-9]{0,18}$/;
const ALERT_ID = /^[1-9][0-9]{0,18}$/;
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BANNER_STYLES = new Set(["info", "warning", "success"]);
const BANNER_EXPIRY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

function bannerMessage(value: unknown): string | null {
  if (typeof value !== "string" || value.length < 1 || value.length > 160) return null;
  if (value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

function bannerExpiry(value: unknown, minimumLead: boolean): string | null {
  if (typeof value !== "string" || !BANNER_EXPIRY.test(value)) return null;
  const at = Date.parse(value);
  const now = Date.now();
  if (!Number.isFinite(at) || at <= now) return null;
  if (at > now + BANNER_EXPIRY_MAX_MS) return null;
  if (minimumLead && at < now + BANNER_EXPIRY_MIN_MS) return null;
  return value;
}

export type OperatorReview = {
  action: OperatorActionName;
  payload: Record<string, string | number>;
  reason: string;
};

export function confirmationReady(phrase: string): boolean {
  return phrase === "CONFIRM";
}

export function parseReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const reason = value.trim();
  if (reason.length < 3 || reason.length > 200 || /[\u0000-\u001f\u007f]/.test(reason)) return null;
  return reason;
}

function parseAmount(value: unknown): string | null {
  if (typeof value !== "string" || !AMOUNT.test(value)) return null;
  return BigInt(value) <= MAX_INT64 ? value : null;
}

function parseAlertId(value: unknown): string | null {
  if (typeof value !== "string" || !ALERT_ID.test(value)) return null;
  return BigInt(value) <= MAX_INT64 ? value : null;
}

function isAction(value: unknown): value is OperatorActionName {
  return typeof value === "string" && (OPERATOR_ACTIONS as readonly string[]).includes(value);
}

// Canonical payload. Unknown actions and one-sided balance edits are rejected
// here so the route never asks the database to mint cash.
export function canonicalPayload(action: OperatorActionName, payload: unknown): Record<string, string | number> | null {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (action === "pause_trading" || action === "resume_trading") {
    return keys.length === 0 ? {} : null;
  }
  if (action === "suspend_player" || action === "unsuspend_player") {
    return keys.length === 1 && keys[0] === "username" && typeof record.username === "string" && USERNAME.test(record.username)
      ? { username: record.username }
      : null;
  }
  if (action === "revoke_invite") {
    return keys.length === 1 && keys[0] === "code" && typeof record.code === "string" && INVITE.test(record.code)
      ? { code: record.code }
      : null;
  }
  if (action === "generate_invites") {
    if (keys.length !== 2 || keys[0] !== "batch" || keys[1] !== "count") return null;
    if (typeof record.batch !== "string" || !BATCH.test(record.batch)) return null;
    if (typeof record.count !== "number" || !Number.isInteger(record.count) || record.count < 1 || record.count > 20) return null;
    return { batch: record.batch, count: record.count };
  }
  if (action === "acknowledge_alert") {
    const id = parseAlertId(record.id);
    return keys.length === 1 && keys[0] === "id" && id ? { id } : null;
  }
  if (action === "clear_announcement") return keys.length === 0 ? {} : null;
  if (action === "set_announcement") {
    const message = bannerMessage(record.message);
    if (!message || typeof record.style !== "string" || !BANNER_STYLES.has(record.style)) return null;
    if (record.expires_at === undefined) {
      return keys.length === 2 && keys[0] === "message" && keys[1] === "style"
        ? { message, style: record.style }
        : null;
    }
    const expiresAt = bannerExpiry(record.expires_at, false);
    return keys.length === 3 && keys[0] === "expires_at" && keys[1] === "message" && keys[2] === "style" && expiresAt
      ? { expires_at: expiresAt, message, style: record.style }
      : null;
  }
  if (keys.length !== 3 || keys[0] !== "amount" || keys[1] !== "from" || keys[2] !== "to") return null;
  const amount = parseAmount(record.amount);
  if (!amount || typeof record.from !== "string" || typeof record.to !== "string") return null;
  if (!USERNAME.test(record.from) || !USERNAME.test(record.to) || record.from === record.to) return null;
  return { amount, from: record.from, to: record.to };
}

export function reviewRequest(action: string, fields: Record<string, string>, reason: string): OperatorReview | null {
  if (!isAction(action)) return null;
  const parsedReason = parseReason(reason);
  if (!parsedReason) return null;
  let payload: Record<string, unknown>;
  if (action === "pause_trading" || action === "resume_trading") payload = {};
  else if (action === "suspend_player" || action === "unsuspend_player") payload = { username: fields.username ?? "" };
  else if (action === "revoke_invite") payload = { code: (fields.code ?? "").trim().toUpperCase() };
  else if (action === "generate_invites") {
    if (!/^[1-9][0-9]?$/.test(fields.count ?? "")) return null;
    payload = { batch: fields.batch ?? "", count: Number(fields.count) };
  } else if (action === "acknowledge_alert") payload = { id: fields.id ?? "" };
  else if (action === "clear_announcement") payload = {};
  else if (action === "set_announcement") {
    const message = (fields.message ?? "").trim();
    const expiresAt = (fields.expiresAt ?? "").trim();
    if (expiresAt && !bannerExpiry(expiresAt, true)) return null;
    payload = expiresAt ? { expires_at: expiresAt, message, style: fields.style ?? "" } : { message, style: fields.style ?? "" };
  } else payload = { from: fields.from ?? "", to: fields.to ?? "", amount: fields.amount ?? "" };
  const canonical = canonicalPayload(action, payload);
  return canonical ? { action, payload: canonical, reason: parsedReason } : null;
}

export function parsePrepare(body: Record<string, unknown>): OperatorReview | null {
  if (!isAction(body.action)) return null;
  const reason = parseReason(body.reason);
  const payload = canonicalPayload(body.action, body.payload);
  return reason && payload ? { action: body.action, payload, reason } : null;
}

export function parseCommit(body: Record<string, unknown>): (OperatorReview & { operationId: string }) | null {
  const prepared = parsePrepare(body);
  if (!prepared || typeof body.operationId !== "string" || !OPERATION_ID.test(body.operationId)) return null;
  return { ...prepared, operationId: body.operationId };
}

const PREVIEW_TEXT = new Set([
  "trading", "username", "status", "code_hint", "batch", "id", "kind", "detail",
  "from", "to", "amount", "from_cash", "to_cash", "from_cash_after", "to_cash_after",
  "message", "style", "expires_at",
]);

export function plainChecks(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && /^[a-z0-9_]+$/.test(item)).slice(0, 20);
}

export function sanitizePreview(value: unknown): Record<string, string | string[]> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string | string[]> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (key === "checks") {
      const checks = plainChecks(item);
      if (checks.length) out.checks = checks;
    } else if (PREVIEW_TEXT.has(key) && (typeof item === "string" || typeof item === "number") && String(item).length <= 200) {
      out[key] = String(item);
    } else if (key === "count" && (typeof item === "number" || typeof item === "string") && String(item).length <= 4) {
      out.count = String(item);
    }
  }
  return out;
}

export function sanitizeCodes(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 20) return [];
  const codes = value.filter((item): item is string => typeof item === "string" && INVITE.test(item));
  return codes.length === value.length ? codes : [];
}
