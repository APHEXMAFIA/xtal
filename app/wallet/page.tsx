import { LiveMarket } from "@/components/live-session";

export const dynamic = "force-dynamic";

export default function WalletPage() {
  return <LiveMarket initialPage="Portfolio" />;
}
