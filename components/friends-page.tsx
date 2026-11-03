"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Brand } from "./brand";
import { AccountControl } from "./account-control";
import { PlayerSummaryDialog } from "./player-summary";
import { formatRank, formatReturn, returnDirection } from "@/lib/profile";
import {
  exactUsername,
  friendActionMessage,
  SocialFault,
  definiteRefusals,
  usernameFromInput,
  unavailableFriendsSource,
  validateFriends,
  validateLookup,
  type FriendAction,
  type FriendsOverview,
  type FriendsSource,
  type PlayerLookup,
  type SocialPlayer,
} from "@/lib/social";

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
  const [query, setQuery] = useState(initialUsername),
    [lookup, setLookup] = useState<PlayerLookup | null | undefined>(undefined),
    [searching, setSearching] = useState(false),
    [busy, setBusy] = useState(false),
    [mustRefresh, setMustRefresh] = useState(false),
    [confirming, setConfirming] = useState("");
  const autoSearched = useRef(false);
  const [selected, setSelected] = useState<{
    player: SocialPlayer;
    trigger: HTMLButtonElement;
  } | null>(null);
  const lock = useRef(false),
    mounted = useRef(true),
    readRequest = useRef<AbortController | null>(null),
    searchRequest = useRef<AbortController | null>(null),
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
        setLookup(undefined);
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
      searchRequest.current?.abort();
      actionRequest.current?.abort();
    };
  }, [load]);
  useEffect(() => {
    if (!data || autoSearched.current || !initialUsername) return;
    autoSearched.current = true;
    if (exactUsername(usernameFromInput(initialUsername))) void search(undefined, initialUsername);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, initialUsername]);
  async function search(event?: React.FormEvent, typed = query) {
    event?.preventDefault();
    const name = usernameFromInput(typed);
    setMessage("");
    if (!exactUsername(name)) {
      setMessage(
        "Enter an exact username of 3–20 letters, numbers or underscores.",
      );
      return;
    }
    if (name === username.toLowerCase()) {
      setMessage("That is your username. Search for another player.");
      setLookup(undefined);
      return;
    }
    searchRequest.current?.abort();
    const request = new AbortController();
    searchRequest.current = request;
    setSearching(true);
    setLookup(undefined);
    try {
      const result = validateLookup(await source.find(name, request.signal));
      if (!request.signal.aborted && mounted.current) setLookup(result);
    } catch (e) {
      if (!request.signal.aborted && mounted.current) {
        if (e instanceof SocialFault && e.kind === "session")
          setFault("session");
        else
          setMessage(
            e instanceof SocialFault && e.kind === "rate-limit"
              ? "Search is temporarily limited. Try again shortly."
              : "Search is unavailable. Try again.",
          );
      }
    } finally {
      if (!request.signal.aborted && mounted.current) setSearching(false);
    }
  }
  async function act(
    kind: FriendAction["kind"],
    p: SocialPlayer,
    requestId?: string,
  ) {
    if (lock.current || mustRefresh) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    const controller = new AbortController();
    actionRequest.current = controller;
    searchRequest.current?.abort();
    setSearching(false);
    try {
      const result = validateFriends(
        await source.act(
          {
            kind,
            targetId: p.id,
            requestId,
            idempotencyKey: crypto.randomUUID(),
          },
          controller.signal,
        ),
      );
      if (!controller.signal.aborted && mounted.current) {
        setData(result);
        setLookup(undefined);
        setMessage(friendActionMessage(kind, p.id, result));
      }
    } catch (e) {
      if (!controller.signal.aborted && mounted.current) {
        if (e instanceof SocialFault && e.kind === "session")
          setFault("session");
        else if (e instanceof SocialFault && e.kind === "unavailable" && e.code)
          setFault("unavailable");
        else if (e instanceof SocialFault && e.code && definiteRefusals[e.code]) {
          // The server refused; nothing changed. Show why and reload the list.
          setMessage(definiteRefusals[e.code]);
          void load();
        } else {
          setMustRefresh(true);
          setMessage(
            "The change could not be confirmed. Refresh the list before trying again.",
          );
        }
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function open(p: SocialPlayer, e: React.MouseEvent<HTMLButtonElement>) {
    setSelected({ player: p, trigger: e.currentTarget });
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
            onClick={(e) => open(p, e)}
          >
            {p.username}
          </button>
          <span>
            {formatRank(p.rank)}{" "}
            <span className={returnDirection(p.returnBps)}>
              {formatReturn(p.returnBps)}
            </span>
          </span>
        </div>
        <div className="friend-actions">{actions}</div>
      </li>
    );
  }
  const disabled = busy || mustRefresh;
  // Remove and Block take a second tap, so one slip can't end a friendship.
  function action(
    label: string,
    kind: FriendAction["kind"],
    p: SocialPlayer,
    requestId?: string,
  ) {
    const careful = kind === "remove" || kind === "block";
    const armed = careful && confirming === `${kind}:${p.id}`;
    return (
      <button
        type="button"
        disabled={disabled}
        className={armed ? "friend-confirm" : undefined}
        aria-label={armed ? `Confirm: ${label.toLowerCase()} ${p.username}` : undefined}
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
  return (
    <div className="profile-page friends-page">
      <a className="skip-link" href="#friends-main">
        Skip to content
      </a>
      <header className="profile-topbar">
        <Brand preview={preview} />
        <div className="topbar-end">
          <AccountControl
            username={username}
            preview={preview}
            active="friends"
          />
          {preview && <span className="demo-indicator">Demo</span>}
        </div>
      </header>
      <main className="profile-main friends-main" id="friends-main">
        <Link
          className="profile-back"
          href={preview ? "/?preview=1&review=1" : "/"}
        >
          ← Back to Market
        </Link>
        <h1>Friends</h1>
        {preview && (
          <p className="profile-demo-note">
            Demo players and simulated requests. No live friendships are
            changed.
          </p>
        )}
        {unavailable ? (
          <section className="profile-state">
            <h2>Friends isn’t available yet</h2>
            <p>
              Friend requests and player search will appear here when they are
              ready.
            </p>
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
            <p className="secondary friends-intro">
              Find an exact username. Both players accept before becoming
              friends.
            </p>
            <form className="friend-search" onSubmit={search}>
              <label htmlFor="friend-username">Find a player</label>
              <div>
                <input
                  id="friend-username"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={20}
                  placeholder="Exact username"
                  value={query}
                  disabled={!data || busy}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setLookup(undefined);
                    searchRequest.current?.abort();
                    setSearching(false);
                  }}
                />
                <button
                  className="button"
                  disabled={!data || busy || searching}
                >
                  {searching ? "Searching…" : "Search"}
                </button>
              </div>
            </form>
            <p className="friend-status" role="status">
              {busy ? "Updating…" : message}
            </p>
            {mustRefresh && (
              <button
                type="button"
                className="button secondary-button"
                onClick={() => void load()}
              >
                Refresh list
              </button>
            )}
            {!!fault &&
              !["unavailable", "session"].includes(fault) &&
              !mustRefresh && (
                <section className="profile-state">
                  <p role="alert">Friends could not be loaded.</p>
                  <button className="button" onClick={() => void load()}>
                    Retry
                  </button>
                </section>
              )}
            {lookup === null && (
              <p role="status">Player unavailable. Check the exact username.</p>
            )}
            {lookup && (
              <section className="friends-section">
                <h2>Search result</h2>
                <ul>
                  {row(
                    lookup.player,
                    <>
                      {lookup.relationship === "none" ? (
                        action("Send request", "request", lookup.player)
                      ) : lookup.relationship === "incoming" ? (
                        <>
                          {action(
                            "Accept",
                            "accept",
                            lookup.player,
                            lookup.requestId,
                          )}
                          {action(
                            "Decline",
                            "decline",
                            lookup.player,
                            lookup.requestId,
                          )}
                        </>
                      ) : lookup.relationship === "outgoing" ? (
                        action(
                          "Cancel request",
                          "cancel",
                          lookup.player,
                          lookup.requestId,
                        )
                      ) : lookup.relationship === "friend" ? (
                        action("Remove friend", "remove", lookup.player)
                      ) : (
                        action("Unblock", "unblock", lookup.player)
                      )}
                      {lookup.relationship !== "blocked" &&
                        action("Block", "block", lookup.player)}
                    </>,
                  )}
                </ul>
              </section>
            )}
            {!data && !fault && <p role="status">Loading Friends…</p>}
            {data && (
              <>
                <section className="friends-section">
                  <h2>
                    Friend requests <span>{data.incoming.length}</span>
                  </h2>
                  {data.incoming.length ? (
                    <ul>
                      {data.incoming.map((r) =>
                        row(
                          r.player,
                          <>
                            {action("Accept", "accept", r.player, r.id)}
                            {action("Decline", "decline", r.player, r.id)}
                            {action("Block", "block", r.player)}
                          </>,
                        ),
                      )}
                    </ul>
                  ) : (
                    <p>No pending requests.</p>
                  )}
                </section>
                <section className="friends-section">
                  <h2>
                    Your friends <span>{data.friends.length}</span>
                  </h2>
                  {data.friends.length ? (
                    <ul>
                      {data.friends.map((p) =>
                        row(
                          p,
                          <>
                            {action("Remove", "remove", p)}
                            {action("Block", "block", p)}
                          </>,
                        ),
                      )}
                    </ul>
                  ) : (
                    <p>
                      No friends yet. Search for a username above, or tap a
                      player’s name on the Leaderboard and choose Add friend.
                    </p>
                  )}
                </section>
                <section className="friends-section">
                  <h2>
                    Sent requests <span>{data.outgoing.length}</span>
                  </h2>
                  {data.outgoing.length ? (
                    <ul>
                      {data.outgoing.map((r) =>
                        row(
                          r.player,
                          action("Cancel request", "cancel", r.player, r.id),
                        ),
                      )}
                    </ul>
                  ) : (
                    <p>No sent requests.</p>
                  )}
                </section>
                <section className="friends-section">
                  <h2>
                    Blocked players <span>{data.blocked.length}</span>
                  </h2>
                  <p>
                    Blocking prevents new requests and hides that player from
                    your friends list.
                  </p>
                  {data.blocked.length ? (
                    <ul>
                      {data.blocked.map((p) =>
                        row(p, action("Unblock", "unblock", p)),
                      )}
                    </ul>
                  ) : (
                    <p>No blocked players.</p>
                  )}
                </section>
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
