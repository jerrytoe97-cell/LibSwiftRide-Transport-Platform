import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { prisma, redis } from "./lib.js";
import { countyFixture } from "./test-support/county-fixture.js";
import { adminCancelCountyBooking, adminCancelCountyTrip, adminEditCountyTrip, countyAdminBookings, countyAdminOverview, countyAdminTrips, countyCashReport } from "./services/county-admin.js";
import { confirmCountyPickup } from "./services/county-travel.js";
import { countyTravelApi } from "./county-routes.js";
import { issueTokens } from "./auth.js";

afterAll(async () => { await prisma.$disconnect(); await redis.quit(); });
const reason = { reason: "Fictional reviewed operational cancellation" };
describe.sequential("county administration PostgreSQL acceptance", () => {
  it("enforces authenticated administrator MFA and rejects passenger access at HTTP boundaries", async () => {
    const f = await countyFixture(); const app = express(); app.use(express.json()); app.use(countyTravelApi);
    const passenger = await issueTokens({ sub: f.passenger.id, role: "PASSENGER" });
    const unverifiedAdmin = await issueTokens({ sub: f.admin.id, role: "ADMIN" });
    const admin = await issueTokens({ sub: f.admin.id, role: "ADMIN", mfa: true });
    await request(app).get("/admin/overview").expect(401);
    await request(app).get("/admin/overview").set("authorization", `Bearer ${passenger.accessToken}`).expect(403);
    await request(app).get("/admin/overview").set("authorization", `Bearer ${unverifiedAdmin.accessToken}`).expect(401);
    const response = await request(app).get("/admin/overview").set("authorization", `Bearer ${admin.accessToken}`).expect(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    await request(app).post(`/admin/bookings/${f.booking.id}/cash-receipt`).set("authorization", `Bearer ${passenger.accessToken}`).set("idempotency-key", randomUUID()).send({ amountMinor: 12345, evidenceReference: "fictional-admin-evidence" }).expect(403);
    await request(app).post(`/bookings/${f.booking.id}/pickup-confirmation`).set("authorization", `Bearer ${passenger.accessToken}`).send({}).expect(403);
  });
  it("covers exactly Liberia's fifteen counties", async () => {
    const result = await countyAdminOverview();
    expect(new Set(result.counties).size).toBe(15);
    expect(result.counties).toEqual(expect.arrayContaining(["Montserrado", "Nimba", "Grand Kru", "River Gee", "Gbarpolu"]));
  });
  it("cancels a booking once across retries and preserves the audit receipt", async () => {
    const f = await countyFixture(); const key = randomUUID();
    const results = await Promise.all([adminCancelCountyBooking(f.admin.id, f.booking.id, key, reason), adminCancelCountyBooking(f.admin.id, f.booking.id, key, reason)]);
    expect(results[0]).toEqual(results[1]); expect(results[0]!.releasedSeats).toBe(1);
    expect((await prisma.countyTrip.findUniqueOrThrow({ where: { id: f.trip.id } })).reservedSeats).toBe(0);
    expect(await prisma.countyAdminAction.count({ where: { actorId: f.admin.id, idempotencyKey: key } })).toBe(1);
    await expect(prisma.countyAdminAction.updateMany({ where: { actorId: f.admin.id, idempotencyKey: key }, data: { reason: "changed reason" } })).rejects.toThrow();
    await expect(adminCancelCountyBooking(f.admin.id, f.booking.id, key, { reason: "Different cancellation request" })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });
  it("rejects passengers and suspended administrators", async () => {
    const f = await countyFixture();
    await expect(adminCancelCountyTrip(f.passenger.id, f.trip.id, randomUUID(), reason)).rejects.toMatchObject({ status: 403 });
    await prisma.user.update({ where: { id: f.admin.id }, data: { status: "SUSPENDED" } });
    await expect(adminCancelCountyTrip(f.admin.id, f.trip.id, randomUUID(), reason)).rejects.toMatchObject({ status: 403 });
    expect((await prisma.countyTrip.findUniqueOrThrow({ where: { id: f.trip.id } })).status).toBe("SCHEDULED");
  });
  it("cancels the whole trip and releases its seats without recording cash", async () => {
    const f = await countyFixture(); const key = randomUUID();
    const result = await adminCancelCountyTrip(f.admin.id, f.trip.id, key, reason);
    expect(await adminCancelCountyTrip(f.admin.id, f.trip.id, key, reason)).toEqual(result);
    expect((await prisma.countyBooking.findUniqueOrThrow({ where: { id: f.booking.id } })).status).toBe("CANCELLED");
    expect((await prisma.countyTrip.findUniqueOrThrow({ where: { id: f.trip.id } })).reservedSeats).toBe(0);
    expect(await prisma.countyCashReceipt.count({ where: { bookingId: f.booking.id } })).toBe(0);
  });
  it("clears pickup confirmation on an administrative pickup edit, preserving financial terms", async () => {
    const f = await countyFixture();
    const confirmed = await confirmCountyPickup(f.driver.id, f.booking.id); expect(confirmed.pickupConfirmedAt).not.toBeNull();
    const key = randomUUID(); const input = { reason: "Fictional pickup station closure", changes: { pickupPoint: "Fictional alternative bus station" } };
    const result = await adminEditCountyTrip(f.admin.id, f.trip.id, key, input);
    expect(await adminEditCountyTrip(f.admin.id, f.trip.id, key, input)).toEqual(result);
    expect((await prisma.countyBooking.findUniqueOrThrow({ where: { id: f.booking.id } })).pickupConfirmedAt).toBeNull();
    const trip = await prisma.countyTrip.findUniqueOrThrow({ where: { id: f.trip.id } });
    expect(trip.farePerSeatMinor).toBe(f.trip.farePerSeatMinor); expect(trip.currency).toBe(f.trip.currency);
    await expect(adminEditCountyTrip(f.admin.id, f.trip.id, randomUUID(), { reason: input.reason, changes: { farePerSeatMinor: 1 } })).rejects.toThrow();
  });
  it("keeps county filters, booking privacy and cash report currencies explicit", async () => {
    const f = await countyFixture();
    const trips = await countyAdminTrips({ originCounty: "Montserrado", destinationCounty: "Nimba", limit: 100 });
    expect(trips.data.every((trip) => trip.originCounty === "Montserrado" && trip.destinationCounty === "Nimba")).toBe(true);
    await expect(countyAdminTrips({ originCounty: "Nimba", cursor: f.trip.id })).rejects.toMatchObject({ code: "INVALID_CURSOR" });
    const bookings = await countyAdminBookings(f.trip.id, {});
    const json = JSON.stringify(bookings); expect(json).not.toContain("passwordHash"); expect(json).not.toContain("idempotencyKey"); expect(json).not.toContain("requestHash");
    const report = await countyCashReport({}); expect(report.data.map((row) => row.currency)).toEqual(["LRD", "USD"]);
    for (const row of report.data) expect(row.netCashMinor).toMatch(/^-?\d+$/);
  });
});
