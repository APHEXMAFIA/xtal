import { PrelaunchPreview } from "@/components/prelaunch-preview";
import { LAUNCH_INSTANT } from "@/lib/prelaunch";
import { hasSession, userClient } from "@/lib/server/supabase";
import { pageFromView } from "@/lib/navigation";
import { LiveMarket } from "@/components/live-session";
import { PreferencesProvider } from "@/components/preferences-provider";
import { DEMO_PREFERENCE_SCOPE } from "@/lib/preferences";
import { TradingApp } from "@/components/trading-app";
export const dynamic = "force-dynamic";
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ preview?: string; review?: string; perf?: string; view?: string }>;
}) {
  const query = await searchParams;
  const preview =
    process.env.NODE_ENV === "development" && query.preview === "1";
  const initialPage = pageFromView(query.view);
  if (!preview) {
    let serverTime = Date.now();
    try {
      const client = await userClient();
      if (await hasSession(client)) {
        const { data, error } = await client.rpc("launch_queue_status");
        if (!error && typeof data?.server_time === "string" && Number.isFinite(Date.parse(data.server_time))) serverTime = Date.parse(data.server_time);
        if (!error && data?.admitted === true) return <LiveMarket initialPage={initialPage} />;
        return <PrelaunchPreview serverTime={serverTime} />;
      }
      if (serverTime >= Date.parse(LAUNCH_INSTANT)) return <LiveMarket initialPage={initialPage} />;
    } catch { /* Fail closed while admission cannot be verified. */ }
    return <PrelaunchPreview serverTime={serverTime} />;
  }
  if (query.review === "1") {
    const { MarketReview } = await import("@/components/market-review");
    if (query.perf === "1") {
      const { PerformanceReview } = await import("@/components/performance-review");
      return <PerformanceReview><MarketReview startAt={Date.now()} initialPage={initialPage} /></PerformanceReview>;
    }
    return <MarketReview startAt={Date.now()} initialPage={initialPage} />;
  }
  const fixtures = preview ? await import("@/lib/fixtures") : null;
  return (
    <PreferencesProvider scope={preview ? DEMO_PREFERENCE_SCOPE : null}>
      <TradingApp
        initialPage={initialPage}
        tickers={fixtures?.demoTickers ?? []}
        popularIds={fixtures?.demoPopularIds ?? []}
        preview={preview}
        accountUsername={
          preview
            ? (await import("@/lib/profile-fixtures")).demoProfileUsername
            : undefined
        }
      />
    </PreferencesProvider>
  );
}
