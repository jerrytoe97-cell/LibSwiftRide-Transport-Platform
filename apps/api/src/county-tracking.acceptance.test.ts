import { afterAll, describe, expect, it } from "vitest";
import { prisma, redis, redisSubscriber } from "./lib.js";
import { countyFixture } from "./test-support/county-fixture.js";
import { bookCountySeats, changeCountyBooking, transitionCountyTrip } from "./services/county-travel.js";
import { startCountyTracking, stopCountyTracking, updateCountyTracking, readCountyTracking } from "./services/county-tracking.js";

afterAll(async () => { await prisma.$disconnect(); await redis.quit(); redisSubscriber.disconnect(); });
const fix = (sessionId: string) => ({ sessionId, latitude: 6.31, longitude: -10.8, accuracy: 15, capturedAt: Date.now() });
async function departed() { const f = await countyFixture(); await transitionCountyTrip(f.driver.id, f.trip.id, "DEPARTED"); return f; }
describe.sequential("private optional county GPS", () => {
  it("does not require GPS for booking or departure and rejects scheduled sharing", async () => {
    const f = await countyFixture();
    await expect(startCountyTracking(f.driver.id, f.trip.id)).rejects.toMatchObject({ code: "TRACKING_UNAVAILABLE" });
    expect(await readCountyTracking(f.passenger.id, f.trip.id)).toEqual({ status: "unavailable", location: null });
    await transitionCountyTrip(f.driver.id, f.trip.id, "DEPARTED");
    expect((await prisma.countyBooking.findUniqueOrThrow({ where: { id: f.booking.id } })).status).toBe("APPROVED");
  });
  it("shares only with the owner, approved passenger and administrator", async () => {
    const f = await departed(), other = await countyFixture();
    const session = await startCountyTracking(f.driver.id, f.trip.id);
    await updateCountyTracking(f.driver.id, f.trip.id, fix(session.sessionId));
    for (const actor of [f.passenger.id, f.driver.id, f.admin.id]) expect(await readCountyTracking(actor, f.trip.id)).toMatchObject({ status: "live", location: { latitude: 6.31, longitude: -10.8 } });
    expect(await readCountyTracking(f.passenger.id, f.trip.id)).not.toHaveProperty("sessionId");
    for (const actor of [other.passenger.id, other.driver.id]) {
      await expect(readCountyTracking(actor, f.trip.id)).rejects.toMatchObject({ status: 403 });
      await expect(updateCountyTracking(actor, f.trip.id, fix(session.sessionId))).rejects.toMatchObject({ status: 403 });
      await expect(stopCountyTracking(actor, f.trip.id, session.sessionId)).rejects.toMatchObject({ status: 403 });
    }
  });
  it("fences delayed writes and old stop requests after replacement or stop", async () => {
    const f = await departed(), first = await startCountyTracking(f.driver.id, f.trip.id), next = await startCountyTracking(f.driver.id, f.trip.id);
    await expect(updateCountyTracking(f.driver.id, f.trip.id, fix(first.sessionId))).rejects.toMatchObject({ code: "TRACKING_SESSION_EXPIRED" });
    await stopCountyTracking(f.driver.id, f.trip.id, first.sessionId);
    await updateCountyTracking(f.driver.id, f.trip.id, fix(next.sessionId));
    await stopCountyTracking(f.driver.id, f.trip.id, next.sessionId);
    await expect(updateCountyTracking(f.driver.id, f.trip.id, fix(next.sessionId))).rejects.toMatchObject({ code: "TRACKING_SESSION_EXPIRED" });
    expect((await readCountyTracking(f.passenger.id, f.trip.id)).location).toBeNull();
  });
  it("denies pending, rejected and cancelled reservations", async () => {
    const f = await countyFixture(), other = await countyFixture();
    const pending = await bookCountySeats(other.passenger.id, f.trip.id, crypto.randomUUID(), { seats: 1 });
    await expect(readCountyTracking(other.passenger.id, f.trip.id)).rejects.toMatchObject({ status: 403 });
    await changeCountyBooking(other.passenger.id, "PASSENGER", pending.id, "CANCELLED");
    await expect(readCountyTracking(other.passenger.id, f.trip.id)).rejects.toMatchObject({ status: 403 });
    const rejected = await bookCountySeats(other.passenger.id, f.trip.id, crypto.randomUUID(), { seats: 1 });
    await changeCountyBooking(f.driver.id, "DRIVER", rejected.id, "REJECTED");
    await expect(readCountyTracking(other.passenger.id, f.trip.id)).rejects.toMatchObject({ status: 403 });
  });
  it("rejects stale, inaccurate, invalid and reordered positions", async () => {
    const f = await departed(), session = await startCountyTracking(f.driver.id, f.trip.id), valid = fix(session.sessionId);
    for (const invalid of [{ ...valid, capturedAt: Date.now() - 31_000 }, { ...valid, capturedAt: Date.now() + 60_000 }, { ...valid, latitude: 91 }, { ...valid, accuracy: 501 }]) await expect(updateCountyTracking(f.driver.id, f.trip.id, invalid)).rejects.toBeDefined();
    const recent = fix(session.sessionId); await updateCountyTracking(f.driver.id, f.trip.id, recent);
    await expect(updateCountyTracking(f.driver.id, f.trip.id, { ...recent, capturedAt: recent.capturedAt - 1 })).rejects.toMatchObject({ code: "TRACKING_SESSION_EXPIRED" });
  });
  it("hides stale fixes, bounds retention and denies revoked eligibility", async () => {
    const f = await departed(), session = await startCountyTracking(f.driver.id, f.trip.id);
    await updateCountyTracking(f.driver.id, f.trip.id, fix(session.sessionId));
    expect(await redis.ttl(`county:gps:${f.trip.id}`)).toBeGreaterThan(0);
    expect(await redis.ttl(`county:gps:${f.trip.id}`)).toBeLessThanOrEqual(120);
    const stored = JSON.parse((await redis.get(`county:gps:${f.trip.id}`))!); stored.location.updatedAt = Date.now() - 46_000; stored.location.capturedAt = Date.now() - 46_000;
    await redis.set(`county:gps:${f.trip.id}`, JSON.stringify(stored), "EX", 120);
    expect((await readCountyTracking(f.passenger.id, f.trip.id)).location).toBeNull();
    await prisma.driver.update({ where: { id: f.driver.driver!.id }, data: { verifiedAt: null } });
    await expect(updateCountyTracking(f.driver.id, f.trip.id, fix(session.sessionId))).rejects.toMatchObject({ code: "TRACKING_UNAVAILABLE" });
    await stopCountyTracking(f.driver.id, f.trip.id, session.sessionId);
  });
  it("hides completed trips and suspended passengers", async () => {
    const f = await departed(), session = await startCountyTracking(f.driver.id, f.trip.id);
    await updateCountyTracking(f.driver.id, f.trip.id, fix(session.sessionId));
    await prisma.user.update({ where: { id: f.passenger.id }, data: { status: "SUSPENDED" } });
    await expect(readCountyTracking(f.passenger.id, f.trip.id)).rejects.toMatchObject({ status: 403 });
    await transitionCountyTrip(f.driver.id, f.trip.id, "COMPLETED");
    expect((await readCountyTracking(f.driver.id, f.trip.id)).location).toBeNull();
    await stopCountyTracking(f.driver.id, f.trip.id, session.sessionId);
  });
});
