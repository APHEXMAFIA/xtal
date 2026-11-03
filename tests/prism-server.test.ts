// Server helpers for the Prism link: encryption round trip and tamper detection, PKCE S256, the Allow URL,
// and the off switch when configuration is missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { authorizeUrl, newLinkSecrets, open, prismConfig, seal } from "../lib/server/prism";

const key = randomBytes(32);

test("seal/open round trip; a fresh IV each time; tampering or the wrong key fails", () => {
  const a = seal("plk_secret", key), b = seal("plk_secret", key);
  assert.notEqual(a, b);
  assert.equal(open(a, key), "plk_secret");
  assert.ok(!a.includes("plk_secret"));
  const raw = Buffer.from(a.slice(3), "base64url");
  raw[14] ^= 1;
  assert.throws(() => open("v1." + raw.toString("base64url"), key));
  assert.throws(() => open(a, randomBytes(32)));
  assert.throws(() => open("v0.abc", key));
});

test("PKCE S256: challenge is base64url(sha256(verifier)); 43-character values", () => {
  const { state, verifier, challenge } = newLinkSecrets();
  for (const v of [state, verifier, challenge]) assert.match(v, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(challenge, createHash("sha256").update(verifier).digest("base64url"));
});

test("Allow URL carries exactly the agreed parameters", () => {
  const cfg = { baseUrl: "https://prismchat.vercel.app", clientId: "xtal", clientSecret: "s", redirectUri: "https://xtal-market.vercel.app/link/prism", encKey: key };
  const u = new URL(authorizeUrl(cfg, "st", "ch"));
  assert.equal(u.origin + u.pathname, "https://prismchat.vercel.app/link");
  assert.deepEqual(Object.fromEntries(u.searchParams), {
    client_id: "xtal", redirect_uri: "https://xtal-market.vercel.app/link/prism", state: "st", code_challenge: "ch", code_challenge_method: "S256",
  });
});

test("missing or malformed configuration turns the feature off", () => {
  const saved = { ...process.env };
  try {
    for (const k of ["PRISM_BASE_URL", "PRISM_CLIENT_ID", "PRISM_CLIENT_SECRET", "PRISM_REDIRECT_URI", "PRISM_KEY_ENCRYPTION_KEY"]) delete process.env[k];
    assert.equal(prismConfig(), null);
    Object.assign(process.env, { PRISM_BASE_URL: "https://prismchat.vercel.app/", PRISM_CLIENT_ID: "xtal", PRISM_CLIENT_SECRET: "s", PRISM_REDIRECT_URI: "https://xtal-market.vercel.app/link/prism", PRISM_KEY_ENCRYPTION_KEY: "short" });
    assert.equal(prismConfig(), null);
    process.env.PRISM_KEY_ENCRYPTION_KEY = randomBytes(32).toString("base64url");
    assert.equal(prismConfig()?.baseUrl, "https://prismchat.vercel.app");
  } finally {
    process.env = saved;
  }
});
