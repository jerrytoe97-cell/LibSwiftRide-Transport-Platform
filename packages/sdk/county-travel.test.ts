import { describe, expect, it } from "vitest";
import { countyBookingLabel, countyFareInput, countyPickupInput, countyPickupUtc, countyTime } from "./county-travel.js";
describe("county form conversions", () => {
  it("interprets pickup input in Liberia and displays Africa/Monrovia regardless of device timezone", () => {
    expect(countyPickupUtc("2026-12-01T08:15")).toBe("2026-12-01T08:15:00.000Z");
    expect(countyPickupInput("2026-12-01T03:15:00-05:00")).toBe("2026-12-01T08:15");
    expect(countyTime("2026-12-01T03:15:00-05:00")).toBe(countyTime("2026-12-01T08:15:00Z"));
    expect(() => countyPickupUtc("2026-02-31T08:15")).toThrow();
  });
  it("converts driver-entered unit fares to integer minor units without client total calculation", () => {
    expect(countyFareInput("1234.56")).toBe(123456);
    expect(countyFareInput("0.01")).toBe(1);
    for (const value of ["0", "1.001", "-10", "1e4", "NaN", "350001"]) expect(() => countyFareInput(value)).toThrow();
  });
  it("makes pending approval distinct from confirmed seats", () => {
    expect(countyBookingLabel("PENDING")).toBe("Pending driver approval");
    expect(countyBookingLabel("APPROVED")).toBe("Seats confirmed");
  });
});
