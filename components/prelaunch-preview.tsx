"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { SUPPORT_HREF } from "@/lib/support";
import { AuthForm } from "./auth-form";
import { Brand } from "./brand";
import { SignInVideo } from "./sign-in-video";
import { BETA_END_INSTANT, countdownParts, LAUNCH_INSTANT } from "@/lib/prelaunch";

type QueueStatus = { position: number; ahead: number; admitted: boolean; server_time: string; launch_at: string };
type BetaStatus = { beta: true; admitted: boolean; server_time: string; launch_at: string };
function validQueue(value: unknown): value is QueueStatus {
  if (!value || typeof value !== "object") return false;
  const q = value as Record<string, unknown>;
  return Number.isSafeInteger(q.position) && (q.position as number) > 0 &&
    Number.isSafeInteger(q.ahead) && (q.ahead as number) >= 0 &&
    typeof q.admitted === "boolean" && typeof q.server_time === "string" && Number.isFinite(Date.parse(q.server_time)) &&
    typeof q.launch_at === "string" && Number.isFinite(Date.parse(q.launch_at));
}
function validBeta(value: unknown): value is BetaStatus {
  if (!value || typeof value !== "object") return false;
  const q = value as Record<string, unknown>;
  return q.beta === true && typeof q.admitted === "boolean" &&
    typeof q.server_time === "string" && Number.isFinite(Date.parse(q.server_time)) &&
    typeof q.launch_at === "string" && Number.isFinite(Date.parse(q.launch_at));
}
export function PrelaunchPreview({ serverTime }: { serverTime: number }) {
  const [now, setNow] = useState(serverTime);
  const [clockBase, setClockBase] = useState(serverTime);
  const [launchTime, setLaunchTime] = useState(Date.parse(LAUNCH_INSTANT));
  const [queue, setQueue] = useState<QueueStatus | "beta-ended" | "loading" | "guest" | "error">("loading");
  const [retry, setRetry] = useState(0);
  const router = useRouter();
  const [screen, setScreen] = useState<"join" | "sign-in" | "beta">("join");
  useEffect(() => {
    const anchor = performance.now();
    let lastRefresh = 0;
    setNow(clockBase);
    const tick = () => {
      const elapsed = performance.now() - anchor;
      setNow(clockBase + elapsed);
      if (clockBase + elapsed >= launchTime && elapsed - lastRefresh > 10000) {
        lastRefresh = elapsed;
        router.refresh();
      }
    };
    const timer = window.setInterval(tick, 1000);
    const reconcile = () => { if (!document.hidden) router.refresh(); };
    document.addEventListener("visibilitychange", reconcile);
    window.addEventListener("online", reconcile);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", reconcile);
      window.removeEventListener("online", reconcile);
    };
  }, [clockBase, launchTime, router]);
  useEffect(() => {
    let stopped = false, busy = false, failures = 0, resumeRequested = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    const schedule = (ms: number) => { if (!stopped && !document.hidden) timer = setTimeout(poll, ms); };
    async function poll() {
      if (stopped || document.hidden || busy) return;
      if (timer) clearTimeout(timer);
      busy = true;
      controller = new AbortController();
      try {
        const response = await fetch("/api/xtal/queue", { method: "POST", credentials: "same-origin", cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
        if (stopped) return;
        if (response.status === 401) { setQueue("guest"); return; }
        if (!response.ok) throw new Error("Queue unavailable");
        const body: unknown = await response.json();
        const data = body && typeof body === "object" ? (body as { queue?: unknown }).queue : null;
        if (validBeta(data)) {
          if (data.admitted) { router.refresh(); return; }
          setQueue("beta-ended");
          return;
        }
        if (!validQueue(data)) throw new Error("Invalid queue response");
        failures = 0;
        setQueue(data);
        setClockBase(Date.parse(data.server_time));
        setLaunchTime(Date.parse(data.launch_at));
        if (data.admitted) { router.refresh(); return; }
        schedule(15000);
      } catch {
        if (!stopped && !document.hidden) { setQueue("error"); failures += 1; schedule(Math.min(60000, 15000 * 2 ** Math.min(failures, 2))); }
      } finally {
        busy = false;
        if (resumeRequested && !stopped && !document.hidden) {
          resumeRequested = false;
          if (timer) clearTimeout(timer);
          schedule(0);
        }
      }
    }
    const visibility = () => {
      if (document.hidden) { resumeRequested = false; if (timer) clearTimeout(timer); controller?.abort(); }
      else { if (timer) clearTimeout(timer); if (busy) resumeRequested = true; else void poll(); }
    };
    void poll();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", visibility);
    return () => { stopped = true; if (timer) clearTimeout(timer); controller?.abort(); document.removeEventListener("visibilitychange", visibility); window.removeEventListener("online", visibility); };
  }, [retry, router]);
  const parts = countdownParts(now, launchTime);
  const betaOpen = now < Date.parse(BETA_END_INSTANT);
  const onBetaScreen = screen === "beta" && betaOpen;
  return (
    <main className="prelaunch">
      <div className="prelaunch-top"><Brand /></div>
      {!onBetaScreen && (screen === "join" || typeof queue === "object" || queue === "loading" || queue === "error" || queue === "beta-ended") ? <div className="prelaunch-layout">
        <section className="prelaunch-clock" aria-label="Launch countdown">
          <svg className="prelaunch-wordmark" viewBox="200 928 855 184" role="img" aria-label="XTAL">
            <image href="/brand/xtal-logo-source.png" width="1254" height="1254" />
          </svg>
          <h1>11 · 02 · 26</h1>
          <p className="prelaunch-time">7:00 AM Pacific</p>
          <div className="prelaunch-countdown" aria-label={`${parts.days} days, ${parts.hours} hours, ${parts.minutes} minutes, ${parts.seconds} seconds`}>
            {Object.entries(parts).map(([label, value]) => <div key={label}><strong>{String(value).padStart(2, "0")}</strong><span>{label}</span></div>)}
          </div>
        </section>
        <div>
          {queue === "guest" ? <AuthForm join embedded onSwitch={() => setScreen("sign-in")} onBeta={now < Date.parse(BETA_END_INSTANT) ? () => setScreen("beta") : undefined} /> :
           queue === "loading" ? <section className="auth-card" role="status">Checking your place…</section> :
           queue === "error" ? <section className="auth-card" role="alert"><h2>Unable to check your place</h2><p>Please try again.</p><button className="button" type="button" onClick={() => setRetry((value) => value + 1)}>Retry</button></section> :
           queue === "beta-ended" ? <section className="auth-card" role="status"><h2>Beta has ended</h2><p>Thanks for testing XTAL.</p></section> :
           <section className="auth-card" aria-live="polite"><h2>You’re in the queue.</h2><p>Queue position: {queue.position}</p><p>{queue.ahead === 0 ? "No one is ahead of you." : queue.ahead === 1 ? "1 person ahead of you." : `${queue.ahead} people ahead of you.`}</p>{now >= launchTime && <p>Waiting for admission…</p>}{betaOpen && <button type="button" className="beta-login-button" onClick={() => setScreen("beta")}>Beta log in</button>}</section>}
        </div>
      </div> : <div className="prelaunch-layout prelaunch-sign-in-layout">
        <SignInVideo />
        <div>
          <AuthForm embedded beta={onBetaScreen} switchLabel={onBetaScreen && typeof queue === "object" ? "your place in line" : undefined} onSwitch={() => setScreen(onBetaScreen && typeof queue !== "object" ? "sign-in" : "join")} onBeta={betaOpen ? () => setScreen("beta") : undefined} />
        </div>
      </div>}
      {(typeof queue === "object" || queue === "error" || queue === "beta-ended") &&
        <p className="auth-note"><Link href="/rules">Rules</Link> · <Link href="/privacy">Privacy</Link> · <a href={SUPPORT_HREF}>Support</a></p>}
    </main>
  );
}
