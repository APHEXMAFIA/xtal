"use client";
import { useCallback, useEffect, useState } from "react";
import { liveApi, WireError, handleSession } from "@/lib/wire-api";
import { validateProfile, type ProfileSource } from "@/lib/profile";
import { seasonLabel, type WireProfile } from "@/lib/wire";
import { PreferencesProvider } from "./preferences-provider";
import { ProfilePage } from "./profile-page";
import { SettingsPage } from "./settings-page";
import { FriendsPage } from "./friends-page";
import { InboxPage } from "./inbox-page";
import { liveFriendsSource } from "@/lib/social-live";
import { Brand } from "./brand";
import Link from "next/link";
export function profileDisplay(profile: WireProfile) {
  return validateProfile({
    username: profile.username,
    currentSeason: profile.current.season
      ? {
          id: profile.current.season.id,
          label: seasonLabel(profile.current.season),
          rank: profile.current.ranked ? profile.current.rank : null,
          returnBps: profile.current.ranked
            ? profile.current.pct_return_bps
            : null,
        }
      : null,
    history: profile.history.map((h) => ({
      id: h.season_id,
      label: seasonLabel({ id: h.season_id, number: h.number }),
      rank: h.rank,
      returnBps: h.pct_return_bps,
    })),
  });
}
export const liveProfileSource: ProfileSource = {
  async read(signal) {
    try {
      return {
        kind: "ready",
        profile: profileDisplay(await liveApi.profile(signal)),
      };
    } catch (e) {
      if (e instanceof WireError && e.code === "SESSION_EXPIRED") {
        handleSession(e, "/profile");
        return { kind: "expired" };
      }
      if (e instanceof WireError && e.code === "NOT_A_PLAYER")
        return { kind: "missing" };
      throw e;
    }
  },
  signOut: () => liveApi.signOut(),
};
export function LiveAccount({
  page,
  initialUsername,
}: {
  page: "profile" | "settings" | "friends" | "inbox";
  initialUsername?: string;
}) {
  const [profile, setProfile] = useState<WireProfile | null>(null),
    [error, setError] = useState(""),
    [retry, setRetry] = useState(0);
  const reread = useCallback(() => setRetry((v) => v + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setProfile(null);
    setError("");
    liveApi.profile(controller.signal).then(
      (p) => {
        if (!controller.signal.aborted) setProfile(p);
      },
      (e) => {
        if (
          !controller.signal.aborted &&
          !handleSession(e, page === "profile" ? "/profile" : `/${page}`)
        )
          setError(
            e instanceof WireError && e.code === "NOT_A_PLAYER"
              ? "Your player profile is missing. Ask the season admin."
              : "Account information is unavailable. Try again.",
          );
      },
    );
    return () => controller.abort();
  }, [retry, page]);
  useEffect(() => {
    window.addEventListener("pageshow", reread);
    return () => window.removeEventListener("pageshow", reread);
  }, [reread]);
  if (!profile)
    return (
      <div>
        <header className="profile-topbar">
          <Brand />
        </header>
        <main className="profile-main">
          <h1>
            {page === "profile"
              ? "Profile"
              : page === "friends"
                ? "Friends"
                : page === "inbox"
                  ? "Inbox"
                  : "Settings"}
          </h1>
          {error ? (
            <section className="empty-state">
              <p role="alert">{error}</p>
              <button className="button" onClick={reread}>
                Retry
              </button>
              <p>
                <Link
                  href={
                    page === "profile" ? "/sign-in?next=/profile" : "/sign-in"
                  }
                >
                  Sign in
                </Link>
              </p>
            </section>
          ) : (
            <p role="status">Loading account…</p>
          )}
        </main>
      </div>
    );
  return (
    <PreferencesProvider
      key={profile.username}
      scope={`account:${profile.username}`}
    >
      {page === "profile" ? (
        <ProfilePage preview={false} source={liveProfileSource} />
      ) : page === "inbox" ? (
        <InboxPage username={profile.username} />
      ) : page === "friends" ? (
        <FriendsPage
          username={profile.username}
          source={liveFriendsSource}
          initialUsername={typeof initialUsername === "string" ? initialUsername.slice(0, 40) : ""}
        />
      ) : (
        <SettingsPage
          preview={false}
          username={profile.username}
          accountProfile={profileDisplay(profile)}
        />
      )}
    </PreferencesProvider>
  );
}
