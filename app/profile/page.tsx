import { LiveAccount } from "@/components/live-account";
import { PreferencesProvider } from "@/components/preferences-provider";
import { DEMO_PREFERENCE_SCOPE } from "@/lib/preferences";
import type { Metadata } from "next";
import { ProfilePage } from "@/components/profile-page";
export const metadata: Metadata = {
  title: "Profile · XTAL",
  robots: { index: false, follow: false },
};
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ preview?: string; state?: string }>;
}) {
  const query = await searchParams;
  const preview =
    process.env.NODE_ENV === "development" && query.preview === "1";
  if (!preview) return <LiveAccount page="profile" />;
  const fixtures = await import("@/lib/profile-fixtures");
  const scenario =
    fixtures.profileScenarios.find((state) => state === query.state) ||
    "default";
  return (
    <PreferencesProvider scope={DEMO_PREFERENCE_SCOPE}>
      <ProfilePage
        key={scenario}
        preview
        fixture={fixtures.profileFixture(scenario)}
        scenario={scenario}
      />
    </PreferencesProvider>
  );
}
