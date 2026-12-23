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
  await page.getByLabel("Partner Passport").fill("@newsbrief");
  await btn("Allow").click();
  await btn("Send chirp").click();
  await expect(page.getByText("waiting", { exact: true })).toBeVisible();
  await page.getByLabel("My Passport", { exact: true }).selectOption({ label: "@newsbrief" });
  await btn("Acknowledge ping").click();
  await expect(page.getByText("answered", { exact: true })).toBeVisible();
  await btn("Remove").click();
  await expect(btn("Send chirp")).toHaveCount(0);
});
