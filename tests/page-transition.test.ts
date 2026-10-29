import test from "node:test";
import assert from "node:assert/strict";
import { PageTransition, type StartPageTransition } from "../lib/page-transition";

test("rapid navigation only commits the latest deferred page and cancels the previous snapshot", () => {
  const callbacks: (() => void)[] = [], pages: string[] = [];
  let skipped = 0;
  const start: StartPageTransition = update => {
    callbacks.push(update);
    return {skipTransition: () => { skipped++; }, finished: new Promise(() => {})};
  };
  const motion = new PageTransition();
  motion.run(() => pages.push("Portfolio"), false, start);
  motion.run(() => pages.push("Market"), false, start);
  callbacks.forEach(fn => fn());
  assert.deepEqual(pages, ["Market"]);
  assert.equal(skipped, 1);
  motion.cancel();
});

test("reduced motion, unsupported APIs and capture failure commit once without waiting", () => {
  let commits = 0, snapshots = 0;
  const motion = new PageTransition();
  motion.run(() => commits++, true, () => { snapshots++; throw Error(); });
  motion.run(() => commits++, false);
  motion.run(() => commits++, false, update => { update(); throw Error("capture unavailable"); });
  assert.equal(commits, 3);
  assert.equal(snapshots, 0);
});

test("unmount cancellation prevents late page commits", () => {
  let late = () => {}, commits = 0;
  const motion = new PageTransition();
  motion.run(() => commits++, false, update => {
    late = update;
    return { skipTransition() {}, finished: Promise.reject(Error("interrupted")) };
  });
  motion.cancel(); late();
  assert.equal(commits, 0);
});
