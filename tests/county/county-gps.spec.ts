import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
async function setup(page: Page, mode: "DRIVER" | "PASSENGER", denied = false) {
  await page.setViewportSize({ width: 390, height: 844 });
  const tripId = randomUUID(), sessionId = randomUUID();
  const calls: string[] = [];
  await page.addInitScript(({ denied }) => {
    sessionStorage.setItem("lsr_access_token", "fictional-gps-test");
    (window as unknown as { gpsCleared: boolean }).gpsCleared = false;
    (window as unknown as { gpsReads: number }).gpsReads = 0;
    Object.defineProperty(navigator, "geolocation", { value: {
      watchPosition(ok: (position: unknown) => void, fail: (error: unknown) => void) { (window as unknown as { gpsReads: number }).gpsReads++; setTimeout(() => denied ? fail({ code: 1 }) : ok({ coords: { latitude: 6.31, longitude: -10.8, accuracy: 15 }, timestamp: Date.now() }), 10); return 123; },
      clearWatch() { (window as unknown as { gpsCleared: boolean }).gpsCleared = true; }
    } });
  }, { denied });
  const trip = { id: tripId, originCounty: "Montserrado", destinationCounty: "Bong", pickupPoint: "Fictional station", destinationPoint: "Fictional destination", pickupAt: "2026-12-01T08:15:00Z", seatCapacity: 4, reservedSeats: 1, seatsAvailable: 3, farePerSeatMinor: 10000, currency: "LRD", status: "DEPARTED", updatedAt: new Date().toISOString(), vehicleSnapshot: { make: "Fictional", model: "Test", year: 2026, color: "White", plateNumber: "FICTIONAL" }, driver: { id: randomUUID(), user: { firstName: "Fictional", lastName: "Driver" } }, vehicle: { verifiedPassengerSeats: 4 }, capacityVerification: "VERIFIED", bookings: [] };
  await page.route("**/api/v1/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname.replace("/api/v1", ""); let data: unknown = [];
    if (path === "/users/me") data = { id: randomUUID(), role: mode, status: "ACTIVE" };
    else if (path === "/county-travel/counties") data = ["Montserrado", "Bong"];
    else if (path === "/county-travel/driver/profile") data = { canPublish: true, vehicle: trip.vehicleSnapshot };
    else if (path === "/county-travel/driver/trips") data = [trip];
    else if (path === "/county-travel/bookings") data = [{ id: randomUUID(), status: "APPROVED", seats: 1, totalMinor: 10000, currency: "LRD", trip }];
    else if (path.includes("/tracking")) {
      calls.push(req.method());
      if (req.method() === "POST") data = { sessionId };
      else if (req.method() === "PUT") { expect(req.postDataJSON()).toMatchObject({ sessionId, latitude: 6.31, longitude: -10.8 }); data = { shared: true }; }
      else if (req.method() === "GET") data = { status: "live", location: { latitude: 6.31, longitude: -10.8, accuracy: 15, updatedAt: Date.now() } };
      else data = { shared: false };
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data, meta: { nextCursor: null } }) });
  });
  await page.goto(`http://127.0.0.1:${mode === "DRIVER" ? 3002 : 3001}/#county-travel`, { waitUntil: "domcontentloaded" });
  return calls;
}
test("county driver explicitly starts and stops GPS without automatic sharing", async ({ page }) => {
  const calls = await setup(page, "DRIVER");
  await expect(page.getByRole("button", { name: "Start county GPS" })).toBeVisible(); expect(calls).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { gpsReads: number }).gpsReads)).toBe(0);
  await page.getByRole("button", { name: "Start county GPS" }).click();
  await expect(page.getByText(/GPS last shared/)).toBeVisible(); expect(calls).toContain("PUT");
  await page.getByRole("button", { name: "Stop county GPS" }).click();
  await expect.poll(() => calls.includes("DELETE")).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { gpsCleared: boolean }).gpsCleared)).toBe(true);
});
test("denied county GPS does not prevent trip completion", async ({ page }) => {
  await setup(page, "DRIVER", true); await page.getByRole("button", { name: "Start county GPS" }).click();
  await expect(page.getByText(/Location permission or GPS signal is unavailable/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start county GPS" })).toBeEnabled();
  await expect(page.getByRole("button", { name: /Mark completed/ })).toBeEnabled();
});
test("approved county passenger views driver GPS without requesting their own location", async ({ page }) => {
  const calls = await setup(page, "PASSENGER");
  await page.getByRole("button", { name: "View trip GPS" }).click();
  await expect(page.getByRole("link", { name: "Open latest position in external map" })).toHaveAttribute("href", /mlat=6.31.*mlon=-10.8/);
  expect(calls.length).toBeGreaterThan(0); expect(calls.every(method => method === "GET")).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { gpsReads: number }).gpsReads)).toBe(0);
});
