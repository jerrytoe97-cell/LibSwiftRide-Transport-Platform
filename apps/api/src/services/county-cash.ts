import { createHash, randomUUID } from "node:crypto";
import type { CountyCashReceipt, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib.js";
import { financialTransaction, FinancialOperationError } from "./financial-operations.js";
import { requireActiveAdministrator } from "./active-administrator.js";
import { countyCashOwner, countyReceiptLines, countyRefundAllocation } from "./county-cash-policy.js";
import { accountNetDebit, credit, debit, postJournal } from "./ledger.js";
import { queueNotification } from "./notifications.js";

type Tx = Prisma.TransactionClient;
type Actor = { id: string; role: "ADMIN" | "DRIVER" };
const amount = z.number().int().positive().max(2_147_483_647);
const evidence = z.string().trim().min(8).max(500);
const receiptInput = z.object({ amountMinor: amount, evidenceReference: evidence }).strict();
const refundInput = receiptInput.extend({ reason: evidence });
const movementInput = receiptInput.extend({ currency: z.enum(["LRD", "USD"]), type: z.enum(["COMMISSION_COLLECTION", "REIMBURSEMENT"]) });
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function fail(status: number, code: string, message: string): never { throw new FinancialOperationError(status, code, message); }
function replay<T extends { requestHash: string }>(existing: T | null, requestHash: string) {
  if (existing && existing.requestHash !== requestHash) fail(409, "IDEMPOTENCY_CONFLICT", "This retry key belongs to different county cash details");
  return existing;
}
async function lockDriver(tx: Tx, driverId: string) {
  const driver = await tx.driver.findUnique({ where: { id: driverId }, select: { id: true, userId: true } });
  if (!driver) fail(404, "DRIVER_NOT_FOUND", "Driver not found");
  // Identity before trip, receipt and ledger locks. NO KEY UPDATE permits notification FK locks.
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${driver.userId} FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Driver" WHERE id = ${driverId} FOR SHARE`;
  return driver;
}
async function cashLock(tx: Tx, userId: string, currency: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`county-cash:${userId}:${currency}`}, 0))::text`;
}
async function audit(tx: Tx, actorId: string, action: string, entityType: string, entityId: string) {
  await tx.auditLog.create({ data: { actorId, action, entityType, entityId } });
}
async function notify(tx: Tx, userId: string, template: string, title: string, body: string, bookingId?: string) {
  for (const channel of ["IN_APP", "PUSH"] as const) await queueNotification({ userId, channel, template, title, body, ...(bookingId ? { data: { bookingId } } : {}) }, tx);
}
async function refreshHistoryActivity(tx: Tx, bookingId: string, tripId: string) {
  // Both histories are paged by activity. Cash changes on older trips must resurface.
  const updatedAt = new Date();
  await tx.countyBooking.update({ where: { id: bookingId }, data: { updatedAt } });
  await tx.countyTrip.update({ where: { id: tripId }, data: { updatedAt } });
}

export const countyReceiptPublicSelect = { id: true, bookingId: true, amountMinor: true, driverShareMinor: true, companyShareMinor: true, currency: true, createdAt: true, refunds: { select: { amountMinor: true } } } as const;
export function countyReceiptView(receipt: Pick<CountyCashReceipt, "id" | "bookingId" | "amountMinor" | "driverShareMinor" | "companyShareMinor" | "currency" | "createdAt"> & { refunds?: Array<{ amountMinor: number }> }) {
  const refundedMinor = receipt.refunds?.reduce((total, refund) => total + refund.amountMinor, 0) ?? 0;
  return { id: receipt.id, bookingId: receipt.bookingId, amountMinor: receipt.amountMinor, driverShareMinor: receipt.driverShareMinor, companyShareMinor: receipt.companyShareMinor, currency: receipt.currency, recordedAt: receipt.createdAt, refundedMinor,
    settlementStatus: refundedMinor === receipt.amountMinor ? "REFUNDED" : refundedMinor > 0 ? "PARTIALLY_REFUNDED" : "CASH_RECORDED" };
}

export async function recordCountyCashReceipt(actor: Actor, bookingId: string, key: string, raw: unknown) {
  z.uuid().parse(key); const input = receiptInput.parse(raw); const requestHash = hash({ bookingId, ...input });
  return financialTransaction(async (tx) => {
    const lookup = await tx.countyBooking.findUnique({ where: { id: bookingId }, select: { trip: { select: { driverId: true, id: true } } } });
    if (!lookup) fail(404, "BOOKING_NOT_FOUND", "County booking not found");
    const driver = await lockDriver(tx, lookup.trip.driverId);
    if (actor.role === "ADMIN") await requireActiveAdministrator(tx, actor.id);
    else {
      const user = await tx.user.findUnique({ where: { id: actor.id }, select: { role: true, status: true } });
      if (actor.id !== driver.userId || user?.role !== "DRIVER" || user.status !== "ACTIVE") fail(403, "FORBIDDEN", "Only the active trip owner can record driver cash");
    }
    await tx.$queryRaw`SELECT id FROM "CountyTrip" WHERE id = ${lookup.trip.id} FOR UPDATE`;
    const existing = replay(await tx.countyCashReceipt.findUnique({ where: { actorId_idempotencyKey: { actorId: actor.id, idempotencyKey: key } }, include: { refunds: { select: { amountMinor: true } } } }), requestHash);
    if (existing) return existing;
    const booking = await tx.countyBooking.findUniqueOrThrow({ where: { id: bookingId }, include: { trip: true, cashReceipt: true } });
    if (booking.cashReceipt) fail(409, "COUNTY_CASH_ALREADY_RECORDED", "This booking already has a cash receipt. Refresh its history");
    if (booking.status !== "APPROVED" || booking.trip.status !== "COMPLETED") fail(409, "COUNTY_CASH_NOT_READY", "Complete an approved county trip before recording cash");
    if (input.amountMinor !== booking.totalMinor) fail(422, "COUNTY_CASH_AMOUNT_MISMATCH", "Recorded cash must equal the booking total");
    await cashLock(tx, driver.userId, booking.currency);
    const journal = await postJournal(tx, { idempotencyKey: `county-receipt:${bookingId}`, kind: "COUNTY_CASH_RECEIPT", reference: bookingId, currency: booking.currency, actorId: actor.id, evidence: input.evidenceReference,
      context: { tripId: booking.tripId, bookingId }, lines: countyReceiptLines({ bookingId, driverUserId: driver.userId, totalMinor: booking.totalMinor, driverShareMinor: booking.driverShareMinor, companyShareMinor: booking.companyShareMinor }) });
    const receipt = await tx.countyCashReceipt.create({ data: { bookingId, driverId: driver.id, amountMinor: booking.totalMinor, driverShareMinor: booking.driverShareMinor, companyShareMinor: booking.companyShareMinor, currency: booking.currency, journalId: journal.id, actorId: actor.id, idempotencyKey: key, requestHash, evidenceReference: input.evidenceReference } });
    await refreshHistoryActivity(tx, bookingId, booking.tripId);
    await audit(tx, actor.id, "COUNTY_CASH_RECEIPT_RECORDED", "CountyCashReceipt", receipt.id);
    await notify(tx, booking.passengerId, "county-cash-receipt", "County cash receipt recorded", "Cash received for your completed county booking has been recorded. Check your booking receipt and contact support if it is incorrect.", bookingId);
    if (actor.id !== driver.userId) await notify(tx, driver.userId, "county-admin-cash-receipt", "County cash receipt recorded", "An administrator recorded cash received for your completed county booking.", bookingId);
    return receipt;
  });
}

export async function recordCountyCashRefund(actorId: string, receiptId: string, key: string, raw: unknown) {
  z.uuid().parse(key); const input = refundInput.parse(raw); const requestHash = hash({ receiptId, ...input }); const refundId = randomUUID();
  return financialTransaction(async (tx) => {
    const lookup = await tx.countyCashReceipt.findUnique({ where: { id: receiptId }, select: { driverId: true, booking: { select: { tripId: true, passengerId: true } } } });
    if (!lookup) fail(404, "COUNTY_RECEIPT_NOT_FOUND", "County cash receipt not found");
    const driver = await lockDriver(tx, lookup.driverId); await requireActiveAdministrator(tx, actorId);
    await tx.$queryRaw`SELECT id FROM "CountyTrip" WHERE id = ${lookup.booking.tripId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "CountyCashReceipt" WHERE id = ${receiptId} FOR UPDATE`;
    const existing = replay(await tx.countyCashRefund.findUnique({ where: { actorId_idempotencyKey: { actorId, idempotencyKey: key } } }), requestHash);
    if (existing) return existing;
    const receipt = await tx.countyCashReceipt.findUniqueOrThrow({ where: { id: receiptId } });
    await cashLock(tx, driver.userId, receipt.currency);
    const previous = await tx.countyCashRefund.aggregate({ where: { receiptId }, _sum: { amountMinor: true } });
    const owner = countyCashOwner(driver.userId);
    const split = countyRefundAllocation(receipt.amountMinor, previous._sum.amountMinor ?? 0, input.amountMinor, await accountNetDebit(tx, "CASH_COMMISSION_RECEIVABLE", owner, receipt.currency));
    const lines = [debit("REFUND_CLEARING", refundId, input.amountMinor), credit("DRIVER_CASH_CLEARING", owner, input.amountMinor),
      debit("DRIVER_CASH_CLEARING", owner, input.amountMinor - split.companyMinor), debit("COMPANY_COMMISSION", "platform", split.companyMinor), credit("REFUND_CLEARING", refundId, input.amountMinor),
      debit("DRIVER_CASH_CLEARING", owner, split.companyMinor), credit("CASH_COMMISSION_RECEIVABLE", owner, split.receivableReleaseMinor), credit("USER_PAYABLE", owner, split.reimbursementMinor)].filter((line) => line.debitMinor + line.creditMinor > 0);
    const journal = await postJournal(tx, { idempotencyKey: `county-refund:${actorId}:${key}`, kind: "COUNTY_CASH_REFUND", reference: refundId, currency: receipt.currency, actorId, evidence: input.evidenceReference, context: { receiptId, bookingId: receipt.bookingId }, lines });
    const refund = await tx.countyCashRefund.create({ data: { id: refundId, receiptId, amountMinor: input.amountMinor, companyShareMinor: split.companyMinor, receivableReleaseMinor: split.receivableReleaseMinor, reimbursementMinor: split.reimbursementMinor, currency: receipt.currency, journalId: journal.id, actorId, idempotencyKey: key, requestHash, reason: input.reason, evidenceReference: input.evidenceReference } });
    await refreshHistoryActivity(tx, receipt.bookingId, lookup.booking.tripId);
    await audit(tx, actorId, "COUNTY_CASH_REFUND_RECORDED", "CountyCashRefund", refund.id);
    await notify(tx, lookup.booking.passengerId, "county-cash-refund", "County cash refund recorded", "An administrator recorded cash returned for your county booking. Contact support if the record is incorrect.", receipt.bookingId);
    await notify(tx, driver.userId, "county-driver-cash-refund", "County refund reconciliation updated", "A passenger cash refund and its commission reversal were recorded. Review your county cash balances.", receipt.bookingId);
    return refund;
  });
}

export async function recordCountyCashMovement(actorId: string, driverId: string, key: string, raw: unknown) {
  z.uuid().parse(key); const input = movementInput.parse(raw); const requestHash = hash({ driverId, ...input }); const movementId = randomUUID();
  return financialTransaction(async (tx) => {
    const driver = await lockDriver(tx, driverId); await requireActiveAdministrator(tx, actorId); await cashLock(tx, driver.userId, input.currency);
    const existing = replay(await tx.countyCashMovement.findUnique({ where: { actorId_idempotencyKey: { actorId, idempotencyKey: key } } }), requestHash);
    if (existing) return existing;
    const owner = countyCashOwner(driver.userId); const collection = input.type === "COMMISSION_COLLECTION";
    const available = collection ? await accountNetDebit(tx, "CASH_COMMISSION_RECEIVABLE", owner, input.currency) : -await accountNetDebit(tx, "USER_PAYABLE", owner, input.currency);
    if (available < BigInt(input.amountMinor)) fail(422, collection ? "COUNTY_COLLECTION_EXCEEDS_RECEIVABLE" : "COUNTY_REIMBURSEMENT_EXCEEDS_PAYABLE", "Amount exceeds this driver's outstanding county balance in this currency");
    if (!collection) {
      // Shared with on-demand cash payouts so company cash cannot be spent twice.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`company-cash:${input.currency}`}, 0))::text`;
      if (await accountNetDebit(tx, "BANK_CASH", "platform", input.currency) < BigInt(input.amountMinor)) fail(422, "INSUFFICIENT_COMPANY_CASH", "Recorded company cash is insufficient");
    }
    const journal = await postJournal(tx, { idempotencyKey: `county-movement:${actorId}:${key}`, kind: collection ? "COUNTY_COMMISSION_COLLECTED" : "COUNTY_REIMBURSEMENT_PAID", reference: movementId, currency: input.currency, actorId, evidence: input.evidenceReference, context: { driverId },
      lines: collection ? [debit("BANK_CASH", "platform", input.amountMinor), credit("CASH_COMMISSION_RECEIVABLE", owner, input.amountMinor)] : [debit("USER_PAYABLE", owner, input.amountMinor), credit("BANK_CASH", "platform", input.amountMinor)] });
    const movement = await tx.countyCashMovement.create({ data: { id: movementId, driverId, type: input.type, amountMinor: input.amountMinor, currency: input.currency, journalId: journal.id, actorId, idempotencyKey: key, requestHash, evidenceReference: input.evidenceReference } });
    await audit(tx, actorId, journal.kind, "CountyCashMovement", movement.id);
    await notify(tx, driver.userId, collection ? "county-commission-collected" : "county-reimbursement-recorded", collection ? "County commission collection recorded" : "County cash reimbursement recorded", "An administrator recorded a physical cash handover. Review your county cash statement and contact support if it is incorrect.");
    return movement;
  });
}

export async function countyDriverCashBalances(driverId: string, database: Pick<Tx, "driver" | "ledgerEntry"> = prisma) {
  const driver = await database.driver.findUnique({ where: { id: driverId }, select: { userId: true } });
  if (!driver) fail(404, "DRIVER_NOT_FOUND", "Driver not found");
  const owner = countyCashOwner(driver.userId);
  return Promise.all((["LRD", "USD"] as const).map(async (currency) => {
    const rows = await database.ledgerEntry.groupBy({ by: ["account"], where: { ownerKey: owner, journal: { currency }, account: { in: ["CASH_COMMISSION_RECEIVABLE", "USER_PAYABLE"] } }, _sum: { debitMinor: true, creditMinor: true } });
    const net = (account: string) => { const row = rows.find((item) => item.account === account); return (row?._sum.debitMinor ?? 0n) - (row?._sum.creditMinor ?? 0n); };
    return { currency, commissionOwedMinor: net("CASH_COMMISSION_RECEIVABLE").toString(), reimbursementOwedMinor: (-net("USER_PAYABLE")).toString() };
  }));
}
