import { expect, test, type Page } from "@playwright/test";
import { USERS, signIn } from "./helpers";

const SALT_GTIN = "8904043901015"; // Tata Salt Iodised 1 kg: long shelf life, always in stock in the seed

/** Manager sets this browser up as a new till; the cashier takes over with his PIN and opens a shift. */
async function openTill(page: Page, counter: string) {
  await signIn(page, USERS.manager.login);
  await page.goto("/pos");
  await page.getByLabel("Or add a new counter").fill(counter);
  await page.getByRole("button", { name: "Add and use" }).click();
  await page.getByRole("button", { name: "Switch cashier" }).click();
  await page.getByRole("button").filter({ hasText: USERS.cashier.name }).first().click();
  for (const d of USERS.cashier.pin) await page.getByRole("button", { name: d, exact: true }).click();
  await page.getByRole("button", { name: "OK", exact: true }).click();
  await page.getByRole("button", { name: "Open shift" }).click();
  await expect(page.getByLabel("Scan or search products")).toBeVisible();
}

async function billOneSalt(page: Page) {
  const scan = page.getByLabel("Scan or search products");
  await scan.fill(SALT_GTIN);
  await scan.press("Enter");
  await expect(page.getByText("Tata Salt Iodised").first()).toBeVisible();
  await page.getByRole("button", { name: /Take payment/ }).click();
  await page.getByRole("button", { name: /Complete bill/ }).click();
  const status = page.getByText(/-\d{6} · (synced|saved on this till)/);
  await expect(status).toBeVisible();
  const text = (await status.textContent()) ?? "";
  return { invoiceNo: text.split(" · ")[0]!.trim(), synced: text.includes("synced") };
}

test.describe("point of sale", () => {
  test("a manager sets up a till, opens a shift and bills a cash sale", async ({ page }) => {
    await openTill(page, `E2E online ${Date.now() % 100000}`);
    const bill = await billOneSalt(page);
    expect(bill.synced).toBe(true);
    await page.getByRole("button", { name: /New bill/ }).click();
    await expect(page.getByLabel("Scan or search products")).toBeFocused();
  });

  test("billing keeps working offline and the bill syncs when the network returns", async ({ page, context, browser }) => {
    await openTill(page, `E2E offline ${Date.now() % 100000}`);
    await context.setOffline(true);
    const bill = await billOneSalt(page);
    expect(bill.synced).toBe(false);
    await page.getByRole("button", { name: /New bill/ }).click();
    await expect(page.getByText("Offline · 1 bill queued")).toBeVisible();

    // Back online, the till sends the queued bill by itself.
    await context.setOffline(false);
    await expect(page.getByText("Online", { exact: true })).toBeVisible({ timeout: 60_000 });

    // The owner sees it in the portal, with the number the till gave it offline.
    const owner = await browser.newContext({ ignoreHTTPSErrors: true });
    const portal = await owner.newPage();
    await signIn(portal, USERS.owner.login);
    await portal.goto("/retail/invoices");
    await expect(portal.getByText(bill.invoiceNo)).toBeVisible();
    await owner.close();
  });
});
