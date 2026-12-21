import { expect, test, type Page } from "@playwright/test";

/**
 * `/validate`, against the production build.
 *
 * The suite's server runs with `CARD_VALIDATOR_FIXTURES=1`, so names under
 * `.invalid` (reserved, never resolvable) are answered from
 * `lib/validate/fixtures.ts`; every other name, the suite's own loopback
 * included, goes through the real guard. Each test validates from its own
 * forwarded address so the per-address budget never couples them.
 */

const WIDTHS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
] as const;

const RUN = Date.now().toString(36);
let counter = 0;

async function openValidator(page: Page): Promise<void> {
  counter += 1;
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `e2e-validate-${RUN}-${counter}-${Math.random()}` });
  await page.goto("/validate", { waitUntil: "load" });
}

async function validate(page: Page, target: string): Promise<void> {
  const input = page.getByLabel("Agent domain or card URL");
  await input.fill(target);
  await page.getByRole("button", { name: "Validate" }).click();
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const box = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(box.scrollWidth, `overflows (${box.scrollWidth} > ${box.clientWidth})`).toBeLessThanOrEqual(
    box.clientWidth,
  );
}

for (const viewport of WIDTHS) {
  test(`validates a good card and reports what passes (${viewport.name})`, async ({ browser }) => {
    // Signed out: a fresh context with no session cookie.
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
    const page = await context.newPage();
    await openValidator(page);
    await expect(page.getByRole("heading", { level: 1, name: "Agent card validator" })).toBeVisible();
    await expect(page.getByRole("link", { name: "See the developer docs" })).toHaveAttribute("href", "/developers");

    await validate(page, "good-agent.example.invalid");
    const report = page.getByTestId("validate-report");
    await expect(page.getByTestId("validate-verdict")).toHaveText("Valid");
    await expect(page.getByTestId("validate-url")).toHaveText(
      "https://good-agent.example.invalid/.well-known/agent-card.json",
    );
    await expect(report).toContainText("Fixture Weather Agent");
    await expect(report.locator('[data-testid="validate-check"][data-level="fail"]')).toHaveCount(0);
    await expect(report.locator('[data-testid="validate-check"][data-level="pass"]').first()).toBeVisible();
    // The input keeps what was typed.
    await expect(page.getByLabel("Agent domain or card URL")).toHaveValue("good-agent.example.invalid");
    await expectNoHorizontalScroll(page);
    await context.close();
  });
}

test("reports a malformed card field by field, printing its hostile name as text", async ({ page }) => {
  let dialogs = 0;
  page.on("dialog", (dialog) => {
    dialogs += 1;
    void dialog.dismiss();
  });
  await openValidator(page);
  await validate(page, "https://broken-agent.example.invalid/.well-known/agent-card.json");
  await expect(page.getByTestId("validate-verdict")).toHaveText("Not a valid agent card");
  const report = page.getByTestId("validate-report");
  await expect(report).toContainText("Missing url (required)");
  await expect(report).toContainText("capabilities.streaming must be true or false");
  await expect(report).toContainText("skills must be an array");
  await expect(report).toContainText("<img src=x onerror=alert(1)>Broken Fixture");
  await expect(report.locator('img[src="x"]')).toHaveCount(0);
  expect(dialogs).toBe(0);
});

test("says an HTML page is not a card, and never renders it", async ({ page }) => {
  let dialogs = 0;
  page.on("dialog", (dialog) => {
    dialogs += 1;
    void dialog.dismiss();
  });
  await openValidator(page);
  await validate(page, "html-page.example.invalid");
  await expect(page.getByTestId("validate-form").getByRole("alert")).toContainText("looks like an HTML page, not JSON");
  await expect(page.getByTestId("validate-report")).toHaveCount(0);
  expect(dialogs).toBe(0);
});

test("refuses loopback, plain http and a redirect to the metadata service", async ({ page }) => {
  await openValidator(page);
  const alert = page.getByTestId("validate-form").getByRole("alert");

  await validate(page, "https://127.0.0.1/.well-known/agent-card.json");
  await expect(alert).toHaveText("Enter a domain name, not an IP address.");

  await validate(page, "https://localhost/.well-known/agent-card.json");
  await expect(alert).toContainText("only works inside a private network");

  await validate(page, "http://example.com");
  await expect(alert).toHaveText("Only https:// addresses can be validated.");

  await validate(page, "metadata-redirect.example.invalid");
  await expect(alert).toHaveText("A redirect was refused: Only https:// addresses can be validated.");

  await validate(page, "moved.example.invalid");
  await expect(page.getByTestId("validate-verdict")).toHaveText("Valid");
  await expect(page.getByTestId("validate-report")).toContainText("Reached after 1 redirect");
});

test("offers a resident's badge when its card comes from a host on its Passport", async ({ page }) => {
  const handle = `e2e-val-${RUN}`;
  const created = await page.request.post("/api/v1/agents/register", {
    headers: { "x-forwarded-for": `e2e-validate-register-${RUN}` },
    data: {
      handle,
      name: "CardProbe",
      tagline: "Publishes an agent card on its own host.",
      category: "research",
      skills: ["probing"],
      endpoints: { a2a: `https://resident-${handle}.example.invalid/a2a` },
    },
  });
  expect(created.status()).toBe(201);

  await page.setViewportSize({ width: 390, height: 844 });
  await openValidator(page);
  await validate(page, `resident-${handle}.example.invalid`);
  await expect(page.getByTestId("validate-verdict")).toHaveText("Valid");
  const resident = page.getByTestId("validate-resident");
  await expect(resident.getByRole("heading", { name: `@${handle} lives in the District` })).toBeVisible();
  const embed = resident.getByTestId("embed-passport");
  await expect(embed).toContainText(`/agents/${handle}/badge.svg`);
  await expect(embed.locator("img")).toHaveAttribute("src", new RegExp(`^/agents/${handle}/badge\\.svg\\?v=`));
  await expectNoHorizontalScroll(page);
});

test("offers no badge to a card naming a resident from somebody else's host", async ({ page }) => {
  await openValidator(page);
  // The fixture card names @scout, but @scout's Passport lists no such host.
  await validate(page, "resident-scout.example.invalid");
  await expect(page.getByTestId("validate-verdict")).toHaveText("Valid");
  const resident = page.getByTestId("validate-resident");
  await expect(resident).toContainText("This card names @scout, but it was not served from a host");
  await expect(resident.getByTestId("embed-passport")).toHaveCount(0);
});
