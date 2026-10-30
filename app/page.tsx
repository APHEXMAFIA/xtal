import { PrelaunchPreview } from "@/components/prelaunch-preview";
import { LAUNCH_INSTANT } from "@/lib/prelaunch";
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
  if (!preview && Date.now() < Date.parse(LAUNCH_INSTANT)) return <PrelaunchPreview serverTime={Date.now()} />;
  if (!preview) return <LiveMarket initialPage={initialPage} />;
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
