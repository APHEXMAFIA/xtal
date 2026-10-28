// Server-only configuration. Never import this module from client components.
// Only NEXT_PUBLIC_* values may reach the browser; secrets must not use that prefix.

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing server environment variable ${name}`);
  return value;
}

export const env = {
  supabaseUrl: () => required('NEXT_PUBLIC_SUPABASE_URL'),
  supabasePublishableKey: () => required('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'),
  // Secret (service role) key: server routes only.
  supabaseSecretKey: () => required('SUPABASE_SECRET_KEY'),
  // Vercel sends `Authorization: Bearer ${CRON_SECRET}` to cron routes.
  cronSecret: () => required('CRON_SECRET'),
  // HMAC key for hashing client IPs before rate limiting; raw IPs are never stored.
  joinIpHmacSecret: () => required('JOIN_IP_HMAC_SECRET'),
};

export const INTERNAL_EMAIL_DOMAIN = 'xtal.local';
