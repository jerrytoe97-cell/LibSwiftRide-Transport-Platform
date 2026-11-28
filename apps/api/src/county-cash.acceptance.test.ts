import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { prisma, redis } from "./lib.js";
import { countyFixture, completeCountyFixture } from "./test-support/county-fixture.js";
import { countyDriverCashBalances, countyReceiptView, recordCountyCashMovement, recordCountyCashReceipt, recordCountyCashRefund } from "./services/county-cash.js";
import { assertWalletReconciled, postJournal, debit, credit } from "./services/ledger.js";
import * as notifications from "./services/notifications.js";
import { bookCountySeats, changeCountyBooking, createCountyTrip, transitionCountyTrip } from "./services/county-travel.js";
import { countyAdminBookings } from "./services/county-admin.js";

const evidence = "fictional-paper-cash-receipt";
afterEach(() => vi.restoreAllMocks());
afterAll(async () => { await prisma.$disconnect(); await redis.quit(); });
const actor = (id: string) => ({ id, role: "DRIVER" as const });

describe.sequential("county cash PostgreSQL acceptance", () => {
  it("resurfaces older receipt/refund activity in both histories without moving a replay", async () => {
    const f = await countyFixture();
    const peer = await prisma.user.create({ data: { firstName: "Fictional", lastName: "CountyHistoryPeer", phone: `fictional-county-history-${randomUUID()}`, passwordHash: "not-a-real-password", role: "PASSENGER", status: "ACTIVE" } });
    const peerBooking = await bookCountySeats(peer.id, f.trip.id, randomUUID(), { seats: 1 });
    await changeCountyBooking(f.driver.id, "DRIVER", peerBooking.id, "APPROVED");
    await transitionCountyTrip(f.driver.id, f.trip.id, "DEPARTED");
    await transitionCountyTrip(f.driver.id, f.trip.id, "COMPLETED");
    const otherTrip = await createCountyTrip(f.driver.id, randomUUID(), { originCounty: "Montserrado", destinationCounty: "Bong", pickupPoint: "Fictional next station", destinationPoint: "Fictional county station", pickupAt: new Date(Date.now() + 86400000).toISOString(), seatCapacity: 4, farePerSeatMinor: 12345, currency: "LRD" });
    const otherBooking = await bookCountySeats(f.passenger.id, otherTrip.id, randomUUID(), { seats: 1 });
    const older = new Date(Date.now() - 86400000);
    const backdate = async () => { await prisma.countyBooking.update({ where: { id: f.booking.id }, data: { updatedAt: older } }); await prisma.countyTrip.update({ where: { id: f.trip.id }, data: { updatedAt: older } }); };
    const latest = async () => ({ booking: await prisma.countyBooking.findFirstOrThrow({ where: { passengerId: f.passenger.id }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }] }), trip: await prisma.countyTrip.findFirstOrThrow({ where: { driverId: f.driver.driver!.id }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }] }) });
    await backdate(); expect((await latest()).booking.id).toBe(otherBooking.id);
    expect((await countyAdminBookings(f.trip.id, { limit: 1 })).data[0]!.id).toBe(peerBooking.id);
    const key = randomUUID(), input = { amountMinor: 12345, evidenceReference: evidence };
    const receipt = await recordCountyCashReceipt(actor(f.driver.id), f.booking.id, key, input);
    const recorded = await latest(); expect(recorded.booking.id).toBe(f.booking.id); expect(recorded.trip.id).toBe(f.trip.id);
    expect((await countyAdminBookings(f.trip.id, { limit: 1 })).data[0]!.id).toBe(f.booking.id);
    await recordCountyCashReceipt(actor(f.driver.id), f.booking.id, key, input);
    const replayed = await latest(); expect(replayed.booking.updatedAt).toEqual(recorded.booking.updatedAt); expect(replayed.trip.updatedAt).toEqual(recorded.trip.updatedAt);
    await backdate();
    await recordCountyCashRefund(f.admin.id, receipt.id, randomUUID(), { amountMinor: 1, reason: "Fictional evidenced driver refund", evidenceReference: evidence });
    const refunded = await latest(); expect(refunded.booking.id).toBe(f.booking.id); expect(refunded.trip.id).toBe(f.trip.id);
    expect(refunded.booking.updatedAt.getTime()).toBeGreaterThan(older.getTime()); expect(refunded.trip.updatedAt.getTime()).toBeGreaterThan(older.getTime());
  });
  it("requires an approved completed trip and exact cash amount", async () => {
    const f = await countyFixture();
    await expect(recordCountyCashReceipt(actor(f.driver.id), f.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence })).rejects.toMatchObject({ code: "COUNTY_CASH_NOT_READY" });
    expect(await prisma.countyCashReceipt.count({ where: { bookingId: f.booking.id } })).toBe(0);
    const done = await completeCountyFixture();
    await expect(recordCountyCashReceipt(actor(done.driver.id), done.booking.id, randomUUID(), { amountMinor: 1, evidenceReference: evidence })).rejects.toMatchObject({ code: "COUNTY_CASH_AMOUNT_MISMATCH" });
    await expect(recordCountyCashReceipt(actor(done.passenger.id), done.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(recordCountyCashReceipt({ id: done.driver.id, role: "ADMIN" }, done.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it.each(["LRD", "USD"] as const)("records one receipt under simultaneous retries in %s without changing the on-demand wallet", async (currency) => {
    const f = await completeCountyFixture(currency); const key = randomUUID();
    const input = { amountMinor: 12345, evidenceReference: evidence };
    const receipts = await Promise.all([recordCountyCashReceipt(actor(f.driver.id), f.booking.id, key, input), recordCountyCashReceipt(actor(f.driver.id), f.booking.id, key, input)]);
    expect(receipts[0]!.id).toBe(receipts[1]!.id);
    expect(await prisma.countyCashReceipt.count({ where: { bookingId: f.booking.id } })).toBe(1);
    expect(await prisma.ledgerJournal.count({ where: { reference: f.booking.id, kind: "COUNTY_CASH_RECEIPT" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: receipts[0]!.id, action: "COUNTY_CASH_RECEIPT_RECORDED" } })).toBe(1);
    const balances = await countyDriverCashBalances(f.driver.driver!.id);
    expect(balances.find((item) => item.currency === currency)).toMatchObject({ commissionOwedMinor: "1728", reimbursementOwedMinor: "0" });
    expect(balances.find((item) => item.currency !== currency)).toMatchObject({ commissionOwedMinor: "0", reimbursementOwedMinor: "0" });
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: f.driver.id } });
    expect(wallet).toMatchObject({ currency: "LRD", balanceMinor: 0 });
    expect(await prisma.walletTransaction.count({ where: { walletId: wallet.id } })).toBe(0);
    await prisma.$transaction((tx) => assertWalletReconciled(tx, f.driver.id, 0, "LRD"));
    expect(countyReceiptView(receipts[0]!)).toMatchObject({ amountMinor: 12345, driverShareMinor: 10617, companyShareMinor: 1728, settlementStatus: "CASH_RECORDED" });
  });
  it("rejects changed retry details and a second receipt key", async () => {
    const f = await completeCountyFixture(); const key = randomUUID();
    await recordCountyCashReceipt(actor(f.driver.id), f.booking.id, key, { amountMinor: 12345, evidenceReference: evidence });
    await expect(recordCountyCashReceipt(actor(f.driver.id), f.booking.id, key, { amountMinor: 12345, evidenceReference: "fictional-different-evidence" })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(recordCountyCashReceipt(actor(f.driver.id), f.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence })).rejects.toMatchObject({ code: "COUNTY_CASH_ALREADY_RECORDED" });
  });
  it("allows a reviewed admin receipt but rejects a suspended administrator", async () => {
    const f = await completeCountyFixture();
    await prisma.user.update({ where: { id: f.admin.id }, data: { status: "SUSPENDED" } });
    await expect(recordCountyCashReceipt({ id: f.admin.id, role: "ADMIN" }, f.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await prisma.user.update({ where: { id: f.admin.id }, data: { status: "ACTIVE" } });
    const receipt = await recordCountyCashReceipt({ id: f.admin.id, role: "ADMIN" }, f.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence });
    expect(receipt.actorId).toBe(f.admin.id);
  });
  it("bounds commission collection, separates currencies and replays a physical collection once", async () => {
    const f = await completeCountyFixture("USD");
    await recordCountyCashReceipt(actor(f.driver.id), f.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence });
    const input = { type: "COMMISSION_COLLECTION", currency: "USD", amountMinor: 1728, evidenceReference: evidence }; const key = randomUUID();
    await expect(recordCountyCashMovement(f.driver.id, f.driver.driver!.id, key, input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(recordCountyCashMovement(f.admin.id, f.driver.driver!.id, randomUUID(), { ...input, currency: "LRD" })).rejects.toMatchObject({ code: "COUNTY_COLLECTION_EXCEEDS_RECEIVABLE" });
    await expect(recordCountyCashMovement(f.admin.id, f.driver.driver!.id, randomUUID(), { ...input, amountMinor: 1729 })).rejects.toMatchObject({ code: "COUNTY_COLLECTION_EXCEEDS_RECEIVABLE" });
    const [a,b] = await Promise.all([recordCountyCashMovement(f.admin.id, f.driver.driver!.id, key, input), recordCountyCashMovement(f.admin.id, f.driver.driver!.id, key, input)]);
    expect(a.id).toBe(b.id);
    expect(await prisma.countyCashMovement.count({ where: { driverId: f.driver.driver!.id } })).toBe(1);
    expect((await countyDriverCashBalances(f.driver.driver!.id)).find((item) => item.currency === "USD")!.commissionOwedMinor).toBe("0");
  });
  it("reverses unremitted commission across partial refunds without creating a payable", async () => {
    const f = await completeCountyFixture();
    const receipt = await recordCountyCashReceipt(actor(f.driver.id), f.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence });
    let company = 0;
    for (const amountMinor of [1, 17, 55, 100, 987, 11185]) {
      const refund = await recordCountyCashRefund(f.admin.id, receipt.id, randomUUID(), { amountMinor, reason: "fictional-reviewed-refund", evidenceReference: evidence });
      company += refund.companyShareMinor; expect(refund.reimbursementMinor).toBe(0);
    }
    expect(company).toBe(1728);
    expect((await countyDriverCashBalances(f.driver.driver!.id)).find((item) => item.currency === "LRD")).toMatchObject({ commissionOwedMinor: "0", reimbursementOwedMinor: "0" });
    const refreshed = await prisma.countyCashReceipt.findUniqueOrThrow({ where: { id: receipt.id }, include: { refunds: true } });
    expect(countyReceiptView(refreshed).settlementStatus).toBe("REFUNDED");
    await expect(recordCountyCashRefund(f.admin.id, receipt.id, randomUUID(), { amountMinor: 1, reason: "fictional-reviewed-refund", evidenceReference: evidence })).rejects.toMatchObject({ code: "COUNTY_REFUND_EXCEEDS_RECEIPT" });
  });
  it("tracks reimbursement after remittance and records repayment without using the old wallet", async () => {
    const f = await completeCountyFixture(); const driverId = f.driver.driver!.id;
    const receipt = await recordCountyCashReceipt(actor(f.driver.id), f.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence });
    await recordCountyCashMovement(f.admin.id, driverId, randomUUID(), { type: "COMMISSION_COLLECTION", currency: "LRD", amountMinor: 1728, evidenceReference: evidence });
    const refundKey = randomUUID(), input = { amountMinor: 12345, reason: "fictional-reviewed-refund", evidenceReference: evidence };
    const refund = await recordCountyCashRefund(f.admin.id, receipt.id, refundKey, input);
    expect((await recordCountyCashRefund(f.admin.id, receipt.id, refundKey, input)).id).toBe(refund.id);
    expect(refund).toMatchObject({ companyShareMinor: 1728, receivableReleaseMinor: 0, reimbursementMinor: 1728 });
    await expect(recordCountyCashMovement(f.admin.id, driverId, randomUUID(), { type: "REIMBURSEMENT", currency: "LRD", amountMinor: 1729, evidenceReference: evidence })).rejects.toMatchObject({ code: "COUNTY_REIMBURSEMENT_EXCEEDS_PAYABLE" });
    await recordCountyCashMovement(f.admin.id, driverId, randomUUID(), { type: "REIMBURSEMENT", currency: "LRD", amountMinor: 1728, evidenceReference: evidence });
    expect((await countyDriverCashBalances(driverId)).find((item) => item.currency === "LRD")).toMatchObject({ commissionOwedMinor: "0", reimbursementOwedMinor: "0" });
    expect((await prisma.wallet.findUniqueOrThrow({ where: { userId: f.driver.id } })).balanceMinor).toBe(0);
  });
  it("serializes competing refunds and rejects a changed retry payload", async () => {
    const f = await completeCountyFixture();
    const receipt = await recordCountyCashReceipt(actor(f.driver.id), f.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence });
    const results = await Promise.allSettled([1,2].map(() => recordCountyCashRefund(f.admin.id, receipt.id, randomUUID(), { amountMinor: 10000, reason: "fictional-reviewed-refund", evidenceReference: evidence })));
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    const saved = await prisma.countyCashRefund.findFirstOrThrow({ where: { receiptId: receipt.id } });
    await expect(recordCountyCashRefund(f.admin.id, receipt.id, saved.idempotencyKey, { amountMinor: 9999, reason: saved.reason, evidenceReference: evidence })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    expect((await prisma.countyCashRefund.aggregate({ where: { receiptId: receipt.id }, _sum: { amountMinor: true } }))._sum.amountMinor).toBe(10000);
  });
  it("rolls the receipt, journal and audit back when notification storage fails", async () => {
    const f = await completeCountyFixture();
    vi.spyOn(notifications, "queueNotification").mockRejectedValueOnce(new Error("fictional-notification-storage-failure"));
    await expect(recordCountyCashReceipt(actor(f.driver.id), f.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence })).rejects.toThrow("fictional-notification-storage-failure");
    expect(await prisma.countyCashReceipt.count({ where: { bookingId: f.booking.id } })).toBe(0);
    expect(await prisma.ledgerJournal.count({ where: { reference: f.booking.id } })).toBe(0);
  });
  it("protects immutable cash records and prevents database allocation/currency bypasses", async () => {
    const f = await completeCountyFixture();
    const receipt = await recordCountyCashReceipt(actor(f.driver.id), f.booking.id, randomUUID(), { amountMinor: 12345, evidenceReference: evidence });
    await expect(prisma.countyCashReceipt.update({ where: { id: receipt.id }, data: { amountMinor: 1 } })).rejects.toThrow();
    await expect(prisma.countyCashReceipt.delete({ where: { id: receipt.id } })).rejects.toThrow();
    const other = await completeCountyFixture();
    await expect(prisma.$transaction(async (tx) => {
      const journal = await postJournal(tx, { idempotencyKey: randomUUID(), kind: "COUNTY_CASH_RECEIPT", reference: other.booking.id, currency: "USD", actorId: other.driver.id, evidence, lines: [debit("BANK_CASH", "fictional", 1), credit("USER_PAYABLE", "fictional", 1)] });
      await tx.countyCashReceipt.create({ data: { bookingId: other.booking.id, driverId: other.driver.driver!.id, amountMinor: 12345, driverShareMinor: 10617, companyShareMinor: 1728, currency: "USD", journalId: journal.id, actorId: other.driver.id, idempotencyKey: randomUUID(), requestHash: "fictional", evidenceReference: evidence } });
    })).rejects.toThrow();
    expect(await prisma.countyCashReceipt.count({ where: { bookingId: other.booking.id } })).toBe(0);
  });
});
