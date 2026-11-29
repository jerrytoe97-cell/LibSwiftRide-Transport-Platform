import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib.js";
import { counties, countyName, requireFuturePickup, updateCountyTrip, validateCountyCapacity } from "./county-policy.js";
import { countyTripInclude, countyTripView } from "./county-travel.js";
import { countyReceiptView } from "./county-cash.js";
import { eligibleDriverWhere, findEligibleDriver } from "./driver-eligibility.js";
import { requireActiveAdministrator } from "./active-administrator.js";
import { queueNotification } from "./notifications.js";
import { SecurityOperationError } from "./security-operation.js";

type Tx = Prisma.TransactionClient;
const paging = z.object({ cursor: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(25) });
const tripQuery = paging.extend({ originCounty: countyName.optional(), destinationCounty: countyName.optional(), status: z.enum(["SCHEDULED", "DEPARTED", "COMPLETED", "CANCELLED"]).optional() });
const cancellation = z.object({ reason: z.string().trim().min(8).max(500) }).strict();
const resultSchema = z.object({ id: z.uuid(), kind: z.enum(["TRIP", "BOOKING"]), status: z.enum(["CANCELLED", "SCHEDULED"]), releasedSeats: z.number().int().min(0).max(60) });
type CancelResult = z.infer<typeof resultSchema>;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function fail(status: number, code: string, message: string): never { throw new SecurityOperationError(status, code, message); }

export async function countyAdminOverview() {
  const [trips, bookings] = await Promise.all([
    prisma.countyTrip.groupBy({ by: ["status"], _count: true }),
    prisma.countyBooking.groupBy({ by: ["status"], _count: true })
  ]);
  return { counties, trips, bookings, asOf: new Date().toISOString() };
}
export async function countyAdminTrips(raw: unknown) {
  const { cursor, limit, ...filters } = tripQuery.parse(raw);
  const where: Prisma.CountyTripWhereInput = { ...(filters.originCounty ? { originCounty: filters.originCounty } : {}), ...(filters.destinationCounty ? { destinationCounty: filters.destinationCounty } : {}), ...(filters.status ? { status: filters.status } : {}) };
  if (cursor && !await prisma.countyTrip.findFirst({ where: { ...where, id: cursor }, select: { id: true } })) fail(400, "INVALID_CURSOR", "Refresh the filtered county trip list");
  const rows = await prisma.countyTrip.findMany({ where, include: { ...countyTripInclude, _count: { select: { bookings: true } } }, orderBy: [{ pickupAt: "desc" }, { id: "desc" }], take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
  return { data: rows.slice(0, limit).map((trip) => ({ ...countyTripView(trip), bookingCount: trip._count.bookings })), meta: { nextCursor: rows.length > limit ? rows[limit - 1]!.id : null } };
}
export async function countyAdminBookings(tripId: string, raw: unknown) {
  const { cursor, limit } = paging.parse(raw);
  if (!await prisma.countyTrip.findUnique({ where: { id: tripId }, select: { id: true } })) fail(404, "TRIP_NOT_FOUND", "County trip not found");
  if (cursor && !await prisma.countyBooking.findFirst({ where: { id: cursor, tripId }, select: { id: true } })) fail(400, "INVALID_CURSOR", "Refresh this trip's booking list");
  const rows = await prisma.countyBooking.findMany({ where: { tripId }, select: { id: true, tripId: true, seats: true, status: true, totalMinor: true, driverShareMinor: true, companyShareMinor: true, currency: true, pickupConfirmedAt: true, createdAt: true, updatedAt: true, passenger: { select: { firstName: true, lastName: true } }, cashReceipt: { include: { refunds: { select: { amountMinor: true } } } } }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
  return { data: rows.slice(0, limit).map((booking) => ({ ...booking, cashReceipt: booking.cashReceipt ? countyReceiptView(booking.cashReceipt) : null })), meta: { nextCursor: rows.length > limit ? rows[limit - 1]!.id : null } };
}
export async function countyAdminOperators(raw: unknown) {
  const { cursor, limit } = paging.parse(raw);
  const rows = await prisma.driver.findMany({ orderBy: { id: "asc" }, take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: {
    id: true, status: true, verifiedAt: true, user: { select: { firstName: true, lastName: true, status: true, role: true } }, kycCase: { select: { status: true } },
    vehicle: { select: { id: true, make: true, model: true, plateNumber: true, active: true, complianceVerifiedAt: true, insuranceExpiresAt: true, inspectionExpiresAt: true, registrationExpiresAt: true, verifiedPassengerSeats: true, passengerCapacityVerifiedAt: true } }
  } });
  const page = rows.slice(0, limit);
  const eligible = await prisma.driver.findMany({ where: { id: { in: page.map((driver) => driver.id) }, ...eligibleDriverWhere(), status: { not: "SUSPENDED" } }, select: { id: true } });
  const eligibleIds = new Set(eligible.map((driver) => driver.id));
  return { data: page.map((driver) => ({ ...driver, documentsApproved: eligibleIds.has(driver.id), capacityVerified: driver.vehicle?.verifiedPassengerSeats != null && driver.vehicle.passengerCapacityVerifiedAt !== null })), meta: { nextCursor: rows.length > limit ? rows[limit - 1]!.id : null } };
}

async function adminContext(tx: Tx, actorId: string, tripId: string, key: string, requestHash: string) {
  const trip = await tx.countyTrip.findUnique({ where: { id: tripId }, select: { driver: { select: { id: true, userId: true } } } });
  if (!trip) fail(404, "TRIP_NOT_FOUND", "County trip not found");
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${trip.driver.userId} FOR NO KEY UPDATE`;
  await requireActiveAdministrator(tx, actorId);
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`county-admin:${actorId}:${key}`}, 0))::text`;
  const existing = await tx.countyAdminAction.findUnique({ where: { actorId_idempotencyKey: { actorId, idempotencyKey: key } } });
  if (existing && existing.requestHash !== requestHash) fail(409, "IDEMPOTENCY_CONFLICT", "This retry key belongs to a different administrative action");
  if (!existing) await tx.$queryRaw`SELECT id FROM "CountyTrip" WHERE id = ${tripId} FOR UPDATE`;
  return { driver: trip.driver, replay: existing ? resultSchema.parse(existing.result) : null };
}
async function adminNotification(tx: Tx, userId: string, title: string, body: string, tripId: string, template = "county-admin-cancellation") {
  for (const channel of ["IN_APP", "PUSH"] as const) await queueNotification({ userId, channel, template, title, body, data: { tripId } }, tx);
}
async function saveAction(tx: Tx, actorId: string, tripId: string, bookingId: string | null, key: string, requestHash: string, reason: string, result: CancelResult, actionOverride?: "TRIP_UPDATED") {
  const action = await tx.countyAdminAction.create({ data: { actorId, tripId, bookingId, action: actionOverride ?? (result.kind === "TRIP" ? "TRIP_CANCELLED" : "BOOKING_CANCELLED"), idempotencyKey: key, requestHash, reason, result } });
  await tx.auditLog.create({ data: { actorId, action: `COUNTY_ADMIN_${action.action}`, entityType: "CountyAdminAction", entityId: action.id, metadata: { tripId, ...(bookingId ? { bookingId } : {}), releasedSeats: result.releasedSeats } } });
  return result;
}
export async function adminCancelCountyTrip(actorId: string, tripId: string, key: string, raw: unknown) {
  z.uuid().parse(key); const { reason } = cancellation.parse(raw); const requestHash = hash({ action: "TRIP_CANCELLED", tripId, reason });
  return prisma.$transaction(async (tx) => {
    const context = await adminContext(tx, actorId, tripId, key, requestHash); if (context.replay) return context.replay;
    const trip = await tx.countyTrip.findUniqueOrThrow({ where: { id: tripId } });
    if (trip.status !== "SCHEDULED" && trip.status !== "DEPARTED") fail(409, "TRIP_LOCKED", "Only scheduled or departed trips can be cancelled. Recorded completed-trip cash requires a refund");
    const active = await tx.countyBooking.findMany({ where: { tripId, status: { in: ["PENDING", "APPROVED"] } }, select: { passengerId: true, seats: true } });
    const releasedSeats = active.reduce((sum, booking) => sum + booking.seats, 0);
    await tx.countyBooking.updateMany({ where: { tripId, status: { in: ["PENDING", "APPROVED"] } }, data: { status: "CANCELLED", updatedAt: new Date() } });
    await tx.countyTrip.update({ where: { id: tripId }, data: { status: "CANCELLED", cancelledAt: new Date(), reservedSeats: { decrement: releasedSeats } } });
    if (trip.status === "DEPARTED") await tx.driver.updateMany({ where: { id: context.driver.id, status: "ON_TRIP" }, data: { status: "OFFLINE" } });
    for (const booking of active) await adminNotification(tx, booking.passengerId, "County trip cancelled by administration", "Your seat reservation was cancelled by an administrator. Contact support for the reason and new travel arrangements.", tripId);
    await adminNotification(tx, context.driver.userId, "County trip cancelled by administration", "An administrator cancelled your trip. Review its status and contact support.", tripId);
    return saveAction(tx, actorId, tripId, null, key, requestHash, reason, { id: tripId, kind: "TRIP", status: "CANCELLED", releasedSeats });
  });
}
export async function adminCancelCountyBooking(actorId: string, bookingId: string, key: string, raw: unknown) {
  z.uuid().parse(key); const { reason } = cancellation.parse(raw); const requestHash = hash({ action: "BOOKING_CANCELLED", bookingId, reason });
  return prisma.$transaction(async (tx) => {
    const lookup = await tx.countyBooking.findUnique({ where: { id: bookingId }, select: { tripId: true } });
    if (!lookup) fail(404, "BOOKING_NOT_FOUND", "County booking not found");
    const context = await adminContext(tx, actorId, lookup.tripId, key, requestHash); if (context.replay) return context.replay;
    const booking = await tx.countyBooking.findUniqueOrThrow({ where: { id: bookingId }, include: { trip: true } });
    if (booking.trip.status !== "SCHEDULED" || !["PENDING", "APPROVED"].includes(booking.status)) fail(409, "BOOKING_LOCKED", "Only a pending or approved booking before departure can be cancelled");
    await tx.countyBooking.update({ where: { id: bookingId }, data: { status: "CANCELLED" } });
    await tx.countyTrip.update({ where: { id: booking.tripId }, data: { reservedSeats: { decrement: booking.seats } } });
    await adminNotification(tx, booking.passengerId, "County booking cancelled by administration", "An administrator cancelled your seat reservation. Contact support for travel assistance.", booking.tripId);
    await adminNotification(tx, context.driver.userId, "County booking cancelled by administration", "A passenger reservation was cancelled and its seats released.", booking.tripId);
    return saveAction(tx, actorId, booking.tripId, bookingId, key, requestHash, reason, { id: bookingId, kind: "BOOKING", status: "CANCELLED", releasedSeats: booking.seats });
  });
}

export async function adminEditCountyTrip(actorId: string, tripId: string, key: string, raw: unknown) {
  z.uuid().parse(key);
  const { reason, changes } = z.object({ reason: cancellation.shape.reason, changes: updateCountyTrip }).strict().parse(raw);
  const requestHash = hash({ action: "TRIP_UPDATED", tripId, reason, changes });
  return prisma.$transaction(async (tx) => {
    const context = await adminContext(tx, actorId, tripId, key, requestHash); if (context.replay) return context.replay;
    const trip = await tx.countyTrip.findUniqueOrThrow({ where: { id: tripId } });
    if (trip.status !== "SCHEDULED") fail(409, "TRIP_LOCKED", "Only a scheduled trip can be edited");
    const driver = await findEligibleDriver(tx, { id: trip.driverId });
    if (!driver?.vehicle || driver.vehicle.id !== trip.vehicleId) fail(409, "DRIVER_NOT_READY", "Resolve operator and vehicle approvals before editing this trip");
    validateCountyCapacity(changes.seatCapacity ?? trip.seatCapacity, trip.reservedSeats, driver.vehicle.verifiedPassengerSeats);
    if (changes.pickupAt) requireFuturePickup(changes.pickupAt);
    await tx.countyTrip.update({ where: { id: tripId }, data: { ...(changes.pickupPoint !== undefined ? { pickupPoint: changes.pickupPoint } : {}), ...(changes.pickupAt !== undefined ? { pickupAt: changes.pickupAt } : {}), ...(changes.seatCapacity !== undefined ? { seatCapacity: changes.seatCapacity } : {}) } });
    const bookings = await tx.countyBooking.findMany({ where: { tripId, status: { in: ["PENDING", "APPROVED"] } }, select: { passengerId: true } });
    const pickupChanged = changes.pickupPoint !== undefined && changes.pickupPoint !== trip.pickupPoint || changes.pickupAt !== undefined && changes.pickupAt.getTime() !== trip.pickupAt.getTime();
    await tx.countyBooking.updateMany({ where: { tripId, status: { in: ["PENDING", "APPROVED"] } }, data: { updatedAt: new Date(), ...(pickupChanged ? { pickupConfirmedAt: null, pickupConfirmedById: null } : {}) } });
    for (const booking of bookings) await adminNotification(tx, booking.passengerId, "County pickup arrangements changed", "An administrator updated your trip's pickup arrangements. Refresh your booking for the current station, time and capacity.", tripId, "county-admin-trip-update");
    await adminNotification(tx, context.driver.userId, "County trip updated by administration", "An administrator updated your scheduled trip. Review the pickup details before departure.", tripId, "county-admin-trip-update");
    return saveAction(tx, actorId, tripId, null, key, requestHash, reason, { id: tripId, kind: "TRIP", status: "SCHEDULED", releasedSeats: 0 }, "TRIP_UPDATED");
  });
}

export async function countyCashReport(raw: unknown) {
  const defaults = { from: new Date(Date.now() - 30 * 86_400_000), to: new Date() };
  const input = z.object({ from: z.coerce.date().default(defaults.from), to: z.coerce.date().default(defaults.to) }).refine((value) => value.to > value.from && value.to.getTime() - value.from.getTime() <= 366 * 86_400_000, "Choose a positive report period of at most 366 days").parse(raw);
  const data = await prisma.$queryRaw<Array<{ currency: "LRD" | "USD"; cashRecordedMinor: string; cashRefundedMinor: string; netCashMinor: string; companyCommissionMinor: string; driverAllocationMinor: string; commissionCollectedMinor: string; reimbursementsPaidMinor: string }>>`
    WITH receipts AS (SELECT currency, SUM("amountMinor"::NUMERIC) AS amount, SUM("companyShareMinor"::NUMERIC) AS company, SUM("driverShareMinor"::NUMERIC) AS driver FROM "CountyCashReceipt" WHERE "createdAt" >= ${input.from} AND "createdAt" < ${input.to} GROUP BY currency),
    refunds AS (SELECT currency, SUM("amountMinor"::NUMERIC) AS amount, SUM("companyShareMinor"::NUMERIC) AS company FROM "CountyCashRefund" WHERE "createdAt" >= ${input.from} AND "createdAt" < ${input.to} GROUP BY currency),
    movements AS (SELECT currency, SUM(CASE WHEN type = 'COMMISSION_COLLECTION' THEN "amountMinor"::NUMERIC ELSE 0 END) AS collected, SUM(CASE WHEN type = 'REIMBURSEMENT' THEN "amountMinor"::NUMERIC ELSE 0 END) AS reimbursed FROM "CountyCashMovement" WHERE "createdAt" >= ${input.from} AND "createdAt" < ${input.to} GROUP BY currency)
    SELECT c.currency, COALESCE(r.amount,0)::TEXT AS "cashRecordedMinor", COALESCE(f.amount,0)::TEXT AS "cashRefundedMinor", (COALESCE(r.amount,0)-COALESCE(f.amount,0))::TEXT AS "netCashMinor", (COALESCE(r.company,0)-COALESCE(f.company,0))::TEXT AS "companyCommissionMinor", (COALESCE(r.driver,0)-COALESCE(f.amount,0)+COALESCE(f.company,0))::TEXT AS "driverAllocationMinor", COALESCE(m.collected,0)::TEXT AS "commissionCollectedMinor", COALESCE(m.reimbursed,0)::TEXT AS "reimbursementsPaidMinor"
    FROM (VALUES ('LRD'),('USD')) c(currency) LEFT JOIN receipts r USING(currency) LEFT JOIN refunds f USING(currency) LEFT JOIN movements m USING(currency) ORDER BY c.currency`;
  return { data, meta: { from: input.from, to: input.to, basis: "Cash records posted during this UTC period; not a bank reconciliation" } };
}
