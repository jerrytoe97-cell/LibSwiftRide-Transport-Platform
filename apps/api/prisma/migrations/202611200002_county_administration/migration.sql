-- Keep a durable retry receipt for privileged cancellations; never infer approvals.
BEGIN;
CREATE TYPE "CountyAdminActionType" AS ENUM ('TRIP_CANCELLED','BOOKING_CANCELLED','TRIP_UPDATED');
CREATE TABLE "CountyAdminAction" (
  "id" TEXT PRIMARY KEY,
  "actorId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "tripId" TEXT NOT NULL REFERENCES "CountyTrip"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "bookingId" TEXT REFERENCES "CountyBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "action" "CountyAdminActionType" NOT NULL,
  "idempotencyKey" TEXT NOT NULL, "requestHash" TEXT NOT NULL,
  "reason" TEXT NOT NULL CHECK (char_length("reason") BETWEEN 8 AND 500),
  "result" JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("actorId","idempotencyKey"),
  CONSTRAINT "CountyAdminAction_target" CHECK ((action IN ('TRIP_CANCELLED','TRIP_UPDATED') AND "bookingId" IS NULL) OR (action = 'BOOKING_CANCELLED' AND "bookingId" IS NOT NULL))
);
CREATE INDEX "CountyAdminAction_tripId_createdAt_idx" ON "CountyAdminAction"("tripId","createdAt");
CREATE TRIGGER county_admin_action_immutable BEFORE UPDATE OR DELETE ON "CountyAdminAction" FOR EACH ROW EXECUTE FUNCTION ledger_immutable();
CREATE FUNCTION county_admin_action_valid() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "User" WHERE id = NEW."actorId" AND role = 'ADMIN' AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'County administration requires an active administrator';
  END IF;
  IF NEW.action = 'TRIP_CANCELLED' AND NOT EXISTS (SELECT 1 FROM "CountyTrip" WHERE id = NEW."tripId" AND status = 'CANCELLED') THEN
    RAISE EXCEPTION 'Trip cancellation receipt requires a cancelled trip';
  END IF;
  IF NEW.action = 'BOOKING_CANCELLED' AND NOT EXISTS (SELECT 1 FROM "CountyBooking" WHERE id = NEW."bookingId" AND "tripId" = NEW."tripId" AND status = 'CANCELLED') THEN
    RAISE EXCEPTION 'Booking cancellation receipt requires a cancelled booking on the same trip';
  END IF;
  IF NEW.action = 'TRIP_UPDATED' AND NOT EXISTS (SELECT 1 FROM "CountyTrip" WHERE id = NEW."tripId" AND status = 'SCHEDULED') THEN
    RAISE EXCEPTION 'Trip update receipt requires a scheduled trip';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER county_admin_action_valid BEFORE INSERT ON "CountyAdminAction" FOR EACH ROW EXECUTE FUNCTION county_admin_action_valid();
COMMIT;
