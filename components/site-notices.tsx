"use client";
// The banner across the top of XTAL and pop-up notices, both posted from the staff panel. Signed-out visitors and
// staff accounts get nothing (the server answers 401). Checked every minute while the tab is visible. Hidden on the
// staff panel, where a player session in the same browser would otherwise show its banner above the controls.
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { readMarketEvent, type MarketEvent } from "@/lib/market-event";
import { setInboxUnread } from "@/lib/inbox";

type Banner = {
  id: string;
  message: string;
  style: "info" | "warning" | "success";
};
type Notice = { id: string; title: string; body: string; at: string };
const DISMISSED = "xtal:banner-dismissed";

export function SiteNotices() {
  const staffPage = usePathname()?.startsWith("/operator") ?? false;
  const [banner, setBanner] = useState<Banner | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [marketEvent, setMarketEvent] = useState<MarketEvent | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // One check at a time, and none scheduled after unmount: otherwise a tab coming back into view during a check
  // would start a second one-minute loop.
  const busy = useRef(false);
  const stopped = useRef(false);

  const check = useCallback(async () => {
    clearTimeout(timer.current);
    if (document.hidden || busy.current) return;
    busy.current = true;
    try {
      const r = await fetch("/api/xtal/notices", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (r.ok) {
        const n = (await r.json()).notices as {
          banner: Banner | null;
          notices: Notice[];
          marketEvent?: unknown;
          unread?: number;
        };
        setBanner(n.banner);
        const event = readMarketEvent(n.marketEvent);
        setMarketEvent(event);
        setNotices(
          Array.isArray(n.notices)
            ? n.notices
                .filter(
                  (notice) =>
                    !event || notice.title !== "One-time LOSI market event",
                )
                .slice(0, 3)
            : [],
        );
        setInboxUnread(n.unread);
      } else if (r.status === 401) {
        setBanner(null);
        setNotices([]);
        setMarketEvent(null);
        setInboxUnread(0);
      }
    } catch {
      // keep what is shown; try again next time
    } finally {
      busy.current = false;
    }
    clearTimeout(timer.current);
    if (!stopped.current) timer.current = setTimeout(check, 60_000);
  }, []);

  useEffect(() => {
    if (!marketEvent) return;
    const expiry = setTimeout(
      () => setMarketEvent(null),
      Math.max(0, Date.parse(marketEvent.endsAt) - Date.now()),
    );
    return () => clearTimeout(expiry);
  }, [marketEvent]);

  useEffect(() => {
    if (staffPage) return;
    stopped.current = false;
    try {
      setDismissed(localStorage.getItem(DISMISSED));
    } catch {}
    void check();
    const visible = () => {
      if (!document.hidden) void check();
    };
    document.addEventListener("visibilitychange", visible);
    // A confirmed trade adds an inbox receipt: refresh the unread count now rather than within the minute.
    const changed = () => void check();
    window.addEventListener("xtal:inbox", changed);
    return () => {
      window.removeEventListener("xtal:inbox", changed);
      stopped.current = true;
      clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [check, staffPage]);

  async function read(id: string) {
    setNotices((list) => list.filter((n) => n.id !== id));
    try {
      await fetch("/api/xtal/notices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ ids: [id] }),
      });
    } catch {}
  }
  function hideBanner(id: string) {
    setDismissed(id);
    try {
      localStorage.setItem(DISMISSED, id);
    } catch {}
  }

  if (staffPage) return null;
  return (
    <>
      {marketEvent && (
        <div
          className="site-banner site-banner-warning market-event-notice"
          role="status"
        >
          <p>
            <strong>One-time LOSI market event.</strong> Administrator-directed
            adjustment toward 50 XT over 15 minutes. Ends at{" "}
            {new Date(marketEvent.endsAt).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit",
            })}
            . Trades and safety limits can affect the outcome. Other coin pools
            can be affected.
          </p>
        </div>
      )}
      {banner && banner.id !== dismissed && (
        <div
          className={`site-banner site-banner-${banner.style}`}
          role="status"
        >
          <p>{banner.message}</p>
          <button
            type="button"
            aria-label="Hide this message"
            onClick={() => hideBanner(banner.id)}
          >
            ×
          </button>
        </div>
      )}
      {notices.length > 0 && (
        <div className="site-notices" aria-live="polite">
          {notices.map((n) => (
            <section
              key={n.id}
              className="site-notice"
              role="alertdialog"
              aria-labelledby={`notice-${n.id}`}
            >
              <h2 id={`notice-${n.id}`}>{n.title}</h2>
              <p>{n.body}</p>
              <button
                type="button"
                className="button"
                onClick={() => void read(n.id)}
              >
                Got it
              </button>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
