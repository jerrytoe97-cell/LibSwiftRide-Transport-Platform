import { z } from "zod";
import { SecurityOperationError } from "./security-operation.js";

export const counties = ["Bomi", "Bong", "Gbarpolu", "Grand Bassa", "Grand Cape Mount", "Grand Gedeh", "Grand Kru", "Lofa", "Margibi", "Maryland", "Montserrado", "Nimba", "River Cess", "River Gee", "Sinoe"] as const;
export const countyName = z.enum(counties);
export const countySeats = z.number().int().min(1).max(60);
const station = z.string().trim().min(3).max(200);
export const publishCountyTrip = z.object({
  originCounty: countyName, destinationCounty: countyName,
  pickupPoint: station, destinationPoint: station,
  pickupAt: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
  seatCapacity: countySeats, farePerSeatMinor: z.number().int().min(1).max(35_000_000),
  currency: z.enum(["LRD", "USD"])
}).strict().refine((v) => v.originCounty !== v.destinationCounty, "Choose two different counties");
export const updateCountyTrip = z.object({ pickupPoint: station.optional(), pickupAt: z.iso.datetime({ offset: true }).transform((v) => new Date(v)).optional(), seatCapacity: countySeats.optional() }).strict().refine((v) => Object.keys(v).length > 0, "Choose a field to update");
export const requestCountySeats = z.object({ seats: countySeats }).strict();

export function requireFuturePickup(pickupAt: Date, now = new Date()) {
  if (pickupAt <= now || pickupAt.getTime() > now.getTime() + 180 * 86_400_000) throw new SecurityOperationError(422, "INVALID_PICKUP_TIME", "Pickup must be in the future and within 180 days");
}
export function validateCountyCapacity(capacity: number, reserved: number, verifiedCapacity: number | null) {
  countySeats.parse(capacity);
  if (capacity < reserved) throw new SecurityOperationError(409, "SEATS_RESERVED", "Capacity cannot be below reserved seats");
  if (verifiedCapacity !== null && capacity > verifiedCapacity) throw new SecurityOperationError(422, "VEHICLE_CAPACITY_EXCEEDED", "Offered passenger seats exceed verified vehicle capacity (excluding the driver)");
}
