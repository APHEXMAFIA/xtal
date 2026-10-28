import test from "node:test";
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { AuthSubmission, authFormatError } from "../lib/auth-client";
const input = () => ({
  username: "  orbit_test  ",
  password: "test-only-password",
  code: Array.from(
    { length: 8 },
    () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[randomInt(31)],
  ).join(""),
});
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
test("format checks only syntax and UTF-8 password bytes", () => {
  const valid = input();
  assert.equal(authFormatError(true, valid), null);
  assert.ok(authFormatError(true, { ...valid, username: "a" }));
  assert.ok(authFormatError(true, { ...valid, password: "é".repeat(37) }));
  assert.ok(authFormatError(true, { ...valid, code: "0".repeat(8) }));
  assert.equal(
    authFormatError(false, { username: "orbit_test", password: "short" }),
    null,
  );
});
test("join sends only documented JSON fields once with same-origin credentials", async () => {
  const entry = input();
  let count = 0;
  const client = new AuthSubmission(async (path, options) => {
    count++;
    assert.equal(path, "/api/xtal/join");
    assert.equal(options?.method, "POST");
    assert.equal(options?.credentials, "same-origin");
    assert.equal(options?.referrerPolicy, "no-referrer");
    assert.deepEqual(JSON.parse(options?.body as string), {
      username: "orbit_test",
      password: entry.password,
      code: entry.code,
    });
    return reply({
      v: 1,
      joined: true,
      signedIn: true,
      username: "orbit_test",
    });
  });
  assert.deepEqual(await client.submit(true, entry), { destination: "/" });
  assert.equal(count, 1);
});
test("concurrent submission is suppressed and failures permit an explicit retry", async () => {
  let resolve!: (r: Response) => void;
  let count = 0;
  const client = new AuthSubmission(async () => {
    count++;
    return new Promise<Response>((done) => {
      resolve = done;
    });
  });
  const first = client.submit(true, input());
  assert.equal(await client.submit(true, input()), null);
  assert.equal(count, 1);
  resolve(reply({}, 400));
  await assert.rejects(first);
  const retry = client.submit(true, input());
  assert.equal(count, 2);
  resolve(
    reply({ v: 1, joined: true, signedIn: false, username: "orbit_test" }),
  );
  assert.deepEqual(await retry, { destination: "/sign-in" });
});
test("sign-in excludes invite data and uses the documented success destination", async () => {
  const client = new AuthSubmission(async (path, options) => {
    assert.equal(path, "/api/xtal/sign-in");
    assert.deepEqual(Object.keys(JSON.parse(options?.body as string)).sort(), [
      "password",
      "username",
    ]);
    return reply({ v: 1, signedIn: true, username: "orbit_test" });
  });
  assert.deepEqual(await client.submit(false, input()), { destination: "/" });
});
test("malformed, non-success and internal-address responses cannot authorize navigation", async () => {
  for (const response of [
    reply({}, 400),
    reply({}, 503),
    reply({ v: 1, joined: true, signedIn: true, username: "invalid@internal" }),
    reply({ v: 2, joined: true, signedIn: true, username: "orbit_test" }),
    reply({ v: 1, joined: true, signedIn: "true", username: "orbit_test" }),
    new Response("<html>Unavailable</html>"),
  ]) {
    const client = new AuthSubmission(async () => response);
    await assert.rejects(client.submit(true, input()));
  }
  const offline = new AuthSubmission(async () => {
    throw Error("offline");
  });
  await assert.rejects(offline.submit(true, input()));
});

test("the default transport calls fetch unbound, as browsers require", async () => {
  const real = globalThis.fetch;
  // Browsers reject fetch called with any `this` other than the global object.
  globalThis.fetch = function (this: unknown) {
    if (this !== undefined && this !== globalThis)
      throw new TypeError(
        "Failed to execute 'fetch' on 'Window': Illegal invocation",
      );
    return Promise.resolve(
      reply({ v: 1, signedIn: true, username: "orbit_test" }),
    );
  } as typeof fetch;
  try {
    assert.deepEqual(await new AuthSubmission().submit(false, input()), {
      destination: "/",
    });
  } finally {
    globalThis.fetch = real;
  }
});
