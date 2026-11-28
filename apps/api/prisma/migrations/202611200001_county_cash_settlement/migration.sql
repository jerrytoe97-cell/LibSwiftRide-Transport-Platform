-- Additive, cash-only county accounting. Historical trips are not assumed paid.
BEGIN;
ALTER TABLE "CountyBooking" ADD COLUMN "pickupConfirmedAt" TIMESTAMPTZ(3);
ALTER TABLE "CountyBooking" ADD COLUMN "pickupConfirmedById" TEXT REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CountyBooking" ADD CONSTRAINT "CountyBooking_pickup_confirmation" CHECK (("pickupConfirmedAt" IS NULL) = ("pickupConfirmedById" IS NULL));
CREATE INDEX "CountyTrip_status_pickupAt_id_idx" ON "CountyTrip"("status", "pickupAt", "id");
CREATE TYPE "CountyCashMovementType" AS ENUM ('COMMISSION_COLLECTION', 'REIMBURSEMENT');

CREATE TABLE "CountyCashReceipt" (
  "id" TEXT PRIMARY KEY,
  "bookingId" TEXT NOT NULL UNIQUE REFERENCES "CountyBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "driverId" TEXT NOT NULL REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "amountMinor" INTEGER NOT NULL, "driverShareMinor" INTEGER NOT NULL, "companyShareMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL CHECK ("currency" IN ('LRD','USD')),
  "journalId" TEXT NOT NULL UNIQUE REFERENCES "LedgerJournal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "actorId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "idempotencyKey" TEXT NOT NULL, "requestHash" TEXT NOT NULL,
  "evidenceReference" TEXT NOT NULL CHECK (char_length("evidenceReference") BETWEEN 8 AND 500),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("actorId", "idempotencyKey"),
  CONSTRAINT "CountyCashReceipt_allocation" CHECK ("amountMinor" > 0 AND "companyShareMinor" = ROUND("amountMinor"::NUMERIC * 0.14) AND "driverShareMinor"::BIGINT = "amountMinor"::BIGINT - "companyShareMinor"::BIGINT)
);
CREATE INDEX "CountyCashReceipt_driverId_currency_createdAt_idx" ON "CountyCashReceipt"("driverId","currency","createdAt");

CREATE TABLE "CountyCashRefund" (
  "id" TEXT PRIMARY KEY,
  "receiptId" TEXT NOT NULL REFERENCES "CountyCashReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "amountMinor" INTEGER NOT NULL CHECK ("amountMinor" > 0),
  "companyShareMinor" INTEGER NOT NULL CHECK ("companyShareMinor" >= 0 AND "companyShareMinor" <= "amountMinor"),
  "receivableReleaseMinor" INTEGER NOT NULL CHECK ("receivableReleaseMinor" >= 0),
  "reimbursementMinor" INTEGER NOT NULL CHECK ("reimbursementMinor" >= 0),
  "currency" TEXT NOT NULL CHECK ("currency" IN ('LRD','USD')),
  "journalId" TEXT NOT NULL UNIQUE REFERENCES "LedgerJournal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "actorId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "idempotencyKey" TEXT NOT NULL, "requestHash" TEXT NOT NULL,
  "reason" TEXT NOT NULL CHECK (char_length("reason") BETWEEN 8 AND 500),
  "evidenceReference" TEXT NOT NULL CHECK (char_length("evidenceReference") BETWEEN 8 AND 500),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("actorId", "idempotencyKey"),
  CONSTRAINT "CountyCashRefund_allocation" CHECK ("receivableReleaseMinor"::BIGINT + "reimbursementMinor"::BIGINT = "companyShareMinor"::BIGINT)
);
CREATE INDEX "CountyCashRefund_receiptId_createdAt_idx" ON "CountyCashRefund"("receiptId","createdAt");

CREATE TABLE "CountyCashMovement" (
  "id" TEXT PRIMARY KEY,
  "driverId" TEXT NOT NULL REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "type" "CountyCashMovementType" NOT NULL,
  "amountMinor" INTEGER NOT NULL CHECK ("amountMinor" > 0),
  "currency" TEXT NOT NULL CHECK ("currency" IN ('LRD','USD')),
  "journalId" TEXT NOT NULL UNIQUE REFERENCES "LedgerJournal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "actorId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "idempotencyKey" TEXT NOT NULL, "requestHash" TEXT NOT NULL,
  "evidenceReference" TEXT NOT NULL CHECK (char_length("evidenceReference") BETWEEN 8 AND 500),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("actorId", "idempotencyKey")
);
CREATE INDEX "CountyCashMovement_driverId_currency_createdAt_idx" ON "CountyCashMovement"("driverId","currency","createdAt");

CREATE TRIGGER county_cash_receipt_immutable BEFORE UPDATE OR DELETE ON "CountyCashReceipt" FOR EACH ROW EXECUTE FUNCTION ledger_immutable();
CREATE TRIGGER county_cash_refund_immutable BEFORE UPDATE OR DELETE ON "CountyCashRefund" FOR EACH ROW EXECUTE FUNCTION ledger_immutable();
CREATE TRIGGER county_cash_movement_immutable BEFORE UPDATE OR DELETE ON "CountyCashMovement" FOR EACH ROW EXECUTE FUNCTION ledger_immutable();

CREATE FUNCTION county_cash_receipt_valid() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE booking RECORD; journal RECORD; actor RECORD;
BEGIN
  SELECT b."totalMinor", b."driverShareMinor", b."companyShareMinor", b.currency, b.status AS "bookingStatus", t.status AS "tripStatus", t."driverId", d."userId"
    INTO booking FROM "CountyBooking" b JOIN "CountyTrip" t ON t.id = b."tripId" JOIN "Driver" d ON d.id = t."driverId" WHERE b.id = NEW."bookingId" FOR SHARE OF b, t;
  SELECT currency, reference, kind INTO journal FROM "LedgerJournal" WHERE id = NEW."journalId";
  SELECT role, status INTO actor FROM "User" WHERE id = NEW."actorId";
  IF booking."bookingStatus" IS DISTINCT FROM 'APPROVED' OR booking."tripStatus" IS DISTINCT FROM 'COMPLETED'
    OR NEW."driverId" IS DISTINCT FROM booking."driverId" OR NEW."amountMinor" IS DISTINCT FROM booking."totalMinor"
    OR NEW."driverShareMinor" IS DISTINCT FROM booking."driverShareMinor" OR NEW."companyShareMinor" IS DISTINCT FROM booking."companyShareMinor" OR NEW.currency IS DISTINCT FROM booking.currency
    OR journal.currency IS DISTINCT FROM NEW.currency OR journal.reference IS DISTINCT FROM NEW."bookingId" OR journal.kind IS DISTINCT FROM 'COUNTY_CASH_RECEIPT'
    OR actor.status IS DISTINCT FROM 'ACTIVE' OR NOT (actor.role = 'ADMIN' OR (actor.role = 'DRIVER' AND NEW."actorId" = booking."userId")) THEN
    RAISE EXCEPTION 'County receipt requires an authorized actor, completed approved booking, exact allocation and matching journal';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER county_cash_receipt_valid BEFORE INSERT ON "CountyCashReceipt" FOR EACH ROW EXECUTE FUNCTION county_cash_receipt_valid();

CREATE FUNCTION county_cash_refund_valid() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE receipt RECORD; journal RECORD; refunded NUMERIC; expected_company NUMERIC;
BEGIN
  SELECT * INTO receipt FROM "CountyCashReceipt" WHERE id = NEW."receiptId" FOR UPDATE;
  SELECT COALESCE(SUM("amountMinor"::NUMERIC), 0) INTO refunded FROM "CountyCashRefund" WHERE "receiptId" = NEW."receiptId";
  expected_company := ROUND((receipt."amountMinor" - refunded) * 0.14) - ROUND((receipt."amountMinor" - refunded - NEW."amountMinor") * 0.14);
  SELECT currency, reference, kind INTO journal FROM "LedgerJournal" WHERE id = NEW."journalId";
  IF receipt.id IS NULL OR refunded + NEW."amountMinor" > receipt."amountMinor" OR NEW.currency IS DISTINCT FROM receipt.currency
    OR NEW."companyShareMinor" IS DISTINCT FROM expected_company OR journal.currency IS DISTINCT FROM NEW.currency
    OR journal.reference IS DISTINCT FROM NEW.id OR journal.kind IS DISTINCT FROM 'COUNTY_CASH_REFUND'
    OR NOT EXISTS (SELECT 1 FROM "User" WHERE id = NEW."actorId" AND role = 'ADMIN' AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'County refund requires active admin evidence, remaining recorded cash and a matching journal';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER county_cash_refund_valid BEFORE INSERT ON "CountyCashRefund" FOR EACH ROW EXECUTE FUNCTION county_cash_refund_valid();

CREATE FUNCTION county_cash_movement_valid() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE journal RECORD;
BEGIN
  SELECT currency, reference, kind INTO journal FROM "LedgerJournal" WHERE id = NEW."journalId";
  IF journal.currency IS DISTINCT FROM NEW.currency OR journal.reference IS DISTINCT FROM NEW.id
    OR journal.kind IS DISTINCT FROM (CASE WHEN NEW.type = 'COMMISSION_COLLECTION' THEN 'COUNTY_COMMISSION_COLLECTED' ELSE 'COUNTY_REIMBURSEMENT_PAID' END)
    OR NOT EXISTS (SELECT 1 FROM "User" WHERE id = NEW."actorId" AND role = 'ADMIN' AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'County cash movement requires an active admin and matching journal';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER county_cash_movement_valid BEFORE INSERT ON "CountyCashMovement" FOR EACH ROW EXECUTE FUNCTION county_cash_movement_valid();
COMMIT;
