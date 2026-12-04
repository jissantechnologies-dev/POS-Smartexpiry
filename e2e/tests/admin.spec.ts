import { expect, test } from "@playwright/test";
import { USERS, navLink, signIn } from "./helpers";

test.describe("platform admin", () => {
  test.beforeEach(async ({ page }) => { await signIn(page, USERS.superAdmin.login); });

  test("the usage report lists every retailer", async ({ page }) => {
    await navLink(page, "Usage report").click();
    await expect(page.getByRole("heading", { name: "Retailer usage" })).toBeVisible();
    await expect(page.getByRole("cell", { name: /FreshMart/ }).first()).toBeVisible();
    await expect(page.getByRole("cell", { name: "All retailers" })).toBeVisible();
  });

  test("a message template can be edited, is audited, and can go back to the built-in text", async ({ page }) => {
    await navLink(page, "Message templates").click();
    const panel = page.locator("section").filter({ hasText: "Test message" });
    await panel.getByRole("button", { name: "Edit" }).first().click();

    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Title").fill("");
    await expect(dialog.getByText("The title can't be empty.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await dialog.getByLabel("Title").fill("SmartExpiry reminders are on");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(panel.getByText("SmartExpiry reminders are on")).toBeVisible();
    await expect(panel.getByText(/^Edited/)).toBeVisible();

    await navLink(page, "Audit log").click();
    await expect(page.getByRole("cell", { name: "message_template.update" }).first()).toBeVisible();

    await navLink(page, "Message templates").click();
    await panel.getByRole("button", { name: "Edit" }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Use built-in wording" }).click();
    await expect(panel.getByText("SmartExpiry reminders are on")).toHaveCount(0);
  });

  test("the platform audit log filters by business", async ({ page }) => {
    await navLink(page, "Audit log").click();
    await page.getByLabel("Business").selectOption({ label: "Platform only (no business)" });
    await expect(page.getByRole("columnheader", { name: "Business" })).toBeVisible();
    await expect(page.locator("tbody tr").first()).toBeVisible();
    // Third column is Business: every row is a platform event.
    const businesses = await page.locator("tbody tr[aria-expanded] td:nth-child(3)").allTextContents();
    expect(businesses.length).toBeGreaterThan(0);
    for (const b of businesses) expect(b).toBe("Platform");
  });
});
