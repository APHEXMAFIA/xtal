/** Local development fixture checks plus real local routes using an existing synthetic account. Never creates accounts or orders. */
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  let checks = 0;
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const base = process.env.XTAL_BROWSER_BASE || "http://127.0.0.1:3504";
  if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname))
    throw Error("Loopback XTAL only");
  const username = process.env.XTAL_SYNTHETIC_USERNAME,
    password = process.env.XTAL_SYNTHETIC_PASSWORD;
  if (!username || !password)
    throw Error("Supply an existing isolated synthetic account");
  await page.goto(base + "/friends?preview=1&state=slow");
  await page.getByRole("button", { name: "Accept", exact: true }).waitFor();
  await page
    .getByRole("button", { name: "Accept", exact: true })
    .dblclick({ force: true });
  await page.getByText("Friend request accepted.", { exact: true }).waitFor();
  assert.equal(
    await page
      .locator(".friends-section")
      .filter({ has: page.getByRole("heading", { name: "Your friends" }) })
      .getByRole("button", { name: "pixel_qa", exact: true })
      .count(),
    1,
  );
  checks++;
  await page.goto(base + "/friends?preview=1");
  await page.getByRole("button", { name: "Decline", exact: true }).click();
  await page.getByText("Request declined.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByText("Friend removed.", { exact: true }).waitFor();
  checks++;
  for (const [name, text] of [
    ["orbit", "That is your username. Search for another player."],
    ["limited_qa", "Search is temporarily limited. Try again shortly."],
    ["expired_qa", "Sign in to see Friends"],
  ]) {
    await page.getByLabel("Find a player").fill(name);
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByText(text, { exact: true }).waitFor();
    checks++;
  }
  await page.goto(base + "/?preview=1&review=1&view=leaderboard");
  await page.getByLabel("Rank by").selectOption("cash");
  await page
    .getByRole("columnheader", { name: "Available cash", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("columnheader", { name: "Return", exact: true })
      .count(),
    0,
  );
  checks++;
  for (const width of [390, 768, 1125, 1440]) {
    await page.setViewportSize({ width, height: 853 });
    await page.goto(base + "/?preview=1&review=1");
    await page.locator(".ticker-card").first().click();
    const d = page.getByRole("dialog");
    await d.locator(".side-switch .sell").click();
    await page.waitForFunction(
      () =>
        document
          .querySelector(".side-switch .sell")
          ?.getAttribute("aria-pressed") === "true",
    );
    await d.getByRole("button", { name: /Use all / }).click();
    const input = d.getByLabel("Coins to sell");
    assert.ok((await input.inputValue()).length);
    const gap = await page
      .locator(".trade-shortcuts")
      .evaluate((el) => el.getBoundingClientRect().height);
    assert.ok(gap < 110);
    await d.locator(".trade-button").scrollIntoViewIfNeeded();
    const box = await d.locator(".trade-button").boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 853);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({ path: `/tmp/xtal-ticket-settled-${width}.png` });
    checks++;
  }
  // Real route integration against the owned synthetic local Auth account; no orders.
  await page.goto(base + "/sign-in");
  const login = await page.request.post(base + "/api/xtal/sign-in", {
    headers: { origin: base },
    data: { username, password },
  });
  assert.equal(login.status(), 200);
  checks++;
  await page.goto(base + "/settings");
  await page.getByRole("heading", { name: username, exact: true }).waitFor();
  assert.equal(await page.getByText("Demo", { exact: true }).count(), 0);
  checks++;
  await page.goto(base + "/profile");
  await page.getByRole("heading", { name: "Profile", exact: true }).waitFor();
  await page.getByText(username, { exact: true }).first().waitFor();
  checks++;
  await page.goto(base + "/friends");
  await page
    .getByRole("heading", { name: "Friends isn’t available yet", exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Search", exact: true }).count(),
    0,
  );
  checks++;
  await page.goto(base + "/?view=leaderboard");
  await page.getByLabel("Rank by").waitFor();
  assert.equal(
    await page.locator("#leaderboard-sort option[value=cash]").isDisabled(),
    true,
  );
  checks++;
  console.log(JSON.stringify({ checks, pageErrors: errors }));
  assert.equal(errors.length, 0);
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
