import { Prisma } from "@prisma/client";
import { lockIdentity } from "./verification-tokens.js";

export const DRIVER_ELIGIBILITY_DOCUMENT_TYPES = ["DRIVER_LICENSE", "VEHICLE_REGISTRATION", "INSURANCE", "INSPECTION", "PROFILE_PHOTO"] as const;

export async function lockDriverIdentity(tx: Prisma.TransactionClient, driverId: string) {
  const driver = await tx.driver.findUnique({ where: { id: driverId }, select: { userId: true } });
  if (driver) await lockIdentity(tx, driver.userId);
}

export function eligibleDriverWhere(now = new Date()): Prisma.DriverWhereInput {
  return {
    verifiedAt: { not: null }, user: { is: { status: "ACTIVE", role: "DRIVER" } },
    kycCase: { is: { status: "APPROVED", AND: DRIVER_ELIGIBILITY_DOCUMENT_TYPES.map((type) => ({ documents: { some: { type, scanStatus: "CLEAN", verifiedAt: { not: null } } } })) } },
    vehicle: { is: { active: true, complianceVerifiedAt: { not: null }, complianceVerifiedById: { not: null }, insuranceExpiresAt: { gt: now }, inspectionExpiresAt: { gt: now }, registrationExpiresAt: { gt: now } } }
  };
}

export async function findEligibleDriver(tx: Prisma.TransactionClient, identity: { id: string } | { userId: string }, now = new Date()) {
  const identityCondition = "userId" in identity ? Prisma.sql`d."userId" = ${identity.userId}` : Prisma.sql`d.id = ${identity.id}`;
  // Preserve eligibleDriverWhere's gates plus the existing suspension check.
  // A point lookup does not need five independently reordered document joins.
  // Check all eligibility gates in one statement, then load the existing model shape.
  const matches = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT d.id
    FROM "Driver" d
    JOIN "User" u ON u.id = d."userId"
    JOIN "Vehicle" v ON v."driverId" = d.id
    JOIN "KycCase" k ON k."driverId" = d.id
    WHERE ${identityCondition}
      AND d.status <> 'SUSPENDED' AND d."verifiedAt" IS NOT NULL
      AND u.status = 'ACTIVE' AND u.role = 'DRIVER'
      AND k.status = 'APPROVED'
      AND v.active = TRUE AND v."complianceVerifiedAt" IS NOT NULL AND v."complianceVerifiedById" IS NOT NULL
      AND v."insuranceExpiresAt" > ${now} AND v."inspectionExpiresAt" > ${now} AND v."registrationExpiresAt" > ${now}
      AND (
        SELECT COUNT(DISTINCT document.type)
        FROM "KycDocument" document
        WHERE document."kycCaseId" = k.id
          AND document.type::text IN (${Prisma.join(DRIVER_ELIGIBILITY_DOCUMENT_TYPES)})
          AND document."scanStatus" = 'CLEAN' AND document."verifiedAt" IS NOT NULL
      ) = ${DRIVER_ELIGIBILITY_DOCUMENT_TYPES.length}
  `);
  return matches[0] ? tx.driver.findUnique({ where: { id: matches[0].id }, include: { vehicle: true } }) : null;
}
