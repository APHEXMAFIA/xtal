"use client";
// Inbox: trade receipts, friend events and season results from the last 30 days, newest first. Opening it marks
// everything shown as read; this visit still highlights what was new. Nothing here pops up anywhere else.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Brand } from "./brand";
import { AccountControl } from "./account-control";
import { handleSession } from "@/lib/wire-api";
import { inboxApi, inboxText, setInboxUnread, type InboxItem } from "@/lib/inbox";

function when(at: string, now: number) {
  const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  if (s < 60) return "Just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function InboxPage({ username }: { username: string }) {
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const marked = useRef(false);

  const load = useCallback(async (before: string | null, signal?: AbortSignal) => {
    setPending(true);
    setError("");
    try {
      const box = await inboxApi.read(before, signal);
      if (signal?.aborted) return;
      setItems((old) => (before && old ? [...old, ...box.items] : box.items));
      setMore(box.items.length === 30);
      setNow(Date.now());
      // First page: mark everything up to the newest item as read (this view keeps showing what was new).
      if (!before && !marked.current && box.items.some((i) => i.unread)) {
        marked.current = true;
        setInboxUnread(await inboxApi.markRead(box.items[0].at).catch(() => box.unread));
      } else if (!before) setInboxUnread(box.unread);
    } catch (e) {
      if (signal?.aborted || handleSession(e, "/inbox")) return;
      setError("Your inbox couldn't be loaded. Try again.");
    } finally {
      if (!signal?.aborted) setPending(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(null, controller.signal);
    return () => controller.abort();
  }, [load]);

  return (
    <div className="profile-page inbox-page">
      <a className="skip-link" href="#inbox-main">
        Skip to content
      </a>
      <header className="profile-topbar">
        <Brand />
        <div className="topbar-end">
          <AccountControl username={username} active="inbox" />
        </div>
      </header>
      <main className="profile-main inbox-main" id="inbox-main">
        <Link className="profile-back" href="/">
          ← Back to Market
        </Link>
        <h1>Inbox</h1>
        {items === null ? (
          error ? (
            <section className="empty-state">
              <p role="alert">{error}</p>
              <button className="button" disabled={pending} onClick={() => void load(null)}>
                Retry
              </button>
            </section>
          ) : (
            <p role="status">Loading your inbox…</p>
          )
        ) : items.length === 0 ? (
          <section className="empty-state">
            <h2>Nothing yet</h2>
            <p>Your trade receipts, friend requests and season results will show up here.</p>
          </section>
        ) : (
          <>
            <ul className="inbox-list">
              {items.map((item) => {
                const { text, detail, href } = inboxText(item);
                const body = (
                  <>
                    <span className="inbox-dot" aria-hidden="true" />
                    <span className="inbox-text">
                      <strong>
                        {item.unread && <span className="sr-only">New: </span>}
                        {text}
                      </strong>
                      <span>{detail}</span>
                    </span>
                    <time dateTime={item.at}>{when(item.at, now)}</time>
                  </>
                );
                return (
                  <li key={item.id} className={item.unread ? "inbox-item unread" : "inbox-item"}>
                    {href ? <Link href={href}>{body}</Link> : <div>{body}</div>}
                  </li>
                );
              })}
            </ul>
            {error && <p role="alert">{error}</p>}
            {more && (
              <button
                className="button secondary-button inbox-more"
                disabled={pending}
                onClick={() => void load(items.at(-1)!.at)}
              >
                {pending ? "Loading…" : "Show older"}
              </button>
            )}
            <p className="context-note">The last 30 days.</p>
          </>
        )}
      </main>
    </div>
  );
}
