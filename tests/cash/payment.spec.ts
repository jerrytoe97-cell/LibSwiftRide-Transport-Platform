import { expect, test } from "@playwright/test";

test("passengers see only cash on arrival and no transfer instructions", async ({ page }) => {
  let transferRequests = 0;
  await page.addInitScript(() => localStorage.setItem("lsr_access_token", "fictional-test-token"));
  await page.route("**/api/v1/**", async (route) => {
    const url = route.request().url();
    if (url.includes("/payments/mobile-money/")) transferRequests += 1;
    if (url.endsWith("/users/me")) return route.fulfill({ json: { data: { firstName: "Fictional", lastName: "Passenger", phone: "+231770000000", locale: "en" } } });
    return route.fulfill({ json: { data: [] } });
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const payment = page.getByRole("combobox", { name: "Payment", exact: true });
  await expect(payment).toBeDisabled();
  await expect(payment.locator("option")).toHaveCount(1);
  await expect(payment).toHaveValue("CASH");
  await expect(payment.locator("option")).toHaveText("Cash on arrival");
  await expect(page.getByText("Pay the driver in cash on arrival at your destination.", { exact: true })).toBeVisible();
  expect(transferRequests).toBe(0);
});
