import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { config } from "../config.js";
import { SecurityOperationError } from "./security-operation.js";

export function utcMonthBounds(now = new Date()) {
  return { from: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), to: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) };
}

const businessQuery = z.object({
  accountId: z.uuid(), from: z.coerce.date(), to: z.coerce.date(),
  cursor: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(25)
}).refine((value) => value.to > value.from && value.to.getTime() - value.from.getTime() <= 366 * 86_400_000, "Report range must be 366 days or less");

export async function businessTravelReport(db: PrismaClient, actor: { id: string; role: string }, raw: unknown) {
  if (actor.role !== "ADMIN" && actor.role !== "BUSINESS_MANAGER") throw new SecurityOperationError(403, "FORBIDDEN", "Business account access is required");
  const input = businessQuery.parse(raw);
  const accountScope = { id: input.accountId, ...(actor.role === "ADMIN" ? {} : { managerId: actor.id }) };
  const account = await db.corporateAccount.findFirst({ where: accountScope, select: { id: true, name: true } });
  if (!account) throw new SecurityOperationError(404, "ACCOUNT_NOT_FOUND", "Corporate account not found");
  // Bind ownership on the actual ride query too, including after an ownership change.
  const where: Prisma.RideWhereInput = { corporateEmployee: { account: accountScope }, requestedAt: { gte: input.from, lt: input.to } };
  if (input.cursor && !await db.ride.findFirst({ where: { ...where, id: input.cursor }, select: { id: true } })) {
    throw new SecurityOperationError(400, "INVALID_CURSOR", "Refresh this account report before loading more trips");
  }
  const rows = await db.ride.findMany({
    where, take: input.limit + 1, orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    select: { id: true, status: true, requestedAt: true, completedAt: true, pickupAddress: true, destinationAddress: true, fareMinor: true, currency: true, passenger: { select: { firstName: true, lastName: true } } }
  });
  return {
    data: rows.slice(0, input.limit).map((row) => ({ id: row.id, status: row.status, requestedAt: row.requestedAt, completedAt: row.completedAt, pickupAddress: row.pickupAddress, destinationAddress: row.destinationAddress, fareMinor: row.fareMinor, currency: row.currency, employee: { firstName: row.passenger.firstName, lastName: row.passenger.lastName } })),
    meta: { account: { id: account.id, name: account.name }, period: { from: input.from, to: input.to }, nextCursor: rows.length > input.limit ? rows[input.limit - 1]!.id : null }
  };
}

async function redisHealth(probe: () => Promise<string>): Promise<"ok" | "unavailable"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(probe).then((reply): "ok" | "unavailable" => reply === "PONG" ? "ok" : "unavailable").catch(() => "unavailable" as const),
      new Promise<"unavailable">((resolve) => { timer = setTimeout(() => resolve("unavailable"), 2_000); })
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

export async function adminOperationalSnapshot(db: PrismaClient, probe: () => Promise<string>) {
  const [rides, refundRequests, payoutRequests, failedPayments, refunds, payouts, redis] = await Promise.all([
    db.ride.findMany({ where: { status: { in: ["SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVING", "DRIVER_ARRIVED", "PASSENGER_BOARDED", "IN_PROGRESS"] } }, orderBy: [{ requestedAt: "desc" }, { id: "desc" }], take: 50,
      select: { id: true, status: true, pickupAddress: true, destinationAddress: true, fareMinor: true, currency: true, passenger: { select: { firstName: true, lastName: true } }, driver: { select: { user: { select: { firstName: true, lastName: true } } } } } }),
    db.refund.count({ where: { status: "REQUESTED" } }),
    db.driverPayout.count({ where: { status: { in: ["PENDING", "PROCESSING"] } } }),
    db.payment.count({ where: { status: "FAILED" } }),
    db.refund.findMany({ where: { status: { in: ["REQUESTED", "APPROVED", "PROCESSING"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 25,
      select: { id: true, rideId: true, amountMinor: true, status: true, createdAt: true, payment: { select: { method: true, currency: true } }, ride: { select: { currency: true } } } }),
    db.driverPayout.findMany({ where: { status: { in: ["PENDING", "PROCESSING"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 25,
      select: { id: true, driverId: true, amountMinor: true, currency: true, status: true, createdAt: true, driver: { select: { user: { select: { firstName: true, lastName: true } } } } } }),
    redisHealth(probe)
  ]);
  return {
    asOf: new Date().toISOString(),
    activeRides: rides.map((ride) => ({ id: ride.id, status: ride.status, pickupAddress: ride.pickupAddress, destinationAddress: ride.destinationAddress, fareMinor: ride.fareMinor, currency: ride.currency, passenger: { firstName: ride.passenger.firstName, lastName: ride.passenger.lastName }, driver: ride.driver ? { firstName: ride.driver.user.firstName, lastName: ride.driver.user.lastName } : null })),
    refunds: refunds.map((refund) => ({ id: refund.id, rideId: refund.rideId, amountMinor: refund.amountMinor, currency: refund.payment?.currency ?? refund.ride.currency, method: refund.payment?.method ?? null, status: refund.status, createdAt: refund.createdAt })),
    payouts: payouts.map((payout) => ({ id: payout.id, driverId: payout.driverId, amountMinor: payout.amountMinor, currency: payout.currency, status: payout.status, createdAt: payout.createdAt, driver: { firstName: payout.driver.user.firstName, lastName: payout.driver.user.lastName } })),
    queues: { refundRequests, payoutRequests, failedPayments },
    dependencies: { postgres: "ok" as const, redis },
    configuration: { paymentsEnabled: config.PAYMENTS_ENABLED, notificationProvider: config.NOTIFICATION_PROVIDER, emailProvider: config.EMAIL_PROVIDER, demoMode: config.DEMO_MODE }
  };
}
