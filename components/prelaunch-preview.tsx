"use client";

import { useEffect, useState } from "react";
import { Brand } from "./brand";
import { SignInVideo } from "./sign-in-video";
import { countdownParts, LAUNCH_INSTANT } from "@/lib/prelaunch";

/** Local-only presentation preview. Real countdown needs Claude's server-time contract. */
export function PrelaunchPreview({ serverTime }: { serverTime: number }) {
  const [now, setNow] = useState(serverTime);
  const [screen, setScreen] = useState<"join" | "sign-in">("join");
  useEffect(() => {
    // Preview only: the browser clock is not a launch or admission authority.
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    const reconcile = () => { if (!document.hidden) tick(); };
    document.addEventListener("visibilitychange", reconcile);
    window.addEventListener("online", reconcile);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", reconcile);
      window.removeEventListener("online", reconcile);
    };
  }, []);
  const parts = countdownParts(now, Date.parse(LAUNCH_INSTANT));
  return (
    <main className="prelaunch">
      <div className="prelaunch-top"><Brand /><span>Local preview · not connected</span></div>
      {screen === "join" ? <div className="prelaunch-layout">
        <section className="prelaunch-clock" aria-label="Launch countdown preview">
          <svg className="prelaunch-wordmark" viewBox="200 928 855 184" role="img" aria-label="XTAL">
            <image href="/brand/xtal-logo-source.png" width="1254" height="1254" />
          </svg>
          <h1>11 · 02 · 26</h1>
          <p className="prelaunch-time">7:00 AM Pacific</p>
          <div className="prelaunch-countdown" aria-label={`${parts.days} days, ${parts.hours} hours, ${parts.minutes} minutes, ${parts.seconds} seconds`}>
            {Object.entries(parts).map(([label, value]) => <div key={label}><strong>{String(value).padStart(2, "0")}</strong><span>{label}</span></div>)}
          </div>
        </section>
        <section className="prelaunch-form" aria-labelledby="join-title">
          <h2 id="join-title">Join XTAL</h2>
          <p>Use your invitation code to create an account.</p>
          <form onSubmit={(event) => event.preventDefault()}>
            <label>Invite code<input autoComplete="off" disabled /></label>
            <label>Username<input autoComplete="username" disabled /></label>
            <label>Password<input type="password" autoComplete="new-password" disabled /></label>
            <button disabled>Create account</button>
          </form>
          <p className="prelaunch-status">Signup and queue are not connected in this preview.</p>
          <p>Already a player? <button type="button" className="prelaunch-link" onClick={() => setScreen("sign-in")}>Sign in</button></p>
        </section>
      </div> : <div className="prelaunch-layout prelaunch-sign-in-layout">
        <SignInVideo />
        <section className="prelaunch-form" aria-labelledby="sign-in-title">
          <h1 id="sign-in-title">Sign in</h1>
          <p>Use your username and password.</p>
          <form onSubmit={(event) => event.preventDefault()}>
            <label>Username<input autoComplete="username" disabled /></label>
            <label>Password<input type="password" autoComplete="current-password" disabled /></label>
            <button disabled>Sign in</button>
          </form>
          <p className="prelaunch-status">Sign-in and queue are not connected in this preview.</p>
          <p>Have an invite? <button type="button" className="prelaunch-link" onClick={() => setScreen("join")}>Join XTAL</button></p>
        </section>
      </div>}
    </main>
  );
}
