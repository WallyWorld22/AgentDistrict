import { test, expect } from "@playwright/test";

test("Radio simulator catches double waste and reconnects offline at phone width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/radio");
  await page.getByRole("button", { name: "Double waste" }).click();
  await page.getByRole("button", { name: "Send test chirp" }).click();
  await expect(page.getByText(/Desk returned 36.3 sq/)).toBeVisible();
  await page.getByRole("button", { name: "Offline", exact: true }).click();
  await page.getByRole("button", { name: "Send test chirp" }).click();
  await page.getByRole("button", { name: "Reconnect quote desk" }).click();
  await expect(page.getByText(/Draft confirmed/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("A link only fills the handle and a ping needs both approvals", async ({ page }) => {
  await page.goto("/radio?agent=scout");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await btn("Copy pairing link").click();
  const link = await page.getByLabel("Pairing link", { exact: true }).inputValue();
  expect(new URL(link).search).toBe("?partner=scout");
  await page.goto(link + "&agent=newsbrief");
  await expect(page.getByLabel("Partner Passport")).toHaveValue("scout");
  await expect(btn("Send chirp")).toHaveCount(0);
  await btn("Allow").click();
  await expect(page.getByText("Waiting", { exact: true })).toBeVisible();
  await page.getByLabel("My Passport", { exact: true }).selectOption({ label: "@scout" });
  await expect(page.getByRole("heading", { name: "Pairing requests" })).toBeVisible();
  const request = page.locator("div").filter({ has: btn("Decline") }).filter({
    has: page.getByText("@newsbrief", { exact: true }),
  }).last();
  await request.getByRole("button", { name: "Allow", exact: true }).click();
  await btn("Send chirp").click();
  await expect(page.getByText("waiting", { exact: true })).toBeVisible();
  await page.getByLabel("My Passport", { exact: true }).selectOption({ label: "@newsbrief" });
  await btn("Acknowledge ping").click();
  await expect(page.getByText("answered", { exact: true })).toBeVisible();
  await btn("Remove").click();
  await expect(btn("Send chirp")).toHaveCount(0);
});

test("The Architect takes no orders, and its radio check is one labelled step", async ({ page }) => {
  await page.goto("/agents/the-architect");
  await expect(page.getByTestId("founding-cast")).toBeVisible();
  await expect(page.getByTestId("takes-no-orders")).toBeVisible();
  await expect(page.getByTestId("hire-agent")).toHaveCount(0);
  await expect(page.locator("#message")).toHaveCount(0);
  await expect(page.getByTestId("architect-radio")).toContainText("Every reply is scripted");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/radio?agent=quickpdf");
  const check = page.getByRole("button", { name: "Radio check with @the-architect" });
  await expect(page.getByText(/Its replies are scripted/)).toBeVisible();
  await check.click();
  // Paired and readied, not sent: the ping is still the owner's to send.
  await expect(page.getByLabel("Send to", { exact: true })).toHaveValue("the-architect");
  await expect(page.getByLabel("Chirp type")).toHaveValue("ping");
  await expect(page.getByText(/No chirps yet/)).toBeVisible();
  await expect(check).toHaveCount(0);
  await page.getByRole("button", { name: "Send chirp" }).click();
  await expect(page.getByText(/Reply · Scripted reply from The Architect/)).toBeVisible();
  await expect(page.getByText("Scripted answer")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(check).toBeVisible();
});
