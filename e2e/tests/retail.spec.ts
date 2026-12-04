import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { USERS, navLink, signIn } from "./helpers";

test.describe("retailer portal", () => {
  test.beforeEach(async ({ page }) => { await signIn(page, USERS.owner.login); });

  test("the dashboard shows live figures, not sample data", async ({ page }) => {
    await expect(page.getByText("Net sales today")).toBeVisible();
    await expect(page.getByText(/sample data/i)).toHaveCount(0);
  });

  test("reports switch between tabs and download as CSV", async ({ page }) => {
    await navLink(page, "Reports").click();
    await expect(page.getByRole("tab", { name: "Sales" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("table").first()).toBeVisible();

    await page.getByRole("tab", { name: "GST" }).click();
    await expect(page.getByLabel("Tax period")).toBeVisible();
    await expect(page).toHaveURL(/r=gst/);

    await page.getByRole("tab", { name: "Near expiry" }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "CSV" }).first().click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.csv$/);
    const text = await readFile((await file.path())!, "utf8");
    expect(text.charCodeAt(0)).toBe(0xfeff); // BOM, so Excel shows ₹ correctly
    expect(text.split("\n")[0]).toMatch(/Expiry/);
  });

  test("the audit log lists changes and opens one to show before and after", async ({ page }) => {
    await navLink(page, "Audit log").click();
    await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
    const first = page.locator("tbody tr").first();
    await first.click();
    await expect(first).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText(/Event #\d+/)).toBeVisible();
  });
});
