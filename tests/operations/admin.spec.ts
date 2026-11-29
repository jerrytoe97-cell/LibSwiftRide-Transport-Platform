import { expect, test } from "@playwright/test";

test("admin displays actual empty queues, dependency failure, and refresh errors without sample data", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("lsr_access_token", "fictional-admin-browser-test"));
  let failed = false, withRide = false;
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    if (path === "/admin/overview" && failed) return route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE", message: "Fictional backend unavailable" } } });
    let data: unknown = [];
    if (path === "/admin/overview") data = { activeRides: 0, availableDrivers: 0, completedRides: 0, grossBookingsMinor: 0, averageRating: null, operational: {
      asOf: "2026-11-20T12:00:00Z", activeRides: withRide ? [{ id: "046dfd31-de6b-4eb1-9973-21226fd11389", status: "IN_PROGRESS", pickupAddress: "Fictional pickup", destinationAddress: "Fictional destination", fareMinor: 12345, currency: "LRD", passenger: { firstName: "Fictional", lastName: "Passenger" }, driver: null }] : [], refunds: [], payouts: [],
      queues: { refundRequests: 0, payoutRequests: 0, failedPayments: 0 }, dependencies: { postgres: "ok", redis: "unavailable" },
      configuration: { paymentsEnabled: false, notificationProvider: "sandbox", emailProvider: "sandbox", demoMode: false }
    } };
    else if (path === "/admin/settings/payments") data = { source: "environment", restartRequired: false, mobileMoney: [] };
    else if (path === "/reports/operations") data = { rides: 0, completedRides: 0, completionRate: 0, grossBookingsMinor: 0, driverEarningsMinor: 0, platformCommissionMinor: 0 };
    else if (path === "/reports/analytics") data = { rides: { uniquePassengers: 0, activeDrivers: 0, averageAcceptanceSec: null, cancelled: 0 }, revenue: {}, growth: {}, safetyIncidents: 0 };
    else if (path === "/reports/advanced") data = { corporate: { _count: 0, _sum: {} }, deliveries: [], incentives: { _count: 0, _sum: {} }, campaigns: { _count: 0, _sum: {} }, fraud: [] };
    else if (path === "/admin/settings/commission") data = { enforced: { driverShareBps: 8600, companyCommissionBps: 1400 }, editable: false, history: [] };
    else if (path === "/county-travel/admin/overview") data = { counties: ["Bomi", "Bong", "Gbarpolu", "Grand Bassa", "Grand Cape Mount", "Grand Gedeh", "Grand Kru", "Lofa", "Margibi", "Maryland", "Montserrado", "Nimba", "River Cess", "River Gee", "Sinoe"], trips: [], bookings: [], asOf: "2026-11-20T12:00:00Z" };
    else if (["/county-travel/admin/trips", "/county-travel/admin/operators"].includes(path)) return route.fulfill({ json: { data: [], meta: { nextCursor: null } } });
    await route.fulfill({ json: { data } });
  });
  await page.goto("/");
  await expect(page.getByText("No active rides returned.")).toBeVisible();
  await expect(page.getByText("0 awaiting review", { exact: true })).toBeVisible();
  await expect(page.getByText("Redis connection").locator("..")).toContainText("Unavailable");
  await expect(page.getByText("LSR-1048", { exact: false })).toHaveCount(0);
  await expect(page.getByText("Healthy", { exact: true })).toHaveCount(0);
  failed = true;
  await page.getByRole("button", { name: "Refresh dashboard" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Fictional backend unavailable" })).toBeVisible();
  await expect(page.getByText("No active rides returned.")).toHaveCount(0);
  failed = false; withRide = true;
  await page.getByRole("button", { name: "Refresh dashboard" }).click();
  await expect(page.getByText("Fictional pickup → Fictional destination")).toBeVisible();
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
});
