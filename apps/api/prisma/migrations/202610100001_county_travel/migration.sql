-- Additive migration: no existing rides, accounting records or vehicle capacities are inferred.
ALTER TABLE "Vehicle" ADD COLUMN "verifiedPassengerSeats" INTEGER;
ALTER TABLE "Vehicle" ADD COLUMN "passengerCapacityVerifiedAt" TIMESTAMP(3);
ALTER TABLE "Vehicle" ADD CONSTRAINT "Vehicle_passenger_capacity" CHECK (
  ("verifiedPassengerSeats" IS NULL AND "passengerCapacityVerifiedAt" IS NULL) OR
  ("verifiedPassengerSeats" IS NOT NULL AND "verifiedPassengerSeats" BETWEEN 1 AND 60 AND "passengerCapacityVerifiedAt" IS NOT NULL));
CREATE TYPE "CountyTripStatus" AS ENUM ('SCHEDULED','DEPARTED','COMPLETED','CANCELLED');
CREATE TYPE "CountyBookingStatus" AS ENUM ('PENDING','APPROVED','REJECTED','CANCELLED');
CREATE TABLE "CountyTrip" (
  "id" TEXT PRIMARY KEY, "driverId" TEXT NOT NULL REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "vehicleId" TEXT NOT NULL REFERENCES "Vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "vehicleSnapshot" JSONB NOT NULL, "originCounty" TEXT NOT NULL, "destinationCounty" TEXT NOT NULL,
  "pickupPoint" TEXT NOT NULL, "destinationPoint" TEXT NOT NULL, "pickupAt" TIMESTAMPTZ(3) NOT NULL,
  "seatCapacity" INTEGER NOT NULL, "reservedSeats" INTEGER NOT NULL DEFAULT 0,
  "farePerSeatMinor" INTEGER NOT NULL, "currency" TEXT NOT NULL,
  "status" "CountyTripStatus" NOT NULL DEFAULT 'SCHEDULED',
  "idempotencyKey" TEXT NOT NULL, "requestHash" TEXT NOT NULL,
  "departedAt" TIMESTAMPTZ(3), "completedAt" TIMESTAMPTZ(3), "cancelledAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "CountyTrip_capacity" CHECK ("seatCapacity" BETWEEN 1 AND 60 AND "reservedSeats" BETWEEN 0 AND "seatCapacity"),
  CONSTRAINT "CountyTrip_fare" CHECK ("farePerSeatMinor" BETWEEN 1 AND 35000000),
  CONSTRAINT "CountyTrip_currency" CHECK ("currency" IN ('LRD','USD')),
  CONSTRAINT "CountyTrip_counties" CHECK ("originCounty" <> "destinationCounty" AND
    "originCounty" IN ('Bomi','Bong','Gbarpolu','Grand Bassa','Grand Cape Mount','Grand Gedeh','Grand Kru','Lofa','Margibi','Maryland','Montserrado','Nimba','River Cess','River Gee','Sinoe') AND
    "destinationCounty" IN ('Bomi','Bong','Gbarpolu','Grand Bassa','Grand Cape Mount','Grand Gedeh','Grand Kru','Lofa','Margibi','Maryland','Montserrado','Nimba','River Cess','River Gee','Sinoe'))
);
CREATE UNIQUE INDEX "CountyTrip_driverId_idempotencyKey_key" ON "CountyTrip"("driverId","idempotencyKey");
CREATE INDEX "CountyTrip_originCounty_destinationCounty_status_pickupAt_idx" ON "CountyTrip"("originCounty","destinationCounty","status","pickupAt");
CREATE INDEX "CountyTrip_driverId_pickupAt_idx" ON "CountyTrip"("driverId","pickupAt");
CREATE TABLE "CountyBooking" (
  "id" TEXT PRIMARY KEY, "tripId" TEXT NOT NULL REFERENCES "CountyTrip"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "passengerId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "seats" INTEGER NOT NULL, "status" "CountyBookingStatus" NOT NULL DEFAULT 'PENDING',
  "totalMinor" INTEGER NOT NULL, "driverShareMinor" INTEGER NOT NULL, "companyShareMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL, "idempotencyKey" TEXT NOT NULL, "requestHash" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "CountyBooking_seats" CHECK ("seats" BETWEEN 1 AND 60),
  CONSTRAINT "CountyBooking_money" CHECK ("totalMinor" > 0 AND "driverShareMinor" >= 0 AND "companyShareMinor" >= 0 AND "driverShareMinor"::BIGINT + "companyShareMinor"::BIGINT = "totalMinor"),
  CONSTRAINT "CountyBooking_currency" CHECK ("currency" IN ('LRD','USD'))
);
CREATE UNIQUE INDEX "CountyBooking_passengerId_idempotencyKey_key" ON "CountyBooking"("passengerId","idempotencyKey");
-- A new key must not accidentally create a second live reservation for the same passenger.
CREATE UNIQUE INDEX "CountyBooking_one_active_request" ON "CountyBooking"("tripId","passengerId") WHERE "status" IN ('PENDING','APPROVED');
CREATE INDEX "CountyBooking_tripId_status_idx" ON "CountyBooking"("tripId","status");
CREATE INDEX "CountyBooking_passengerId_createdAt_idx" ON "CountyBooking"("passengerId","createdAt");
CREATE INDEX "CountyTrip_driverId_updatedAt_idx" ON "CountyTrip"("driverId","updatedAt");
CREATE INDEX "CountyBooking_passengerId_updatedAt_idx" ON "CountyBooking"("passengerId","updatedAt");
