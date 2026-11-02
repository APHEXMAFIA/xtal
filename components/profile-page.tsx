"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Brand } from "./brand";
import { AccountControl } from "./account-control";
import { usePlayerNotices } from "./player-notices";
import {
  formatRank,
  formatReturn,
  returnDirection,
  validateProfile,
  ProfileFault,
  unavailableProfileSource,
  type PlayerProfile,
  type ProfileSource,
  type ProfileResult,
} from "@/lib/profile";
import type { ProfileScenario } from "@/lib/profile-fixtures";

type ReadState =
  | { kind: "loading" }
  | { kind: "error"; unavailable: boolean }
  | ProfileResult;
/** Integration seam: inject only an agreed authenticated-user/session source. */
export function ProfilePage({
  preview,
  fixture,
  scenario = "default",
  source,
}: {
  preview: boolean;
  fixture?: PlayerProfile;
  scenario?: ProfileScenario;
  source?: ProfileSource;
}) {
  const fixtureReads = useRef(0);
  const access = useMemo<ProfileSource>(() => {
    if (source) return source;
    if (!preview || !fixture) return unavailableProfileSource;
    return {
      async read(signal) {
        // Delays and failures exist only in explicitly selected development fixtures.
        await new Promise<void>((resolve, reject) => {
          const done = () => {
            signal.removeEventListener("abort", aborted);
            resolve();
          };
          const timer = setTimeout(done, scenario === "loading" ? 3000 : 350);
          const aborted = () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
          };
          signal.addEventListener("abort", aborted, { once: true });
          if (signal.aborted) aborted();
        });
        if (scenario === "error-once" && fixtureReads.current++ === 0)
          throw new ProfileFault("request");
        if (
          scenario === "signed-out" ||
          scenario === "expired" ||
          scenario === "missing"
        )
          return { kind: scenario };
        return { kind: "ready", profile: fixture };
      },
    };
  }, [source, preview, fixture, scenario]);
  const [state, setState] = useState<ReadState>({ kind: "loading" });
  const [signOutState, setSignOutState] = useState<
    "idle" | "pending" | "error" | "success"
  >("idle");
  const activeRead = useRef<AbortController | null>(null);
  const signingOut = useRef(false);
  const mounted = useRef(true);
  const load = useCallback(async () => {
    if (signingOut.current) return;
    activeRead.current?.abort();
    const controller = new AbortController();
    activeRead.current = controller;
    setState({ kind: "loading" });
    try {
      const result = await access.read(controller.signal);
      if (controller.signal.aborted || !mounted.current) return;
      setState(
        result.kind === "ready"
          ? { kind: "ready", profile: validateProfile(result.profile) }
          : result,
      );
    } catch (error) {
      if (!controller.signal.aborted && mounted.current)
        setState({
          kind: "error",
          unavailable:
            error instanceof ProfileFault && error.kind === "unavailable",
        });
    }
  }, [access]);
  useEffect(() => {
    mounted.current = true;
    void load();
    const revalidate = () => void load();
    window.addEventListener("pageshow", revalidate);
    const unsubscribe = access.subscribe?.(revalidate);
    return () => {
      unsubscribe?.();
      mounted.current = false;
      activeRead.current?.abort();
      window.removeEventListener("pageshow", revalidate);
    };
  }, [load, access]);
  async function signOut() {
    if (signingOut.current || !access.signOut) return;
    signingOut.current = true;
    setSignOutState("pending");
    activeRead.current?.abort();
    try {
      await access.signOut();
      if (!mounted.current) return;
      setState({ kind: "signed-out" });
      setSignOutState("success");
      // Full navigation clears client route state; backend must revoke the real session.
      window.location.replace("/sign-in");
    } catch {
      if (!mounted.current) return;
      setSignOutState("error");
      signingOut.current = false;
      void load();
    }
  }
  const notices = usePlayerNotices({ enabled: !preview });
  const profile = state.kind === "ready" ? state.profile : null;
  return (
    <div className="profile-page">
      <a className="skip-link" href="#profile-main">
        Skip to content
      </a>
      <header className="profile-topbar">
        <Brand preview={preview} />
        <div className="topbar-end">
          {notices.bell}
          <AccountControl
            preview={preview}
            username={profile?.username}
            active
          />
          {preview && (
            <span
              className="demo-indicator"
              title="Fictional profile and results. No live session."
            >
              Demo
            </span>
          )}
        </div>
      </header>
      {notices.banners}
      <main id="profile-main" className="profile-main">
        <Link className="profile-back" href={preview ? "/?preview=1" : "/"}>
          ← Back to Market
        </Link>
        <h1>Profile</h1>
        {preview && (
          <p className="profile-demo-note">
            Sample identity and results. No live account or session.
          </p>
        )}
        {signOutState === "error" && (
          <p className="profile-session-status" role="alert">
            Couldn’t sign out. Your session may still be active. Try again.
          </p>
        )}
        {state.kind === "loading" && (
          <section className="profile-state" aria-busy="true">
            <p role="status">Loading your profile…</p>
            <div className="profile-skeleton" aria-hidden="true" />
            <div className="profile-skeleton short" aria-hidden="true" />
          </section>
        )}
        {state.kind === "error" && (
          <section className="profile-state">
            <h2>
              {state.unavailable
                ? "Profile unavailable"
                : "Couldn’t load your profile"}
            </h2>
            <p role="alert">
              {state.unavailable
                ? "The game is not connected. Your account and season results are unavailable."
                : "Your profile request failed. Try again to load your information."}
            </p>
            <div className="profile-actions">
              <button
                className="button secondary-button"
                onClick={() => void load()}
              >
                Try again
              </button>
              <Link
                href={preview ? "/sign-in" : "/sign-in?next=/profile"}
                className="text-button"
              >
                Sign in
              </Link>
            </div>
          </section>
        )}
        {(state.kind === "signed-out" || state.kind === "expired") && (
          <section className="profile-state">
            <h2>
              {state.kind === "expired"
                ? "Your session has expired"
                : "You’re signed out"}
            </h2>
            <p role="status">
              {signOutState === "success"
                ? "Signed out. Opening sign-in…"
                : "Sign in to view your profile and season results."}
            </p>
            <Link
              className="button"
              href={preview ? "/sign-in" : "/sign-in?next=/profile"}
            >
              Sign in
            </Link>
          </section>
        )}
        {state.kind === "missing" && (
          <section className="profile-state">
            <h2>Profile not found</h2>
            <p>
              Your profile record is unavailable. Try again, or ask the season
              admin for help.
            </p>
            <button
              className="button secondary-button"
              onClick={() => void load()}
            >
              Try again
            </button>
          </section>
        )}
        {profile && (
          <>
            <section className="profile-identity" aria-label="Your identity">
              <span className="profile-avatar" aria-hidden="true">
                {profile.username.slice(0, 2).toUpperCase()}
              </span>
              <div>
                <p className="profile-label">Username</p>
                <p className="profile-username">{profile.username}</p>
              </div>
            </section>
            <section
              className="profile-season"
              aria-labelledby="current-season"
            >
              <div className="profile-section-heading">
                <h2 id="current-season">Current season</h2>
                {profile.currentSeason && (
                  <span>{profile.currentSeason.label}</span>
                )}
              </div>
              {profile.currentSeason ? (
                <div
                  className={`profile-performance ${(profile.currentSeason.rank?.length ?? 0) > 12 || (profile.currentSeason.returnBps?.length ?? 0) > 12 ? "large-values" : ""}`}
                >
                  <div>
                    <h3>Rank</h3>
                    <p
                      className={`profile-number ${profile.currentSeason.rank === null ? "unranked" : ""}`}
                    >
                      {formatRank(profile.currentSeason.rank)}
                    </p>
                  </div>
                  <div>
                    <h3>Percent return</h3>
                    <p
                      className={`profile-number ${returnDirection(profile.currentSeason.returnBps)}`}
                    >
                      {formatReturn(profile.currentSeason.returnBps)}
                    </p>
                  </div>
                </div>
              ) : (
                <p className="profile-empty">
                  No active season. Your previous results stay available below.
                </p>
              )}
            </section>
            <section
              className="profile-history"
              aria-labelledby="previous-seasons"
            >
              <div className="profile-section-heading">
                <h2 id="previous-seasons">Previous seasons</h2>
              </div>
              {profile.history.length ? (
                <table className="profile-history-table">
                  <caption className="sr-only">
                    Your retained season results
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Season</th>
                      <th scope="col">Rank</th>
                      <th scope="col">Percent return</th>
                    </tr>
                  </thead>
                  <tbody>
                    {profile.history.map((row) => (
                      <tr key={row.id}>
                        <th scope="row">{row.label}</th>
                        <td>{formatRank(row.rank)}</td>
                        <td className={returnDirection(row.returnBps)}>
                          {formatReturn(row.returnBps)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="profile-empty">No previous season results yet.</p>
              )}
            </section>
            <section className="profile-session" aria-label="Session">
              <div>
                <button
                  className="button secondary-button"
                  disabled={!access.signOut || signOutState === "pending"}
                  onClick={() => void signOut()}
                >
                  {signOutState === "pending" ? "Signing out…" : "Sign out"}
                </button>
                {!access.signOut && (
                  <p>
                    {preview
                      ? "Sign-out is unavailable in Demo. No live session is active."
                      : "Sign-out is unavailable until the session service is connected."}
                  </p>
                )}
              </div>
              <p className="profile-session-status" role="status">
                {signOutState === "pending" ? "Ending your session…" : ""}
              </p>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
