/** Frontend adapter for Claude's JOIN_HANDOFF.md v1 contracts. No credentials are logged. */
import { forgetMarket } from "./market-memory";
export const JOIN_FAILURE =
  "That didn't work. Check your invite code, or try a different username. Already joined? Sign in instead.";
export const SIGN_IN_FAILURE =
  "Couldn't sign in. Check your username and password, then try again.";
export type AuthInput = { username: string; password: string; code?: string };
export type AuthResult = { destination: "/" | "/sign-in" };
export function authFormatError(
  join: boolean,
  input: AuthInput,
): string | null {
  if (!/^[a-z0-9_]{3,20}$/.test(input.username.trim().toLowerCase()))
    return "Usernames need 3–20 letters, numbers, or underscores.";
  const bytes = new TextEncoder().encode(input.password).length;
  if (join && (bytes < 8 || bytes > 72))
    return "Use a password of 8–72 bytes. Some characters use more than one byte.";
  if (!join && !input.password) return "Enter your password.";
  if (
    join &&
    !/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(
      (input.code || "").trim().toUpperCase(),
    )
  )
    return "Enter an eight-character invite code using letters and numbers, excluding 0, O, 1, and I.";
  return null;
}
/** One in-flight request, no retries; server alone validates account/code availability. */
export class AuthSubmission {
  private pending = false;
  constructor(
    private transport: typeof fetch = (input, init) => fetch(input, init),
  ) {}
  async submit(join: boolean, input: AuthInput): Promise<AuthResult | null> {
    if (this.pending) return null;
    this.pending = true;
    // Whoever signs in next must not see the last account's screen.
    forgetMarket();
    try {
      const username = input.username.trim().toLowerCase();
      const body = join
        ? {
            username,
            password: input.password,
            code: (input.code || "").trim().toUpperCase(),
          }
        : { username, password: input.password };
      const response = await this.transport(
        join ? "/api/xtal/join" : "/api/xtal/sign-in",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          cache: "no-store",
          referrerPolicy: "no-referrer",
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!response.ok) throw Error("Authentication failed");
      const data: unknown = await response.json();
      if (!data || typeof data !== "object") throw Error("Invalid response");
      const result = data as Record<string, unknown>;
      if (
        result.v !== 1 ||
        typeof result.username !== "string" ||
        !/^[a-z0-9_]{3,20}$/.test(result.username)
      )
        throw Error("Invalid response");
      if (
        join
          ? result.joined !== true || typeof result.signedIn !== "boolean"
          : result.signedIn !== true
      )
        throw Error("Invalid response");
      return { destination: result.signedIn ? "/" : "/sign-in" };
    } finally {
      this.pending = false;
    }
  }
}

export function signInDestination(next?: string) {
  return next === "/profile" || next === "/settings" || next === "/friends" ? next : "/";
}
