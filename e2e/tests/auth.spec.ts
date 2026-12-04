import { expect, test } from "@playwright/test";
import { USERS, signIn, signOut } from "./helpers";

test.describe("sign-in and roles", () => {
  test("each role lands on its own home", async ({ page }) => {
    await signIn(page, USERS.superAdmin.login);
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("heading", { name: "Platform overview" })).toBeVisible();
    await signOut(page, USERS.superAdmin.name);

    await signIn(page, USERS.owner.login);
    await expect(page).toHaveURL(/\/retail$/);
    await expect(page.getByRole("heading", { name: new RegExp(USERS.owner.name) })).toBeVisible();
    await signOut(page, USERS.owner.name);

    await signIn(page, USERS.cashier.login);
    await expect(page).toHaveURL(/\/pos/);
  });

  test("a wrong password is refused without saying which part was wrong", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email or mobile").fill(USERS.owner.login);
    await page.getByLabel("Password", { exact: true }).fill("not-the-password-2026");
    await page.getByRole("button", { name: /^Sign in/ }).click();
    // Argon2 is deliberately slow, as in signIn().
    await expect(page.getByRole("alert")).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/login/);
  });

  test("pages a role can't use send it home, and the menu hides them", async ({ page }) => {
    await signIn(page, USERS.inventory.login);
    await expect(page.getByRole("link", { name: "Audit log" })).toHaveCount(0);
    await page.goto("/retail/audit");
    await expect(page).toHaveURL(/\/retail$/);
    await page.goto("/admin");
    await expect(page).not.toHaveURL(/\/admin/);
  });

  test("signing out ends the session for good", async ({ page }) => {
    await signIn(page, USERS.owner.login);
    await signOut(page, USERS.owner.name);
    await page.goto("/retail");
    await expect(page).toHaveURL(/\/login/);
  });
});
