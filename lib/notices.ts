// Pop-up notices from /api/xtal/notices. A notice can hold its button for a few seconds (holdSeconds) and carry
// several paragraphs; anything malformed is dropped, never shown half-read.
export type Notice = { id: string; title: string; body: string; at: string; holdSeconds: number; paragraphs: string[] | null };

export function readNotices(raw: unknown): Notice[] {
  if (!Array.isArray(raw)) return [];
  const out: Notice[] = [];
  for (const n of raw) {
    if (!n || typeof n !== "object") continue;
    const r = n as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.title !== "string" || typeof r.body !== "string") continue;
    const hold = typeof r.holdSeconds === "number" && Number.isFinite(r.holdSeconds) ? Math.min(60, Math.max(0, Math.round(r.holdSeconds))) : 0;
    const paragraphs = Array.isArray(r.paragraphs) && r.paragraphs.length > 0 && r.paragraphs.every((p) => typeof p === "string")
      ? (r.paragraphs as string[]) : null;
    out.push({ id: r.id, title: r.title, body: r.body, at: typeof r.at === "string" ? r.at : "", holdSeconds: hold, paragraphs });
  }
  return out;
}

/** The held notice to show first (oldest first, so a later one waits its turn), or null. */
export const heldNotice = (list: Notice[]) =>
  [...list].filter((n) => n.holdSeconds > 0).sort((a, b) => a.at.localeCompare(b.at))[0] ?? null;

/** Button text while the hold runs, then the plain label. */
export const holdLabel = (remaining: number) => (remaining > 0 ? `Continue in ${remaining}` : "I understand");
