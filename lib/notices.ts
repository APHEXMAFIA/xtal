// Player-facing notices. The database is authoritative: announcements are
// written only by the operator functions, and notification rows are stored per
// player. These helpers hide expired banners and any row that is not the
// signed-in player's before it can reach the screen.

export const NOTICE_POLL_MS = 60_000;
export const BANNER_EXPIRY_MIN_MS = 20 * 60 * 1000;
export const BANNER_EXPIRY_MAX_MS = 90 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DISMISS_KEY = "xtal:dismissed-banners:v1";
const ID = /^[1-9][0-9]{0,18}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

export const NOTIFICATION_KINDS = [
  "trade_filled",
  "sell_cooldown_ended",
  "price_band_paused",
  "price_band_resumed",
  "season_started",
  "season_ended",
  "announcement",
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export type BannerStyle = "info" | "warning" | "success";

export type Announcement = {
  id: string;
  message: string;
  style: BannerStyle;
  expiresAt: string | null;
};

export type PlayerNotification = {
  id: string;
  userId: string;
  kind: NotificationKind;
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
  visibleAt?: string;
};

export type PublicNotification = Omit<PlayerNotification, "userId">;

export type NoticeSeason = { id: string; endsAt: string; status: "open" | "closed" };

export type NoticeFeed = {
  announcement: Announcement | null;
  tradingHalted: boolean;
  season: NoticeSeason | null;
  serverTime: string;
  notifications: PublicNotification[];
};

export type AppBanner = {
  id: string;
  style: BannerStyle;
  label: string;
  message: string;
};

const STYLE_LABEL: Record<BannerStyle, string> = {
  info: "Info",
  warning: "Warning",
  success: "Success",
};

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || trimmed !== value || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function isStyle(value: unknown): value is BannerStyle {
  return value === "info" || value === "warning" || value === "success";
}

function isKind(value: unknown): value is NotificationKind {
  return typeof value === "string" && (NOTIFICATION_KINDS as readonly string[]).includes(value);
}

function stamp(value: unknown): string | null {
  if (typeof value !== "string" || !STAMP.test(value) || !Number.isFinite(Date.parse(value))) return null;
  return value;
}

export function visibleAnnouncement(row: Announcement | null, now: number): Announcement | null {
  if (!row) return null;
  if (row.expiresAt === null) return row;
  const at = Date.parse(row.expiresAt);
  if (!Number.isFinite(at) || at <= now) return null;
  return row;
}

export function seasonEndingLabel(endsAt: string, now: number): string | null {
  const end = Date.parse(endsAt);
  if (!Number.isFinite(end)) return null;
  const remaining = end - now;
  if (remaining <= 0 || remaining > DAY_MS) return null;
  const hours = Math.floor(remaining / 3600000);
  if (hours >= 1) return `Season ends in ${hours} hour${hours === 1 ? "" : "s"}`;
  const minutes = Math.max(1, Math.ceil(remaining / 60000));
  return `Season ends in ${minutes} minute${minutes === 1 ? "" : "s"}`;
}

// Drops every row that belongs to someone else, and rows that are not visible yet.
export function notificationsForViewer(rows: readonly PlayerNotification[], viewerId: string, now: number): PublicNotification[] {
  if (!viewerId) return [];
  const visible: PublicNotification[] = [];
  for (const row of rows) {
    if (row.userId !== viewerId) continue;
    if (row.visibleAt) {
      const at = Date.parse(row.visibleAt);
      if (!Number.isFinite(at) || at > now) continue;
    }
    const { userId: _userId, ...rest } = row;
    visible.push(rest);
  }
  return visible;
}

export function visibleBanners(input: {
  announcement: Announcement | null;
  tradingHalted: boolean;
  season: { id: string; endsAt: string } | null;
  dismissed: readonly string[];
  now: number;
}): AppBanner[] {
  const hidden = new Set(input.dismissed);
  const banners: AppBanner[] = [];
  if (input.tradingHalted && !hidden.has("trading-halted")) {
    banners.push({ id: "trading-halted", style: "warning", label: "Warning", message: "Trading paused" });
  }
  if (input.season && !hidden.has(`season:${input.season.id}`)) {
    const message = seasonEndingLabel(input.season.endsAt, input.now);
    if (message) banners.push({ id: `season:${input.season.id}`, style: "info", label: "Info", message });
  }
  const announcement = visibleAnnouncement(input.announcement, input.now);
  if (announcement && !hidden.has(`announcement:${announcement.id}`)) {
    banners.push({
      id: `announcement:${announcement.id}`,
      style: announcement.style,
      label: STYLE_LABEL[announcement.style],
      message: announcement.message,
    });
  }
  return banners;
}

function announcementOf(value: unknown): Announcement | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const id = typeof row.id === "string" && ID.test(row.id) ? row.id : null;
  const message = text(row.message, 160);
  if (!id || !message || !isStyle(row.style)) return null;
  if (row.expires_at === null || row.expires_at === undefined) return { id, message, style: row.style, expiresAt: null };
  const expiresAt = stamp(row.expires_at);
  if (!expiresAt) return null;
  return { id, message, style: row.style, expiresAt };
}

function notificationOf(value: unknown): PlayerNotification | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const id = typeof row.id === "string" && ID.test(row.id) ? row.id : null;
  const userId = typeof row.user_id === "string" && /^[0-9a-f-]{36}$/i.test(row.user_id) ? row.user_id : null;
  const title = text(row.title, 80);
  const body = text(row.body, 240);
  const createdAt = stamp(row.created_at);
  if (!id || !userId || !isKind(row.kind) || !title || !body || !createdAt || typeof row.read !== "boolean") return null;
  const visibleAt = row.visible_at === undefined || row.visible_at === null ? undefined : stamp(row.visible_at);
  if (row.visible_at != null && !visibleAt) return null;
  return { id, userId, kind: row.kind, title, body, createdAt, read: row.read, visibleAt: visibleAt ?? undefined };
}

export function parseNotices(value: unknown, viewerId: string): NoticeFeed | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const serverTime = stamp(row.server_time);
  if (!serverTime || typeof row.trading_halted !== "boolean" || !Array.isArray(row.notifications)) return null;
  if (row.notifications.length > 30) return null;
  const announcement = announcementOf(row.announcement ?? null);
  if (row.announcement != null && !announcement) return null;
  let season: NoticeSeason | null = null;
  if (row.season != null) {
    if (!row.season || typeof row.season !== "object" || Array.isArray(row.season)) return null;
    const seasonRow = row.season as Record<string, unknown>;
    const endsAt = stamp(seasonRow.ends_at);
    if (typeof seasonRow.id !== "string" || !ID.test(seasonRow.id) || !endsAt) return null;
    if (seasonRow.status !== "open" && seasonRow.status !== "closed") return null;
    season = { id: seasonRow.id, endsAt, status: seasonRow.status };
  }
  const now = Date.parse(serverTime);
  const parsed: PlayerNotification[] = [];
  for (const item of row.notifications) {
    const notice = notificationOf(item);
    if (!notice) return null;
    parsed.push(notice);
  }
  return {
    announcement: visibleAnnouncement(announcement, now),
    tradingHalted: row.trading_halted,
    season,
    serverTime,
    notifications: notificationsForViewer(parsed, viewerId, now),
  };
}

function publicNotification(value: unknown): PublicNotification | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if ("user_id" in row || "userId" in row) return null;
  const id = typeof row.id === "string" && ID.test(row.id) ? row.id : null;
  const title = text(row.title, 80);
  const body = text(row.body, 240);
  const createdAt = stamp(row.created_at);
  if (!id || !isKind(row.kind) || !title || !body || !createdAt || typeof row.read !== "boolean") return null;
  return { id, kind: row.kind, title, body, createdAt, read: row.read };
}

// The browser receives rows only after the server has dropped every other player.
export function parsePublicFeed(value: unknown): NoticeFeed | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const serverTime = stamp(row.server_time);
  if (!serverTime || typeof row.trading_halted !== "boolean" || !Array.isArray(row.notifications)) return null;
  if (row.notifications.length > 30) return null;
  const announcement = announcementOf(row.announcement ?? null);
  if (row.announcement != null && !announcement) return null;
  let season: NoticeSeason | null = null;
  if (row.season != null) {
    if (!row.season || typeof row.season !== "object" || Array.isArray(row.season)) return null;
    const seasonRow = row.season as Record<string, unknown>;
    const endsAt = stamp(seasonRow.ends_at);
    if (typeof seasonRow.id !== "string" || !ID.test(seasonRow.id) || !endsAt) return null;
    if (seasonRow.status !== "open" && seasonRow.status !== "closed") return null;
    season = { id: seasonRow.id, endsAt, status: seasonRow.status };
  }
  const notifications: PublicNotification[] = [];
  for (const item of row.notifications) {
    const notice = publicNotification(item);
    if (!notice) return null;
    notifications.push(notice);
  }
  return {
    announcement: visibleAnnouncement(announcement, Date.parse(serverTime)),
    tradingHalted: row.trading_halted,
    season,
    serverTime,
    notifications,
  };
}

export function parseMarkRead(body: Record<string, unknown> | null): { all: true } | { ids: string[] } | null {
  if (!body) return null;
  const keys = Object.keys(body).sort();
  if (keys.length === 1 && keys[0] === "all" && body.all === true) return { all: true };
  if (keys.length !== 1 || keys[0] !== "ids" || !Array.isArray(body.ids)) return null;
  if (body.ids.length < 1 || body.ids.length > 40) return null;
  if (!body.ids.every((id) => typeof id === "string" && ID.test(id))) return null;
  return { ids: body.ids };
}

export function readDismissed(storage: Pick<Storage, "getItem">): string[] {
  try {
    const raw = storage.getItem(DISMISS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && /^[a-z0-9:-]{1,80}$/i.test(item)).slice(0, 40);
  } catch {
    return [];
  }
}

export function writeDismissed(storage: Pick<Storage, "setItem">, ids: readonly string[]) {
  storage.setItem(DISMISS_KEY, JSON.stringify([...ids].slice(-40)));
}
