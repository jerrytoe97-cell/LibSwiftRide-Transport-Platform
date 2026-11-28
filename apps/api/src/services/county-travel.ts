import { createHash } from "node:crypto";
import type { CountyTrip, Prisma } from "@prisma/client";
import { prisma, calculateSplit } from "../lib.js";
import { eligibleDriverWhere, findEligibleDriver } from "./driver-eligibility.js";
import { lockIdentity } from "./verification-tokens.js";
import { queueNotification } from "./notifications.js";
import { requireActiveAdministrator } from "./active-administrator.js";
import { SecurityOperationError } from "./security-operation.js";
import { publishCountyTrip, updateCountyTrip, requestCountySeats, requireFuturePickup, validateCountyCapacity } from "./county-policy.js";
import { countyReceiptPublicSelect, countyReceiptView } from "./county-cash.js";

type Tx = Prisma.TransactionClient;
function fail(status: number, code: string, message: string): never { throw new SecurityOperationError(status, code, message); }
const hash = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const driverSelect = { id: true, user: { select: { firstName: true, lastName: true } } } as const;
export const countyTripInclude = { driver: { select: driverSelect }, vehicle: { select: { verifiedPassengerSeats: true, passengerCapacityVerifiedAt: true } } } as const;
export const countyBookingInclude = { trip: { include: countyTripInclude }, cashReceipt: { select: countyReceiptPublicSelect } } as const;
const reservedStatuses = ["PENDING", "APPROVED"] as const;

async function requireActor(tx: Tx, actorId: string, role: "PASSENGER" | "DRIVER") {
  // Lock actor first, then trip. This also serializes actor-scoped retry keys across trips.
  // NO KEY UPDATE still serializes actor mutations, while allowing notification FK key-share locks.
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actorId} FOR NO KEY UPDATE`;
  const user = await tx.user.findUnique({ where: { id: actorId }, select: { status: true, role: true } });
  if (!user || user.status !== "ACTIVE" || user.role !== role) fail(403, "FORBIDDEN", `An active ${role.toLowerCase()} account is required`);
}
async function eligibleDriver(tx: Tx, userId: string, vehicleId?: string) {
  const driver = await findEligibleDriver(tx, { userId });
  if (!driver || !driver.vehicle || (vehicleId && driver.vehicle.id !== vehicleId)) fail(409, "DRIVER_NOT_READY", "An active, verified driver and an assigned vehicle with current reviewed documents are required");
  return driver;
}
async function lockTrip(tx: Tx, tripId: string) {
  await tx.$queryRaw`SELECT id FROM "CountyTrip" WHERE id = ${tripId} FOR UPDATE`;
  const trip = await tx.countyTrip.findUnique({ where: { id: tripId } });
  if (!trip) fail(404, "TRIP_NOT_FOUND", "County trip not found");
  return trip;
}
async function requireOwner(tx: Tx, trip: CountyTrip, actorId: string) {
  const driver = await tx.driver.findUnique({ where: { id: trip.driverId }, select: { userId: true } });
  if (driver?.userId !== actorId) fail(403, "FORBIDDEN", "Only the trip owner can manage this trip");
}
async function notification(tx: Tx, userId: string, template: string, title: string, body: string, tripId: string, bookingId?: string) {
  for (const channel of ["IN_APP", "PUSH"] as const) await queueNotification({ userId, channel, template: `county-${template}`, title, body, data: { tripId, ...(bookingId ? { bookingId } : {}) } }, tx);
}
async function audit(tx: Tx, actorId: string, action: string, entityType: string, entityId: string, metadata?: Prisma.InputJsonValue) {
  await tx.auditLog.create({ data: { actorId, action: `COUNTY_${action}`, entityType, entityId, ...(metadata ? { metadata } : {}) } });
}
export function countyTripView(trip: CountyTrip & { vehicle?: { verifiedPassengerSeats: number | null; passengerCapacityVerifiedAt: Date | null } }) {
  return { ...trip, requestHash: undefined, idempotencyKey: undefined, seatsAvailable: trip.seatCapacity - trip.reservedSeats, capacityVerification: trip.vehicle?.verifiedPassengerSeats != null && trip.vehicle.passengerCapacityVerifiedAt ? "VERIFIED" : "UNVERIFIED", paymentMethod: "CASH", settlementStatus: "PER_BOOKING_CASH" };
}
export function countyBookingView(booking: Awaited<ReturnType<typeof bookCountySeats>>) {
  const receipt = booking.cashReceipt ? countyReceiptView(booking.cashReceipt) : null;
  return { id: booking.id, tripId: booking.tripId, passengerId: booking.passengerId, seats: booking.seats, status: booking.status, totalMinor: booking.totalMinor, driverShareMinor: booking.driverShareMinor, companyShareMinor: booking.companyShareMinor, currency: booking.currency, createdAt: booking.createdAt, updatedAt: booking.updatedAt, pickupConfirmedAt: booking.pickupConfirmedAt, trip: countyTripView(booking.trip), cashReceipt: receipt, paymentMethod: "CASH", settlementStatus: receipt?.settlementStatus ?? "UNRECORDED" };
}

export async function createCountyTrip(actorId: string, key: string, raw: unknown) {
  const input = publishCountyTrip.parse(raw);
  const requestHash = hash(input);
  return prisma.$transaction(async (tx) => {
    await requireActor(tx, actorId, "DRIVER");
    const owner = await tx.driver.findUnique({ where: { userId: actorId }, select: { id: true } });
    if (!owner) fail(409, "DRIVER_NOT_READY", "Complete driver registration first");
    const replay = await tx.countyTrip.findUnique({ where: { driverId_idempotencyKey: { driverId: owner.id, idempotencyKey: key } }, include: countyTripInclude });
    if (replay) {
      if (replay.requestHash !== requestHash) fail(409, "IDEMPOTENCY_CONFLICT", "This retry key was already used for a different trip");
      return replay;
    }
    requireFuturePickup(input.pickupAt);
    const driver = await eligibleDriver(tx, actorId);
    const vehicle = driver.vehicle!;
    validateCountyCapacity(input.seatCapacity, 0, vehicle.verifiedPassengerSeats);
    const trip = await tx.countyTrip.create({ data: { ...input, driverId: driver.id, vehicleId: vehicle.id, idempotencyKey: key, requestHash,
      vehicleSnapshot: { make: vehicle.make, model: vehicle.model, year: vehicle.year, color: vehicle.color, plateNumber: vehicle.plateNumber } }, include: countyTripInclude });
    await audit(tx, actorId, "TRIP_PUBLISHED", "CountyTrip", trip.id, { capacityVerification: vehicle.verifiedPassengerSeats == null ? "UNVERIFIED" : "VERIFIED" });
    return trip;
  });
}

export async function countySeatQuote(tripId: string, raw: unknown) {
  const { seats } = requestCountySeats.parse(raw);
  const trip = await prisma.countyTrip.findUnique({ where: { id: tripId }, include: countyTripInclude });
  if (!trip || trip.status !== "SCHEDULED" || trip.pickupAt <= new Date()) fail(409, "TRIP_UNAVAILABLE", "This trip is no longer accepting requests");
  if (trip.reservedSeats + seats > trip.seatCapacity) fail(409, "TRIP_FULL", "Not enough seats remain on this trip");
  return { tripId, seats, totalMinor: trip.farePerSeatMinor * seats, currency: trip.currency, paymentMethod: "CASH", settlementStatus: "UNRECORDED" };
}
export async function bookCountySeats(actorId: string, tripId: string, key: string, raw: unknown) {
  const { seats } = requestCountySeats.parse(raw);
  const requestHash = hash({ tripId, seats });
  return prisma.$transaction(async (tx) => {
    await requireActor(tx, actorId, "PASSENGER");
    const replay = await tx.countyBooking.findUnique({ where: { passengerId_idempotencyKey: { passengerId: actorId, idempotencyKey: key } }, include: countyBookingInclude });
    if (replay) {
      if (replay.requestHash !== requestHash) fail(409, "IDEMPOTENCY_CONFLICT", "This retry key was already used for a different seat request");
      return replay;
    }
    const trip = await lockTrip(tx, tripId);
    if (trip.status !== "SCHEDULED" || trip.pickupAt <= new Date()) fail(409, "TRIP_UNAVAILABLE", "This trip is no longer accepting requests");
    const driver = await tx.driver.findUniqueOrThrow({ where: { id: trip.driverId }, select: { userId: true } });
    const eligible = await eligibleDriver(tx, driver.userId, trip.vehicleId);
    validateCountyCapacity(trip.seatCapacity, trip.reservedSeats, eligible.vehicle!.verifiedPassengerSeats);
    const duplicate = await tx.countyBooking.findFirst({ where: { tripId, passengerId: actorId, status: { in: [...reservedStatuses] } } });
    if (duplicate) fail(409, "ALREADY_RESERVED", "You already have a pending or confirmed request on this trip. View your bookings");
    if (trip.reservedSeats + seats > trip.seatCapacity) fail(409, "TRIP_FULL", "Not enough seats remain on this trip");
    const totalMinor = trip.farePerSeatMinor * seats;
    const split = calculateSplit(totalMinor);
    await tx.countyTrip.update({ where: { id: tripId }, data: { reservedSeats: { increment: seats } } });
    const booking = await tx.countyBooking.create({ data: { tripId, passengerId: actorId, seats, totalMinor, driverShareMinor: split.driverEarningsMinor, companyShareMinor: split.companyCommissionMinor, currency: trip.currency, idempotencyKey: key, requestHash }, include: countyBookingInclude });
    await audit(tx, actorId, "SEATS_REQUESTED", "CountyBooking", booking.id, { seats });
    await notification(tx, driver.userId, "request", "New County Travel request", `${seats} passenger seat(s) requested. Review your county trip.`, tripId, booking.id);
    return booking;
  });
}

export async function changeCountyBooking(actorId: string, role: "PASSENGER" | "DRIVER", bookingId: string, status: "APPROVED" | "REJECTED" | "CANCELLED") {
  return prisma.$transaction(async (tx) => {
    await requireActor(tx, actorId, role);
    const lookup = await tx.countyBooking.findUnique({ where: { id: bookingId }, select: { tripId: true } });
    if (!lookup) fail(404, "BOOKING_NOT_FOUND", "County booking not found");
    const trip = await lockTrip(tx, lookup.tripId);
    const booking = await tx.countyBooking.findUniqueOrThrow({ where: { id: bookingId } });
    if (role === "DRIVER") {
      await requireOwner(tx, trip, actorId);
      if (status === "CANCELLED") fail(403, "FORBIDDEN", "Use trip cancellation to cancel all requests");
    } else if (booking.passengerId !== actorId || status !== "CANCELLED") fail(403, "FORBIDDEN", "Passengers can only cancel their own bookings");
    if (booking.status === status) return tx.countyBooking.findUniqueOrThrow({ where: { id: bookingId }, include: countyBookingInclude });
    if (trip.status !== "SCHEDULED") fail(409, "TRIP_LOCKED", "Bookings cannot change after departure or trip cancellation");
    if (role === "DRIVER" && booking.status !== "PENDING") fail(409, "BOOKING_LOCKED", "Only pending requests can be approved or rejected");
    if (role === "PASSENGER" && !reservedStatuses.includes(booking.status as typeof reservedStatuses[number])) fail(409, "BOOKING_LOCKED", "Only pending or approved requests can be cancelled");
    if (status === "APPROVED") {
      const eligible = await eligibleDriver(tx, actorId, trip.vehicleId);
      validateCountyCapacity(trip.seatCapacity, trip.reservedSeats, eligible.vehicle!.verifiedPassengerSeats);
      await tx.countyTrip.update({ where: { id: trip.id }, data: { updatedAt: new Date() } });
    } else await tx.countyTrip.update({ where: { id: trip.id }, data: { reservedSeats: { decrement: booking.seats } } });
    const changed = await tx.countyBooking.update({ where: { id: bookingId }, data: { status }, include: countyBookingInclude });
    await audit(tx, actorId, `BOOKING_${status}`, "CountyBooking", bookingId);
    if (role === "DRIVER") await notification(tx, booking.passengerId, status.toLowerCase(), status === "APPROVED" ? "Seats confirmed" : "County request rejected", status === "APPROVED" ? "Your County Travel seats are confirmed. Pay cash to the driver on arrival." : "The driver rejected your request. Your seats have been released.", trip.id, bookingId);
    else {
      const driver = await tx.driver.findUniqueOrThrow({ where: { id: trip.driverId }, select: { userId: true } });
      await notification(tx, driver.userId, "passenger-cancelled", "Passenger cancelled county booking", `${booking.seats} seat(s) released.`, trip.id, bookingId);
    }
    return changed;
  });
}

export async function editCountyTrip(actorId: string, tripId: string, raw: unknown) {
  const input = updateCountyTrip.parse(raw);
  return prisma.$transaction(async (tx) => {
    await requireActor(tx, actorId, "DRIVER");
    const trip = await lockTrip(tx, tripId);
    await requireOwner(tx, trip, actorId);
    if (trip.status !== "SCHEDULED") fail(409, "TRIP_LOCKED", "Only scheduled trips can be updated");
    const driver = await eligibleDriver(tx, actorId, trip.vehicleId);
    validateCountyCapacity(input.seatCapacity ?? trip.seatCapacity, trip.reservedSeats, driver.vehicle!.verifiedPassengerSeats);
    if (input.pickupAt) requireFuturePickup(input.pickupAt);
    const updated = await tx.countyTrip.update({ where: { id: tripId }, data: { ...(input.pickupPoint !== undefined ? { pickupPoint: input.pickupPoint } : {}), ...(input.pickupAt !== undefined ? { pickupAt: input.pickupAt } : {}), ...(input.seatCapacity !== undefined ? { seatCapacity: input.seatCapacity } : {}) }, include: countyTripInclude });
    // Surface changed pickup/capacity details in each passenger's next history refresh.
    const pickupChanged = (input.pickupPoint !== undefined && input.pickupPoint !== trip.pickupPoint) || (input.pickupAt !== undefined && input.pickupAt.getTime() !== trip.pickupAt.getTime());
    await tx.countyBooking.updateMany({ where: { tripId, status: { in: [...reservedStatuses] } }, data: { updatedAt: new Date(), ...(pickupChanged ? { pickupConfirmedAt: null, pickupConfirmedById: null } : {}) } });
    await audit(tx, actorId, "TRIP_UPDATED", "CountyTrip", tripId, { fields: Object.keys(input) });
    if ((input.pickupPoint && input.pickupPoint !== trip.pickupPoint) || (input.pickupAt && input.pickupAt.getTime() !== trip.pickupAt.getTime())) {
      const bookings = await tx.countyBooking.findMany({ where: { tripId, status: { in: [...reservedStatuses] } } });
      const time = new Intl.DateTimeFormat("en-LR", { timeZone: "Africa/Monrovia", dateStyle: "medium", timeStyle: "short" }).format(updated.pickupAt);
      for (const b of bookings) await notification(tx, b.passengerId, "pickup-changed", "County pickup changed", `Pickup: ${updated.pickupPoint}. ${time} (Africa/Monrovia). You may cancel before departure.`, tripId, b.id);
    }
    return updated;
  });
}

export async function transitionCountyTrip(actorId: string, tripId: string, status: "CANCELLED" | "DEPARTED" | "COMPLETED") {
  return prisma.$transaction(async (tx) => {
    await requireActor(tx, actorId, "DRIVER");
    const trip = await lockTrip(tx, tripId);
    await requireOwner(tx, trip, actorId);
    if (trip.status === status) return tx.countyTrip.findUniqueOrThrow({ where: { id: tripId }, include: countyTripInclude });
    if ((status === "COMPLETED" && trip.status !== "DEPARTED") || (status !== "COMPLETED" && trip.status !== "SCHEDULED")) fail(409, "INVALID_TRANSITION", "County trips go from scheduled to departed to completed, or are cancelled before departure");
    if (status === "DEPARTED") {
      const driver = await eligibleDriver(tx, actorId, trip.vehicleId);
      validateCountyCapacity(trip.seatCapacity, trip.reservedSeats, driver.vehicle!.verifiedPassengerSeats);
      if (driver.status === "ON_TRIP") fail(409, "DRIVER_BUSY", "Finish your on-demand ride before departing");
      if (await tx.countyTrip.count({ where: { driverId: trip.driverId, status: "DEPARTED" } })) fail(409, "DRIVER_BUSY", "Finish your departed county trip first");
    }
    const bookings = await tx.countyBooking.findMany({ where: { tripId, status: { in: [...reservedStatuses] } } });
    let release = 0;
    for (const b of bookings) {
      const rejectedPending = status === "DEPARTED" && b.status === "PENDING";
      if (status === "CANCELLED" || rejectedPending) {
        await tx.countyBooking.update({ where: { id: b.id }, data: { status: rejectedPending ? "REJECTED" : "CANCELLED" } });
        release += b.seats;
      }
      await notification(tx, b.passengerId, rejectedPending ? "rejected" : status.toLowerCase(), rejectedPending ? "County request rejected" : `County trip ${status.toLowerCase()}`, rejectedPending ? "The trip departed before approval. Your request is rejected and seats released." : `Your county trip is ${status.toLowerCase()}. Any cash receipt is recorded separately after completion.`, tripId, b.id);
    }
    // Approved bookings keep their status, but must refresh after departure/completion.
    await tx.countyBooking.updateMany({ where: { tripId, status: { in: [...reservedStatuses] } }, data: { updatedAt: new Date() } });
    if (status === "DEPARTED") {
      const claimed = await tx.driver.updateMany({ where: { id: trip.driverId, status: { in: ["OFFLINE", "AVAILABLE"] }, ...eligibleDriverWhere() }, data: { status: "ON_TRIP" } });
      if (claimed.count !== 1) fail(409, "DRIVER_BUSY", "The driver was assigned another trip. Refresh and try again");
    }
    if (status === "COMPLETED") await tx.driver.updateMany({ where: { id: trip.driverId, status: "ON_TRIP" }, data: { status: "OFFLINE" } });
    const now = new Date();
    const updated = await tx.countyTrip.update({ where: { id: tripId }, data: { status, reservedSeats: { decrement: release }, ...(status === "DEPARTED" ? { departedAt: now } : status === "COMPLETED" ? { completedAt: now } : { cancelledAt: now }) }, include: countyTripInclude });
    await audit(tx, actorId, `TRIP_${status}`, "CountyTrip", tripId);
    return updated;
  });
}

export async function verifyCountyVehicleCapacity(actorId: string, vehicleId: string, seats: number, evidenceReference: string) {
  return prisma.$transaction(async (tx) => {
    const lookup = await tx.vehicle.findUnique({ where: { id: vehicleId }, include: { driver: { select: { userId: true } } } });
    if (!lookup) fail(404, "VEHICLE_NOT_FOUND", "Vehicle not found");
    if (lookup.driver) await lockIdentity(tx, lookup.driver.userId);
    await requireActiveAdministrator(tx, actorId);
    await tx.$queryRaw`SELECT id FROM "Vehicle" WHERE id = ${vehicleId} FOR UPDATE`;
    if (await tx.countyTrip.count({ where: { vehicleId, status: { in: ["SCHEDULED", "DEPARTED"] }, seatCapacity: { gt: seats } } })) fail(409, "CAPACITY_IN_USE", "Existing scheduled or departed trips offer more seats. Resolve those trips before lowering verified capacity");
    const vehicle = await tx.vehicle.update({ where: { id: vehicleId }, data: { verifiedPassengerSeats: seats, passengerCapacityVerifiedAt: new Date() }, select: { id: true, verifiedPassengerSeats: true, passengerCapacityVerifiedAt: true } });
    await audit(tx, actorId, "VEHICLE_CAPACITY_VERIFIED", "Vehicle", vehicleId, { seats, evidenceReference });
    return vehicle;
  });
}

export async function confirmCountyPickup(actorId: string, bookingId: string) {
  return prisma.$transaction(async (tx) => {
    await requireActor(tx, actorId, "DRIVER");
    const lookup = await tx.countyBooking.findUnique({ where: { id: bookingId }, select: { tripId: true } });
    if (!lookup) fail(404, "BOOKING_NOT_FOUND", "County booking not found");
    const trip = await lockTrip(tx, lookup.tripId); await requireOwner(tx, trip, actorId);
    const booking = await tx.countyBooking.findUniqueOrThrow({ where: { id: bookingId } });
    if (booking.pickupConfirmedAt) return tx.countyBooking.findUniqueOrThrow({ where: { id: bookingId }, include: countyBookingInclude });
    if (booking.status !== "APPROVED" || !["SCHEDULED", "DEPARTED"].includes(trip.status)) fail(409, "BOOKING_LOCKED", "Confirm pickup arrangements for an approved active booking");
    const confirmed = await tx.countyBooking.update({ where: { id: bookingId }, data: { pickupConfirmedAt: new Date(), pickupConfirmedById: actorId }, include: countyBookingInclude });
    await audit(tx, actorId, "PICKUP_CONFIRMED", "CountyBooking", bookingId);
    await notification(tx, booking.passengerId, "pickup-confirmed", "County pickup arrangements confirmed", "Your driver confirmed the current pickup arrangements. Check your booking for the station and time.", trip.id, bookingId);
    return confirmed;
  });
}
