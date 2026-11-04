"use client";
// The owner's pause switch (GET/POST /api/xtal/owner). Renders nothing for any other account: the server answers
// {owner: false} and the database refuses the switch for everyone but the owner's account.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export function OwnerPausedStrip({ closed }: { closed: boolean }) {
  return (
    <div
      role="status"
      style={{ padding: "8px 16px", background: "#111", color: "#fff", fontSize: "0.875rem", textAlign: "center" }}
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
  RATE_LIMITED: "Too many switches in a minute. Wait a moment and try again.",
  SESSION_EXPIRED: "Your session ended. Sign in again.",
};

export function OwnerControls() {
  const [paused, setPaused] = useState<boolean | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  useEffect(() => {
    let stopped = false;
    fetch("/api/xtal/owner", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!stopped && d?.owner === true) setPaused(d.paused === true); })
      .catch(() => {});
    return () => { stopped = true; };
  }, []);
  if (paused === null) return null;
  async function apply(next: boolean) {
    setPending(true);
    setError("");
    try {
      const r = await fetch("/api/xtal/owner", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paused: next }),
      });
      const d = await r.json().catch(() => null);
      if (r.ok && typeof d?.paused === "boolean") {
        setPaused(d.paused);
        setConfirming(false);
        router.refresh();
      } else {
        setError(ERRORS[d?.error?.code] ?? "That didn't go through. Try again.");
      }
    } catch {
      setError("That didn't go through. Try again.");
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="settings-section" aria-labelledby="owner-title">
      <h2 id="owner-title">Pause XTAL</h2>
      <p className="settings-hint">
        Only your account sees this.{" "}
        {paused
          ? "XTAL is paused: players see “XTAL is paused” and nobody can trade. You can still use the site."
          : "XTAL is open. Pausing stops all trading and shows players “XTAL is paused” until you resume."}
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
