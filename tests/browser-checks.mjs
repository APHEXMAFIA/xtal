/** Run through the Codex browser session: runBrowserChecks(tab, viewport).
 * tab is a cua Browser Tab; viewport is its browser's viewport capability.
 * Uses the running development app only. No backend mocks or external calls.
 */
export async function runBrowserChecks(tab, viewport, baseURL = "http://127.0.0.1:3000") {
  const results = [];
  const verify = (name, passed) => {
    results.push({ name, passed: Boolean(passed) });
    if (!passed) throw new Error(name);
  };
  const button = (name) =>
    tab.playwright.getByRole("button", { name, exact: true }).first();
  const input = (name) =>
    tab.playwright.getByRole("textbox", { name, exact: true });
  const focus = () =>
    tab.playwright.evaluate(() => ({
      label: document.activeElement?.getAttribute("aria-label"),
      text: document.activeElement?.textContent,
      modal: !!document.activeElement?.closest("dialog"),
    }));
  await tab.goto(`${baseURL}/?preview=1`);
  await tab.playwright
    .getByRole("button", { name: "Preview BRICK, Brick by Brick", exact: true })
    .waitFor({ state: "visible" });
  await viewport.set({ width: 1440, height: 1000 });
  verify(
    "sidebar order",
    JSON.stringify(
      await tab.playwright.locator("[data-nav]").allTextContents(),
    ) ===
      JSON.stringify([
        "MarketMarket",
        "PortfolioPortfolio",
        "LeaderboardLeaderboard",
      ]),
  );
  for (const width of [1440, 1024, 768, 390]) {
    await viewport.set({ width, height: 900 });
    verify(
      `${width}: no horizontal overflow`,
      await tab.playwright.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    verify(
      `${width}: local Nunito, white surfaces, 18px cards`,
      await tab.playwright.evaluate(
        () =>
          document.fonts.check("750 28px Nunito") &&
          getComputedStyle(document.body).fontFamily.includes("Nunito") &&
          getComputedStyle(document.body).backgroundColor ===
            "rgb(255, 255, 255)" &&
          getComputedStyle(document.querySelector(".ticker-card"))
            .borderRadius === "18px",
      ),
    );
  }
  await viewport.set({ width: 1440, height: 1000 });
  verify(
    "Popular hidden without ranking contract",
    (await button("Popular").count()) === 0,
  );
  await tab.playwright
    .getByRole("searchbox", { name: "Search tickers" })
    .fill("void");
  verify(
    "search filters all tickers",
    (await tab.playwright.locator(".ticker-card").count()) === 1,
  );
  await tab.playwright
    .getByRole("searchbox", { name: "Search tickers" })
    .fill("no match");
  await button("Clear search and filters").click();
  verify(
    "clear resets search and filter",
    (await tab.playwright.locator(".ticker-card").count()) === 6,
  );
  verify("collapse control removed", (await button("Collapse sidebar").count()) === 0 && (await button("Expand sidebar").count()) === 0);
  await button("Preview BRICK, Brick by Brick").click();
  await tab.playwright.getByRole("dialog").waitFor({ state: "visible" });
  verify(
    "dialog remains open",
    await tab.playwright.getByRole("dialog").isVisible(),
  );
  await input("Cash to spend").fill("125");
  await button("Sell").click();
  verify(
    "cash is not reinterpreted as coins",
    (await input("Coins to sell").getAttribute("value")) === "",
  );
  await input("Coins to sell").fill("25");
  await button("Buy").click();
  verify(
    "buy value restored",
    (await input("Cash to spend").getAttribute("value")) === "125",
  );
  await button("Sell").click();
  verify(
    "sell value restored",
    (await input("Coins to sell").getAttribute("value")) === "25",
  );
  for (const value of ["", "0", "-1", "1.5", "9223372036854775808"]) {
    await input("Coins to sell").fill(value);
    await tab.playwright.locator(".trade-button").click();
    verify(
      `invalid amount ${value || "(empty)"}`,
      (await input("Coins to sell").getAttribute("aria-invalid")) === "true",
    );
  }
  await input("Coins to sell").fill("9007199254740993");
  await tab.playwright.locator(".trade-button").click();
  verify(
    "large integer preserved and no order submitted",
    (await input("Coins to sell").getAttribute("value")) ===
      "9007199254740993" &&
      (await tab.playwright
        .getByText("No order submitted.", { exact: false })
        .isVisible()),
  );
  // With Chatter closed, the popup's first control is its message button and the trade form is last.
  const popup = tab.playwright.getByRole("dialog");
  const hideChatter = popup.getByRole("button", { name: "Hide chatter", exact: true });
  if (await hideChatter.count()) await hideChatter.click();
  await tab.playwright.locator(".trade-button").press("Tab");
  verify("Tab wraps forward", (await focus()).label === "Show chatter");
  await popup.getByRole("button", { name: "Show chatter", exact: true }).press("Shift+Tab");
  verify("Tab wraps backward", (await focus()).text === "Sell");
  await tab.playwright.locator(".trade-button").press("Escape");
  verify(
    "Escape closes",
    (await tab.playwright.getByRole("dialog").count()) === 0,
  );
  verify(
    "opening card regains focus",
    (await focus()).label === "Preview BRICK, Brick by Brick",
  );
  await button("Preview BRICK, Brick by Brick").click();
  await tab.playwright.getByRole("dialog").waitFor({ state: "visible" });
  await button("Close ticker preview").click();
  verify(
    "close button closes",
    (await tab.playwright.getByRole("dialog").count()) === 0,
  );
  await viewport.set({ width: 390, height: 844 });
  await button("Open navigation").press("Enter");
  await button("Leaderboard").press("Tab");
  verify(
    "mobile menu traps focus",
    await tab.playwright.evaluate(
      () => !!document.activeElement?.closest("#sidebar"),
    ),
  );
  await tab.playwright
    .getByRole("link", { name: "XTAL market", exact: true })
    .press("Escape");
  verify(
    "mobile Escape returns focus",
    (await focus()).label === "Open navigation",
  );
  for (const page of [
    "Portfolio",
    "Leaderboard",
    "Market",
  ]) {
    await button("Open navigation").press("Enter");
    await button(page).click();
    verify(
      `mobile navigation: ${page}`,
      await tab.playwright
        .getByRole("heading", { level: 1, name: page, exact: true })
        .isVisible(),
    );
    verify(
      `${page}: no overflow`,
      await tab.playwright.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  }
  await button("Preview BRICK, Brick by Brick").click();
  await tab.playwright.getByRole("dialog").waitFor({ state: "visible" });
  await input("Cash to spend").fill("100");
  await viewport.set({ width: 390, height: 430 });
  await input("Cash to spend").click();
  verify(
    "short mobile viewport: dialog fits",
    await tab.playwright.evaluate(() => {
      const d = document.querySelector("dialog");
      const r = d.getBoundingClientRect();
      return (
        r.left >= 0 &&
        r.right <= innerWidth &&
        d.scrollWidth <= d.clientWidth &&
        r.height <= innerHeight
      );
    }),
  );
  await button("Close ticker preview").click();
  await viewport.set({ width: 1440, height: 1000 });
  return results;
}

export async function runInspectionChecks(tab, viewport, baseURL = "http://127.0.0.1:3000") {
  const results = [];
  const verify = (name, passed) => {
    results.push({ name, passed: Boolean(passed) });
    if (!passed) throw new Error(name);
  };
  const button = (name) =>
    tab.playwright.getByRole("button", { name, exact: true }).first();
  await tab.goto(`${baseURL}/?preview=1`);
  await button("Preview BRICK, Brick by Brick").waitFor({ state: "visible" });
  await viewport.set({ width: 1440, height: 1000 });
  verify(
    "card subtitles removed",
    (await tab.playwright
      .locator(".ticker-card .ticker-name > span")
      .count()) === 0,
  );
  verify(
    "card footer actions removed",
    (await tab.playwright.locator(".card-bottom").count()) === 0,
  );
  const allPoints = await tab.playwright
    .locator(".ticker-card .trend polyline")
    .first()
    .getAttribute("points");
  await button("10 minutes").click();
  verify(
    "Market range changes sample chart",
    (await tab.playwright
      .locator(".ticker-card .trend polyline")
      .first()
      .getAttribute("points")) !== allPoints,
  );
  verify(
    "Market range selected",
    (await button("10 minutes").getAttribute("aria-pressed")) === "true",
  );
  await button("Preview BRICK, Brick by Brick").click();
  const dialog = tab.playwright.getByRole("dialog");
  await dialog.waitFor({ state: "visible" });
  await dialog.getByRole("button", { name: "30 minutes", exact: true }).click();
  verify(
    "preview range selected",
    (await dialog
      .getByRole("button", { name: "30 minutes", exact: true })
      .getAttribute("aria-pressed")) === "true",
  );
  const amount = dialog.getByRole("textbox", {
    name: "Cash to spend",
    exact: true,
  });
  await amount.fill("125");
  await amount.fill("12a3");
  verify(
    "mixed paste rejected without reinterpretation",
    (await amount.getAttribute("value")) === "125",
  );
  verify(
    "invalid input explained",
    (await amount.getAttribute("aria-invalid")) === "true",
  );
  await amount.fill("250");
  verify(
    "digit input accepted",
    (await amount.getAttribute("value")) === "250" &&
      (await amount.getAttribute("aria-invalid")) === "false",
  );
  await dialog
    .getByRole("link", { name: "Inspect chart ↗", exact: true })
    .click();
  await tab.playwright
    .getByRole("heading", { name: "BRICK", level: 1, exact: true })
    .waitFor({ state: "visible" });
  await dialog.waitFor({ state: "detached" });
  verify(
    "inspect receives range",
    (await button("30 minutes").getAttribute("aria-pressed")) === "true",
  );
  verify(
    "expanded chart larger than preview",
    await tab.playwright.evaluate(
      () =>
        document.querySelector(".inspect-chart .trend").getBoundingClientRect()
          .height >= 280,
    ),
  );
  for (const label of ["10 minutes", "30 minutes", "1 hour"]) {
    await button(label).click();
    verify(
      `inspect range ${label}`,
      (await button(label).getAttribute("aria-pressed")) === "true",
    );
  }
  for (const width of [1440, 1024, 768, 390]) {
    await viewport.set({ width, height: 900 });
    verify(
      `inspect ${width}: no overflow`,
      await tab.playwright.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  }
  await tab.playwright
    .getByRole("link", { name: "← Back to Market", exact: true })
    .click();
  await button("Preview BRICK, Brick by Brick").waitFor({ state: "visible" });
  verify(
    "back returns to Market",
    await tab.playwright
      .getByRole("heading", { name: "Market", level: 1, exact: true })
      .isVisible(),
  );
  return results;
}

export async function runProfileChecks(tab, viewport) {
  const results = [];
  const verify = (name, passed) => {
    results.push({ name, passed: Boolean(passed) });
    if (!passed) throw new Error(name);
  };
  const loadScenario = async (state) => {
    await tab.goto(`http://127.0.0.1:3000/profile?preview=1&state=${state}`);
  };
  await tab.goto("http://127.0.0.1:3000/?preview=1");
  await tab.playwright
    .getByRole("button", { name: "Account menu", exact: true })
    .click();
  await tab.playwright
    .getByRole("link", { name: "Open Profile", exact: true })
    .click();
  await tab.playwright
    .getByRole("heading", { name: "Profile", level: 1, exact: true })
    .waitFor({ state: "visible" });
  await tab.playwright
    .getByText("orbit", { exact: true })
    .last()
    .waitFor({ state: "visible" });
  verify(
    "header opens /profile",
    (await tab.url()) === "http://127.0.0.1:3000/profile?preview=1",
  );
  verify(
    "sample current rank",
    await tab.playwright.getByText("#7", { exact: true }).isVisible(),
  );
  verify(
    "sample percent return",
    await tab.playwright.getByText("+12.84%", { exact: true }).isVisible(),
  );
  verify(
    "retained sample season results",
    await tab.playwright
      .getByRole("table")
      .getByText("Season 02", { exact: true })
      .isVisible(),
  );
  verify(
    "no pretend sign-out",
    !(await tab.playwright
      .getByRole("button", { name: "Sign out", exact: true })
      .isEnabled()),
  );
  await tab.back();
  await tab.playwright
    .getByRole("heading", { name: "Market", level: 1, exact: true })
    .waitFor({ state: "visible" });
  verify(
    "back returns Market",
    await tab.playwright
      .getByRole("button", { name: "Account menu", exact: true })
      .isVisible(),
  );
  await tab.forward();
  await tab.playwright
    .getByText("#7", { exact: true })
    .waitFor({ state: "visible" });
  verify(
    "forward restores Profile",
    await tab.playwright
      .getByRole("heading", { name: "Profile", level: 1, exact: true })
      .isVisible(),
  );
  await tab.reload();
  await tab.playwright
    .getByText("#7", { exact: true })
    .waitFor({ state: "visible" });
  verify(
    "refresh restores current sample",
    await tab.playwright.getByText("+12.84%", { exact: true }).isVisible(),
  );
  await loadScenario("loading");
  await tab.playwright
    .getByText("Loading your profile…", { exact: true })
    .waitFor({ state: "visible" });
  verify(
    "accessible loading state",
    (await tab.playwright.locator('[aria-busy="true"]').count()) === 1,
  );
  await loadScenario("error-once");
  await tab.playwright
    .getByRole("heading", { name: "Couldn’t load your profile", exact: true })
    .waitFor({ state: "visible" });
  await tab.playwright
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await tab.playwright
    .getByText("#7", { exact: true })
    .waitFor({ state: "visible" });
  verify(
    "failed read retries successfully in fixture",
    await tab.playwright.getByText("orbit", { exact: true }).last().isVisible(),
  );
  for (const [state, text] of [
    ["missing", "Profile not found"],
    [
      "no-season",
      "No active season. Your previous results stay available below.",
    ],
    ["unranked", "Unranked"],
    ["empty", "No previous season results yet."],
    ["signed-out", "You’re signed out"],
    ["expired", "Your session has expired"],
  ]) {
    await loadScenario(state);
    await tab.playwright
      .getByText(text, { exact: true })
      .waitFor({ state: "visible" });
    verify(
      `profile state: ${state}`,
      await tab.playwright.getByText(text, { exact: true }).isVisible(),
    );
    if (state === "signed-out" || state === "expired")
      verify(
        `${state} hides private results`,
        (await tab.playwright.locator(".profile-identity").count()) === 0,
      );
  }
  await loadScenario("expired");
  await tab.playwright
    .getByRole("link", { name: "Sign in", exact: true })
    .waitFor({ state: "visible" });
  await tab.playwright
    .getByRole("link", { name: "Sign in", exact: true })
    .click();
  await tab.playwright
    .getByRole("heading", { name: "Sign in", level: 1, exact: true })
    .waitFor({ state: "visible" });
  verify(
    "expired session uses existing sign-in page",
    (await tab.url()) === "http://127.0.0.1:3000/sign-in",
  );
  await loadScenario("long");
  await tab.playwright
    .getByText("#900,719,925,474,099,312,345", { exact: true })
    .waitFor({ state: "visible" });
  for (const width of [1440, 768, 390]) {
    await viewport.set({ width, height: 900 });
    verify(
      `long username/values ${width}: no overflow`,
      await tab.playwright.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          Array.from(
            document.querySelectorAll(
              ".profile-performance>div,.profile-identity>div",
            ),
          ).every((el) => el.scrollWidth <= el.clientWidth),
      ),
    );
  }
  verify(
    "no internal identity shown",
    await tab.playwright.evaluate(() => !document.body.innerText.includes("@")),
  );
  await tab.goto("http://127.0.0.1:3000/profile");
  await tab.playwright
    .getByText("Account information is unavailable. Try again.", {
      exact: true,
    })
    .waitFor({ state: "visible" });
  verify(
    "normal mode shows no fixture results",
    (await tab.playwright.locator(".profile-identity").count()) === 0,
  );
  await tab.playwright
    .getByRole("button", { name: "Retry", exact: true })
    .click();
  await tab.playwright
    .getByText("Account information is unavailable. Try again.", {
      exact: true,
    })
    .waitFor({ state: "visible" });
  verify(
    "unavailable retry remains honest",
    (await tab.playwright.locator(".profile-identity").count()) === 0,
  );
  return results;
}

export async function runSettingsChecks(tab, viewport) {
  const results = [];
  const verify = (name, passed) => {
    results.push({ name, passed: Boolean(passed) });
    if (!passed) throw Error(name);
  };
  const button = (name) =>
    tab.playwright.getByRole("button", { name, exact: true });
  const amount = () =>
    tab.playwright.getByLabel("Default trade amount", { exact: true });
  const value = (selector) =>
    tab.playwright.locator(selector).evaluate((el) => el.value);
  const settings = async () => {
    await tab.goto("http://127.0.0.1:3000/settings?preview=1");
    await amount().waitFor({ state: "visible" });
  };
  const reset = async () => {
    await button("Reset preferences").click();
    await tab.playwright
      .getByRole("dialog")
      .getByRole("button", { name: "Reset preferences", exact: true })
      .click();
    await tab.playwright
      .getByText("Interface preferences reset in this browser.", {
        exact: true,
      })
      .waitFor({ state: "visible" });
  };
  await settings();
  await reset();
  await tab.playwright
    .getByRole("link", { name: "← Back to Market", exact: true })
    .click();
  await button("Account menu").click();
  await tab.playwright
    .getByRole("link", { name: "Open Settings", exact: true })
    .press("Escape");
  verify(
    "account menu Escape restores focus",
    await tab.playwright.evaluate(
      () =>
        document.activeElement?.getAttribute("aria-label") === "Account menu",
    ),
  );
  await button("Account menu").click();
  await tab.playwright
    .getByRole("link", { name: "Open Settings", exact: true })
    .click();
  await amount().waitFor({ state: "visible" });
  verify(
    "account menu opens Settings",
    await tab.playwright
      .getByRole("heading", { name: "Settings", level: 1, exact: true })
      .isVisible(),
  );
  for (const bad of [
    "0",
    "-2",
    "1.5",
    "1e3",
    "letters",
    "9223372036854775808",
  ]) {
    await amount().fill(bad);
    await button("Save changes").click();
    verify(
      `invalid amount ${bad} rejected unchanged`,
      (await amount().getAttribute("aria-invalid")) === "true" &&
        (await value("#default-buy")) === bad,
    );
  }
  await amount().fill("125");
  await tab.playwright
    .getByRole("link", { name: "← Back to Market", exact: true })
    .click();
  await button("Preview BRICK, Brick by Brick").click();
  verify(
    "unsaved draft does not populate Buy",
    (await value("#trade-amount")) === "",
  );
  await button("Close ticker preview").click();
  await settings();
  await amount().fill("125");
  await tab.playwright
    .getByLabel("Reduced motion", { exact: true })
    .selectOption("reduce");

  await button("Save changes").click();
  await tab.playwright
    .getByText("Saved in this browser.", { exact: true })
    .waitFor({ state: "visible" });
  verify(
    "motion applies live",
    await tab.playwright.evaluate(
      () => document.documentElement.dataset.motion === "reduce",
    ),
  );
  await tab.reload();
  await amount().waitFor({ state: "visible" });
  verify(
    "saved amount survives refresh",
    (await value("#default-buy")) === "125",
  );
  verify(
    "removed sidebar setting stays absent",
    (await tab.playwright.locator("#sidebar-preference").count()) === 0,
  );
  await button("Reset preferences").click();
  verify(
    "reset confirmation is modal",
    await tab.playwright.getByRole("dialog").isVisible(),
  );
  await button("Cancel").click();
  verify(
    "cancel reset preserves saved amount",
    (await value("#default-buy")) === "125",
  );
  await tab.playwright
    .getByRole("link", { name: "← Back to Market", exact: true })
    .click();
  verify("desktop sidebar stays expanded", (await button("Expand sidebar").count()) === 0);
  await button("Preview BRICK, Brick by Brick").click();
  verify(
    "saved default populates new Buy",
    (await value("#trade-amount")) === "125",
  );
  await button("Sell").click();
  verify(
    "cash default never populates Sell",
    (await value("#trade-amount")) === "",
  );
  await button("Buy").click();
  verify(
    "Buy retained independently",
    (await value("#trade-amount")) === "125",
  );
  await button("Close ticker preview").click();
  await viewport.set({ width: 390, height: 844 });
  await button("Open navigation").press("Enter");
  verify(
    "saved collapsed desktop still has usable mobile labels",
    await tab.playwright
      .getByRole("button", { name: "Portfolio", exact: true })
      .isVisible(),
  );
  await tab.playwright
    .getByRole("dialog", { name: "Navigation", exact: true })
    .getByRole("button", { name: "Close navigation", exact: true })
    .click();
  await settings();
  for (const width of [390, 768, 1440]) {
    await viewport.set({ width, height: 1000 });
    verify(
      `${width}: settings has no horizontal overflow`,
      await tab.playwright.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    verify(`${width}: controls fit`, await amount().isVisible());
  }
  verify(
    "Nunito and white background",
    await tab.playwright.evaluate(
      () =>
        getComputedStyle(document.body)
          .fontFamily.toLowerCase()
          .includes("nunito") &&
        getComputedStyle(document.body).backgroundColor ===
          "rgb(255, 255, 255)",
    ),
  );
  await tab.goto("http://127.0.0.1:3000/settings?preview=1&storage=blocked");
  await amount().waitFor({ state: "visible" });
  await amount().fill("500");
  await button("Save changes").click();
  await tab.playwright
    .getByText(
      "Changes were not saved. Try again when browser storage is available.",
      { exact: true },
    )
    .waitFor({ state: "visible" });
  verify(
    "storage failure has no false success",
    !(await tab.playwright
      .getByText("Saved in this browser.", { exact: true })
      .isVisible()),
  );
  await button("Reset preferences").click();
  await tab.playwright
    .getByRole("dialog")
    .getByRole("button", { name: "Reset preferences", exact: true })
    .click();
  await tab.playwright
    .getByText(
      "Preferences were not reset. Your saved settings have not changed.",
      { exact: true },
    )
    .waitFor({ state: "visible" });
  verify(
    "failed reset leaves entered value unchanged",
    (await value("#default-buy")) === "500",
  );
  await settings();
  verify(
    "failed save and reset preserve existing persisted value",
    (await value("#default-buy")) === "125",
  );
  await reset();
  verify("reset restores amount", (await value("#default-buy")) === "");
  verify(
    "reset restores motion",
    (await value("#motion-preference")) === "system",
  );
  verify(
    "sidebar setting remains absent after reset",
    (await tab.playwright.locator("#sidebar-preference").count()) === 0,
  );
  await tab.reload();
  await amount().waitFor({ state: "visible" });
  verify("reset persists across refresh", (await value("#default-buy")) === "");
  await tab.goto("http://127.0.0.1:3000/settings");
  await tab.playwright
    .getByText("Account information is unavailable. Try again.", {
      exact: true,
    })
    .waitFor({ state: "visible" });
  verify(
    "normal mode does not impersonate authenticated storage",
    (await tab.playwright
      .getByLabel("Default trade amount", { exact: true })
      .count()) === 0,
  );
  await settings();
  return results;
}
