"use client";
// The banner across the top of XTAL and pop-up notices, both posted from the staff panel. Signed-out visitors and
// staff accounts get nothing (the server answers 401). Checked every minute while the tab is visible. Hidden on the
// staff panel, where a player session in the same browser would otherwise show its banner above the controls.
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { setInboxUnread } from "@/lib/inbox";

type Banner = { id: string; message: string; style: "info" | "warning" | "success" };
type Notice = { id: string; title: string; body: string; at: string };
const DISMISSED = "xtal:banner-dismissed";

export function SiteNotices() {
  const staffPage = usePathname()?.startsWith("/operator") ?? false;
  const [banner, setBanner] = useState<Banner | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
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
      const r = await fetch("/api/xtal/notices", { cache: "no-store", credentials: "same-origin" });
      if (r.ok) {
        const n = (await r.json()).notices as { banner: Banner | null; notices: Notice[]; unread?: number };
        setBanner(n.banner);
        setInboxUnread(n.unread);
        setNotices(Array.isArray(n.notices) ? n.notices.slice(0, 3) : []);
      } else if (r.status === 401) {
        setBanner(null);
        setNotices([]);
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
      {banner && banner.id !== dismissed && (
        <div className={`site-banner site-banner-${banner.style}`} role="status">
          <p>{banner.message}</p>
          <button type="button" aria-label="Hide this message" onClick={() => hideBanner(banner.id)}>
            ×
          </button>
        </div>
      )}
      {notices.length > 0 && (
        <div className="site-notices" aria-live="polite">
          {notices.map((n) => (
            <section key={n.id} className="site-notice" role="alertdialog" aria-labelledby={`notice-${n.id}`}>
              <h2 id={`notice-${n.id}`}>{n.title}</h2>
              <p>{n.body}</p>
              <button type="button" className="button" onClick={() => void read(n.id)}>
                Got it
              </button>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
