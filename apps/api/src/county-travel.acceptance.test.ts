import { provisionVehicle } from "./services/vehicle-provisioning.js";
import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { prisma, redis } from "./lib.js";
import { countyTravelApi } from "./county-routes.js";
import { issueTokens } from "./auth.js";
import { bookCountySeats, changeCountyBooking, createCountyTrip, editCountyTrip, transitionCountyTrip, verifyCountyVehicleCapacity } from "./services/county-travel.js";
const app = express(); app.use(express.json()); app.use("/api/v1/county-travel", countyTravelApi);
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => { if (err instanceof ZodError) return res.status(422).json({ error: { code: "VALIDATION_ERROR" } }); return res.status(500).json({ error: { code: "INTERNAL_ERROR" } }); });
afterAll(async () => { await prisma.$disconnect(); await redis.quit(); });
const base = { firstName: "Fictional", lastName: "CountyTest", passwordHash: "not-a-real-password", status: "ACTIVE" as const };
async function fixture(capacity = 4) {
  const admin = await prisma.user.create({ data: { ...base, role: "ADMIN", phone: `fictional-county-admin-${randomUUID()}` } });
  const driver = await prisma.user.create({ data: { ...base, role: "DRIVER", phone: `fictional-county-driver-${randomUUID()}`, driver: { create: { licenseNumber: `fictional-${randomUUID()}`, verifiedAt: new Date(), kycCase: { create: { status: "APPROVED", documents: { create: ["DRIVER_LICENSE", "NATIONAL_ID", "VEHICLE_REGISTRATION", "INSURANCE", "INSPECTION", "VEHICLE_PHOTOS", "PROFILE_PHOTO"].map((type) => ({ type: type as "DRIVER_LICENSE", storageKey: `fictional/${randomUUID()}`, checksum: "a".repeat(64), sizeBytes: 4, mimeType: "image/jpeg", scanStatus: "CLEAN", verifiedAt: new Date() })) } } }, vehicle: { create: { make: "Fictional", model: "County Vehicle", year: 2025, color: "White", plateNumber: `FICT-${randomUUID().slice(0, 16)}`, active: true, complianceVerifiedAt: new Date(), complianceVerifiedById: admin.id, insuranceExpiresAt: new Date(Date.now() + 365 * 86400000), inspectionExpiresAt: new Date(Date.now() + 365 * 86400000), registrationExpiresAt: new Date(Date.now() + 365 * 86400000), verifiedPassengerSeats: 4, passengerCapacityVerifiedAt: new Date() } } } } }, include: { driver: { include: { vehicle: true } } } });
  const passengers = await Promise.all(Array.from({ length: 4 }, () => prisma.user.create({ data: { ...base, role: "PASSENGER", phone: `fictional-county-passenger-${randomUUID()}` } })));
  const input = { originCounty: "Montserrado", destinationCounty: "Bong", pickupPoint: "Fictional Monrovia station", destinationPoint: "Fictional Gbarnga station", pickupAt: new Date(Date.now() + 86400000).toISOString(), seatCapacity: capacity, farePerSeatMinor: 12345, currency: "LRD" };
  const trip = await createCountyTrip(driver.id, randomUUID(), input);
  return { admin, driver, passengers, input, trip };
}
async function conserved(tripId: string) {
  const trip = await prisma.countyTrip.findUniqueOrThrow({ where: { id: tripId } });
  const sum = await prisma.countyBooking.aggregate({ where: { tripId, status: { in: ["PENDING", "APPROVED"] } }, _sum: { seats: true } });
  expect(trip.reservedSeats).toBe(sum._sum.seats ?? 0);
  expect(trip.reservedSeats).toBeLessThanOrEqual(trip.seatCapacity);
}
describe.sequential("county travel PostgreSQL acceptance", () => {
  it("surfaces an older approved booking after pickup changes, departure and completion", async () => {
    const f = await fixture(); const passengerId = f.passengers[0]!.id;
    const booked = await bookCountySeats(passengerId, f.trip.id, randomUUID(), { seats: 1 });
    await changeCountyBooking(f.driver.id, "DRIVER", booked.id, "APPROVED");
    const otherTrip = await createCountyTrip(f.driver.id, randomUUID(), f.input);
    const other = await bookCountySeats(passengerId, otherTrip.id, randomUUID(), { seats: 1 });
    const token = (await issueTokens({ sub: passengerId, role: "PASSENGER" })).accessToken;
    const history = () => request(app).get("/api/v1/county-travel/bookings?limit=1").set("Authorization", `Bearer ${token}`).expect(200);
    const age = () => prisma.countyBooking.update({ where: { id: booked.id }, data: { updatedAt: new Date("2000-01-01T00:00:00Z") } });
    await age(); expect((await history()).body.data[0].id).toBe(other.id);
    await editCountyTrip(f.driver.id, f.trip.id, { pickupPoint: "Fictional refreshed pickup" });
    const updated = (await history()).body.data[0];
    expect(updated.id).toBe(booked.id); expect(updated.trip.pickupPoint).toBe("Fictional refreshed pickup");
    for (const status of ["DEPARTED", "COMPLETED"] as const) {
      await age(); await transitionCountyTrip(f.driver.id, f.trip.id, status);
      const current = (await history()).body.data[0];
      expect(current.id).toBe(booked.id); expect(current.status).toBe("APPROVED"); expect(current.trip.status).toBe(status);
    }
  });
  it("serializes a pickup edit with a new passenger request without notification FK deadlocks", async () => {
    const f = await fixture();
    await bookCountySeats(f.passengers[0]!.id, f.trip.id, randomUUID(), { seats: 1 });
    const results = await Promise.allSettled([
      editCountyTrip(f.driver.id, f.trip.id, { pickupPoint: "Fictional concurrent pickup" }),
      bookCountySeats(f.passengers[1]!.id, f.trip.id, randomUUID(), { seats: 1 })
    ]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    await conserved(f.trip.id);
  });
  it("atomically claims driver status against another service attempting assignment", async () => {
    const f = await fixture(); const driverId = f.driver.driver!.id;
    await prisma.driver.update({ where: { id: driverId }, data: { status: "AVAILABLE" } });
    const [county, other] = await Promise.allSettled([
      transitionCountyTrip(f.driver.id, f.trip.id, "DEPARTED"),
      prisma.driver.updateMany({ where: { id: driverId, status: "AVAILABLE" }, data: { status: "ON_TRIP" } })
    ]);
    expect(other.status).toBe("fulfilled");
    const otherClaims = other.status === "fulfilled" ? other.value.count : 0;
    expect((county.status === "fulfilled" ? 1 : 0) + otherClaims).toBe(1);
    if (county.status === "rejected") expect(county.reason.code).toBe("DRIVER_BUSY");
  });
  it("keeps booked vehicle details stable but allows document renewal; later vehicle changes clear capacity verification", async () => {
    const f = await fixture(); const vehicle = f.driver.driver!.vehicle!;
    const dates = new Date(Date.now() + 365 * 86400000).toISOString();
    const input = { make: vehicle.make, model: vehicle.model, year: vehicle.year, color: vehicle.color, plateNumber: vehicle.plateNumber, insuranceExpiresAt: dates, inspectionExpiresAt: dates, registrationExpiresAt: dates, evidenceReference: "fictional-compliance-renewal" };
    await expect(provisionVehicle(f.driver.driver!.id, f.admin.id, { ...input, model: "Changed" })).rejects.toMatchObject({ code: "COUNTY_TRIPS_ACTIVE" });
    const renewed = await provisionVehicle(f.driver.driver!.id, f.admin.id, input);
    expect(renewed.verifiedPassengerSeats).toBe(4);
    await transitionCountyTrip(f.driver.id, f.trip.id, "CANCELLED");
    const changed = await provisionVehicle(f.driver.driver!.id, f.admin.id, { ...input, model: "Changed" });
    expect(changed.verifiedPassengerSeats).toBeNull();
    expect(changed.passengerCapacityVerifiedAt).toBeNull();
  });
  it("replays simultaneous identical requests once, including notification and audit writes", async () => {
    const f = await fixture(); const key = randomUUID();
    const [a, b] = await Promise.all([bookCountySeats(f.passengers[0]!.id, f.trip.id, key, { seats: 2 }), bookCountySeats(f.passengers[0]!.id, f.trip.id, key, { seats: 2 })]);
    expect(a.id).toBe(b.id);
    expect(await prisma.countyBooking.count({ where: { tripId: f.trip.id } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: f.driver.id, template: "county-request", channel: "IN_APP" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: a.id, action: "COUNTY_SEATS_REQUESTED" } })).toBe(1);
    await expect(bookCountySeats(f.passengers[0]!.id, f.trip.id, key, { seats: 3 })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(bookCountySeats(f.passengers[0]!.id, f.trip.id, randomUUID(), { seats: 1 })).rejects.toMatchObject({ code: "ALREADY_RESERVED" });
    await conserved(f.trip.id);
  });
  it("allows exactly two of four concurrent passengers to reserve the final two seats", async () => {
    const f = await fixture(2);
    const results = await Promise.allSettled(f.passengers.map((p) => bookCountySeats(p.id, f.trip.id, randomUUID(), { seats: 1 })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(["TRIP_FULL", "TRIP_FULL"]);
    await conserved(f.trip.id);
  });
  it("approval keeps reservations and rejection releases them; retries do not release twice", async () => {
    const f = await fixture(2);
    const a = await bookCountySeats(f.passengers[0]!.id, f.trip.id, randomUUID(), { seats: 1 });
    const b = await bookCountySeats(f.passengers[1]!.id, f.trip.id, randomUUID(), { seats: 1 });
    expect((await changeCountyBooking(f.driver.id, "DRIVER", a.id, "APPROVED")).status).toBe("APPROVED");
    expect((await prisma.countyTrip.findUniqueOrThrow({ where: { id: f.trip.id } })).reservedSeats).toBe(2);
    await changeCountyBooking(f.driver.id, "DRIVER", b.id, "REJECTED");
    await changeCountyBooking(f.driver.id, "DRIVER", b.id, "REJECTED");
    expect(await prisma.notification.count({ where: { userId: f.passengers[0]!.id, template: "county-approved", channel: "IN_APP" } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: f.passengers[1]!.id, template: "county-rejected", channel: "IN_APP" } })).toBe(1);
    await bookCountySeats(f.passengers[2]!.id, f.trip.id, randomUUID(), { seats: 1 });
    await conserved(f.trip.id);
  });
  it("passengers cancel pending or approved requests and release seats once", async () => {
    const f = await fixture(2);
    const a = await bookCountySeats(f.passengers[0]!.id, f.trip.id, randomUUID(), { seats: 1 });
    const b = await bookCountySeats(f.passengers[1]!.id, f.trip.id, randomUUID(), { seats: 1 });
    await changeCountyBooking(f.driver.id, "DRIVER", b.id, "APPROVED");
    await changeCountyBooking(f.passengers[0]!.id, "PASSENGER", a.id, "CANCELLED");
    await changeCountyBooking(f.passengers[1]!.id, "PASSENGER", b.id, "CANCELLED");
    await changeCountyBooking(f.passengers[1]!.id, "PASSENGER", b.id, "CANCELLED");
    expect((await prisma.countyTrip.findUniqueOrThrow({ where: { id: f.trip.id } })).reservedSeats).toBe(0);
    expect(await prisma.notification.count({ where: { userId: f.driver.id, template: "county-passenger-cancelled", channel: "IN_APP" } })).toBe(2);
    await conserved(f.trip.id);
  });
  it("rejects cross-owner management and passenger isolation violations without changes", async () => {
    const f = await fixture(); const other = await fixture();
    const b = await bookCountySeats(f.passengers[0]!.id, f.trip.id, randomUUID(), { seats: 1 });
    await expect(editCountyTrip(other.driver.id, f.trip.id, { seatCapacity: 2 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(transitionCountyTrip(other.driver.id, f.trip.id, "CANCELLED")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(changeCountyBooking(other.driver.id, "DRIVER", b.id, "APPROVED")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(changeCountyBooking(f.passengers[1]!.id, "PASSENGER", b.id, "CANCELLED")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createCountyTrip(f.passengers[0]!.id, randomUUID(), f.input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(bookCountySeats(f.driver.id, f.trip.id, randomUUID(), { seats: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await conserved(f.trip.id);
  });
  it("rejects publishing for unverified, suspended or inactive drivers and expired vehicle compliance", async () => {
    const f = await fixture();
    await prisma.driver.update({ where: { id: f.driver.driver!.id }, data: { verifiedAt: null } });
    await expect(createCountyTrip(f.driver.id, randomUUID(), f.input)).rejects.toMatchObject({ code: "DRIVER_NOT_READY" });
    await prisma.driver.update({ where: { id: f.driver.driver!.id }, data: { verifiedAt: new Date(), status: "SUSPENDED" } });
    await expect(createCountyTrip(f.driver.id, randomUUID(), f.input)).rejects.toMatchObject({ code: "DRIVER_NOT_READY" });
    await prisma.driver.update({ where: { id: f.driver.driver!.id }, data: { status: "OFFLINE" } });
    await prisma.vehicle.update({ where: { id: f.driver.driver!.vehicle!.id }, data: { insuranceExpiresAt: new Date(0) } });
    await expect(createCountyTrip(f.driver.id, randomUUID(), f.input)).rejects.toMatchObject({ code: "DRIVER_NOT_READY" });
    await prisma.user.update({ where: { id: f.driver.id }, data: { status: "SUSPENDED" } });
    await expect(createCountyTrip(f.driver.id, randomUUID(), f.input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("blocks capacity reduction below reserved seats and verified vehicle capacity; flags missing verification", async () => {
    const f = await fixture();
    await bookCountySeats(f.passengers[0]!.id, f.trip.id, randomUUID(), { seats: 3 });
    await expect(editCountyTrip(f.driver.id, f.trip.id, { seatCapacity: 2 })).rejects.toMatchObject({ code: "SEATS_RESERVED" });
    await expect(editCountyTrip(f.driver.id, f.trip.id, { seatCapacity: 5 })).rejects.toMatchObject({ code: "VEHICLE_CAPACITY_EXCEEDED" });
    await expect(verifyCountyVehicleCapacity(f.admin.id, f.driver.driver!.vehicle!.id, 2, "fictional-capacity-review")).rejects.toMatchObject({ code: "CAPACITY_IN_USE" });
    await prisma.vehicle.update({ where: { id: f.driver.driver!.vehicle!.id }, data: { verifiedPassengerSeats: null, passengerCapacityVerifiedAt: null } });
    const token = (await issueTokens({ sub: f.driver.id, role: "DRIVER" })).accessToken;
    const response = await request(app).get("/api/v1/county-travel/driver/trips").set("authorization", `Bearer ${token}`).expect(200);
    expect(response.body.data[0].capacityVerification).toBe("UNVERIFIED");
    await conserved(f.trip.id);
  });
  it("updates pickup time in UTC and notifies pending and approved passengers atomically", async () => {
    const f = await fixture();
    const a = await bookCountySeats(f.passengers[0]!.id, f.trip.id, randomUUID(), { seats: 1 });
    await bookCountySeats(f.passengers[1]!.id, f.trip.id, randomUUID(), { seats: 1 });
    await changeCountyBooking(f.driver.id, "DRIVER", a.id, "APPROVED");
    const date = new Date(Date.now() + 2 * 86400000).toISOString();
    const updated = await editCountyTrip(f.driver.id, f.trip.id, { pickupPoint: "Fictional updated landmark", pickupAt: date });
    expect(updated.pickupAt.toISOString()).toBe(date);
    expect(await prisma.notification.count({ where: { userId: { in: f.passengers.slice(0, 2).map((p) => p.id) }, template: "county-pickup-changed", channel: "IN_APP" } })).toBe(2);
    const notice = await prisma.notification.findFirstOrThrow({ where: { userId: f.passengers[0]!.id, template: "county-pickup-changed" } });
    expect(notice.body).toContain("Africa/Monrovia");
    expect(await prisma.auditLog.count({ where: { entityId: f.trip.id, action: "COUNTY_TRIP_UPDATED" } })).toBe(1);
  });
  it("driver cancellation releases every active request, notifies passengers, and prevents new requests", async () => {
    const f = await fixture();
    const a = await bookCountySeats(f.passengers[0]!.id, f.trip.id, randomUUID(), { seats: 1 });
    await bookCountySeats(f.passengers[1]!.id, f.trip.id, randomUUID(), { seats: 1 });
    await changeCountyBooking(f.driver.id, "DRIVER", a.id, "APPROVED");
    await transitionCountyTrip(f.driver.id, f.trip.id, "CANCELLED");
    await transitionCountyTrip(f.driver.id, f.trip.id, "CANCELLED");
    expect(await prisma.countyBooking.count({ where: { tripId: f.trip.id, status: "CANCELLED" } })).toBe(2);
    expect(await prisma.notification.count({ where: { template: "county-cancelled", userId: { in: f.passengers.map((p) => p.id) }, channel: "IN_APP" } })).toBe(2);
    await expect(bookCountySeats(f.passengers[2]!.id, f.trip.id, randomUUID(), { seats: 1 })).rejects.toMatchObject({ code: "TRIP_UNAVAILABLE" });
    await conserved(f.trip.id);
  });
  it("departure rejects pending requests, prevents later cancellation and marks driver busy; completion does not settle money", async () => {
    const f = await fixture();
    const a = await bookCountySeats(f.passengers[0]!.id, f.trip.id, randomUUID(), { seats: 1 });
    const b = await bookCountySeats(f.passengers[1]!.id, f.trip.id, randomUUID(), { seats: 1 });
    await changeCountyBooking(f.driver.id, "DRIVER", a.id, "APPROVED");
    await transitionCountyTrip(f.driver.id, f.trip.id, "DEPARTED");
    expect((await prisma.countyBooking.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("REJECTED");
    expect((await prisma.driver.findUniqueOrThrow({ where: { id: f.driver.driver!.id } })).status).toBe("ON_TRIP");
    await expect(changeCountyBooking(f.passengers[0]!.id, "PASSENGER", a.id, "CANCELLED")).rejects.toMatchObject({ code: "TRIP_LOCKED" });
    await expect(transitionCountyTrip(f.driver.id, f.trip.id, "CANCELLED")).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await transitionCountyTrip(f.driver.id, f.trip.id, "COMPLETED");
    expect((await prisma.driver.findUniqueOrThrow({ where: { id: f.driver.driver!.id } })).status).toBe("OFFLINE");
    expect(await prisma.wallet.count({ where: { userId: f.driver.id } })).toBe(0);
    expect(await prisma.ledgerJournal.count({ where: { reference: f.trip.id } })).toBe(0);
    await conserved(f.trip.id);
  });
  it("publishing retries return one trip and admin capacity verification requires an active admin", async () => {
    const f = await fixture(); const key = randomUUID();
    const a = await createCountyTrip(f.driver.id, key, f.input);
    const b = await createCountyTrip(f.driver.id, key, f.input);
    expect(a.id).toBe(b.id);
    await expect(createCountyTrip(f.driver.id, key, { ...f.input, destinationCounty: "Nimba" })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(verifyCountyVehicleCapacity(f.driver.id, f.driver.driver!.vehicle!.id, 4, "fictional-capacity-review")).rejects.toMatchObject({ code: "FORBIDDEN" });
    const verified = await verifyCountyVehicleCapacity(f.admin.id, f.driver.driver!.vehicle!.id, 5, "fictional-capacity-review");
    expect(verified.verifiedPassengerSeats).toBe(5);
    expect(await prisma.auditLog.count({ where: { entityId: verified.id, action: "COUNTY_VEHICLE_CAPACITY_VERIFIED" } })).toBe(1);
  });
  it("exposes only own bookings/trips and calculates cash totals on the server with GPS absent", async () => {
    const f = await fixture();
    const driverToken = (await issueTokens({ sub: f.driver.id, role: "DRIVER" })).accessToken;
    const passengerToken = (await issueTokens({ sub: f.passengers[0]!.id, role: "PASSENGER" })).accessToken;
    const otherToken = (await issueTokens({ sub: f.passengers[1]!.id, role: "PASSENGER" })).accessToken;
    const quote = await request(app).post(`/api/v1/county-travel/trips/${f.trip.id}/quote`).set("authorization", `Bearer ${passengerToken}`).send({ seats: 2 }).expect(200);
    expect(quote.body.data.totalMinor).toBe(24690);
    await request(app).post(`/api/v1/county-travel/trips/${f.trip.id}/bookings`).set("authorization", `Bearer ${passengerToken}`).set("idempotency-key", randomUUID()).send({ seats: 2, totalMinor: 1 }).expect(422);
    const booking = await request(app).post(`/api/v1/county-travel/trips/${f.trip.id}/bookings`).set("authorization", `Bearer ${passengerToken}`).set("idempotency-key", randomUUID()).send({ seats: 2 }).expect(201);
    expect(booking.body.data.totalMinor).toBe(24690);
    expect(booking.body.data.driverShareMinor + booking.body.data.companyShareMinor).toBe(24690);
    expect(booking.body.data.status).toBe("PENDING"); expect(booking.body.data.settlementStatus).toBe("UNRECORDED");
    expect(booking.body.data.trip.driver.user.passwordHash).toBeUndefined();
    expect(booking.body.data.requestHash).toBeUndefined();
    expect((await request(app).get("/api/v1/county-travel/bookings").set("authorization", `Bearer ${otherToken}`).expect(200)).body.data).toEqual([]);
    await request(app).get("/api/v1/county-travel/driver/trips").set("authorization", `Bearer ${passengerToken}`).expect(403);
    await request(app).get("/api/v1/county-travel/bookings").set("authorization", `Bearer ${driverToken}`).expect(403);
    await conserved(f.trip.id);
  });
});
