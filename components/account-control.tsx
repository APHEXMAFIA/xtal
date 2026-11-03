"use client";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { SUPPORT_HREF } from "@/lib/support";
import { useInboxUnread } from "@/lib/inbox";
export function AccountControl({
  preview = false,
  username,
  active = false,
}: {
  preview?: boolean;
  username?: string;
  active?: boolean | "settings" | "friends" | "inbox";
}) {
  const safeUsername =
    username && !username.includes("@") ? username : undefined;
  const [open, setOpen] = useState(false);
  const unread = useInboxUnread();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    <div
      className="account-menu"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="account-control"
        aria-label={unread > 0 && !preview ? `Account menu, ${unread >= 99 ? "99 or more" : unread} unread in Inbox` : "Account menu"}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="account-initial" aria-hidden="true">
          {safeUsername ? (
            safeUsername.slice(0, 2).toUpperCase()
          ) : (
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            >
              <circle cx="12" cy="8" r="4" />
              <path d="M4 21v-2a8 8 0 0 1 16 0v2" />
            </svg>
          )}
        </span>
        {unread > 0 && !preview && <span className="account-unread" aria-hidden="true" />}
        <span className="account-name">{safeUsername || "Account"}</span>
      </button>
      {open && (
        <nav
          className="account-dropdown"
          id={id}
          aria-label="Account navigation"
        >
          <Link
            href={preview ? "/profile?preview=1" : "/profile"}
            aria-label="Open Profile"
            aria-current={active === true ? "page" : undefined}
            onClick={() => setOpen(false)}
          >
            Profile
          </Link>
          <Link
            href={preview ? "/settings?preview=1" : "/settings"}
            aria-label="Open Settings"
            aria-current={active === "settings" ? "page" : undefined}
            onClick={() => setOpen(false)}
          >
            Settings
          </Link>
          <Link href={preview ? "/friends?preview=1" : "/friends"} aria-label="Open Friends" aria-current={active === "friends" ? "page" : undefined} onClick={() => setOpen(false)}>Friends</Link>
          {!preview && (
            <Link href="/inbox" aria-current={active === "inbox" ? "page" : undefined} onClick={() => setOpen(false)}>
              Inbox{unread > 0 && <span className="inbox-count">{unread >= 99 ? "99+" : unread}</span>}
            </Link>
          )}
          <Link href="/rules" onClick={() => setOpen(false)}>Rules</Link>
          <Link href="/privacy" onClick={() => setOpen(false)}>Privacy</Link>
          <a href={SUPPORT_HREF} onClick={() => setOpen(false)}>Support</a>
        </nav>
      )}
    </div>
  );
}
