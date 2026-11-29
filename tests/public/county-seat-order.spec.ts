import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
const websiteOrigin = process.env.PUBLIC_WEBSITE_TEST_URL ?? "http://127.0.0.1:3000";
const counties = ["Bomi", "Bong", "Gbarpolu", "Grand Bassa", "Grand Cape Mount", "Grand Gedeh", "Grand Kru", "Lofa", "Margibi", "Maryland", "Montserrado", "Nimba", "River Cess", "River Gee", "Sinoe"];
const vehicle = { make: "Fictional", model: "County Vehicle", year: 2025, color: "White", plateNumber: "FICTIONAL-COUNTY" };
function trip() { return { id: randomUUID(), originCounty: "Montserrado", destinationCounty: "Bong", pickupPoint: "Fictional Monrovia station", destinationPoint: "Fictional Gbarnga station", pickupAt: "2026-12-01T08:15:00Z", seatCapacity: 4, reservedSeats: 0, seatsAvailable: 4, farePerSeatMinor: 12345, currency: "LRD", status: "SCHEDULED", updatedAt: "2026-10-10T00:00:00Z", vehicleSnapshot: vehicle, driver: { id: randomUUID(), user: { firstName: "Fictional", lastName: "Driver" } }, vehicle: { verifiedPassengerSeats: 4 }, capacityVerification: "VERIFIED", bookings: [] as Array<Record<string, unknown>> }; }
async function sessionWithDeniedGps(page: Page) {
  await page.context().setOffline(false);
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
  await page.goto(`${websiteOrigin}/county-travel`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Find a county trip. Order your seats." })).toBeVisible();
  await expect(page.locator("main")).toHaveCount(1);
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

test("homepage county link opens secure account access and direct page reload works", async ({ page }) => {
  await page.context().setOffline(false);
  await page.route("**/api/v1/**", route => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in required" } }) }));
  await page.goto(`${websiteOrigin}/`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Simulated GPS preview", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Demonstration Route", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Get Fare Estimate" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open live trip tracking →" })).toBeVisible();
  for (const width of [320, 390, 412, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.getByRole("link", { name: "Find trips & order seats" }).click();
  await expect(page).toHaveURL(/\/county-travel$/);
  await expect(page.getByRole("button", { name: "Sign in securely" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Search scheduled trips" })).toHaveCount(0);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Sign in securely" })).toBeVisible();
});

test("leadership and founder sections preserve the supplied CEO portrait on mobile", async ({ page }) => {
  for (const path of ["/leadership", "/leadership/jerry-toe", "/investors"]) {
    await page.goto(`${websiteOrigin}${path}`, { waitUntil: "domcontentloaded" });
    const portrait = page.locator('img[src="/images/leadership/jerry-g-toe-ceo.jpg"]').first();
    await expect(portrait).toBeVisible();
    await expect.poll(() => portrait.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(640);
    expect(await portrait.evaluate((img: HTMLImageElement) => img.naturalHeight)).toBe(641);
    expect(await portrait.evaluate(img => getComputedStyle(img).objectFit)).toBe("contain");
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} at ${width}px`).toBe(true);
    }
  }
});
