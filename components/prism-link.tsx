"use client";
// Settings → Linked apps: link or unlink a Prism account. Shown only when the server says linking is
// available for this account (not to suspended or beta accounts). Only the player's own Prism username is
// shown, and only here.
import { useEffect, useState } from "react";

type PrismState = { available: boolean; linked?: boolean; username?: string; active?: boolean };

const RESULTS: Record<string, string> = {
  linked: "Prism linked.",
  cancelled: "Linking was canceled. Nothing changed.",
  prism_already_linked: "That Prism account is already linked to XTAL. Unlink it in Prism Settings first.",
  already_linked_here: "This account is already linked to Prism.",
  expired: "The link request expired. Try again.",
  signed_out: "Sign in to XTAL, then link Prism again.",
  rate_limited: "Too many link attempts. Try again later.",
  unavailable: "Prism linking isn’t available.",
  error: "Prism linking failed. Nothing was linked. Try again.",
};

export function PrismLink() {
  const [state, setState] = useState<PrismState | null>(null);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("prism");
    if (result) {
      setMessage(RESULTS[result] ?? RESULTS.error);
      url.searchParams.delete("prism");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    const controller = new AbortController();
    fetch("/api/xtal/prism", { cache: "no-store", credentials: "same-origin", signal: controller.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => setState(j.prism as PrismState))
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);

  // The server answers where to go next (Prism's Allow page, or a Settings result). Navigating from here,
  // not through a form redirect, keeps the site-wide `form-action 'self'` policy intact.
  async function link() {
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch("/link/prism/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        credentials: "same-origin",
        cache: "no-store",
      });
      const j = r.ok ? await r.json() : null;
      if (!j || typeof j.location !== "string") throw new Error(String(r.status));
      window.location.assign(j.location);
    } catch {
      setMessage(RESULTS.error);
      setBusy(false);
    }
  }

  async function unlink() {
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch("/api/xtal/prism", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "unlink" }),
        credentials: "same-origin",
      });
      if (!r.ok) throw new Error(String(r.status));
      setState((await r.json()).prism as PrismState);
      setMessage("Prism unlinked.");
    } catch {
      setMessage("Unlink could not be confirmed. Refresh and check again.");
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  if (failed)
    return (
      <section className="settings-linked" aria-labelledby="linked-apps-title">
        <h2 id="linked-apps-title">Linked apps</h2>
        <p className="linked-app-status" role="status">Linked apps could not be loaded. Refresh to try again.</p>
      </section>
    );
  if (!state?.available) return null;
  return (
    <section className="settings-linked" aria-labelledby="linked-apps-title">
      <h2 id="linked-apps-title">Linked apps</h2>
      <div className="linked-app">
        <span className="linked-app-mark" aria-hidden="true">P</span>
        <div className="linked-app-text">
          <strong>Prism</strong>
          {state.linked ? (
            <span>
              Linked as <b>@{state.username}</b>
              {state.active === false ? " · not active on Prism right now" : ""}
            </span>
          ) : (
            <span>Link your Prism account. XTAL receives only your Prism username.</span>
          )}
        </div>
        <div className="linked-app-actions">
          {!state.linked ? (
            <button type="button" className="button prism-button" disabled={busy} onClick={() => void link()}>
              {busy ? "Opening Prism…" : "Link Prism"}
            </button>
          ) : confirming ? (
            <>
              <button type="button" className="button" disabled={busy} onClick={() => void unlink()}>
                {busy ? "Unlinking…" : "Unlink Prism"}
              </button>
              <button type="button" className="button secondary-button" disabled={busy} onClick={() => setConfirming(false)}>
                Keep link
              </button>
            </>
          ) : (
            <button type="button" className="button secondary-button" onClick={() => setConfirming(true)}>
              Unlink…
            </button>
          )}
        </div>
      </div>
      <p className="linked-app-status" role="status">{message}</p>
    </section>
  );
}
