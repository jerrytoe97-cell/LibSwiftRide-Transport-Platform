import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
const counties = ["Bomi", "Bong", "Gbarpolu", "Grand Bassa", "Grand Cape Mount", "Grand Gedeh", "Grand Kru", "Lofa", "Margibi", "Maryland", "Montserrado", "Nimba", "River Cess", "River Gee", "Sinoe"];
const vehicle = { make: "Fictional", model: "County Vehicle", year: 2025, color: "White", plateNumber: "FICTIONAL-COUNTY" };
function trip() { return { id: randomUUID(), originCounty: "Montserrado", destinationCounty: "Bong", pickupPoint: "Fictional Monrovia station", destinationPoint: "Fictional Gbarnga station", pickupAt: "2026-12-01T08:15:00Z", seatCapacity: 4, reservedSeats: 0, seatsAvailable: 4, farePerSeatMinor: 12345, currency: "LRD", status: "SCHEDULED", updatedAt: "2026-10-10T00:00:00Z", vehicleSnapshot: vehicle, driver: { id: randomUUID(), user: { firstName: "Fictional", lastName: "Driver" } }, vehicle: { verifiedPassengerSeats: 4 }, capacityVerification: "VERIFIED", bookings: [] as Array<Record<string, unknown>> }; }
async function sessionWithDeniedGps(page: Page) {
  await page.addInitScript(() => {
    sessionStorage.setItem("lsr_access_token", "fictional-browser-test");
    (window as unknown as { countyGpsCalls: number }).countyGpsCalls = 0;
    Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition(_ok: unknown, failed: (error: unknown) => void) { (window as unknown as { countyGpsCalls: number }).countyGpsCalls++; failed({ code: 1, message: "Location permission denied" }); }, watchPosition() { (window as unknown as { countyGpsCalls: number }).countyGpsCalls++; throw new Error("GPS permission denied"); }, clearWatch() {} } });
  });
}
async function noGpsAndNoOverflow(page: Page) {
  expect(await page.evaluate(() => (window as unknown as { countyGpsCalls: number }).countyGpsCalls)).toBe(0);
  for (const width of [320, 390, 412, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}px`).toBe(true);
  }
  await expect(page.getByText("No GPS or location permission needed.", { exact: false })).toBeVisible();
}
test("passenger searches all counties, gets a server total, retries the same request, and cancels with GPS denied", async ({ page }) => {
  await sessionWithDeniedGps(page);
  const current = trip(); let booking: Record<string, unknown> | null = null;
  const keys: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname.replace("/api/v1", "");
    let data: unknown = {}, meta: unknown = undefined;
    if (path === "/county-travel/counties") data = counties;
    else if (path === "/notifications") data = [];
    else if (path === "/users/me") data = { id: randomUUID(), role: "PASSENGER", status: "ACTIVE" };
    else if (path === "/county-travel/bookings") { data = booking ? [booking] : []; meta = { nextCursor: null }; }
    else if (path === "/county-travel/trips") { data = [current]; meta = { nextCursor: null }; }
    else if (path.endsWith("/quote")) { expect(req.postDataJSON()).toEqual({ seats: 2 }); data = { tripId: current.id, seats: 2, totalMinor: 24690, currency: "LRD" }; }
    else if (path.endsWith("/bookings") && req.method() === "POST") {
      expect(req.postDataJSON()).toEqual({ seats: 2 });
      keys.push(req.headers()["idempotency-key"]!);
      if (keys.length === 1) return route.abort("failed");
      current.reservedSeats = 2; current.seatsAvailable = 2;
      booking = { id: randomUUID(), seats: 2, status: "PENDING", totalMinor: 24690, currency: "LRD", trip: current };
      data = booking;
    } else if (path.endsWith("/cancel")) { booking!.status = "CANCELLED"; current.reservedSeats = 0; current.seatsAvailable = 4; data = booking; }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data, ...(meta ? { meta } : {}) }) });
  });
  await page.goto("http://127.0.0.1:3001/#county-travel", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "County Travel", exact: true })).toBeVisible();
  await expect(page.getByLabel("Origin county").locator("option")).toHaveCount(15);
  await expect(page.getByLabel("Destination county").locator("option")).toHaveText(counties);
  await page.getByRole("button", { name: "Search scheduled trips" }).click();
  await page.getByLabel("Seats to request").fill("2");
  await page.getByRole("button", { name: "Get total price" }).click();
  await expect(page.getByText(/Total:.*246\.90/)).toBeVisible();
  await page.getByRole("button", { name: "Request seats — pending approval" }).click();
  await expect(page.getByRole("button", { name: "Retry seat request" })).toBeVisible();
  await page.getByRole("button", { name: "Retry seat request" }).click();
  await expect(page.getByText("Pending driver approval", { exact: true })).toBeVisible();
  expect(keys).toHaveLength(2); expect(keys[0]).toBe(keys[1]);
  await page.getByRole("button", { name: "Cancel county booking" }).click();
  await expect(page.getByText("Booking cancelled", { exact: true })).toBeVisible();
  await noGpsAndNoOverflow(page);
});
test("driver publishes in Monrovia time and manages pending requests with GPS denied", async ({ page }) => {
  await sessionWithDeniedGps(page);
  const current = trip(); let published = false;
  const captured: Array<{ path: string; input: Record<string, unknown> }> = [];
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname.replace("/api/v1", "");
    let data: unknown = {}, meta: unknown = undefined;
    if (path === "/county-travel/counties") data = counties;
    else if (path === "/notifications") data = [];
    else if (path === "/users/me") data = { id: randomUUID(), role: "DRIVER", status: "ACTIVE" };
    else if (path === "/county-travel/driver/profile") data = { canPublish: true, vehicle: { ...vehicle, verifiedPassengerSeats: 4 } };
    else if (path === "/county-travel/driver/trips") { data = published ? [current] : []; meta = { nextCursor: null }; }
    else if (req.method() === "POST" || req.method() === "PATCH") {
      const input = req.postDataJSON(); captured.push({ path, input });
      if (path === "/county-travel/trips") {
        expect(input.pickupAt).toBe("2026-12-01T08:15:00.000Z"); expect(input.farePerSeatMinor).toBe(12345); expect(input.latitude).toBeUndefined(); expect(input.paymentMethod).toBeUndefined();
        Object.assign(current, input); published = true; current.reservedSeats = 2; current.seatsAvailable = 2;
        current.bookings = [{ id: randomUUID(), seats: 1, status: "PENDING", totalMinor: 12345, currency: "LRD", passenger: { firstName: "Fictional", lastName: "Passenger One" } }, { id: randomUUID(), seats: 1, status: "PENDING", totalMinor: 12345, currency: "LRD", passenger: { firstName: "Fictional", lastName: "Passenger Two" } }];
      } else if (path.endsWith("/decision")) {
        const b = current.bookings.find((b) => path.includes(String(b.id)))!; b.status = input.status;
        if (input.status === "REJECTED") { current.reservedSeats--; current.seatsAvailable++; }
      } else if (req.method() === "PATCH") Object.assign(current, input);
      else if (path.endsWith("/transitions")) current.status = input.status;
      data = current;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data, ...(meta ? { meta } : {}) }) });
  });
  await page.goto("http://127.0.0.1:3002/#county-travel", { waitUntil: "domcontentloaded" });
  await expect(page.getByLabel("Origin county").locator("option")).toHaveCount(15);
  await page.getByLabel("Pickup station, town or landmark").fill("Fictional Monrovia station");
  await page.getByLabel("Destination town or station").fill("Fictional Gbarnga station");
  await page.getByLabel("Pickup date and time · Monrovia").fill("2026-12-01T08:15");
  await page.getByLabel("Passenger seats offered (excluding driver)").fill("4");
  await page.getByLabel("Fare per seat", { exact: true }).fill("123.45");
  await page.getByRole("button", { name: "Publish county trip", exact: true }).click();
  await expect(page.getByRole("button", { name: "Approve seats" })).toHaveCount(2);
  await page.getByRole("button", { name: "Approve seats" }).first().click();
  await expect(page.getByText(/Seats confirmed/)).toBeVisible();
  await page.getByRole("button", { name: "Reject request" }).click();
  await expect(page.getByText(/Request rejected/)).toBeVisible();
  await page.getByLabel("Pickup point", { exact: true }).fill("Fictional updated landmark");
  await page.getByLabel("Pickup time · Monrovia", { exact: true }).fill("2026-12-02T09:15");
  await page.getByRole("button", { name: "Save pickup / capacity" }).click();
  await expect(page.getByText("Fictional updated landmark", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Mark departed" }).click();
  await page.getByRole("button", { name: "Mark completed — settlement unrecorded" }).click();
  await expect(page.getByText("completed", { exact: true })).toBeVisible();
  expect(captured.some((c) => c.input.pickupAt === "2026-12-02T09:15:00.000Z")).toBe(true);
  await noGpsAndNoOverflow(page);
});

test("sign-out clears county booking history and sign-in loads the new session", async ({ page }) => {
  await sessionWithDeniedGps(page);
  const current = trip(); let authenticated = true; let bookingStatus = "APPROVED";
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    if (!authenticated) return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in to view county bookings." } }) });
    let data: unknown = [], meta: unknown = undefined;
    if (path === "/county-travel/counties") data = counties;
    else if (path === "/users/me") data = { id: randomUUID(), role: "PASSENGER", status: "ACTIVE", firstName: "Fictional", lastName: "Passenger" };
    else if (path === "/county-travel/bookings") {
      data = [{ id: randomUUID(), seats: 1, status: bookingStatus, totalMinor: 12345, currency: "LRD", trip: current }]; meta = { nextCursor: null };
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data, ...(meta ? { meta } : {}) }) });
  });
  await page.goto("http://127.0.0.1:3001/#county-travel", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Seats confirmed", { exact: true })).toBeVisible();
  authenticated = false;
  await page.evaluate(() => {
    sessionStorage.removeItem("lsr_access_token"); localStorage.removeItem("lsr_access_token");
    window.dispatchEvent(new CustomEvent("lsr-session-changed", { detail: { authenticated: false } }));
  });
  await expect(page.getByText("Seats confirmed", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("Sign in to view county bookings.");
  authenticated = true; bookingStatus = "PENDING";
  await page.evaluate(() => {
    sessionStorage.setItem("lsr_access_token", "fictional-new-session");
    window.dispatchEvent(new CustomEvent("lsr-session-changed", { detail: { authenticated: true } }));
  });
  await expect(page.getByText("Pending driver approval", { exact: true })).toBeVisible();
  await expect(page.getByText("Seats confirmed", { exact: true })).toHaveCount(0);
});