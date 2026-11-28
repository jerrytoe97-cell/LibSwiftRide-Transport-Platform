import { describe, expect, it } from "vitest";
import { counties, publishCountyTrip, requestCountySeats, requireFuturePickup, validateCountyCapacity } from "./county-policy.js";
import { calculateSplit } from "../lib.js";
const input = { originCounty: "Montserrado", destinationCounty: "Bong", pickupPoint: "Fictional station", destinationPoint: "Fictional town", pickupAt: "2027-01-01T12:30:00Z", seatCapacity: 4, farePerSeatMinor: 12345, currency: "LRD" };
describe("county travel policy", () => {
  it("covers exactly the 15 counties supplied in the requirements", () => {
    expect([...counties]).toEqual(["Bomi", "Bong", "Gbarpolu", "Grand Bassa", "Grand Cape Mount", "Grand Gedeh", "Grand Kru", "Lofa", "Margibi", "Maryland", "Montserrado", "Nimba", "River Cess", "River Gee", "Sinoe"]);
    expect(new Set(counties).size).toBe(15);
    for (const county of counties) expect(publishCountyTrip.parse({ ...input, originCounty: county, destinationCounty: county === "Bong" ? "Nimba" : "Bong" }).originCounty).toBe(county);
  });
  it("accepts manual stations without GPS, and rejects unknown counties or a same-county trip", () => {
    expect(publishCountyTrip.parse(input).pickupAt.toISOString()).toBe("2027-01-01T12:30:00.000Z");
    expect(() => publishCountyTrip.parse({ ...input, originCounty: "Unknown" })).toThrow();
    expect(() => publishCountyTrip.parse({ ...input, destinationCounty: "Montserrado" })).toThrow();
  });
  it("rejects fractional seats, client prices and coordinates", () => {
    for (const payload of [{ seats: 1.5 }, { seats: 0 }, { seats: 61 }, { seats: 1, totalMinor: 1 }, { seats: 1, seatsAvailable: 99 }, { seats: 1, latitude: 0 }]) expect(() => requestCountySeats.parse(payload)).toThrow();
    expect(() => publishCountyTrip.parse({ ...input, farePerSeatMinor: 1.5 })).toThrow();
    expect(() => publishCountyTrip.parse({ ...input, paymentMethod: "STRIPE" })).toThrow();
  });
  it("keeps integer prices and the existing 86/14 allocation for LRD and USD", () => {
    for (const currency of ["LRD", "USD"]) {
      expect(publishCountyTrip.parse({ ...input, currency }).currency).toBe(currency);
      const split = calculateSplit(12345 * 3);
      expect(split).toEqual({ driverEarningsMinor: 31850, companyCommissionMinor: 5185 });
      expect(split.driverEarningsMinor + split.companyCommissionMinor).toBe(37035);
    }
  });
  it("rejects reducing capacity below pending and confirmed seats or exceeding verified capacity", () => {
    expect(() => validateCountyCapacity(2, 3, 4)).toThrowError(expect.objectContaining({ code: "SEATS_RESERVED" }));
    expect(() => validateCountyCapacity(5, 3, 4)).toThrowError(expect.objectContaining({ code: "VEHICLE_CAPACITY_EXCEEDED" }));
    expect(() => validateCountyCapacity(4, 3, 4)).not.toThrow();
    expect(() => validateCountyCapacity(4, 3, null)).not.toThrow();
  });
  it("requires a future pickup within 180 days", () => {
    const now = new Date("2026-10-10T12:00:00Z");
    expect(() => requireFuturePickup(new Date("2026-10-10T11:59:00Z"), now)).toThrow();
    expect(() => requireFuturePickup(new Date("2027-10-10T12:00:00Z"), now)).toThrow();
    expect(() => requireFuturePickup(new Date("2026-10-11T12:00:00Z"), now)).not.toThrow();
  });
});
