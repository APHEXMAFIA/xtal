// Unknown status stays closed until the server can verify that trading is open.
export function sitePaused(data: unknown, error: unknown): boolean {
  return !!error || data !== false;
}

/** Why the site is unavailable: an owner pause, school hours (with the reopening time), or open. */
export type SiteStatus = { paused: boolean; closed: boolean; reopensAt: string | null };

// public.server_site_status(): {paused, closed, reopensAt}. Anything unexpected reads as paused, never as open.
export function siteStatus(data: unknown, error: unknown): SiteStatus {
  if (error || !data || typeof data !== 'object') return { paused: true, closed: false, reopensAt: null };
  const d = data as Record<string, unknown>;
  const closed = d.closed === true;
  const reopensAt = closed && typeof d.reopensAt === 'string' && !Number.isNaN(Date.parse(d.reopensAt)) ? d.reopensAt : null;
  return { paused: d.paused !== false, closed, reopensAt };
}

/** The site is unavailable when paused or closed. */
export const siteUnavailable = (s: SiteStatus) => s.paused || s.closed;
