import { AuthForm } from "@/components/auth-form";
// Only known in-app destinations are honored after sign-in (no open redirects).
const RETURN_PATHS = new Set(["/profile"]);
export default async function SignIn({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  return <AuthForm next={next && RETURN_PATHS.has(next) ? next : undefined} />;
}
