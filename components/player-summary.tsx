"use client";
import { useEffect, useRef } from "react";
import Link from "next/link";
import { formatRank, formatReturn, returnDirection } from "@/lib/profile";
import type { PlayerSummary } from "@/lib/social";
export function PlayerSummaryDialog({
  player,
  trigger,
  onClose,
  context = "Current season",
  rankLabel = "Season rank",
  preview = false,
}: {
  player: PlayerSummary;
  trigger: HTMLButtonElement;
  onClose: () => void;
  context?: string;
  rankLabel?: string;
  preview?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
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
      <Link
        className="button secondary-button"
        href={`/friends?${preview ? "preview=1&" : ""}username=${encodeURIComponent(player.username)}`}
      >
        Open Friends
      </Link>
    </dialog>
  );
}
