"use client";
import { useEffect, useRef, useState } from "react";
import {
  AuthSubmission,
  authFormatError,
  signInDestination,
  JOIN_FAILURE,
  SIGN_IN_FAILURE,
} from "@/lib/auth-client";
import Link from "next/link";
import { Brand } from "./brand";
import { SignInVideo } from "./sign-in-video";
import { SUPPORT_HREF } from "@/lib/support";
export function AuthForm({
  join = false,
  next,
  embedded = false,
  onSwitch,
  beta = false,
  onBeta,
  switchLabel,
}: {
  join?: boolean;
  next?: string;
  embedded?: boolean;
  onSwitch?: () => void;
  beta?: boolean;
  onBeta?: () => void;
  switchLabel?: string;
}) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [code, setCode] = useState("");
  const [ready, setReady] = useState(!join);
  const submission = useRef<AuthSubmission | null>(null);
  const locked = useRef(false);
  useEffect(() => {
    if (!join) return;
    function readInvitation() {
      const fragment = new URLSearchParams(window.location.hash.slice(1)).get("c");
      const query = new URLSearchParams(window.location.search).get("c");
      const invitation = fragment ?? query;
      if (window.location.hash || window.location.search)
        window.history.replaceState(null, "", embedded ? window.location.pathname : "/join");
      if (invitation !== null) {
        setCode(invitation);
        setError("");
      }
      setReady(true);
    }
    readInvitation();
    window.addEventListener("hashchange", readInvitation);
    window.addEventListener("popstate", readInvitation);
    return () => {
      window.removeEventListener("hashchange", readInvitation);
      window.removeEventListener("popstate", readInvitation);
    };
  }, [join, embedded]);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current || !ready) return;
    const form = new FormData(event.currentTarget);
    const input = {
      username: String(form.get("username") ?? ""),
      password: String(form.get("password") ?? ""),
      ...(join ? { code } : {}),
    };
    const betaCode = String(form.get("betaCode") ?? "").trim();
    const issue = beta ? (/^[A-Za-z0-9_-]{32}$/.test(betaCode) ? "" : "Enter your beta code.") : authFormatError(join, input);
    if (issue) {
      setError(issue);
      return;
    }
    locked.current = true;
    setPending(true);
    setError("");
    submission.current ??= new AuthSubmission();
    try {
      if (beta) {
        const response = await fetch("/api/xtal/beta-sign-in", {
          method: "POST", headers: { "content-type": "application/json" },
          credentials: "same-origin", body: JSON.stringify({ code: betaCode }), signal: AbortSignal.timeout(15000),
        });
        if (!response.ok || (await response.json())?.signedIn !== true) throw new Error("Beta sign-in failed");
        window.location.replace("/");
        return;
      }
      const result = await submission.current.submit(join, input);
      if (result)
        window.location.replace(
          !join ? signInDestination(next) : result.destination,
        );
    } catch {
      setError(beta ? "Couldn’t sign in. Check your beta code and try again." : join ? JOIN_FAILURE : SIGN_IN_FAILURE);
      setPending(false);
      locked.current = false;
    }
  }
  const card = (
        <section className="auth-card">
          <h1>{join ? "Join XTAL" : beta ? "Beta log in" : "Sign in"}</h1>
          <p>
            {join
              ? "Use your invite code. Choose a public username that isn’t your real name. XTAL is for players aged 13 and over in the United States."
              : beta ? "Enter your private beta code." : "Use your username and password."}
          </p>
          <form onSubmit={submit} noValidate aria-busy={pending}>
            {join && (
              <label>
                Invite code
                <input
                  aria-describedby="auth-message"
                  name="code"
                  autoComplete="off"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  spellCheck={false}
                  autoCapitalize="characters"
                  disabled={!ready || pending}
                  required
                  maxLength={256}
                />
              </label>
            )}
            {beta ? <label>
              Beta code
              <input
                aria-describedby="auth-message"
                name="betaCode"
                type="password"
                autoComplete="off"
                required
                minLength={32}
                maxLength={32}
                spellCheck={false}
                disabled={pending}
                autoCapitalize="none"
              />
            </label> : <><label>
              Username
              <input
                aria-describedby="auth-message"
                name="username"
                autoComplete="username"
                required
                maxLength={20}
                spellCheck={false}
                disabled={pending}
                autoCapitalize="none"
              />
            </label>
            <label>
              Password
              <input
                disabled={pending}
                type="password"
                aria-describedby="auth-message"
                name="password"
                autoComplete={join ? "new-password" : "current-password"}
                required
                maxLength={256}
              />
            </label></>}
            <p className="form-message" id="auth-message" role="alert">
              {error}
            </p>
            <button className="button" disabled={pending || !ready}>
              {pending
                ? join
                  ? "Creating account…"
                  : "Signing in…"
                : join
                  ? "Create account"
                  : "Sign in"}
            </button>
          </form>
          <p className="auth-switch">
            {join ? "Already a player?" : beta ? "Return to" : "Have an invite?"}{" "}
            {onSwitch ? <button type="button" className="prelaunch-link" onClick={onSwitch}>
              {switchLabel ?? (join || beta ? "Sign in" : "Join XTAL")}
            </button> : <Link href={join ? "/sign-in" : "/join"}>
              {join ? "Sign in" : "Join XTAL"}
            </Link>}
          </p>
          {onBeta && !beta && <button type="button" className="beta-login-button" onClick={onBeta}>Beta log in</button>}
          <div className="auth-note">
            <p><Link href="/rules">Rules</Link> · <Link href="/privacy">Privacy</Link> · <a href={SUPPORT_HREF}>Support</a></p>
            For password resets, ask the season admin. There is no self-service
            reset. No real money.
          </div>
        </section>
  );
  if (embedded) return card;
  return (
    <div className="auth-shell">
      <header><Brand /></header>
      <main className={join ? "auth-main" : "auth-main auth-main-split"}>
        {card}
        {!join && <SignInVideo />}
      </main>
    </div>
  );
}
