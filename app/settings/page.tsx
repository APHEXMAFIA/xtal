import { LiveAccount } from "@/components/live-account";
import type { Metadata } from "next";
import { SettingsPage } from "@/components/settings-page";
import { PreferencesProvider } from "@/components/preferences-provider";
import { DEMO_PREFERENCE_SCOPE } from "@/lib/preferences";
export const metadata: Metadata = {
  title: "Settings · XTAL",
  robots: { index: false, follow: false },
};
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ preview?: string; storage?: string }>;
}) {
  const query = await searchParams;
  const preview =
    process.env.NODE_ENV === "development" && query.preview === "1";
  if (!preview) return <LiveAccount page="settings" />;
  const username = preview
    ? (await import("@/lib/profile-fixtures")).demoProfileUsername
    : undefined;
  return (
    <PreferencesProvider
      scope={preview ? DEMO_PREFERENCE_SCOPE : null}
      storageBlocked={preview && query.storage === "blocked"}
    >
      <SettingsPage
        preview={preview}
        username={username}
        accountProfile={(await import("@/lib/profile-fixtures")).demoProfile}
      />
    </PreferencesProvider>
  );
}
