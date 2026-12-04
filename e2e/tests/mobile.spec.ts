import { expect, test } from "@playwright/test";
import { USERS, signIn } from "./helpers";

// A store manager on a phone: the portal must stay usable at 412 px (Pixel 7 project).
test("the retail portal works on a phone", async ({ page }) => {
  await signIn(page, USERS.manager.login);
  await expect(page.getByRole("heading", { name: new RegExp(USERS.manager.name) })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.goto("/retail/expiry");
  await expect(page.getByRole("heading").first()).toBeVisible();
});
