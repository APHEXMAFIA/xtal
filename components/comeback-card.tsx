"use client";
// Comeback cash at the top of Portfolio. Asks the server only while the net worth this tab already has is below the
// floor (or missing), and shows nothing unless a top-up is available or today's has been used. The claim does not
// move the market version, so a poll would not report the new cash: it reloads this tab's snapshot instead.
import { useEffect, useId, useState } from "react";
import { useLiveMarket } from "./live-session";
import {
  COMEBACK_FLOOR,
  comebackApi,
  comebackText,
  comebackView,
  shouldCheckComeback,
  type ComebackClaim,
  type ComebackStatus,
  type ComebackView,
} from "@/lib/comeback";
import { handleSession, WireError } from "@/lib/wire-api";

export function ComebackPanel({
  view,
  pending = false,
  error = "",
  onClaim,
}: {
  view: ComebackView;
  pending?: boolean;
  error?: string;
  onClaim?: () => void;
}) {
  const titleId = useId();
  const text = comebackText(view);
  return (
    <section className="comeback-card" aria-labelledby={titleId}>
      <h2 id={titleId}>{text.title}</h2>
      {view.kind === "eligible" && <p>{text.body}</p>}
      {/* Always present, so the result of a claim is announced when it replaces the offer. */}
      <p className="comeback-result" role="status">
        {view.kind === "eligible" ? "" : text.body}
      </p>
      {view.kind === "eligible" && (
        <button
          type="button"
          className="button"
          disabled={pending}
          onClick={onClaim}
        >
          {"button" in text ? text.button : null}
        </button>
      )}
      {error && view.kind === "eligible" && (
        <p className="comeback-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function ComebackCard() {
  const session = useLiveMarket();
  const snapshot = session?.data.snapshot;
  const seasonId = snapshot?.season?.id ?? "";
  // The status stays on screen while it is read again (a new day, or after a failed claim).
  const [fetched, setFetched] = useState<{ season: string; round: number; status: ComebackStatus } | null>(null);
  const [round, setRound] = useState(0);
  const [added, setAdded] = useState<ComebackClaim | null>(null);
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const status = fetched?.season === seasonId ? fetched.status : null;
  const below =
    !!snapshot &&
    !session?.reviewOnly &&
    shouldCheckComeback(snapshot.player, snapshot.season?.status, status?.floor ?? COMEBACK_FLOOR);
  const wanted = below && !added && (fetched?.season !== seasonId || fetched.round !== round);

  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    comebackApi.status(controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setFetched({ season: seasonId, round, status: next });
      },
      (e) => {
        // Nothing is shown on failure; the next round or visit asks again.
        if (!controller.signal.aborted) handleSession(e);
      },
    );
    return () => controller.abort();
  }, [wanted, seasonId, round]);

  // After midnight Pacific a new top-up may be available. At least a minute apart, in case this clock is wrong.
  const nextAt = status?.enabled ? status.nextAt : null;
  useEffect(() => {
    if (!nextAt) return;
    const delay = Math.min(2_000_000_000, Math.max(60_000, Date.parse(nextAt) - Date.now() + 2000));
    const timer = setTimeout(() => setRound((n) => n + 1), delay);
    return () => clearTimeout(timer);
  }, [nextAt]);

  if (!session || !snapshot) return null;
  const view = added || below ? comebackView(status, snapshot.player.net_worth, added) : null;
  if (!view) return null;

  async function claim() {
    if (pending || !session) return;
    setPending(true);
    setError("");
    try {
      const result = await comebackApi.claim();
      setAdded(result);
      await session.refresh({ snapshot: true }).catch(() => {});
    } catch (e) {
      if (handleSession(e)) return;
      setError(e instanceof WireError ? e.message : "XTAL is unavailable. Please try again.");
      // Read the status again: the top-up may have been used in another tab, or the total moved above the floor.
      setRound((n) => n + 1);
      // No answer at all: the claim may still have gone through, so reload the balances as well.
      if (!(e instanceof WireError) || e.code === "UNAVAILABLE")
        void session.refresh({ snapshot: true }).catch(() => {});
    } finally {
      setPending(false);
    }
  }

  return <ComebackPanel view={view} pending={pending} error={error} onClaim={() => void claim()} />;
}
