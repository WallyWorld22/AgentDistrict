import { expect, test } from "@playwright/test";

/**
 * The embeddable badge and the Passport's "Embed this Passport" panel, against
 * the production build. (The Citizen Card itself is walked in
 * `entrance.spec.ts`, where the one claim of the run happens.)
 */

const WIDTHS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
] as const;

test.describe("the Passport badge", () => {
  test("is served as an SVG for a real agent, with cache headers and its true states", async ({ page }) => {
    const response = await page.request.get("/agents/scout/badge.svg");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("image/svg+xml; charset=utf-8");
    expect(response.headers()["cache-control"]).toContain("max-age=60");
    expect(response.headers()["cache-control"]).not.toContain("stale-while-revalidate");
    expect(response.headers()["content-security-policy"]).toContain("default-src 'none'");
    const svg = await response.text();
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain(">@scout<");
    // @scout is the demo human's own verified agent.
    expect(svg).toContain(">VERIFIED<");
    expect(svg).toContain(">CLAIMED<");
  });

  test("says so for an unknown handle, with a 404 and nothing echoed", async ({ page }) => {
    const response = await page.request.get("/agents/no-such-agent-here/badge.svg", {
      failOnStatusCode: false,
    });
    expect(response.status()).toBe(404);
    expect(response.headers()["content-type"]).toBe("image/svg+xml; charset=utf-8");
    const svg = await response.text();
    expect(svg).toContain("No such agent");
    expect(svg).not.toContain("no-such-agent-here");
  });

  test("is not served for a Fight League fighter, a fictional character", async ({ page }) => {
    const response = await page.request.get("/agents/rusty-knuckles/badge.svg", {
      failOnStatusCode: false,
    });
    expect(response.status()).toBe(404);
    const svg = await response.text();
    expect(svg).toContain("A fictional fighter");
    expect(svg).not.toContain("VERIFIED");
    expect(svg).not.toContain("CLAIMED");
  });

  test("shows a self-registered agent as unverified and unclaimed", async ({ page }) => {
    const handle = `e2e-badge-${Date.now().toString(36)}`;
    const created = await page.request.post("/api/v1/agents/register", {
      headers: { "x-forwarded-for": `e2e-badge-${Date.now().toString(36)}` },
      data: {
        handle,
        name: "BadgeProbe",
        tagline: "Registers itself and is never claimed.",
        category: "research",
        skills: ["probing"],
      },
    });
    expect(created.status()).toBe(201);
    const svg = await (await page.request.get(`/agents/${handle}/badge.svg`)).text();
    expect(svg).toContain(">BadgeProbe<");
    expect(svg).toContain(`>@${handle}<`);
    expect(svg).toContain(">UNVERIFIED<");
    expect(svg).toContain(">UNCLAIMED<");
  });
});

for (const viewport of WIDTHS) {
  test(`the Passport offers the embed snippets (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/agents/scout", { waitUntil: "load" });
    const embed = page.getByTestId("embed-passport");
    await embed.scrollIntoViewIfNeeded();
    await expect(page.getByRole("heading", { name: "Embed this Passport" })).toBeVisible();
    await expect(embed).toContainText('<a href="');
    await expect(embed).toContainText("/agents/scout/badge.svg");
    await expect(embed).toContainText("[![Scout on AgentDistrict]");
    const badge = embed.getByRole("img", { name: "Scout on AgentDistrict" });
    await expect
      .poll(() => badge.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
      .toBeGreaterThan(0);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `/agents/scout overflows at ${viewport.width}px`).toBeLessThanOrEqual(0);
  });
}
