import { LiveMarket } from "@/components/live-session";
import { PreferencesProvider } from "@/components/preferences-provider";
import { DEMO_PREFERENCE_SCOPE } from "@/lib/preferences";
import { TradingApp } from "@/components/trading-app";
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ preview?: string; review?: string }>;
}) {
  const query = await searchParams;
  const preview =
    process.env.NODE_ENV === "development" && query.preview === "1";
  if (!preview) return <LiveMarket />;
  if (query.review === "1") {
    const { MarketReview } = await import("@/components/market-review");
    return <MarketReview />;
  }
  const fixtures = preview ? await import("@/lib/fixtures") : null;
  return (
    <PreferencesProvider scope={preview ? DEMO_PREFERENCE_SCOPE : null}>
      <TradingApp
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
