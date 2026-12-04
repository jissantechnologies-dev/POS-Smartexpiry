import { expect, type Page } from "@playwright/test";

/** Seeded accounts (packages/db/src/seed.ts). */
export const PASSWORD = "SmartExpiry@2026";
export const USERS = {
  superAdmin: { login: "ananya@smartexpiry.in", name: "Ananya" },
  owner: { login: "vikram@freshmartstores.in", name: "Vikram" },
  manager: { login: "lakshmi@freshmartstores.in", name: "Lakshmi", pin: "1357" },
  cashier: { login: "ravi.k@freshmartstores.in", name: "Ravi", pin: "2580" },
  inventory: { login: "farhan@freshmartstores.in", name: "Farhan" },
} as const;

export async function signIn(page: Page, login: string, password = PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Email or mobile").fill(login);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: /^Sign in/ }).click();
  // Argon2 password hashing is deliberately slow; give a busy CI machine room.
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30_000 });
}

/** A link in the sidebar (pages also link to each other, so scope to the menu). */
export const navLink = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true });

/** Opens the account menu (the button showing the signed-in name) and signs out. */
export async function signOut(page: Page, name: string) {
  await page.getByRole("button").filter({ hasText: name }).first().click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}
