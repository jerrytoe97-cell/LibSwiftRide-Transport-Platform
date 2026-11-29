import { randomUUID } from "node:crypto";
import { prisma } from "../lib.js";
import { bookCountySeats, changeCountyBooking, createCountyTrip, transitionCountyTrip } from "../services/county-travel.js";

// Fictional data only. Every fixture owns distinct identities and vehicles.
export async function countyFixture(currency: "LRD" | "USD" = "LRD", farePerSeatMinor = 12345) {
  const base = { firstName: "Fictional", lastName: "CountyFinance", passwordHash: "not-a-real-password", status: "ACTIVE" as const };
  const admin = await prisma.user.create({ data: { ...base, role: "ADMIN", phone: `fictional-county-finance-admin-${randomUUID()}` } });
  const driver = await prisma.user.create({ data: { ...base, role: "DRIVER", phone: `fictional-county-finance-driver-${randomUUID()}`, wallet: { create: { currency: "LRD" } }, driver: { create: {
    licenseNumber: `fictional-${randomUUID()}`, verifiedAt: new Date(), kycCase: { create: { status: "APPROVED", documents: { create: ["DRIVER_LICENSE", "NATIONAL_ID", "VEHICLE_REGISTRATION", "INSURANCE", "INSPECTION", "VEHICLE_PHOTOS", "PROFILE_PHOTO"].map((type) => ({ type: type as "DRIVER_LICENSE", storageKey: `fictional/${randomUUID()}`, checksum: "a".repeat(64), sizeBytes: 4, mimeType: "image/jpeg", scanStatus: "CLEAN", verifiedAt: new Date() })) } } },
    vehicle: { create: { make: "Fictional", model: "Finance Test", year: 2026, color: "White", plateNumber: `FICT-${randomUUID().slice(0, 16)}`, active: true, complianceVerifiedAt: new Date(), complianceVerifiedById: admin.id, insuranceExpiresAt: new Date(Date.now() + 365 * 86400000), inspectionExpiresAt: new Date(Date.now() + 365 * 86400000), registrationExpiresAt: new Date(Date.now() + 365 * 86400000), verifiedPassengerSeats: 4, passengerCapacityVerifiedAt: new Date() } }
  } } }, include: { driver: { include: { vehicle: true } } } });
  const passenger = await prisma.user.create({ data: { ...base, role: "PASSENGER", phone: `fictional-county-finance-passenger-${randomUUID()}` } });
  const trip = await createCountyTrip(driver.id, randomUUID(), { originCounty: "Montserrado", destinationCounty: "Nimba", pickupPoint: "Fictional Monrovia station", destinationPoint: "Fictional Ganta station", pickupAt: new Date(Date.now() + 86400000).toISOString(), seatCapacity: 4, farePerSeatMinor, currency });
  const booking = await bookCountySeats(passenger.id, trip.id, randomUUID(), { seats: 1 });
  await changeCountyBooking(driver.id, "DRIVER", booking.id, "APPROVED");
  return { admin, driver, passenger, trip, booking };
}
export async function completeCountyFixture(currency: "LRD" | "USD" = "LRD", farePerSeatMinor = 12345) {
  const fixture = await countyFixture(currency, farePerSeatMinor);
  await transitionCountyTrip(fixture.driver.id, fixture.trip.id, "DEPARTED");
  await transitionCountyTrip(fixture.driver.id, fixture.trip.id, "COMPLETED");
  return fixture;
}
