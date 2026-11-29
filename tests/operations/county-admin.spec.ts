import { expect, test } from "@playwright/test";

test("county administration preserves cash retries, fresh financial views and phone layouts", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("lsr_access_token", "fictional-admin-browser-test"));
  const counties = ["Bomi", "Bong", "Gbarpolu", "Grand Bassa", "Grand Cape Mount", "Grand Gedeh", "Grand Kru", "Lofa", "Margibi", "Maryland", "Montserrado", "Nimba", "River Cess", "River Gee", "Sinoe"];
  const tripId = "d7f73d3f-258f-4662-9987-47ec512c8c92", bookingId = "88cb3b6d-ae77-4baf-8856-7b112931c148";
  const driverId = "1737a561-23f6-4dfd-9e87-83668176ec22";
  const receipt = { id: "8bd4fbdd-b894-4bcc-a9ae-b459b8549b70", bookingId, amountMinor: 12345, driverShareMinor: 10617, companyShareMinor: 1728, currency: "LRD", recordedAt: "2026-11-20T12:00:00Z", refundedMinor: 0, settlementStatus: "CASH_RECORDED" };
  const requests: Array<{ key: string | undefined; payload: unknown }> = []; let recorded = false, balanceUnavailable = false, reportUnavailable = false;
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url()), path = url.pathname.replace("/api/v1", ""); let data: unknown = [];
    if (path === "/admin/overview") data = { activeRides: 0, availableDrivers: 0, completedRides: 0, grossBookingsMinor: 0, averageRating: null };
    else if (path === "/admin/settings/payments") data = { source: "environment", restartRequired: false, mobileMoney: [] };
    else if (path === "/reports/operations") data = { rides: 0, completedRides: 0, completionRate: 0, grossBookingsMinor: 0, driverEarningsMinor: 0, platformCommissionMinor: 0 };
    else if (path === "/reports/analytics") data = { rides: { uniquePassengers: 0, activeDrivers: 0, averageAcceptanceSec: null, cancelled: 0 }, revenue: {}, growth: {}, safetyIncidents: 0 };
    else if (path === "/reports/advanced") data = { corporate: { _count: 0, _sum: {} }, deliveries: [], incentives: { _count: 0, _sum: {} }, campaigns: { _count: 0, _sum: {} }, fraud: [] };
    else if (path === "/admin/settings/commission") data = { enforced: { driverShareBps: 8600, companyCommissionBps: 1400 }, editable: false, history: [] };
    else if (path === "/county-travel/admin/overview") data = { counties, trips: [{ status: "COMPLETED", _count: 1 }], bookings: [], asOf: "2026-11-20T12:00:00Z" };
    else if (path === "/county-travel/admin/trips") return route.fulfill({ json: { data: [{ id: tripId, originCounty: "Montserrado", destinationCounty: "Nimba", pickupPoint: "Fictional Monrovia station", destinationPoint: "Fictional Ganta station", pickupAt: "2026-11-19T12:00:00Z", updatedAt: "2026-11-20T12:00:00Z", status: "COMPLETED", reservedSeats: 1, seatCapacity: 4, seatsAvailable: 3, farePerSeatMinor: 12345, currency: "LRD" }], meta: { nextCursor: null } } });
    else if (path === "/county-travel/admin/operators") return route.fulfill({ json: { data: [{ id: driverId, status: "OFFLINE", documentsApproved: true, capacityVerified: true, user: { firstName: "Fictional", lastName: "CountyOperator" }, vehicle: { id: "c6a039ec-1e38-46b0-a9d3-34f74bd6d6ed", make: "Fictional", model: "County Van", plateNumber: "FICT-COUNTY-01", verifiedPassengerSeats: 4 } }], meta: { nextCursor: null } } });
    else if (path === `/county-travel/admin/drivers/${driverId}/cash-balances`) return balanceUnavailable ? route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE", message: "Fictional county balances unavailable" } } }) : route.fulfill({ json: { data: [{ currency: "LRD", commissionOwedMinor: "1728", reimbursementOwedMinor: "0" }, { currency: "USD", commissionOwedMinor: "0", reimbursementOwedMinor: "0" }] } });
    else if (path === "/county-travel/admin/reports/cash") return reportUnavailable ? route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE", message: "Fictional county report unavailable" } } }) : route.fulfill({ json: { data: [{ currency: "LRD", cashRecordedMinor: "12345", cashRefundedMinor: "0", netCashMinor: "12345", companyCommissionMinor: "1728", driverAllocationMinor: "10617", commissionCollectedMinor: "0", reimbursementsPaidMinor: "0" }, { currency: "USD", cashRecordedMinor: "0", cashRefundedMinor: "0", netCashMinor: "0", companyCommissionMinor: "0", driverAllocationMinor: "0", commissionCollectedMinor: "0", reimbursementsPaidMinor: "0" }] } });
    else if (path === `/county-travel/admin/trips/${tripId}/bookings`) return route.fulfill({ json: { data: [{ id: bookingId, tripId, status: "APPROVED", seats: 1, totalMinor: 12345, currency: "LRD", passenger: { firstName: "Fictional", lastName: "Traveller" }, cashReceipt: recorded ? receipt : null }], meta: { nextCursor: null } } });
    else if (path === `/county-travel/admin/bookings/${bookingId}/cash-receipt`) {
      requests.push({ key: route.request().headers()["idempotency-key"], payload: route.request().postDataJSON() }); recorded = true;
      if (requests.length === 1) return route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE", message: "Fictional response lost after recording" } } });
      return route.fulfill({ status: 201, json: { data: receipt } });
    }
    await route.fulfill({ json: { data } });
  });
  await page.goto("/"); const panel = page.getByRole("region", { name: "County administration" });
  await expect(panel.getByText(/Updated.*15 counties/)).toBeVisible();
  await expect(panel.getByLabel("Departure county").locator("option")).toHaveCount(16);
  await panel.getByRole("button", { name: "View seat reservations" }).click();
  await panel.getByRole("button", { name: "Record reviewed cash receipt", exact: true }).click();
  await expect(panel.getByText("Confirm only cash the passenger already paid to the driver.", { exact: true })).toBeVisible();
  await panel.getByLabel("Evidence reference").fill("fictional-paper-receipt-01");
  await panel.getByRole("checkbox").check(); await panel.getByRole("button", { name: "Confirm reviewed action" }).click();
  await expect(panel.getByText("Fictional response lost after recording")).toBeVisible();
  await panel.getByRole("button", { name: "Retry original action" }).click();
  expect(requests).toHaveLength(2); expect(requests[0]!.key).toMatch(/^[0-9a-f-]{36}$/); expect(requests[1]).toEqual(requests[0]);
  await expect(panel.getByText(receipt.id, { exact: false })).toBeVisible();
  await panel.getByRole("button", { name: "View county cash balances" }).click();
  await expect(panel.getByText("commission to collect LRD 17.28", { exact: false })).toBeVisible();
  balanceUnavailable = true;
  await panel.getByRole("button", { name: "View county cash balances" }).click();
  await expect(panel.getByText("Fictional county balances unavailable", { exact: true })).toBeVisible();
  await expect(panel.getByText("commission to collect", { exact: false })).toHaveCount(0);
  await panel.getByRole("button", { name: "Generate county report" }).click();
  await expect(panel.getByText("Net cash: LRD 123.45", { exact: true })).toBeVisible();
  const fromInput = panel.getByLabel("From", { exact: true });
  const changedFrom = new Date(`${await fromInput.inputValue()}T00:00:00Z`); changedFrom.setUTCDate(changedFrom.getUTCDate() + 1);
  await fromInput.fill(changedFrom.toISOString().slice(0, 10));
  await expect(panel.getByText("Net cash:", { exact: false })).toHaveCount(0);
  reportUnavailable = true;
  await panel.getByRole("button", { name: "Generate county report" }).click();
  await expect(panel.getByText("Fictional county report unavailable", { exact: true })).toBeVisible();
  await expect(panel.getByText("Net cash:", { exact: false })).toHaveCount(0);
  for (const width of [320, 390, 1440]) { await page.setViewportSize({ width, height: 900 }); expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width); }
});
