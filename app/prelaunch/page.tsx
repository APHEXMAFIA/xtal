import { notFound } from "next/navigation";
import { PrelaunchPreview } from "@/components/prelaunch-preview";

export const dynamic = "force-dynamic";
export default async function Prelaunch({ searchParams }: { searchParams: Promise<{ preview?: string }> }) {
  if (process.env.NODE_ENV !== "development" || (await searchParams).preview !== "1") notFound();
  return <PrelaunchPreview serverTime={Date.now()} />;
}
