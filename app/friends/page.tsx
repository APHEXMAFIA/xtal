import type { Metadata } from "next";
import { LiveAccount } from "@/components/live-account";
export const metadata: Metadata = {
  title: "Friends · XTAL",
  robots: { index: false, follow: false },
};
export default async function Friends({
  searchParams,
}: {
  searchParams: Promise<{
    preview?: string;
    username?: string;
    state?: string;
  }>;
}) {
  const query = await searchParams;
  if (process.env.NODE_ENV === "development" && query.preview === "1") {
    const { FriendsPreview } = await import("@/components/friends-preview");
    return (
      <FriendsPreview
        initialUsername={query.username}
        scenario={
          ["empty", "error-once", "slow"].includes(query.state ?? "")
            ? query.state
            : "default"
        }
      />
    );
  }
  return <LiveAccount page="friends" initialUsername={query.username} />;
}
