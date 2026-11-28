import type { Router } from "express";
import { authenticate, authorize } from "./auth.js";
import { prisma } from "./lib.js";
import { countyId as id, countyRetryKey as key, countyRoute as route } from "./county-http.js";
import { countyAdminBookings, countyAdminOperators, countyAdminOverview, countyAdminTrips, countyCashReport, adminCancelCountyBooking, adminCancelCountyTrip, adminEditCountyTrip } from "./services/county-admin.js";
import { countyDriverCashBalances, countyReceiptView, recordCountyCashMovement, recordCountyCashReceipt, recordCountyCashRefund } from "./services/county-cash.js";
import { countyBookingView, confirmCountyPickup } from "./services/county-travel.js";
import { SecurityOperationError } from "./services/security-operation.js";

export function registerCountyAdminRoutes(router: Router) {
  router.get("/admin/overview", authenticate, authorize("ADMIN"), route(async (_req, res) => res.json({ data: await countyAdminOverview() })));
  router.get("/admin/trips", authenticate, authorize("ADMIN"), route(async (req, res) => res.json(await countyAdminTrips(req.query))));
  router.get("/admin/trips/:id/bookings", authenticate, authorize("ADMIN"), route(async (req, res) => res.json(await countyAdminBookings(id(req.params.id), req.query))));
  router.get("/admin/operators", authenticate, authorize("ADMIN"), route(async (req, res) => res.json(await countyAdminOperators(req.query))));
  router.get("/admin/reports/cash", authenticate, authorize("ADMIN"), route(async (req, res) => res.json(await countyCashReport(req.query))));
  router.get("/admin/drivers/:id/cash-balances", authenticate, authorize("ADMIN"), route(async (req, res) => res.json({ data: await countyDriverCashBalances(id(req.params.id)) })));
  router.post("/admin/trips/:id/cancel", authenticate, authorize("ADMIN"), route(async (req, res) => res.json({ data: await adminCancelCountyTrip(req.user!.sub, id(req.params.id), key(req), req.body) })));
  router.patch("/admin/trips/:id", authenticate, authorize("ADMIN"), route(async (req, res) => res.json({ data: await adminEditCountyTrip(req.user!.sub, id(req.params.id), key(req), req.body) })));
  router.post("/admin/bookings/:id/cancel", authenticate, authorize("ADMIN"), route(async (req, res) => res.json({ data: await adminCancelCountyBooking(req.user!.sub, id(req.params.id), key(req), req.body) })));
  router.post("/admin/bookings/:id/cash-receipt", authenticate, authorize("ADMIN"), route(async (req, res) => res.status(201).json({ data: countyReceiptView(await recordCountyCashReceipt({ id: req.user!.sub, role: "ADMIN" }, id(req.params.id), key(req), req.body)) })));
  router.post("/admin/receipts/:id/refunds", authenticate, authorize("ADMIN"), route(async (req, res) => {
    const refund = await recordCountyCashRefund(req.user!.sub, id(req.params.id), key(req), req.body);
    res.status(201).json({ data: { id: refund.id, receiptId: refund.receiptId, amountMinor: refund.amountMinor, companyShareMinor: refund.companyShareMinor, reimbursementMinor: refund.reimbursementMinor, currency: refund.currency, recordedAt: refund.createdAt } });
  }));
  router.post("/admin/drivers/:id/cash-movements", authenticate, authorize("ADMIN"), route(async (req, res) => {
    const movement = await recordCountyCashMovement(req.user!.sub, id(req.params.id), key(req), req.body);
    res.status(201).json({ data: { id: movement.id, driverId: movement.driverId, type: movement.type, amountMinor: movement.amountMinor, currency: movement.currency, recordedAt: movement.createdAt } });
  }));
  router.post("/bookings/:id/cash-receipt", authenticate, authorize("DRIVER"), route(async (req, res) => res.status(201).json({ data: countyReceiptView(await recordCountyCashReceipt({ id: req.user!.sub, role: "DRIVER" }, id(req.params.id), key(req), req.body)) })));
  router.post("/bookings/:id/pickup-confirmation", authenticate, authorize("DRIVER"), route(async (req, res) => res.json({ data: countyBookingView(await confirmCountyPickup(req.user!.sub, id(req.params.id))) })));
  router.get("/driver/cash-balances", authenticate, authorize("DRIVER"), route(async (req, res) => {
    const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub }, select: { id: true } });
    if (!driver) throw new SecurityOperationError(409, "DRIVER_NOT_READY", "Complete driver registration first");
    res.json({ data: await countyDriverCashBalances(driver.id) });
  }));
}
