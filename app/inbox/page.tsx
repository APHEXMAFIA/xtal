import type { Metadata } from "next";
import { LiveAccount } from "@/components/live-account";
export const metadata: Metadata = {
  title: "Inbox · XTAL",
  robots: { index: false, follow: false },
};
export default function Inbox() {
  return <LiveAccount page="inbox" />;
}
