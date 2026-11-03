"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { formatRank, formatReturn, returnDirection } from "@/lib/profile";
import {
  addFriend,
  addFriendMessages,
  definiteRefusals,
  SocialFault,
  type FriendsSource,
  type PlayerSummary,
} from "@/lib/social";
export function PlayerSummaryDialog({
  player,
  trigger,
  onClose,
  context = "Current season",
  rankLabel = "Season rank",
  preview = false,
  social,
}: {
  player: PlayerSummary;
  trigger: HTMLButtonElement;
  onClose: () => void;
  context?: string;
  rankLabel?: string;
  preview?: boolean;
  // When given, the card offers "Add friend" (live leaderboard). Absent on Friends and in previews.
  social?: FriendsSource;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [adding, setAdding] = useState(false),
    [added, setAdded] = useState(false),
    [status, setStatus] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function add() {
    if (!social || adding) return;
    setAdding(true);
    setStatus("");
    const controller = new AbortController();
    request.current = controller;
    try {
      const outcome = await addFriend(social, player.username, controller.signal);
      if (controller.signal.aborted) return;
      setStatus(addFriendMessages[outcome]);
      setAdded(outcome !== "unavailable" && outcome !== "blocked-by-you");
    } catch (e) {
      if (controller.signal.aborted) return;
      setStatus(
        e instanceof SocialFault && e.kind === "session"
          ? "Your session has ended. Sign in again."
          : e instanceof SocialFault && e.code && definiteRefusals[e.code]
            ? definiteRefusals[e.code]
            : "The request could not be confirmed. Check Friends before trying again.",
      );
    } finally {
      if (!controller.signal.aborted) setAdding(false);
    }
  }
  useEffect(() => {
    const node = dialog.current!,
      overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    node.showModal();
    return () => {
      if (node.open) node.close();
      document.body.style.overflow = overflow;
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);
  return (
    <dialog
      ref={dialog}
      className="player-summary-dialog"
      aria-labelledby="public-profile-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) onClose();
      }}
    >
      <header>
        <h2 id="public-profile-title">Profile</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close profile"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div className="public-player-heading">
        <span className="account-initial" aria-hidden="true">
          {player.username.slice(0, 2).toUpperCase()}
        </span>
        <h3>{player.username}</h3>
      </div>
      <p className="secondary">{context}</p>
      <dl className="public-player-stats">
        <div>
          <dt>{rankLabel}</dt>
          <dd>{formatRank(player.rank)}</dd>
        </div>
        <div>
          <dt>Season return</dt>
          <dd className={returnDirection(player.returnBps)}>
            {formatReturn(player.returnBps)}
          </dd>
        </div>
      </dl>
      <div className="public-player-actions">
        {social && (
          <button
            type="button"
            className="button"
            disabled={adding || added}
            onClick={() => void add()}
          >
            {adding ? "Adding…" : added ? "Added" : "Add friend"}
          </button>
        )}
        <Link
          className="button secondary-button"
          href={`/friends?${preview ? "preview=1&" : ""}username=${encodeURIComponent(player.username)}`}
        >
          Open Friends
        </Link>
      </div>
      <p className="public-player-status" role="status">
        {status}
      </p>
    </dialog>
  );
}
