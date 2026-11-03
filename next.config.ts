import type { NextConfig } from 'next';

// Response headers for every page and API route (checked by tests/security-headers.test.ts).
// No script-src CSP yet: Next injects inline bootstrap scripts, and a nonce-based policy needs a frontend change
// (tracked in docs/LAUNCH_AUDIT_2026-10-29.md). frame-ancestors + X-Frame-Options stop the trade screen being framed.
const COMMON = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

const nextConfig: NextConfig = {
  async headers() {
    return [
      // /join carries the invite code in its URL, /link/prism Prism's one-time code: never send them as a referrer.
      { source: '/join', headers: [...COMMON, { key: 'Referrer-Policy', value: 'no-referrer' }] },
      { source: '/link/prism', headers: [...COMMON, { key: 'Referrer-Policy', value: 'no-referrer' }] },
      { source: '/((?!join$|link/prism$).*)', headers: [...COMMON, { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' }] },
    ];
  },
};
export default nextConfig;
