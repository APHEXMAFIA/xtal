"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AuthForm } from "./auth-form";
import { Brand } from "./brand";
import { SignInVideo } from "./sign-in-video";
import { countdownParts, LAUNCH_INSTANT } from "@/lib/prelaunch";

/** Local-only presentation preview. Real countdown needs Claude's server-time contract. */
export function PrelaunchPreview({ serverTime }: { serverTime: number }) {
  const [now, setNow] = useState(serverTime);
  const router = useRouter();
  const [screen, setScreen] = useState<"join" | "sign-in">("join");
  useEffect(() => {
    const anchor = performance.now();
    let lastRefresh = 0;
    setNow(serverTime);
    const tick = () => {
      const elapsed = performance.now() - anchor;
      setNow(serverTime + elapsed);
      if (serverTime + elapsed >= Date.parse(LAUNCH_INSTANT) && elapsed - lastRefresh > 10000) {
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
  }, [serverTime, router]);
  const parts = countdownParts(now, Date.parse(LAUNCH_INSTANT));
  return (
    <main className="prelaunch">
      <div className="prelaunch-top"><Brand /></div>
      {screen === "join" ? <div className="prelaunch-layout">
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
          <AuthForm join embedded onSwitch={() => setScreen("sign-in")} />
          <p className="prelaunch-status">The waiting queue and market access controls are still being prepared.</p>
        </div>
      </div> : <div className="prelaunch-layout prelaunch-sign-in-layout">
        <SignInVideo />
        <div>
          <AuthForm embedded onSwitch={() => setScreen("join")} />
          <p className="prelaunch-status">The waiting queue and market access controls are still being prepared.</p>
        </div>
      </div>}
    </main>
  );
}
