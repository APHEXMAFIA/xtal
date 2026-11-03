import type { Metadata } from "next";
import { connection } from "next/server";
import { readSitePause } from "@/lib/server/site-pause";
import { SitePause } from "@/components/site-pause";
import { SiteNotices } from "@/components/site-notices";
import "./globals.css";
export const metadata: Metadata = {
  title: "XTAL",
  description:
    "A closed-economy, fake-money ticker trading game. No real money, ever.",
};
export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  await connection();
  const paused = await readSitePause();
  return (
    <html lang="en">
      <body><SitePause initialPaused={paused}>{paused ? null : <><SiteNotices />{children}</>}</SitePause></body>
    </html>
  );
}
