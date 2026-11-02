"use client";
import { useCallback, useEffect, useState } from "react";
import { liveApi, WireError, handleSession } from "@/lib/wire-api";
import { validateProfile, type ProfileSource } from "@/lib/profile";
import { seasonLabelFor, type WireProfile } from "@/lib/wire";
import { PreferencesProvider } from "./preferences-provider";
import { ProfilePage } from "./profile-page";
import { SettingsPage } from "./settings-page";
import { Brand } from "./brand";
import Link from "next/link";
export function profileDisplay(
  profile: WireProfile,
  seasons: { id: string; number?: number | null }[] = [],
) {
  return validateProfile({
    username: profile.username,
    currentSeason: profile.current.season
      ? {
          id: profile.current.season.id,
          label: seasonLabelFor(
            profile.current.season.id,
            seasons,
            profile.current.season.number,
          ),
          rank: profile.current.ranked ? profile.current.rank : null,
          returnBps: profile.current.ranked
            ? profile.current.pct_return_bps
            : null,
        }
      : null,
    history: profile.history.map((h) => ({
      id: h.season_id,
      label: seasonLabelFor(h.season_id, seasons),
      rank: h.rank,
      returnBps: h.pct_return_bps,
    })),
  });
}
export const liveProfileSource: ProfileSource = {
  async read(signal) {
    try {
      const [profile, seasons] = await Promise.all([
        liveApi.profile(signal),
        liveApi.snapshot(signal).then((s) => s.seasons).catch((e) => {
          if (e instanceof WireError && e.code === "SESSION_EXPIRED") throw e;
          return [];
        }),
      ]);
      return {
        kind: "ready" as const,
        profile: profileDisplay(profile, seasons),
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
export function LiveAccount({ page }: { page: "profile" | "settings" }) {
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
          !handleSession(e, page === "profile" ? "/profile" : undefined)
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
          <h1>{page === "profile" ? "Profile" : "Settings"}</h1>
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
      ) : (
        <SettingsPage preview={false} username={profile.username} />
      )}
    </PreferencesProvider>
  );
}
