/** Development-only UI checks with labeled fictional transports. No orders or account creation. */
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const base = process.env.XTAL_BROWSER_BASE || "http://127.0.0.1:3504";
if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname))
  throw Error("Use a local XTAL development server only");
(async () => {
  const browser = await chromium.launch({
    headless: true,
    channel: process.env.XTAL_BROWSER_CHANNEL || "chrome",
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let checks = 0;
  async function check(fn) {
    await fn();
    checks++;
  }
  await page.goto(base + "/settings?preview=1");
  await check(async () => {
    await page.getByLabel("Default chart range").selectOption("1440");
    await page.getByLabel("Market layout").selectOption("compact");
    await page
      .getByRole("button", { name: "Save changes", exact: true })
      .click();
    await page.getByText("Saved in this browser.", { exact: true }).waitFor();
    await page.reload();
    assert.equal(
      await page.getByLabel("Default chart range").inputValue(),
      "1440",
    );
    assert.equal(
      await page.getByLabel("Market layout").inputValue(),
      "compact",
    );
  });
  await check(async () => {
    await page.getByLabel("Market layout").selectOption("comfortable");
    await page.getByRole("button", { name: "Discard changes" }).click();
    assert.equal(
      await page.getByLabel("Market layout").inputValue(),
      "compact",
    );
  });
  await check(async () => {
    await page
      .getByRole("button", { name: "Reset preferences", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Reset preferences", exact: true })
      .click();
    await page
      .getByText("Interface preferences reset in this browser.", {
        exact: true,
      })
      .waitFor();
    assert.equal(
      await page.getByLabel("Default chart range").inputValue(),
      "60",
    );
  });
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(base + "/settings?preview=1");
    await check(async () =>
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ),
    );
    await page.screenshot({
      path: `/tmp/xtal-settings-${width}.png`,
      fullPage: true,
    });
  }
  await page.goto(base + "/settings?preview=1&storage=blocked");
  await page.getByLabel("Market layout").selectOption("compact");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await check(
    async () =>
      await page
        .getByText(
          "Changes were not saved. Try again when browser storage is available.",
          { exact: true },
        )
        .waitFor(),
  );
  await page.goto(base + "/friends?preview=1");
  await page.getByRole("button", { name: "pixel_qa", exact: true }).waitFor();
  const section = (name) =>
    page
      .locator(".friends-section")
      .filter({ has: page.getByRole("heading", { name, exact: false }) });
  await check(async () => {
    const trigger = page.getByRole("button", { name: "orbit_qa", exact: true });
    await trigger.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.ok(
      !(await dialog.innerText()).match(
        /cash|holding|trade|password|invitation/i,
      ),
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(
      await trigger.evaluate((el) => el === document.activeElement),
      true,
    );
  });
  await check(async () => {
    await section("Friend requests")
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    await page.getByText("Friend request accepted.", { exact: true }).waitFor();
    await section("Your friends")
      .getByRole("button", { name: "pixel_qa", exact: true })
      .waitFor();
  });
  await check(async () => {
    const row = section("Your friends")
      .locator("li")
      .filter({
        has: page.getByRole("button", { name: "orbit_qa", exact: true }),
      });
    await row.getByRole("button", { name: "Block", exact: true }).click();
    await page.getByText("Player blocked.", { exact: true }).waitFor();
    assert.equal(
      await section("Your friends")
        .getByRole("button", { name: "orbit_qa", exact: true })
        .count(),
      0,
    );
    await section("Blocked players")
      .getByRole("button", { name: "Unblock", exact: true })
      .click();
    await page.getByText("Player unblocked.", { exact: true }).waitFor();
    await section("Your friends")
      .getByRole("button", { name: "orbit_qa", exact: true })
      .waitFor();
  });
  await check(async () => {
    await page.getByLabel("Find a player").fill("nova_qa");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page
      .getByRole("button", { name: "Send request", exact: true })
      .click();
    await page.getByText("Request sent.", { exact: true }).waitFor();
    const row = section("Sent requests")
      .locator("li")
      .filter({
        has: page.getByRole("button", { name: "nova_qa", exact: true }),
      });
    await row
      .getByRole("button", { name: "Cancel request", exact: true })
      .click();
    await page
      .getByText("Request is no longer pending.", { exact: true })
      .waitFor();
  });
  await check(async () => {
    await page.getByLabel("Find a player").fill("missing_qa");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page
      .getByText("Player unavailable. Check the exact username.", {
        exact: true,
      })
      .waitFor();
  });
  await page.screenshot({ path: "/tmp/xtal-friends-1440.png", fullPage: true });
  await page.goto(base + "/friends?preview=1&state=error-once");
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await check(async () => {
    await page.getByRole("button", { name: "Refresh list" }).waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Accept", exact: true })
        .isDisabled(),
      true,
    );
    await page.getByRole("button", { name: "Refresh list" }).click();
    await page.waitForFunction(
      () => !document.querySelector(".friend-actions button")?.disabled,
    );
  });
  await page.goto(base + "/friends?preview=1&state=empty");
  await check(
    async () =>
      await page
        .getByText("No friends yet. Search for a player to send a request.", {
          exact: true,
        })
        .waitFor(),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/friends?preview=1");
  await page.getByRole("button", { name: "Accept", exact: true }).waitFor();
  await check(async () =>
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ),
  );
  await page.screenshot({ path: "/tmp/xtal-friends-390.png", fullPage: true });
  await page.goto(base + "/?preview=1&review=1");
  await page.locator(".ticker-card").first().click();
  await page.getByRole("dialog").waitFor();
  await check(async () =>
    assert.equal(
      await page
        .getByRole("button", { name: "30 minutes", exact: true })
        .count(),
      0,
    ),
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sell", exact: true })
    .first()
    .click();
  await page.screenshot({ path: "/tmp/xtal-ticket-390.png", fullPage: true });
  console.log(JSON.stringify({ checks, pageErrors: errors }));
  assert.equal(errors.length, 0);
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
