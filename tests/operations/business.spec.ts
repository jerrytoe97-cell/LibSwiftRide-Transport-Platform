import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test("business uses scoped trip data, exports visible rows, and saves exact employee limits", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("lsr_access_token", "fictional-business-browser-test"));
  const accountId = "046dfd31-de6b-4eb1-9973-21226fd11389";
  let limit = 50000, failReport = false;
  const reportQueries: URLSearchParams[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace("/api/v1", "");
    let data: unknown = [];
    if (path === "/corporate/account") data = { id: accountId, name: "Fictional company", billingEmail: "fictional@example.test", monthlyBudgetMinor: 100000, currentMonth: { rides: 1, spendMinor: 12345, remainingBudgetMinor: 87655, periodFrom: "2026-11-01T00:00:00Z" }, employees: [{ id: "fictional-employee", monthlyLimitMinor: limit, active: true, user: { firstName: "Fictional", lastName: "Employee", email: null, status: "ACTIVE" } }] };
    else if (path === "/corporate/employees/fictional-employee") { expect(request.method()).toBe("PATCH"); expect(request.postDataJSON()).toEqual({ monthlyLimitMinor: 12345 }); limit = request.postDataJSON().monthlyLimitMinor; }
    else if (path === "/corporate/rides") {
      reportQueries.push(url.searchParams);
      if (failReport) return route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE", message: "Fictional trip report unavailable" } } });
      return route.fulfill({ json: { data: [{ id: "fictional-trip", status: "COMPLETED", requestedAt: "2026-11-02T08:00:00Z", completedAt: null, pickupAddress: "=Fictional pickup", destinationAddress: "Fictional destination", fareMinor: 12345, currency: "LRD", employee: { firstName: "Fictional", lastName: "Employee" } }], meta: { account: { id: accountId, name: "Fictional company" }, nextCursor: null } } });
    }
    await route.fulfill({ json: { data } });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Fictional company" })).toBeVisible();
  await expect(page.getByText("=Fictional pickup → Fictional destination")).toBeVisible();
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, offenders: [...document.querySelectorAll("body *")].filter((element) => element.getBoundingClientRect().right > innerWidth + 1).slice(0, 12).map((element) => ({ tag: element.tagName, class: element.className, right: element.getBoundingClientRect().right })) }));
    expect(layout.width, JSON.stringify(layout)).toBeLessThanOrEqual(width);
    if (width <= 760) {
      await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      await expect(page.getByRole("navigation", { name: "Platform applications" })).toBeVisible();
      await page.getByRole("button", { name: "Menu", exact: true }).click();
    }
  }
  expect(reportQueries[0]!.get("accountId")).toBe(accountId);
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export visible trips (CSV)" }).click();
  const download = await downloadEvent;
  const csv = await readFile((await download.path())!, "utf8");
  expect(csv).toContain('"\t=Fictional pickup"'); expect(csv).toContain('"123.45"');
  await page.getByLabel("Monthly limit for Fictional Employee").fill("123.45");
  await page.getByRole("button", { name: "Save limit" }).click();
  await expect(page.getByText("Employee travel limit updated.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Monthly limit for Fictional Employee")).toHaveValue("123.45");
  failReport = true;
  await page.getByRole("button", { name: "Refresh account" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Fictional trip report unavailable" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export visible trips (CSV)" })).toBeDisabled();
  await expect(page.getByText("No corporate trips in this period.")).toHaveCount(0);
});
