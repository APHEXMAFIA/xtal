import type { Metadata } from "next";
import { AuthForm } from "@/components/auth-form";
export const metadata: Metadata = { title: 'Join XTAL', referrer: 'no-referrer', robots: { index: false, follow: false } };
export default function Join() {
  return <AuthForm join />;
}
