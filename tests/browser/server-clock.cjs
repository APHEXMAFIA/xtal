// Controlled time in this isolated test server process only. Never changes the system clock.
if (["after-opening", "before-cutoff"].includes(process.env.XTAL_BROWSER_TEST_CLOCK)) {
  const original = Date.now.bind(Date);
  const start = original();
  const opening = Date.parse(process.env.XTAL_BROWSER_TEST_CLOCK === "after-opening" ? "2026-11-02T15:01:00Z" : "2026-11-01T20:00:00Z");
  Date.now = () => opening + original() - start;
}
