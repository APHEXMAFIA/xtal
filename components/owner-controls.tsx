"use client";
// The owner's controls in Settings (GET/POST /api/xtal/owner): pause switch, banner, pop-ups. Renders nothing for any
// other account: the server answers {owner: false} and the database refuses every action for everyone but the owner.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export function OwnerPausedStrip({ closed }: { closed: boolean }) {
  return (
    <div
      role="status"
      className="owner-strip"
      style={{ paddingBlock: 8, paddingInline: 16, background: "#111", color: "#fff", fontSize: "0.875rem", textAlign: "center" }}
    >
      {closed ? "XTAL is closed for school hours for everyone but you." : "XTAL is paused for everyone but you."}{" "}
      <Link href="/settings" style={{ color: "#fff", textDecoration: "underline" }}>
        Pause switch in Settings
      </Link>
    </div>
  );
}

const ERRORS: Record<string, string> = {
  INVARIANTS_FAILED: "Not resumed: the money checks found a problem. XTAL stays paused.",
  RATE_LIMITED: "Too many actions in a minute. Wait a moment and try again.",
  SESSION_EXPIRED: "Your session ended. Sign in again.",
  NO_SUCH_PLAYER: "No active player has that username.",
  INVALID_REQUEST: "Check the fields and try again.",
};

type Banner = { message: string; style: string } | null;

async function post(body: Record<string, unknown>): Promise<{ ok: boolean; data: any; error: string }> {
  try {
    const r = await fetch("/api/xtal/owner", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => null);
    if (r.ok) return { ok: true, data: d, error: "" };
    return { ok: false, data: d, error: ERRORS[d?.error?.code] ?? "That didn't go through. Try again." };
  } catch {
    return { ok: false, data: null, error: "That didn't go through. Try again." };
  }
}

export function OwnerControls() {
  const [state, setState] = useState<{ paused: boolean; banner: Banner } | null>(null);
  useEffect(() => {
    let stopped = false;
    fetch("/api/xtal/owner", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!stopped && d?.owner === true) setState({ paused: d.paused === true, banner: d.banner ?? null });
      })
      .catch(() => {});
    return () => { stopped = true; };
  }, []);
  if (!state) return null;
  return (
    <>
      <PauseSection paused={state.paused} onChange={(paused) => setState({ ...state, paused })} />
      <BannerSection banner={state.banner} onChange={(banner) => setState({ ...state, banner })} />
      <NotifySection />
    </>
  );
}

function PauseSection({ paused, onChange }: { paused: boolean; onChange: (paused: boolean) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  async function apply(next: boolean) {
    setPending(true);
    setError("");
    const r = await post({ action: "pause", paused: next });
    setPending(false);
    if (r.ok && typeof r.data?.paused === "boolean") {
      onChange(r.data.paused);
      setConfirming(false);
      router.refresh();
    } else setError(r.error);
  }
  return (
    <section className="settings-section" aria-labelledby="owner-pause-title">
      <h2 id="owner-pause-title">Pause XTAL</h2>
      <p className="settings-hint">
        Only your account sees this.{" "}
        {paused
          ? "XTAL is paused: players see “XTAL is paused”, nobody can trade, prices stand still and no new AI posts are written. You can still use the site."
          : "XTAL is open. Pausing stops trading, price moves and new AI posts, and shows players “XTAL is paused” until you resume."}
      </p>
      {confirming ? (
        <div className="settings-confirm-actions">
          <button type="button" className="button secondary-button" disabled={pending} onClick={() => setConfirming(false)}>
            Cancel
          </button>
          <button type="button" className="button" disabled={pending} onClick={() => void apply(!paused)}>
            {pending ? "Working…" : paused ? "Yes, resume XTAL" : "Yes, pause XTAL"}
          </button>
        </div>
      ) : (
        <button type="button" className="button" onClick={() => { setError(""); setConfirming(true); }}>
          {paused ? "Resume XTAL" : "Pause XTAL"}
        </button>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
    </section>
  );
}

function BannerSection({ banner, onChange }: { banner: Banner; onChange: (banner: Banner) => void }) {
  const [message, setMessage] = useState("");
  const [style, setStyle] = useState("info");
  const [hours, setHours] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const router = useRouter();
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true); setError(""); setDone("");
    const r = await post({ action: "banner", message: message.trim(), style, hours: hours === "" ? null : Number(hours) });
    setPending(false);
    if (r.ok) { onChange(r.data?.banner ?? null); setMessage(""); setDone("Banner posted."); router.refresh(); }
    else setError(r.error);
  }
  async function clear() {
    setPending(true); setError(""); setDone("");
    const r = await post({ action: "clear_banner" });
    setPending(false);
    if (r.ok) { onChange(null); setDone("Banner cleared."); router.refresh(); }
    else setError(r.error);
  }
  return (
    <section className="settings-section" aria-labelledby="owner-banner-title">
      <h2 id="owner-banner-title">Banner</h2>
      <p className="settings-hint">
        {banner ? <>Showing to everyone now: “{banner.message}”</> : "No banner is showing."} Players see it as from XTAL.
      </p>
      <form className="owner-form" onSubmit={submit}>
        <label>
          New banner (replaces the current one)
          <textarea value={message} maxLength={200} rows={2} required onChange={(e) => setMessage(e.target.value)} />
        </label>
        <label>
          Style
          <select value={style} onChange={(e) => setStyle(e.target.value)}>
            <option value="info">Info</option>
            <option value="warning">Warning</option>
            <option value="success">Success</option>
          </select>
        </label>
        <label>
          Hide after (hours, empty = until cleared)
          <input type="number" min={1} max={168} inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} />
        </label>
        <div className="settings-confirm-actions">
          <button className="button" disabled={pending || message.trim() === ""}>Post banner</button>
          <button type="button" className="button secondary-button" disabled={pending || !banner} onClick={() => void clear()}>
            Clear banner
          </button>
        </div>
      </form>
      {error && <p className="field-error" role="alert">{error}</p>}
      {done && <p className="settings-hint" role="status">{done}</p>}
    </section>
  );
}

function NotifySection() {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [to, setTo] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  async function send() {
    setPending(true); setError(""); setDone("");
    const r = await post({ action: "notify", title: title.trim(), body: body.trim(), to: to.trim() || null });
    setPending(false);
    setConfirming(false);
    if (r.ok) { setTitle(""); setBody(""); setTo(""); setDone(`Sent to ${r.data?.to ?? "everyone"}.`); }
    else setError(r.error);
  }
  const ready = title.trim() !== "" && body.trim() !== "";
  return (
    <section className="settings-section" aria-labelledby="owner-notify-title">
      <h2 id="owner-notify-title">Send a notification</h2>
      <p className="settings-hint">A pop-up players see on their next visit (within a minute if they're on). Shown as from XTAL.</p>
      <form className="owner-form" onSubmit={(e) => { e.preventDefault(); if (ready) setConfirming(true); }}>
        <label>
          Title
          <input value={title} maxLength={80} required onChange={(e) => { setTitle(e.target.value); setConfirming(false); }} />
        </label>
        <label>
          Message
          <textarea value={body} maxLength={280} rows={3} required onChange={(e) => { setBody(e.target.value); setConfirming(false); }} />
        </label>
        <label>
          To one player (username, empty = everyone)
          <input value={to} maxLength={20} autoCapitalize="none" autoCorrect="off" spellCheck={false}
            onChange={(e) => { setTo(e.target.value); setConfirming(false); }} />
        </label>
        {confirming ? (
          <div className="settings-confirm-actions">
            <button type="button" className="button secondary-button" disabled={pending} onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button type="button" className="button" disabled={pending} onClick={() => void send()}>
              {pending ? "Sending…" : `Yes, send to ${to.trim() || "everyone"}`}
            </button>
          </div>
        ) : (
          <button className="button" disabled={!ready}>Send</button>
        )}
      </form>
      {error && <p className="field-error" role="alert">{error}</p>}
      {done && <p className="settings-hint" role="status">{done}</p>}
    </section>
  );
}
