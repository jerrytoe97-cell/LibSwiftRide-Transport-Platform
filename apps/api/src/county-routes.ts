import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { authenticate, authorize } from "./auth.js";
import { prisma } from "./lib.js";
import { eligibleDriverWhere } from "./services/driver-eligibility.js";
import { countyRoute as route, countyId as id, countyRetryKey as retryKey } from "./county-http.js";
import { registerCountyAdminRoutes } from "./county-admin-routes.js";
import { startCountyTracking, updateCountyTracking, stopCountyTracking, readCountyTracking } from "./services/county-tracking.js";
import { countyReceiptPublicSelect, countyReceiptView } from "./services/county-cash.js";
import { counties, countyName, countySeats } from "./services/county-policy.js";
import { bookCountySeats, countyBookingInclude, countyBookingView as bookingView, countySeatQuote, countyTripInclude, countyTripView, createCountyTrip, editCountyTrip, changeCountyBooking, transitionCountyTrip, verifyCountyVehicleCapacity } from "./services/county-travel.js";

export const countyTravelApi = Router();
countyTravelApi.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
const pageQuery = z.object({ cursor: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(25) });
countyTravelApi.use(rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: "draft-8", legacyHeaders: false, handler: (_req, res) => res.status(429).json({ error: { code: "RATE_LIMIT_EXCEEDED", message: "Too many County Travel requests. Please retry shortly" } }) }));
countyTravelApi.get("/counties", authenticate, authorize("PASSENGER", "DRIVER"), (_req, res) => res.json({ data: counties }));
countyTravelApi.get("/trips", authenticate, authorize("PASSENGER"), route(async (req, res) => {
  const originCounty = countyName.parse(req.query.originCounty), destinationCounty = countyName.parse(req.query.destinationCounty);
  const { cursor, limit } = pageQuery.parse(req.query);
  const trips = await prisma.countyTrip.findMany({ where: { originCounty, destinationCounty, status: "SCHEDULED", pickupAt: { gt: new Date() }, driver: { is: { ...eligibleDriverWhere(), status: { not: "SUSPENDED" } } } }, include: countyTripInclude, orderBy: [{ pickupAt: "asc" }, { id: "asc" }], take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
  res.json({ data: trips.slice(0, limit).map(countyTripView), meta: { nextCursor: trips.length > limit ? trips[limit - 1]!.id : null } });
}));
countyTravelApi.get("/driver/trips", authenticate, authorize("DRIVER"), route(async (req, res) => {
  const { cursor, limit } = pageQuery.parse(req.query);
  const trips = await prisma.countyTrip.findMany({ where: { driver: { userId: req.user!.sub } }, include: { ...countyTripInclude, bookings: { select: { id: true, seats: true, status: true, totalMinor: true, currency: true, pickupConfirmedAt: true, cashReceipt: { select: countyReceiptPublicSelect }, passenger: { select: { firstName: true, lastName: true } } }, orderBy: { createdAt: "asc" } } }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
  res.json({ data: trips.slice(0, limit).map((trip) => ({ ...countyTripView(trip), bookings: trip.bookings.map((booking) => ({ ...booking, cashReceipt: booking.cashReceipt ? countyReceiptView(booking.cashReceipt) : null })) })), meta: { nextCursor: trips.length > limit ? trips[limit - 1]!.id : null } });
}));
countyTravelApi.get("/bookings", authenticate, authorize("PASSENGER"), route(async (req, res) => {
  const { cursor, limit } = pageQuery.parse(req.query);
  const bookings = await prisma.countyBooking.findMany({ where: { passengerId: req.user!.sub }, include: countyBookingInclude, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
  res.json({ data: bookings.slice(0, limit).map(bookingView), meta: { nextCursor: bookings.length > limit ? bookings[limit - 1]!.id : null } });
}));
countyTravelApi.post("/trips", authenticate, authorize("DRIVER"), route(async (req, res) => res.status(201).json({ data: countyTripView(await createCountyTrip(req.user!.sub, retryKey(req), req.body)) })));
countyTravelApi.post("/trips/:id/quote", authenticate, authorize("PASSENGER"), route(async (req, res) => res.json({ data: await countySeatQuote(id(req.params.id), req.body) })));
countyTravelApi.post("/trips/:id/bookings", authenticate, authorize("PASSENGER"), route(async (req, res) => res.status(201).json({ data: bookingView(await bookCountySeats(req.user!.sub, id(req.params.id), retryKey(req), req.body)) })));
countyTravelApi.patch("/trips/:id", authenticate, authorize("DRIVER"), route(async (req, res) => res.json({ data: countyTripView(await editCountyTrip(req.user!.sub, id(req.params.id), req.body)) })));
countyTravelApi.post("/trips/:id/transitions", authenticate, authorize("DRIVER"), route(async (req, res) => {
  const { status } = z.object({ status: z.enum(["CANCELLED", "DEPARTED", "COMPLETED"]) }).strict().parse(req.body);
  res.json({ data: countyTripView(await transitionCountyTrip(req.user!.sub, id(req.params.id), status)) });
}));
countyTravelApi.post("/bookings/:id/decision", authenticate, authorize("DRIVER"), route(async (req, res) => {
  const { status } = z.object({ status: z.enum(["APPROVED", "REJECTED"]) }).strict().parse(req.body);
  res.json({ data: bookingView(await changeCountyBooking(req.user!.sub, "DRIVER", id(req.params.id), status)) });
}));
countyTravelApi.post("/bookings/:id/cancel", authenticate, authorize("PASSENGER"), route(async (req, res) => res.json({ data: bookingView(await changeCountyBooking(req.user!.sub, "PASSENGER", id(req.params.id), "CANCELLED")) })));
countyTravelApi.post("/vehicles/:id/capacity", authenticate, authorize("ADMIN"), route(async (req, res) => {
  const { seats, evidenceReference } = z.object({ seats: countySeats, evidenceReference: z.string().trim().min(8).max(200) }).strict().parse(req.body);
  res.json({ data: await verifyCountyVehicleCapacity(req.user!.sub, id(req.params.id), seats, evidenceReference) });
}));

countyTravelApi.get("/driver/profile", authenticate, authorize("DRIVER"), route(async (req, res) => {
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub }, select: { vehicle: { select: { make: true, model: true, year: true, color: true, plateNumber: true, verifiedPassengerSeats: true } } } });
  const eligible = await prisma.driver.count({ where: { userId: req.user!.sub, ...eligibleDriverWhere(), status: { not: "SUSPENDED" } } });
  res.json({ data: { canPublish: eligible === 1, vehicle: driver?.vehicle ?? null } });
}));
registerCountyAdminRoutes(countyTravelApi);
countyTravelApi.get("/trips/:id/tracking", authenticate, authorize("PASSENGER", "DRIVER", "ADMIN"), route(async (req, res) => res.json({ data: await readCountyTracking(req.user!.sub, id(req.params.id)) })));
countyTravelApi.post("/trips/:id/tracking/session", authenticate, authorize("DRIVER"), route(async (req, res) => res.json({ data: await startCountyTracking(req.user!.sub, id(req.params.id)) })));
countyTravelApi.put("/trips/:id/tracking", authenticate, authorize("DRIVER"), route(async (req, res) => res.json({ data: await updateCountyTracking(req.user!.sub, id(req.params.id), req.body) })));
countyTravelApi.delete("/trips/:id/tracking/session", authenticate, authorize("DRIVER"), route(async (req, res) => {
  const { sessionId } = z.object({ sessionId: z.uuid() }).strict().parse(req.body);
  res.json({ data: await stopCountyTracking(req.user!.sub, id(req.params.id), sessionId) });
}));
