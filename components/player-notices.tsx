"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Icon } from "./icons";
import {
  NOTICE_POLL_MS,
  parsePublicFeed,
  readDismissed,
  visibleBanners,
  writeDismissed,
  type AppBanner,
  type NoticeFeed,
  type PublicNotification,
} from "@/lib/notices";

export type MarketNotices = {
  tradingHalted: boolean;
  season: { id: string; endsAt: string } | null;
};

export function NoticeBanners({
  banners,
  onDismiss,
}: {
  banners: readonly AppBanner[];
  onDismiss: (id: string) => void;
}) {
  if (!banners.length) return null;
  return (
    <div className="app-banners" aria-label="Announcements">
      {banners.map((banner) => (
        <div key={banner.id} className={`app-banner ${banner.style}`} role="status">
          <p>
            <span className="app-banner-label">{banner.label}</span>
            {banner.message}
          </p>
          <button
            type="button"
            className="icon-button"
            aria-label={`Dismiss ${banner.message}`}
            onClick={() => onDismiss(banner.id)}
          >
            <Icon name="close" />
          </button>
        </div>
      ))}
    </div>
  );
}

export function NoticeBell({
  notifications,
  open,
  busy,
  notice,
  onToggle,
  onMark,
}: {
  notifications: readonly PublicNotification[];
  open: boolean;
  busy: boolean;
  notice: string;
  onToggle: (open: boolean) => void;
  onMark: (ids: string[] | "all") => void;
}) {
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const unread = notifications.filter((item) => !item.read);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onToggle(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onToggle(false);
        button.current?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", key);
    };
  }, [open, onToggle]);
  return (
    <div className="notice-bell" ref={root}>
      <button
        ref={button}
        type="button"
        className="icon-button"
        aria-label={unread.length ? `Notifications, ${unread.length} unread` : "Notifications"}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => onToggle(!open)}
      >
        <Icon name="bell" />
        {unread.length ? <span className="notice-count">{unread.length > 99 ? "99+" : unread.length}</span> : null}
      </button>
      {open ? (
        <div className="notice-panel" id={panelId} role="region" aria-label="Your notifications">
          <div className="notice-panel-head">
            <strong>Notifications</strong>
            <button type="button" disabled={busy || unread.length === 0} onClick={() => onMark("all")}>
              Mark as read
            </button>
          </div>
          {notice ? <p role="status">{notice}</p> : null}
          {notifications.length ? (
            <ul>
              {notifications.map((item) => (
                <li key={item.id} className={item.read ? "read" : "unread"}>
                  <p>
                    <span className="notice-state">{item.read ? "Read" : "Unread"}</span>
                    <strong>{item.title}</strong>
                  </p>
                  <p>{item.body}</p>
                  <time dateTime={item.createdAt}>{item.createdAt.slice(0, 16).replace("T", " ")}</time>
                  {item.read ? null : (
                    <button type="button" disabled={busy} onClick={() => onMark([item.id])}>
                      Mark read
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>No notifications.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function usePlayerNotices({ enabled, market }: { enabled: boolean; market?: MarketNotices | null }) {
  const [feed, setFeed] = useState<NoticeFeed | null>(null);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [now, setNow] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const onToggle = useCallback((next: boolean) => setOpen(next), []);
  useEffect(() => {
    setDismissed(readDismissed(window.localStorage));
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let running = false;
    let timer = 0;
    const controller = new AbortController();
    const load = async () => {
      if (stopped || running || document.hidden) return;
      running = true;
      try {
        const response = await fetch("/api/xtal/notices", {
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok || !body || typeof body !== "object") return;
        const parsed = parsePublicFeed((body as { notices?: unknown }).notices);
        if (!stopped && parsed) setFeed(parsed);
      } catch {
        // Keep the last successful feed. The next poll tries again.
      } finally {
        running = false;
      }
    };
    const schedule = () => {
      timer = window.setTimeout(() => {
        void load().finally(() => {
          if (!stopped) schedule();
        });
      }, NOTICE_POLL_MS);
    };
    const visible = () => {
      if (!document.hidden) void load();
    };
    void load().finally(() => {
      if (!stopped) schedule();
    });
    document.addEventListener("visibilitychange", visible);
    return () => {
      stopped = true;
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [enabled]);
  function dismiss(id: string) {
    setDismissed((current) => {
      if (current.includes(id)) return current;
      const next = [...current, id];
      try {
        writeDismissed(window.localStorage, next);
      } catch {
        // The banner stays dismissed until this page is closed.
      }
      return next;
    });
  }
  async function mark(ids: string[] | "all") {
    if (!enabled || busy) return;
    const previous = feed;
    setBusy(true);
    setNotice("");
    setFeed((current) => current && {
      ...current,
      notifications: current.notifications.map((item) =>
        ids === "all" || ids.includes(item.id) ? { ...item, read: true } : item),
    });
    try {
      const response = await fetch("/api/xtal/notices", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ids === "all" ? { all: true } : { ids }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        setFeed(previous);
        setNotice("Could not update notifications.");
      }
    } catch {
      setFeed(previous);
      setNotice("Could not update notifications.");
    } finally {
      setBusy(false);
    }
  }
  const tradingHalted = market ? market.tradingHalted : Boolean(feed?.tradingHalted);
  const season = market ? market.season : feed?.season && feed.season.status === "open" ? { id: feed.season.id, endsAt: feed.season.endsAt } : null;
  const banners = now === null ? [] : visibleBanners({
    announcement: feed?.announcement ?? null,
    tradingHalted,
    season,
    dismissed,
    now,
  });
  return {
    bell: (
      <NoticeBell
        notifications={feed?.notifications ?? []}
        open={open}
        busy={busy}
        notice={notice}
        onToggle={onToggle}
        onMark={(ids) => void mark(ids)}
      />
    ),
    banners: <NoticeBanners banners={banners} onDismiss={dismiss} />,
  };
}
