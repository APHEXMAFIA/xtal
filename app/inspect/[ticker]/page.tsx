import { LiveMarket } from "@/components/live-session";
import { PreferencesProvider } from "@/components/preferences-provider";
import { DEMO_PREFERENCE_SCOPE } from "@/lib/preferences";
import { notFound } from "next/navigation";
import { InspectTicker } from "@/components/inspect-ticker";
import { parseChartRange } from "@/lib/chart";
export default async function InspectPage({
  params,
  searchParams,
}: {
  params: Promise<{ ticker: string }>;
  searchParams: Promise<{ preview?: string; range?: string; review?: string }>;
}) {
  const [path, query] = await Promise.all([params, searchParams]);
  const preview =
    process.env.NODE_ENV === "development" && query.preview === "1";
  if (!preview)
    return (
      <LiveMarket
        inspectId={path.ticker}
        initialRange={parseChartRange(query.range)}
      />
    );
  if (query.review === "1") {
    const { MarketReview } = await import("@/components/market-review");
    return (
      <MarketReview
        startAt={Date.now()}
        inspectId={path.ticker}
        range={parseChartRange(query.range)}
      />
    );
  }
  const ticker = preview
    ? (await import("@/lib/fixtures")).demoTickers.find(
        (t) => t.id === path.ticker,
      )
    : null;
  if (preview && !ticker) notFound();
  return (
    <PreferencesProvider scope={preview ? DEMO_PREFERENCE_SCOPE : null}>
      <InspectTicker
        ticker={ticker ?? null}
        preview={preview}
        initialRange={parseChartRange(query.range)}
        accountUsername={
          preview
            ? (await import("@/lib/profile-fixtures")).demoProfileUsername
            : undefined
        }
      />
    </PreferencesProvider>
  );
}
