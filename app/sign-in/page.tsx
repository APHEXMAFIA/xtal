import { AuthForm } from "@/components/auth-form";
import { signInDestination } from "@/lib/auth-client";
// Only known in-app destinations are honored after sign-in (no open redirects).
export default async function SignIn({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  const destination = signInDestination(next);
  return <AuthForm next={destination === "/" ? undefined : destination} />;
}
