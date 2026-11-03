"use client";
// Friends: one quick-add box, then the people who matter (requests waiting for you, your friends). Sent
// requests and blocked players sit behind one toggle. Every change waits for the server's answer.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Brand } from "./brand";
import { AccountControl } from "./account-control";
import { PlayerSummaryDialog } from "./player-summary";
import { formatRank, formatReturn, returnDirection } from "@/lib/profile";
import {
  addFriend,
  exactUsername,
  friendActionMessage,
  SocialFault,
  definiteRefusals,
  usernameFromInput,
  unavailableFriendsSource,
  validateFriends,
  type AddFriendOutcome,
  type FriendAction,
  type FriendsOverview,
  type FriendsSource,
  type SocialPlayer,
} from "@/lib/social";

const added = (outcome: AddFriendOutcome, name: string): string =>
  ({
    sent: `Request sent to @${name}.`,
    friends: `You and @${name} are now friends.`,
    "already-friends": `You and @${name} are already friends.`,
    "already-sent": `You already asked @${name}. Waiting for them to accept.`,
    "blocked-by-you": `You blocked @${name}. Unblock them below first.`,
    unavailable: `No player called @${name} can be added. Check the spelling.`,
  })[outcome];

export function FriendsPage({
  username,
  preview = false,
  source = unavailableFriendsSource,
  initialUsername = "",
}: {
  username: string;
  preview?: boolean;
  source?: FriendsSource;
  initialUsername?: string;
}) {
  const [data, setData] = useState<FriendsOverview | null>(null),
    [fault, setFault] = useState(""),
    [message, setMessage] = useState("");
  const [query, setQuery] = useState(() => usernameFromInput(initialUsername)),
    [busy, setBusy] = useState(false),
    [mustRefresh, setMustRefresh] = useState(false),
    [confirming, setConfirming] = useState(""),
    [menu, setMenu] = useState(""),
    [showMore, setShowMore] = useState(false);
  const [selected, setSelected] = useState<{
    player: SocialPlayer;
    trigger: HTMLButtonElement;
  } | null>(null);
  const lock = useRef(false),
    mounted = useRef(true),
    input = useRef<HTMLInputElement>(null),
    readRequest = useRef<AbortController | null>(null),
    actionRequest = useRef<AbortController | null>(null);
  const unavailable = fault === "unavailable",
    expired = fault === "session";

  const load = useCallback(async () => {
    readRequest.current?.abort();
    const request = new AbortController();
    readRequest.current = request;
    try {
      const result = validateFriends(await source.read(request.signal));
      if (!request.signal.aborted && mounted.current) {
        setData(result);
        setFault("");
        setMustRefresh(false);
      }
    } catch (e) {
      if (!request.signal.aborted && mounted.current)
        setFault(e instanceof SocialFault ? e.kind : "request");
    }
  }, [source]);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
      readRequest.current?.abort();
      actionRequest.current?.abort();
    };
  }, [load]);
  // Opened from a player card: the name is ready in the box; one tap on Add sends the request.
  useEffect(() => {
    if (data && initialUsername) input.current?.focus();
  }, [data, initialUsername]);

  // Shared failure handling: session ends, definite refusals (nothing changed), unknown outcomes.
  function failed(e: unknown) {
    if (e instanceof SocialFault && e.kind === "session") setFault("session");
    else if (e instanceof SocialFault && e.kind === "unavailable" && e.code) setFault("unavailable");
    else if (e instanceof SocialFault && e.code && definiteRefusals[e.code]) {
      setMessage(definiteRefusals[e.code]);
      void load();
    } else if (e instanceof SocialFault && e.kind === "rate-limit") {
      setMessage(definiteRefusals.RATE_LIMITED);
    } else {
      setMustRefresh(true);
      setMessage("The change could not be confirmed. Refresh the list before trying again.");
    }
  }

  async function quickAdd(event: React.FormEvent) {
    event.preventDefault();
    if (lock.current || mustRefresh) return;
    const name = usernameFromInput(query);
    if (!exactUsername(name)) {
      setMessage("Type a username: 3–20 letters, numbers or underscores.");
      return;
    }
    if (name === username.toLowerCase()) {
      setMessage("That’s you. Type a friend’s username.");
      return;
    }
    lock.current = true;
    setBusy(true);
    setMessage("");
    const controller = new AbortController();
    actionRequest.current = controller;
    try {
      const outcome = await addFriend(source, name, controller.signal);
      if (controller.signal.aborted || !mounted.current) return;
      setMessage(added(outcome, name));
      if (outcome !== "unavailable") setQuery("");
      await load();
    } catch (e) {
      if (!controller.signal.aborted && mounted.current) failed(e);
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function act(kind: FriendAction["kind"], p: SocialPlayer, requestId?: string) {
    if (lock.current || mustRefresh) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    setMenu("");
    const controller = new AbortController();
    actionRequest.current = controller;
    try {
      const result = validateFriends(
        await source.act(
          { kind, targetId: p.id, requestId, idempotencyKey: crypto.randomUUID() },
          controller.signal,
        ),
      );
      if (!controller.signal.aborted && mounted.current) {
        setData(result);
        setMessage(friendActionMessage(kind, p.id, result));
      }
    } catch (e) {
      if (!controller.signal.aborted && mounted.current) failed(e);
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const disabled = busy || mustRefresh;
  // Remove and Block take a second tap, so one slip can't end a friendship.
  function action(label: string, kind: FriendAction["kind"], p: SocialPlayer, requestId?: string, primary = false) {
    const careful = kind === "remove" || kind === "block";
    const armed = careful && confirming === `${kind}:${p.id}`;
    return (
      <button
        type="button"
        disabled={disabled}
        className={armed ? "friend-confirm" : primary ? "friend-primary" : undefined}
        aria-label={armed ? `Confirm: ${label.toLowerCase()} ${p.username}` : `${label} ${p.username}`}
        onClick={() => {
          if (careful && !armed) {
            setConfirming(`${kind}:${p.id}`);
            return;
          }
          setConfirming("");
          void act(kind, p, requestId);
        }}
      >
        {armed ? `Confirm ${label.toLowerCase()}` : label}
      </button>
    );
  }
  function row(p: SocialPlayer, actions: React.ReactNode) {
    return (
      <li key={p.id} className="friend-row">
        <span className="account-initial" aria-hidden="true">
          {p.username.slice(0, 2).toUpperCase()}
        </span>
        <div className="friend-person">
          <button
            type="button"
            className="player-name-button"
            onClick={(e) => setSelected({ player: p, trigger: e.currentTarget })}
          >
            {p.username}
          </button>
          <span>
            {formatRank(p.rank)}{" "}
            <span className={returnDirection(p.returnBps)}>{formatReturn(p.returnBps)}</span>
          </span>
        </div>
        <div className="friend-actions">{actions}</div>
      </li>
    );
  }
  // A friend's less common actions stay behind "More" until asked for.
  function friendMenu(p: SocialPlayer) {
    const open = menu === p.id;
    return open ? (
      <>
        {action("Remove", "remove", p)}
        {action("Block", "block", p)}
        <button type="button" onClick={() => { setMenu(""); setConfirming(""); }}>
          Done
        </button>
      </>
    ) : (
      <button
        type="button"
        disabled={disabled}
        aria-label={`More options for ${p.username}`}
        aria-expanded={false}
        onClick={() => { setMenu(p.id); setConfirming(""); }}
      >
        More
      </button>
    );
  }

  return (
    <div className="profile-page friends-page">
      <a className="skip-link" href="#friends-main">
        Skip to content
      </a>
      <header className="profile-topbar">
        <Brand preview={preview} />
        <div className="topbar-end">
          <AccountControl username={username} preview={preview} active="friends" />
          {preview && <span className="demo-indicator">Demo</span>}
        </div>
      </header>
      <main className="profile-main friends-main" id="friends-main">
        <Link className="profile-back" href={preview ? "/?preview=1&review=1" : "/"}>
          ← Back to Market
        </Link>
        <h1>Friends</h1>
        {preview && (
          <p className="profile-demo-note">Demo players and simulated requests. No live friendships are changed.</p>
        )}
        {unavailable ? (
          <section className="profile-state">
            <h2>Friends isn’t available yet</h2>
            <p>Friend requests and player search will appear here when they are ready.</p>
          </section>
        ) : expired ? (
          <section className="profile-state">
            <h2>Sign in to see Friends</h2>
            <p>Your session has ended.</p>
            <Link className="button" href="/sign-in?next=/friends">
              Sign in
            </Link>
          </section>
        ) : (
          <>
            <form className="friend-add" onSubmit={quickAdd}>
              <label htmlFor="friend-username">Add a friend</label>
              <div>
                <input
                  ref={input}
                  id="friend-username"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={24}
                  placeholder="Their username"
                  value={query}
                  disabled={!data || busy}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <button className="button" disabled={!data || disabled || !query.trim()}>
                  {busy ? "Adding…" : "Add"}
                </button>
              </div>
              <p className="friend-hint">They’ll get a request. You’re friends once they accept.</p>
            </form>
            <p className="friend-status" role="status">
              {busy ? "Updating…" : message}
            </p>
            {mustRefresh && (
              <button type="button" className="button secondary-button" onClick={() => void load()}>
                Refresh list
              </button>
            )}
            {!!fault && !["unavailable", "session"].includes(fault) && !mustRefresh && (
              <section className="profile-state">
                <p role="alert">Friends could not be loaded.</p>
                <button className="button" onClick={() => void load()}>
                  Retry
                </button>
              </section>
            )}
            {!data && !fault && <p role="status">Loading Friends…</p>}
            {data && (
              <>
                {data.incoming.length > 0 && (
                  <section className="friends-card friends-requests" aria-labelledby="friend-requests-title">
                    <h2 id="friend-requests-title">
                      Wants to be friends <span>{data.incoming.length}</span>
                    </h2>
                    <ul>
                      {data.incoming.map((r) =>
                        row(
                          r.player,
                          <>
                            {action("Accept", "accept", r.player, r.id, true)}
                            {action("Decline", "decline", r.player, r.id)}
                            {action("Block", "block", r.player)}
                          </>,
                        ),
                      )}
                    </ul>
                  </section>
                )}
                <section className="friends-card" aria-labelledby="friend-list-title">
                  <h2 id="friend-list-title">
                    Your friends <span>{data.friends.length}</span>
                  </h2>
                  {data.friends.length ? (
                    <ul>{data.friends.map((p) => row(p, friendMenu(p)))}</ul>
                  ) : (
                    <p className="friends-empty">
                      No friends yet. Add someone by username above, or tap a name on the Leaderboard.
                    </p>
                  )}
                </section>
                <button
                  type="button"
                  className="friends-toggle"
                  aria-expanded={showMore}
                  aria-controls="friends-more"
                  onClick={() => setShowMore((v) => !v)}
                >
                  <span aria-hidden="true">{showMore ? "▾" : "▸"}</span> Sent requests ({data.outgoing.length}) and blocked (
                  {data.blocked.length})
                </button>
                {showMore && (
                  <div id="friends-more" className="friends-more">
                    <section className="friends-card" aria-labelledby="friend-sent-title">
                      <h2 id="friend-sent-title">
                        Sent requests <span>{data.outgoing.length}</span>
                      </h2>
                      {data.outgoing.length ? (
                        <ul>
                          {data.outgoing.map((r) => row(r.player, action("Cancel", "cancel", r.player, r.id)))}
                        </ul>
                      ) : (
                        <p className="friends-empty">No requests waiting.</p>
                      )}
                    </section>
                    <section className="friends-card" aria-labelledby="friend-blocked-title">
                      <h2 id="friend-blocked-title">
                        Blocked <span>{data.blocked.length}</span>
                      </h2>
                      <p className="friend-hint">Blocked players can’t send you requests and don’t show in your list.</p>
                      {data.blocked.length ? (
                        <ul>{data.blocked.map((p) => row(p, action("Unblock", "unblock", p)))}</ul>
                      ) : (
                        <p className="friends-empty">No one blocked.</p>
                      )}
                    </section>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </main>
      {selected && (
        <PlayerSummaryDialog
          player={selected.player}
          trigger={selected.trigger}
          preview={preview}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}
