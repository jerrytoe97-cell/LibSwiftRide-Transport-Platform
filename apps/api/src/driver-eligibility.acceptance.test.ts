import { afterAll, describe, expect, it } from "vitest";
import { prisma, redis, redisSubscriber } from "./lib.js";
import { countyFixture } from "./test-support/county-fixture.js";
import { DRIVER_ELIGIBILITY_DOCUMENT_TYPES, findEligibleDriver } from "./services/driver-eligibility.js";

type EligibilityChange = readonly [() => PromiseLike<unknown>, () => PromiseLike<unknown>];

afterAll(async () => { await prisma.$disconnect(); await redis.quit(); redisSubscriber.disconnect(); });

describe.sequential("point driver eligibility PostgreSQL acceptance", () => {
  it("returns the same approved operator by driver and account identity", async () => {
    const f = await countyFixture();
    expect((await findEligibleDriver(prisma, { id: f.driver.driver!.id }))?.id).toBe(f.driver.driver!.id);
    expect((await findEligibleDriver(prisma, { userId: f.driver.id }))?.vehicle?.id).toBe(f.driver.driver!.vehicle!.id);
  });

  it.each(DRIVER_ELIGIBILITY_DOCUMENT_TYPES)("requires clean and verified %s even when the case is approved", async (type) => {
    const f = await countyFixture();
    const review = await prisma.kycCase.findUniqueOrThrow({ where: { driverId: f.driver.driver!.id } });
    const where = { kycCaseId_type: { kycCaseId: review.id, type } };
    await prisma.kycDocument.update({ where, data: { scanStatus: "QUARANTINED" } });
    expect(await findEligibleDriver(prisma, { id: f.driver.driver!.id })).toBeNull();
    await prisma.kycDocument.update({ where, data: { scanStatus: "CLEAN", verifiedAt: null } });
    expect(await findEligibleDriver(prisma, { userId: f.driver.id })).toBeNull();
    await prisma.kycDocument.update({ where, data: { verifiedAt: new Date() } });
    expect((await findEligibleDriver(prisma, { id: f.driver.driver!.id }))?.id).toBe(f.driver.driver!.id);
  });

  it("retains account, review, suspension and vehicle compliance gates", async () => {
    const f = await countyFixture();
    const driverId = f.driver.driver!.id, vehicleId = f.driver.driver!.vehicle!.id;
    const future = new Date(Date.now() + 365 * 86_400_000);
    const changes: EligibilityChange[] = [
      [() => prisma.user.update({ where: { id: f.driver.id }, data: { status: "SUSPENDED" } }), () => prisma.user.update({ where: { id: f.driver.id }, data: { status: "ACTIVE" } })],
      [() => prisma.user.update({ where: { id: f.driver.id }, data: { role: "PASSENGER" } }), () => prisma.user.update({ where: { id: f.driver.id }, data: { role: "DRIVER" } })],
      [() => prisma.driver.update({ where: { id: driverId }, data: { status: "SUSPENDED" } }), () => prisma.driver.update({ where: { id: driverId }, data: { status: f.driver.driver!.status } })],
      [() => prisma.driver.update({ where: { id: driverId }, data: { verifiedAt: null } }), () => prisma.driver.update({ where: { id: driverId }, data: { verifiedAt: new Date() } })],
      [() => prisma.kycCase.update({ where: { driverId }, data: { status: "REJECTED" } }), () => prisma.kycCase.update({ where: { driverId }, data: { status: "APPROVED" } })],
      [() => prisma.vehicle.update({ where: { id: vehicleId }, data: { active: false } }), () => prisma.vehicle.update({ where: { id: vehicleId }, data: { active: true } })],
      [() => prisma.vehicle.update({ where: { id: vehicleId }, data: { complianceVerifiedAt: null, complianceVerifiedById: null } }), () => prisma.vehicle.update({ where: { id: vehicleId }, data: { complianceVerifiedAt: new Date(), complianceVerifiedById: f.admin.id } })],
      [() => prisma.vehicle.update({ where: { id: vehicleId }, data: { insuranceExpiresAt: new Date(0) } }), () => prisma.vehicle.update({ where: { id: vehicleId }, data: { insuranceExpiresAt: future } })],
      [() => prisma.vehicle.update({ where: { id: vehicleId }, data: { inspectionExpiresAt: new Date(0) } }), () => prisma.vehicle.update({ where: { id: vehicleId }, data: { inspectionExpiresAt: future } })],
      [() => prisma.vehicle.update({ where: { id: vehicleId }, data: { registrationExpiresAt: new Date(0) } }), () => prisma.vehicle.update({ where: { id: vehicleId }, data: { registrationExpiresAt: future } })]
    ];
    for (const [revoke, restore] of changes) {
      await revoke();
      expect(await findEligibleDriver(prisma, { id: driverId })).toBeNull();
      expect(await findEligibleDriver(prisma, { userId: f.driver.id })).toBeNull();
      await restore();
      expect((await findEligibleDriver(prisma, { id: driverId }))?.id).toBe(driverId);
    }
  });

  it("treats a vehicle document expiring at the checked instant as expired", async () => {
    const f = await countyFixture();
    const checkedAt = new Date(Date.now() + 60_000);
    await prisma.vehicle.update({ where: { id: f.driver.driver!.vehicle!.id }, data: { insuranceExpiresAt: checkedAt } });
    expect(await findEligibleDriver(prisma, { userId: f.driver.id }, checkedAt)).toBeNull();
    expect(await findEligibleDriver(prisma, { id: f.driver.driver!.id }, new Date(checkedAt.getTime() - 1))).not.toBeNull();
  });
});
