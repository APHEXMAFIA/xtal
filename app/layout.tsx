import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "XTAL",
  description:
    "A closed-economy, fake-money ticker trading game. No real money, ever.",
};
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
